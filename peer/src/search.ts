/**
 * 跨对话全量搜索的 HTTP 适配层（回环 `GET /search`，D639）。
 */
import fs from "node:fs";
import type http from "node:http";
import { isGroupId, type Groups } from "./groups.ts";
import type { History } from "./history.ts";
import { json } from "./httpkit.ts";
import type { Relations } from "./peers.ts";
import type { Discovery } from "./discovery.ts";
import type { Files } from "./files.ts";
import {
  collectThreadHits,
  paginateHits,
  type SearchDeps,
  type SearchDirection,
  type SearchHit,
  type SearchKind,
  type SearchQuery,
} from "./search-core.ts";

export {
  searchEntries,
  type SearchDeps,
  type SearchFileMeta,
  type SearchHit,
  type SearchKind,
  type SearchQuery,
  type SearchResult,
} from "./search-core.ts";

export interface SearchHttpCtx {
  nodeId: string;
  history: History;
  groups: Groups;
  relations: Relations;
  discovery: Discovery;
  files: Files;
}

const VALID_KINDS = new Set<SearchKind>(["all", "text", "file", "mixed", "note", "sessionShare", "link"]);

function parseTime(raw: string | null, isEnd: boolean): number | undefined {
  if (!raw) return undefined;
  const n = Number(raw);
  if (Number.isFinite(n)) return n;
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim());
  if (dateOnly) {
    const [, y, m, d] = dateOnly;
    return isEnd
      ? new Date(Number(y), Number(m) - 1, Number(d), 23, 59, 59, 999).getTime()
      : new Date(Number(y), Number(m) - 1, Number(d), 0, 0, 0, 0).getTime();
  }
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function personName(ctx: SearchHttpCtx, id: string, fallback?: string): string {
  const rel = ctx.relations.get(id);
  if (rel?.nickname) return rel.nickname;
  const live = ctx.discovery.byId(id);
  if (live?.nickname) return live.nickname;
  return fallback && fallback.length > 0 ? fallback : id.slice(0, 8);
}

function buildThreadName(ctx: SearchHttpCtx): (id: string) => string {
  return (id: string) => {
    if (id === ctx.nodeId) return "自己";
    if (isGroupId(id)) return ctx.groups.get(id)?.name ?? id;
    return personName(ctx, id);
  };
}

function buildSenderName(ctx: SearchHttpCtx): (id: string, fallback?: string) => string {
  return (id: string, fallback?: string) => personName(ctx, id, fallback);
}

function buildFileResolver(files: Files): SearchDeps["resolveFile"] {
  return (fileId, fallback) => {
    const stored = files.storedPath(fileId);
    const filePath = stored?.path ?? null;
    let exists = false;
    if (filePath) {
      try {
        exists = fs.statSync(filePath).isFile();
      } catch {
        exists = false;
      }
    }
    return {
      fileId,
      name: fallback.name || (stored?.name ?? ""),
      size: stored?.size ?? fallback.size,
      mime: stored?.mime ?? fallback.mime,
      path: filePath,
      exists,
    };
  };
}

function parseSearchQuery(url: URL): SearchQuery {
  const rawKind = (url.searchParams.get("kind") ?? "all") as SearchKind;
  const rawDir = (url.searchParams.get("direction") ?? "all") as SearchDirection;
  return {
    q: url.searchParams.get("q") ?? "",
    kind: VALID_KINDS.has(rawKind) ? rawKind : "all",
    from: url.searchParams.get("from") ?? "",
    peer: url.searchParams.get("peer") ?? "",
    direction: rawDir === "in" || rawDir === "out" ? rawDir : "all",
    since: parseTime(url.searchParams.get("since"), false),
    until: parseTime(url.searchParams.get("until"), true),
    limit: url.searchParams.get("limit") ? Number(url.searchParams.get("limit")) : undefined,
    offset: url.searchParams.get("offset") ? Number(url.searchParams.get("offset")) : undefined,
  };
}

/** 回环 `GET /search` 处理器（从 `http.ts` 拆出，守住行数预算）。 */
export function handleSearchHttp(ctx: SearchHttpCtx, url: URL, res: http.ServerResponse, loopback: boolean): boolean {
  if (url.pathname !== "/search") return false;
  if (!loopback) return (json(res, 403, { error: "只对回环开放" }), true);
  const query = parseSearchQuery(url);
  const peerFilter = (query.peer ?? "").trim();
  const ids = peerFilter ? [peerFilter] : ctx.history.threadIds();
  const deps: SearchDeps = {
    meId: ctx.nodeId,
    threadName: buildThreadName(ctx),
    senderName: buildSenderName(ctx),
    resolveFile: buildFileResolver(ctx.files),
  };
  const hits: SearchHit[] = [];
  for (const threadId of ids) {
    const entries = ctx.history.readAll(threadId);
    hits.push(...collectThreadHits(threadId, entries, query, deps));
  }
  const result = paginateHits(hits, query);
  json(res, 200, { ok: true, ...result });
  return true;
}
