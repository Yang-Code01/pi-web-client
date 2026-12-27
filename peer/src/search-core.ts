/**
 * 跨对话全量搜索的纯逻辑核（零运行时依赖，兼容 Node strip-only 单测，D639）。
 */
import type { Entry, MixedPart } from "./history.ts";

export type SearchKind = "all" | "text" | "file" | "mixed" | "note" | "sessionShare" | "link";
export type SearchDirection = "all" | "in" | "out";

export interface SearchQuery {
  q?: string;
  kind?: SearchKind;
  from?: string;
  peer?: string;
  direction?: SearchDirection;
  since?: number;
  until?: number;
  limit?: number;
  offset?: number;
}

export interface SearchFileMeta {
  fileId: string;
  name: string;
  size: number;
  mime: string;
  path: string | null;
  exists: boolean;
}

export interface SearchHit {
  id: string;
  thread: string;
  threadName: string;
  kind: Entry["kind"];
  from: { nodeId: string; nickname: string };
  direction: "in" | "out";
  at: number;
  excerpt: string;
  edited: boolean;
  via?: "pi";
  files?: SearchFileMeta[];
  file?: SearchFileMeta;
}

export interface SearchResult {
  total: number;
  offset: number;
  limit: number;
  hasMore: boolean;
  hits: SearchHit[];
}

export interface SearchDeps {
  meId: string;
  threadName: (threadId: string) => string;
  resolveFile: (fileId: string, fallback: { name: string; size: number; mime: string }) => SearchFileMeta;
}

const DEFAULT_LIMIT = 30;
const MAX_LIMIT = 100;
const SEARCHABLE_KINDS = new Set<Entry["kind"]>(["text", "file", "mixed", "note"]);
const URL_RE = /https?:\/\/\S+/i;

const clampLimit = (raw: unknown): number => {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_LIMIT;
  return Math.min(MAX_LIMIT, Math.floor(n));
};

const clampOffset = (raw: unknown): number => {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.floor(n);
};

interface FoldedThread {
  entries: Entry[];
  recalled: Set<string>;
  edited: Set<string>;
}

function applyEdit(base: Entry, edit: Entry): Entry {
  const next: Entry = { ...base };
  if (typeof edit.text === "string") next.text = edit.text;
  if (Array.isArray(edit.parts)) next.parts = edit.parts;
  if (typeof edit.name === "string") next.file = next.file ? { ...next.file, name: edit.name } : next.file;
  if (edit.note) next.note = edit.note;
  return next;
}

function foldThread(raw: Entry[]): FoldedThread {
  const map = new Map<string, Entry>();
  const recalled = new Set<string>();
  const edited = new Set<string>();
  for (const e of raw) {
    if (e.kind === "recall" && e.ref) {
      recalled.add(e.ref);
      continue;
    }
    if (e.kind === "edit" && e.ref) {
      const prev = map.get(e.ref);
      if (prev) {
        map.set(e.ref, applyEdit(prev, e));
        edited.add(e.ref);
      }
      continue;
    }
    if (SEARCHABLE_KINDS.has(e.kind)) map.set(e.id, e);
  }
  return { entries: [...map.values()], recalled, edited };
}

function partText(parts: MixedPart[] | undefined): string {
  if (!Array.isArray(parts)) return "";
  return parts.map((p) => (p.kind === "text" ? p.text : p.file.name)).join(" ");
}

function haystackOf(e: Entry): string {
  const bits: string[] = [];
  if (e.text) bits.push(e.text);
  if (e.file?.name) bits.push(e.file.name);
  if (e.parts) bits.push(partText(e.parts));
  if (e.note?.title) bits.push(e.note.title);
  if (e.note?.body) bits.push(e.note.body);
  if (e.replyTo?.excerpt) bits.push(e.replyTo.excerpt);
  if (e.sessionShare?.title) bits.push(e.sessionShare.title);
  return bits.join(" ").toLowerCase();
}

function excerptOf(e: Entry): string {
  if (e.sessionShare?.title) return `[会话分享] ${e.sessionShare.title}`.slice(0, 180);
  if (e.note?.title) return `[记录包] ${e.note.title}${e.note.body ? `：${e.note.body}` : ""}`.slice(0, 180);
  if (e.kind === "mixed") return partText(e.parts).trim().slice(0, 180);
  if (e.kind === "file") return e.file?.name ?? "";
  return (e.text ?? "").replace(/\s+/g, " ").trim().slice(0, 180);
}

function matchesKind(e: Entry, kind: SearchKind): boolean {
  if (kind === "all") return true;
  if (kind === "sessionShare") return Boolean(e.sessionShare);
  if (kind === "link") return URL_RE.test(e.kind === "mixed" ? partText(e.parts) : (e.text ?? ""));
  return e.kind === kind;
}

function filesOf(e: Entry, resolveFile: SearchDeps["resolveFile"]): SearchFileMeta[] {
  if (e.kind === "file" && e.file) return [resolveFile(e.id, e.file)];
  if (e.kind === "mixed" && Array.isArray(e.parts)) {
    return e.parts
      .filter((p): p is Extract<MixedPart, { kind: "file" }> => p.kind === "file")
      .map((p) => resolveFile(p.fileId, p.file));
  }
  if (e.sessionShare?.file) {
    const f = e.sessionShare.file;
    return [resolveFile(f.entryId, { name: f.name, size: f.size, mime: "application/x-ndjson" })];
  }
  return [];
}

function matchesTimeRange(at: number, query: SearchQuery): boolean {
  if (typeof query.since === "number" && Number.isFinite(query.since) && at < query.since) return false;
  if (typeof query.until === "number" && Number.isFinite(query.until) && at > query.until) return false;
  return true;
}

function matchesFilters(e: Entry, query: SearchQuery, terms: string[], dir: "in" | "out"): boolean {
  if (!matchesKind(e, query.kind ?? "all")) return false;
  if (query.from && e.from.nodeId !== query.from) return false;
  if (query.direction && query.direction !== "all" && dir !== query.direction) return false;
  if (!matchesTimeRange(e.at, query)) return false;
  return !terms.length || terms.every((t) => haystackOf(e).includes(t));
}

function toHit(
  e: Entry,
  threadId: string,
  threadName: string,
  folded: FoldedThread,
  query: SearchQuery,
  terms: string[],
  deps: SearchDeps,
): SearchHit | null {
  if (folded.recalled.has(e.id)) return null;
  const dir: "in" | "out" = e.from.nodeId === deps.meId ? "out" : "in";
  if (!matchesFilters(e, query, terms, dir)) return null;
  const files = filesOf(e, deps.resolveFile);
  return {
    id: e.id,
    thread: threadId,
    threadName,
    kind: e.kind,
    from: { nodeId: e.from.nodeId, nickname: e.from.nickname ?? e.from.nodeId.slice(0, 8) },
    direction: dir,
    at: e.at,
    excerpt: excerptOf(e),
    edited: folded.edited.has(e.id),
    ...(e.via === "pi" ? { via: "pi" } : {}),
    ...(files.length ? { files, file: files[0] } : {}),
  };
}

/** 纯函数：跨多个对话的历史条目执行折叠、过滤、排序与分页。 */
export function searchEntries(
  threads: { threadId: string; entries: Entry[] }[],
  query: SearchQuery,
  deps: SearchDeps,
): SearchResult {
  const peerFilter = (query.peer ?? "").trim();
  const normalized: SearchQuery = { ...query, from: (query.from ?? "").trim() };
  const terms = String(query.q ?? "")
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  const hits: SearchHit[] = [];
  for (const { threadId, entries } of threads) {
    if (peerFilter && threadId !== peerFilter) continue;
    const folded = foldThread(entries);
    const threadName = deps.threadName(threadId);
    for (const e of folded.entries) {
      const hit = toHit(e, threadId, threadName, folded, normalized, terms, deps);
      if (hit) hits.push(hit);
    }
  }
  hits.sort((a, b) => b.at - a.at || b.id.localeCompare(a.id));
  const limit = clampLimit(query.limit);
  const offset = clampOffset(query.offset);
  const page = hits.slice(offset, offset + limit);
  return { total: hits.length, offset, limit, hasMore: offset + page.length < hits.length, hits: page };
}
