/**
 * 局域网共享市场（pi-lan-market/1）—— bridge 侧的「合并 / 发布 / 安装」。
 *
 * peer/src/market.ts 只管自己磁盘上的公告、墓碑、blob 字节；这里把在线节点的
 * GET /market/manifest 汇总成一张清单，按 (publisher, id) + (version, at) 裁决，
 * 安装时按 sha256 从任一镜像拉字节并强校验，成功后本机转为镜像（D248）。
 *
 * 与三套安装器隔离：自己写 market-installed.json 与 .market-meta.json，不碰 .pi-store.json / marker.local。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { unzipSync, strFromU8 } from "fflate";
import { writeJson } from "./paths.ts";
import { mcpEntry } from "./market.ts";
import { runPiCli } from "./picli.ts";
import type { PeerHost } from "./peer.ts";
import { extractPayload, safeName, writePayload, zipDirectory } from "./market-zip.ts";
import { canonicalGitPublisher, gitPublisherKey, normalizeGitRef, type MarketGitRef } from "./market-git.ts";
import {
  dropLedger,
  installedAll,
  localSkillConflict,
  marketRoot,
  putLedger,
  writeMeta,
  type InstalledRecord,
} from "./market-store.ts";
import { installE2eCase, normalizeE2e, packE2eCase, removeE2eCase, type MarketE2e } from "./market-e2e.ts";
import { installGitSkill } from "./market-git-install.ts";
import { listGitCatalog } from "./market-git-catalog.ts";
import { cacheDirFor, gitIsAncestor } from "./market-git-remote.ts";
import { frameOf, recordDigest } from "./market-wire.ts";
import { marketSkillRoots } from "./market-sources.ts";
export { marketSources, type MarketSourceItem, type MarketSources } from "./market-sources.ts";

export const MARKET_SCHEMA = "pi-lan-market/1";
const MAX_CONCURRENCY = 8;

/** type 白名单：normalizeRecord 与发布入口共用；新 type 只改这一处。 */
const MARKET_TYPES: string[] = ["skill", "extension", "mcp", "e2e"];

export type MarketType = "skill" | "extension" | "mcp" | "e2e";
export type MarketDelivery = "archive" | "source-ref" | "config-fragment" | "git";

export interface MarketRecord {
  schema: string;
  action: "publish";
  publisher: string;
  id: string;
  type: MarketType;
  name: string;
  description: string;
  version: number;
  category: string;
  nickname: string;
  hostname: string;
  at: number;
  delivery: MarketDelivery;
  size: number;
  sha256: string;
  dependencies: string;
  notes: string;
  extensionKind?: string;
  source?: string;
  requiresNetwork?: boolean;
  config?: Record<string, unknown>;
  requiredVars?: string[];
  e2e?: MarketE2e;
  /** git 技能才有（issue #1027 / D609）：仓库 URL + 快照时的 commit。 */
  git?: MarketGitRef;
}
export interface MarketTombstone {
  schema: string;
  action: "delete";
  publisher: string;
  id: string;
  version: number;
  at: number;
}
export interface ManifestResponse {
  schema: string;
  proto: number;
  nodeId: string;
  nickname: string;
  hostname: string;
  generatedAt: number;
  published: MarketRecord[];
  tombstones: MarketTombstone[];
  blobs: { publisher: string; id: string; version: number; sha256: string; size: number }[];
  truncated?: boolean;
}
export interface MarketProvider {
  nodeId: string;
  nickname: string;
  hostname: string;
  addr: string;
  port: number;
}
export interface MarketPeerState extends MarketProvider {
  ok: boolean;
  self: boolean;
  unsupported: boolean;
  error?: string;
}
export type { InstalledRecord } from "./market-store.ts";

/** 页面看到的一行：公告 + 谁有字节 + 本机是否装过。 */
export interface MarketItem extends MarketRecord {
  key: string;
  providers: MarketProvider[];
  providerLabel: string;
  installed: boolean;
  installedVersion: number | null;
  installedPath?: string | null;
  hasUpdate: boolean;
  needsNetwork: boolean;
  needsVars: boolean;
  /** 已装 git 技能来自镜像（可能陈旧）或本地缓存（离线，可能不是最新）。 */
  gitStale?: "mirror" | "offline";
  /** 本地已有同名技能目录（未必是市场装的那份），供页面阻止直接安装。 */
  localExists?: boolean;
}
export interface MarketList {
  items: MarketItem[];
  peers: MarketPeerState[];
  self: { nodeId: string; nickname: string; hostname: string };
  generatedAt: number;
  truncated: boolean;
  gitErrors?: string[];
}

const str = (v: unknown, max = 2000): string => (typeof v === "string" ? v.slice(0, max) : "");
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const sha = (buf: Buffer): string => crypto.createHash("sha256").update(buf).digest("hex");
const keyOf = (publisher: string, id: string): string => `${gitPublisherKey(publisher)}\u0000${id}`;

function skillExistsLocally(id: string, cwd: string | null): boolean {
  try {
    const name = safeName(id);
    const roots = marketSkillRoots(cwd, { agent: marketRoot("global", cwd) });
    return roots.some((root) => {
      try {
        fs.lstatSync(path.join(root.dir, name));
        return true;
      } catch {
        return false;
      }
    });
  } catch {
    return false;
  }
}

/** 比较 (version, at)，墓碑与公告共用一个单调序（D248 R7）。 */
function rank(r: { version: number; at: number }): [number, number] {
  return [num(r.version), num(r.at)];
}
function newer(a: { version: number; at: number }, b: { version: number; at: number }): boolean {
  const [av, at] = rank(a);
  const [bv, bt] = rank(b);
  return av !== bv ? av > bv : at > bt;
}

function normalizeRecord(raw: any): MarketRecord {
  // `raw` 是页面 / 别的节点送来的任意 JSON。只把 `e2e` / `git` 那一块先收窄成 `unknown`：这个文件的
  // `no-unsafe-member-access` 抑制额度是满的，在 `raw` 上多读一次就会把该规则的旧违规全报出来。
  const extra = raw as { e2e?: unknown; git?: unknown } | null | undefined;
  return {
    schema: MARKET_SCHEMA,
    action: "publish",
    publisher: str(raw?.publisher, 200),
    id: str(raw?.id, 200),
    type: (MARKET_TYPES.includes(raw?.type) ? raw.type : "skill") as MarketType,
    name: str(raw?.name, 300),
    description: str(raw?.description, 4000),
    version: num(raw?.version) || 1,
    category: str(raw?.category, 500),
    nickname: str(raw?.nickname, 200),
    hostname: str(raw?.hostname, 200),
    at: num(raw?.at) || 0,
    delivery: (["archive", "source-ref", "config-fragment", "git"].includes(raw?.delivery)
      ? raw.delivery
      : "archive") as MarketDelivery,
    size: num(raw?.size),
    sha256: str(raw?.sha256, 64).toLowerCase(),
    dependencies: str(raw?.dependencies, 8000),
    notes: str(raw?.notes, 8000),
    extensionKind: raw?.extensionKind ? str(raw.extensionKind, 100) : undefined,
    source: raw?.source ? str(raw.source, 1000) : undefined,
    requiresNetwork: raw?.requiresNetwork ? true : undefined,
    config:
      raw?.config && typeof raw.config === "object" && !Array.isArray(raw.config)
        ? (raw.config as Record<string, unknown>)
        : undefined,
    requiredVars: Array.isArray(raw?.requiredVars)
      ? (raw.requiredVars as unknown[]).filter((s: unknown): s is string => typeof s === "string").slice(0, 64)
      : undefined,
    e2e: normalizeE2e(extra?.e2e),
    git: normalizeGitRef(extra?.git),
  };
}
function normalizeTomb(raw: any): MarketTombstone {
  return {
    schema: MARKET_SCHEMA,
    action: "delete",
    publisher: str(raw?.publisher, 200),
    id: str(raw?.id, 200),
    version: num(raw?.version) || 1,
    at: num(raw?.at) || 0,
  };
}
/* ---------------------------------------------------------------- 清单拉取与合并 */

interface OnlineNode extends MarketProvider {
  self: boolean;
}
async function fetchManifest(
  node: OnlineNode,
  host: PeerHost,
): Promise<{ node: OnlineNode; manifest: ManifestResponse | null; error?: string; unsupported?: boolean }> {
  try {
    const raw = node.self ? await host.marketManifestLocal() : await host.marketManifestRemote(node.addr, node.port);
    if (!raw || raw.schema !== MARKET_SCHEMA) return { node, manifest: null, error: "清单 schema 不认" };
    return { node, manifest: raw as ManifestResponse };
  } catch (err: any) {
    const text = String(err?.message ?? err);
    return { node, manifest: null, error: text, unsupported: /404|not found|peer 回 404/i.test(text) };
  }
}

/**
 * 打开市场 tab 时逐个在线节点拉一次 GET /market/manifest（D248 R2）。
 * 旧节点没有 /market/* → 404 → unsupported，但照常留在在线表里（R7 / 协议 §9）。
 */
export async function marketList(host: PeerHost, cwd: string | null): Promise<MarketList> {
  const view = host.view();
  const status = view.status;
  const self: OnlineNode = {
    nodeId: status?.nodeId ?? "",
    nickname: status?.nickname ?? "",
    hostname: status?.hostname ?? os.hostname(),
    addr: "127.0.0.1",
    port: status?.port ?? 0,
    self: true,
  };
  const nodes: OnlineNode[] = [self];
  for (const p of status?.online ?? []) {
    if (p.nodeId === self.nodeId) continue;
    nodes.push({
      nodeId: p.nodeId,
      nickname: p.nickname,
      hostname: p.hostname,
      addr: p.addr,
      port: p.port,
      self: false,
    });
  }
  // git 仓库枚举与逐节点拉清单互不依赖，同时跑；下面合并时再 await。
  const gitCatalogPromise = listGitCatalog(host);
  // 8 并发，慢节点不拖住整张清单。
  const results: Awaited<ReturnType<typeof fetchManifest>>[] = [];
  for (let i = 0; i < nodes.length; i += MAX_CONCURRENCY) {
    const batch = await Promise.all(nodes.slice(i, i + MAX_CONCURRENCY).map((n) => fetchManifest(n, host)));
    results.push(...batch);
  }
  const peers: MarketPeerState[] = results.map((r) => ({
    nodeId: r.node.nodeId,
    nickname: r.node.nickname,
    hostname: r.node.hostname,
    addr: r.node.addr,
    port: r.node.port,
    ok: Boolean(r.manifest),
    self: r.node.self,
    unsupported: Boolean(r.unsupported),
    error: r.error,
  }));
  const truncated = results.some((r) => r.manifest?.truncated);

  // 公告 / 墓碑：同 (publisher,id) 取 (version,at) 最大者；墓碑赢则整条隐藏。
  const winners = new Map<string, { rec: MarketRecord | null; tomb: MarketTombstone | null; isTomb: boolean }>();
  const consider = (
    r: { publisher: string; id: string; version: number; at: number },
    isTomb: boolean,
    rec: MarketRecord | null,
    tomb: MarketTombstone | null,
  ): void => {
    if (!r.publisher || !r.id) return;
    const key = keyOf(r.publisher, r.id);
    const cur = winners.get(key);
    if (!cur || newer(r, cur.isTomb ? cur.tomb! : cur.rec!)) winners.set(key, { rec, tomb, isTomb });
  };
  // 可得性：某节点宣称自己持有 (publisher,id,version,sha256,size) 的字节。
  const blobs = new Map<string, { sha256: string; version: number; providers: MarketProvider[] }>();
  for (const r of results) {
    if (!r.manifest) continue;
    const provider: MarketProvider = {
      nodeId: r.node.nodeId,
      nickname: r.node.nickname,
      hostname: r.node.hostname,
      addr: r.node.addr,
      port: r.node.port,
    };
    for (const raw of r.manifest.published ?? []) {
      const rec = normalizeRecord(raw);
      consider(rec, false, rec, null);
    }
    for (const raw of r.manifest.tombstones ?? []) {
      const tomb = normalizeTomb(raw);
      consider(tomb, true, null, tomb);
    }
    for (const b of r.manifest.blobs ?? []) {
      if (!/^[0-9a-f]{64}$/.test(String(b.sha256 ?? ""))) continue;
      const k = keyOf(String(b.publisher ?? ""), String(b.id ?? "")) + "\u0000" + String(b.sha256);
      const cur = blobs.get(k);
      if (cur) cur.providers.push(provider);
      else blobs.set(k, { sha256: String(b.sha256), version: num(b.version), providers: [provider] });
    }
  }

  const gitCatalog = await gitCatalogPromise;
  for (const rec of gitCatalog.records) consider(rec, false, rec, null);
  const installed = installedAll(cwd);
  // 本机配了 git 载体且这次枚举完整：组织里已经不存在（被删 / 归档）的仓库不显示；
  // 别的节点可能还留着它的旧镜像记录（甚至 org 大小写不同），补一条墓碑写进本机 manifest 收敛。
  const orgPublisher = gitCatalog.org ? canonicalGitPublisher(gitCatalog.org) : "";
  const presentRepos = gitCatalog.present ? new Set(gitCatalog.present.map((name) => name.trim().toLowerCase())) : null;
  const staleGit: MarketRecord[] = [];
  const localTombstones = (results.find((r) => r.node.self)?.manifest?.tombstones ?? []).map((raw) =>
    normalizeTomb(raw),
  );
  const items: MarketItem[] = [];
  for (const [key, w] of winners) {
    if (w.isTomb || !w.rec) continue;
    const rec = w.rec;
    if (
      presentRepos &&
      orgPublisher &&
      rec.delivery === "git" &&
      gitPublisherKey(rec.publisher) === orgPublisher &&
      !presentRepos.has(rec.id.trim().toLowerCase())
    ) {
      staleGit.push(rec);
      continue;
    }
    const blobKey = key + "\u0000" + rec.sha256;
    const providers = rec.delivery === "archive" && rec.size > 0 ? (blobs.get(blobKey)?.providers ?? []) : [];
    const mine = installed.find((r) => keyOf(r.publisher, r.id) === key);
    const needsVars = rec.type === "mcp" && (rec.requiredVars?.length ?? 0) > 0;
    const isGit = rec.delivery === "git";
    const gitStale = mine?.gitSource === "mirror" || mine?.gitSource === "offline" ? mine.gitSource : undefined;
    items.push({
      ...rec,
      publisher: gitPublisherKey(rec.publisher),
      key,
      providers,
      providerLabel: providers.length ? `${providers[0].nickname || providers[0].hostname || providers[0].addr}` : "—",
      installed: Boolean(mine),
      installedVersion: mine?.version ?? null,
      installedPath: mine?.path ?? null,
      hasUpdate: Boolean(
        mine && (isGit && rec.git && mine.git ? rec.git.commit !== mine.git.commit : rec.version > mine.version),
      ),
      needsNetwork: rec.delivery === "source-ref" || isGit || rec.requiresNetwork === true,
      needsVars,
      ...(gitStale ? { gitStale } : {}),
      localExists: rec.type === "skill" && skillExistsLocally(rec.id, cwd),
    });
  }
  for (const rec of staleGit) {
    const key = keyOf(rec.publisher, rec.id);
    if (localTombstones.some((t) => keyOf(t.publisher, t.id) === key && newer(t, rec))) continue;
    const tomb: MarketTombstone = {
      schema: MARKET_SCHEMA,
      action: "delete",
      publisher: rec.publisher,
      id: rec.id,
      version: rec.version + 1,
      at: Math.max(Date.now(), rec.at + 1),
    };
    localTombstones.push(tomb);
    try {
      await host.marketPublishLocal(frameOf(tomb, Buffer.alloc(0)));
    } catch {
      /* 本机 peer 不可用时只影响这次页面隐藏，下次浏览再补墓碑 */
    }
  }
  await Promise.all(
    items.map(async (it) => {
      if (it.delivery !== "git" || !it.installed || !it.hasUpdate || !it.git) return;
      const mine = installed.find((r) => keyOf(r.publisher, r.id) === it.key);
      if (!mine?.git) return;
      const ahead = await gitIsAncestor(cacheDirFor(mine.publisher, mine.id.trim()), mine.git.commit, it.git.commit);
      if (ahead === false) it.hasUpdate = false;
    }),
  );
  items.sort((a, b) => b.at - a.at || a.name.localeCompare(b.name));

  // R7：把在线节点清单里见过、本机还没有的墓碑回灌本机 peer。
  // delete 帧不带字节，peer.ingest 的 delete 分支直接接受，因此原发布者离线后
  // 镜像之间也能收敛；幂等键含 (publisher,id,version,at)，不会反复写入。
  try {
    const local = results.find((r) => r.node.self)?.manifest;
    const known = new Set(
      (local?.tombstones ?? []).map(
        (t) => keyOf(String(t?.publisher ?? ""), String(t?.id ?? "")) + "@" + num(t?.version) + ":" + num(t?.at),
      ),
    );
    const seen = new Map<string, MarketTombstone>();
    for (const r of results) {
      if (r.node.self || !r.manifest) continue;
      for (const raw of r.manifest.tombstones ?? []) {
        const t = normalizeTomb(raw);
        if (!t.publisher || !t.id) continue;
        const k = keyOf(t.publisher, t.id) + "@" + t.version + ":" + t.at;
        if (known.has(k)) continue;
        seen.set(k, t);
      }
    }
    for (const t of seen.values()) {
      try {
        await host.marketPublishLocal(frameOf(t, Buffer.alloc(0)));
      } catch {
        /* 本机 peer 不可用时跳过，下次浏览再收敛 */
      }
    }
  } catch {
    /* 收敛失败不影响本次列表 */
  }

  return {
    items,
    peers,
    self: { nodeId: self.nodeId, nickname: self.nickname, hostname: self.hostname },
    generatedAt: Date.now(),
    truncated,
    ...(gitCatalog.errors.length ? { gitErrors: gitCatalog.errors } : {}),
  };
}

/* ---------------------------------------------------------------- 发布 / 删除 */

export interface PublishInput {
  item: Partial<MarketRecord>;
  source: {
    kind: "skill" | "extension" | "mcp" | "e2e" | "zip" | "none";
    path?: string;
    name?: string;
    /** `kind: "e2e"` 的组名：用例由桥自己按名字定位，不接受页面传路径。 */
    group?: string;
    zipB64?: string;
  };
  scope: "global" | "project";
  cwd: string | null;
}
/** MCP 配置片段：去掉本机私密值，只留 ${VAR} 占位符，并列出需要填的变量。 */
function mcpFragment(file: string, name: string): { config: Record<string, unknown>; requiredVars: string[] } {
  const entry = mcpEntry(file, name);
  if (!entry) throw new Error(`mcp.json 里没有 ${name}`);
  const vars = new Set<string>();
  const clean = (v: unknown): JsonValue => {
    if (typeof v === "string") {
      return v.replace(/\$\{([A-Za-z_][\w]*)\}/g, (_m, k: string) => {
        vars.add(k);
        return `\${${k}}`;
      });
    }
    if (Array.isArray(v)) return v.map(clean);
    if (v && typeof v === "object") {
      const out: Record<string, JsonValue> = {};
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) out[k] = clean(val);
      return out;
    }
    if (typeof v === "number" || typeof v === "boolean") return v;
    return null;
  };
  type JsonValue = string | number | boolean | null | JsonValue[] | { [k: string]: JsonValue };
  const cfg = { ...(clean(entry) as Record<string, unknown>) };
  delete cfg.enabled;
  // 环境变量的真实值不能进清单：留 KEY= 前缀，由本机确认页填。
  const env = cfg.env;
  if (Array.isArray(env))
    cfg.env = env.map((s) => {
      const t = String(s);
      const k = t.split("=")[0];
      if (t.includes("${")) {
        const m = /\$\{([A-Za-z_][\w]*)\}/.exec(t);
        if (m) vars.add(m[1]);
      }
      return `${k}=\${${k}}`;
    });
  else if (env && typeof env === "object") {
    const out: Record<string, string> = {};
    for (const k of Object.keys(env)) {
      vars.add(k);
      out[k] = `\${${k}}`;
    }
    cfg.env = out;
  }
  return { config: { mcpServers: { [name]: cfg } }, requiredVars: [...vars] };
}
/**
 * 来源 → 「zip 字节 + 推导字段」。内部 zip 包（供 `e2e.upload` 复用）/ MCP 片段 / 用例目录 / 技能或扩展 / 无字节各一条。
 * 提出来当独立函数是为了 marketPublish 的圈复杂度不再往上长（那个函数已经在限额外）。
 */
function packSource(input: PublishInput): { zip: Buffer<ArrayBufferLike>; supplied: Record<string, unknown> } {
  const src = input.source;
  if (src.kind === "zip") {
    if (!src.zipB64) throw new Error("没选 zip 文件");
    const buf = Buffer.from(src.zipB64, "base64");
    const mf = unzipSync(new Uint8Array(buf))["manifest.json"];
    if (!mf) throw new Error("zip 根目录缺 manifest.json");
    // zip 包里的发布者字段一律以本机为准，不接受写死的值（协议 §6）。
    return { zip: buf, supplied: JSON.parse(strFromU8(mf)) as Record<string, unknown> };
  }
  if (src.kind === "mcp") {
    if (!src.path || !src.name) throw new Error("没选 MCP 服务");
    return { zip: Buffer.alloc(0), supplied: { ...mcpFragment(src.path, src.name), delivery: "config-fragment" } };
  }
  if (src.kind === "e2e") {
    if (!src.group || !src.name) throw new Error("没选中用例");
    return packE2eCase(src.group, src.name);
  }
  if (src.kind === "skill" || src.kind === "extension") {
    if (!src.path) throw new Error("没选来源目录");
    return { zip: zipDirectory(src.path), supplied: { delivery: "archive" } };
  }
  return { zip: Buffer.alloc(0), supplied: { delivery: "source-ref", requiresNetwork: true } };
}

export async function marketPublish(
  host: PeerHost,
  input: PublishInput,
): Promise<{ ok: boolean; id?: string; error?: string }> {
  const status = host.view().status;
  if (!status?.nodeId) return { ok: false, error: "内网通还没起来，稍后再试" };
  const manual = String(input.source.kind) === "zip";
  let packed: { zip: Buffer<ArrayBufferLike>; supplied: Record<string, unknown> };
  try {
    packed = packSource(input);
  } catch (err: any) {
    return { ok: false, error: String(err?.message ?? err) };
  }
  let zip = packed.zip;
  const supplied = packed.supplied;

  // 内部 zip 包（`e2e.upload`）以包里的 manifest.json 为准，调用方参数只补缺；一键发布反过来让表单覆盖推导值。
  // 发布者 / 昵称 / 主机名 / 时间 / 版本一律不采信包里写死的值（协议 §6）。
  const merged: Record<string, unknown> = manual ? { ...input.item, ...supplied } : { ...supplied, ...input.item };
  const type = (MARKET_TYPES.includes(String(merged.type)) ? merged.type : "skill") as MarketType;
  // 发布白名单故意不含 "git"：git 条目走枚举 + 双写（PR③④），不从 zip 发布流进来。
  const delivery = (
    ["archive", "source-ref", "config-fragment"].includes(String(merged.delivery)) ? merged.delivery : "archive"
  ) as MarketDelivery;
  let id: string;
  try {
    id = safeName(str(merged.id, 200) || str(merged.name, 200));
  } catch (err: any) {
    return { ok: false, error: `manifest.json 缺 id / name：${String(err?.message ?? err)}` };
  }
  if (delivery === "source-ref" || delivery === "config-fragment") zip = Buffer.alloc(0);
  const base = normalizeRecord({ ...merged, type, id, delivery });
  // 版本只能往上走：连本机见过的墓碑一起算，删后重发才能盖过墓碑（R4 / R7）。
  let maxSeen = 0;
  try {
    const local = await host.marketManifestLocal();
    for (const r of [...(local?.published ?? []), ...(local?.tombstones ?? [])]) {
      if (String(r?.publisher ?? "") === status.nodeId && String(r?.id ?? "") === id)
        maxSeen = Math.max(maxSeen, num(r?.version));
    }
  } catch {
    /* 本机清单读不到就按页面给的版本走 */
  }
  const version = Math.max(num(merged.version) || 1, maxSeen + 1);
  const rec: MarketRecord = {
    ...base,
    publisher: status.nodeId,
    nickname: status.nickname || "",
    hostname: status.hostname || os.hostname(),
    version,
    at: Date.now(),
    size: zip.length,
    sha256: delivery === "archive" ? sha(zip) : "",
  };
  if (delivery !== "archive") rec.sha256 = recordDigest(rec);
  rec.action = "publish";
  if (rec.delivery === "archive" && !zip.length) return { ok: false, error: "这个包没有文件，没法发布" };
  try {
    await host.marketPublishLocal(frameOf({ ...rec, action: "publish" }, zip));
    return { ok: true, id };
  } catch (err: any) {
    return { ok: false, error: String(err?.message ?? err) };
  }
}

export async function marketDelete(
  host: PeerHost,
  cwd: string | null,
  publisher: string,
  id: string,
): Promise<{ ok: boolean; error?: string }> {
  const status = host.view().status;
  if (status?.nodeId !== publisher) return { ok: false, error: "只有原发布者能删自己的条目" };
  const list = await marketList(host, cwd);
  const item = list.items.find((x) => x.key === keyOf(publisher, id));
  // 墓碑版本比公告高一档，保证 (version, at) 排序里一定压掉公告；重发时再 +1 复活。
  const version = (item?.version ?? 0) + 1;
  const tomb: MarketTombstone = { schema: MARKET_SCHEMA, action: "delete", publisher, id, version, at: Date.now() };
  try {
    await host.marketPublishLocal(frameOf(tomb, Buffer.alloc(0)));
    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: String(err?.message ?? err) };
  }
}

/* ---------------------------------------------------------------- 安装 / 卸载 */

type JsonValue = string | number | boolean | null | JsonValue[] | { [k: string]: JsonValue };
function fillVars(value: unknown, vars: Record<string, string>): JsonValue {
  if (typeof value === "string")
    return value.replace(/\$\{([A-Za-z_][\w]*)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
  if (Array.isArray(value)) return value.map((v) => fillVars(v, vars));
  if (value && typeof value === "object") {
    const out: Record<string, JsonValue> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = fillVars(v, vars);
    return out;
  }
  if (typeof value === "number" || typeof value === "boolean") return value;
  return null;
}
function readMcpJson(file: string): Record<string, unknown> {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
  } catch {
    return {};
  }
}
function writeMcpEntry(file: string, name: string, entry: Record<string, unknown>): void {
  const json = readMcpJson(file);
  const servers =
    json.mcpServers && typeof json.mcpServers === "object" ? { ...(json.mcpServers as Record<string, unknown>) } : {};
  servers[name] = entry;
  json.mcpServers = servers;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeJson(file, json);
}
function removeMcpEntry(file: string, name: string): void {
  const json = readMcpJson(file);
  const servers = json.mcpServers as Record<string, unknown> | undefined;
  if (!servers || typeof servers !== "object") return;
  delete servers[name];
  writeJson(file, json);
}

export async function marketInstall(
  host: PeerHost,
  pi: { cli: string },
  cwd: string | null,
  publisher: string,
  id: string,
  scope: "global" | "project",
  vars: Record<string, string>,
  onProgress?: (text: string) => void,
): Promise<{
  ok: boolean;
  error?: string;
  name?: string;
  source?: "primary" | "mirror" | "offline";
  commit?: string;
  git?: MarketGitRef;
}> {
  const say = onProgress ?? (() => {});
  // 不信任页面传来的条目：重新拉一次清单，按合并后的公告裁决。
  const list = await marketList(host, cwd);
  const item = list.items.find((x) => x.key === keyOf(publisher, id));
  if (!item) return { ok: false, error: "这个条目已经被删除或看不到了，刷新后再试" };
  if (item.delivery === "git") {
    const out = await installGitSkill(item, cwd, scope, say);
    return out.ok
      ? {
          ok: true,
          name: item.name || safeName(item.id),
          source: out.source,
          commit: out.commit,
          git: out.git,
        }
      : { ok: false, error: out.error ?? "安装 git 技能失败" };
  }
  say("正在从在线节点取包字节…");
  let zip: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  let usedProvider: MarketProvider | null = null;
  let installedName = item.name || safeName(item.id);
  if (item.delivery === "archive") {
    if (!item.providers.length) return { ok: false, error: "现在没有在线节点持有这个包的字节（原发布者和镜像都不在）" };
    for (const p of item.providers) {
      try {
        const buf = await host.marketBlobRemote(p.addr, p.port, item.sha256);
        if (buf.length === item.size && sha(buf) === item.sha256) {
          zip = buf;
          usedProvider = p;
          break;
        }
      } catch {
        /* 换下一个镜像 */
      }
    }
    if (!usedProvider) return { ok: false, error: "包字节与清单的 sha256 / 大小对不上，已拒绝安装" };
  }
  // 用例库只有一份（D561）：e2e 一律记全局账本，不看页面的「全局 / 当前项目」。
  const effScope: "global" | "project" = item.type === "e2e" ? "global" : scope;
  const root = marketRoot(effScope, cwd);
  const name = safeName(item.id);
  let installedPath: string | null =
    item.type === "mcp"
      ? path.join(root, "mcp.json")
      : path.join(root, item.type === "skill" ? "skills" : "extensions", name);
  try {
    if (item.type === "e2e") {
      installedPath = installE2eCase(item, zip);
    } else if (item.type === "skill") {
      const files = extractPayload(zip);
      if (!files.size) return { ok: false, error: "payload/ 里没有文件" };
      const conflict = localSkillConflict(cwd, publisher, id, installedPath);
      if (conflict) return { ok: false, error: conflict };
      fs.rmSync(installedPath, { recursive: true, force: true });
      writePayload(files, installedPath);
    } else if (item.type === "extension" && item.delivery === "source-ref") {
      if (!item.source) return { ok: false, error: "这个扩展缺来源地址" };
      say(`正在运行 pi install ${item.source}（需要联网）…`);
      const run = await runPiCli(
        pi.cli,
        { op: "pkg.install", source: item.source, local: scope === "project", cwd: cwd ?? undefined },
        () => {},
      );
      const out = await run.done;
      if (out.code !== 0) return { ok: false, error: `pi install 失败：${String(out.output ?? "").slice(-400)}` };
    } else if (item.type === "extension") {
      const files = extractPayload(zip);
      if (!files.size) return { ok: false, error: "payload/ 里没有文件" };
      fs.rmSync(installedPath, { recursive: true, force: true });
      writePayload(files, installedPath);
    } else if (item.type === "mcp") {
      const servers = ((item.config ?? {}) as { mcpServers?: Record<string, unknown> }).mcpServers ?? {};
      const serverName = Object.keys(servers)[0];
      if (!serverName) return { ok: false, error: "这个 MCP 片段里没有 mcpServers" };
      for (const v of item.requiredVars ?? [])
        if (!(v in vars) || !String(vars[v])) return { ok: false, error: `请先填写变量 ${v}` };
      const entry = fillVars(servers[serverName], vars) as Record<string, unknown>;
      entry.enabled = true;
      writeMcpEntry(installedPath, serverName, entry);
      installedName = serverName;
    } else {
      return { ok: false, error: "不认识的包类型" };
    }
  } catch (err: any) {
    return { ok: false, error: String(err?.message ?? err) };
  }
  const record: InstalledRecord = {
    publisher,
    id,
    version: item.version,
    sha256: item.sha256,
    installedAt: Date.now(),
    scope: effScope,
    type: item.type,
    name: installedName,
    path: installedPath,
  };
  putLedger(effScope, cwd, record);
  if (item.type !== "mcp" && installedPath) writeMeta(installedPath, record);
  // 安装成功即成为镜像（D248 R3）：把同一条公告以 action:"mirror" 喂给本机 peer。
  if (item.delivery === "archive" && usedProvider) {
    try {
      await host.marketPublishLocal(frameOf({ ...itemToRecord(item), action: "mirror" }, zip));
      say(`已成为镜像（字节来自 ${usedProvider.nickname || usedProvider.hostname}）`);
    } catch (err: any) {
      say(`镜像登记失败（不影响已安装）：${String(err?.message ?? err)}`);
    }
  }
  return { ok: true, name: installedName };
}

function itemToRecord(item: MarketItem): MarketRecord {
  const {
    key: _k,
    providers: _p,
    providerLabel: _l,
    installed: _i,
    installedVersion: _v,
    hasUpdate: _u,
    needsNetwork: _n,
    needsVars: _nv,
    gitStale: _gs,
    localExists: _le,
    ...rec
  } = item;
  return rec;
}

/** 撤掉账本里的一条；返回失败原因（空串 = 成功）。MCP 只撤自己写过的那一个服务。 */
function uninstallOne(r: InstalledRecord, cwd: string | null): string {
  try {
    if (r.type === "mcp") {
      const file = r.path;
      // 账本记的是服务名，删的时候只撤自己写过的那一个，别碰别人的 MCP。
      const targetName = file && String(file).endsWith("mcp.json") ? r.name || r.id : "";
      if (file && targetName) removeMcpEntry(file, targetName);
      return "";
    }
    if (r.type === "e2e") {
      removeE2eCase(r.path, r.name, r);
      return "";
    }
    if (!r.path || !fs.existsSync(r.path)) return "";
    const root = path.resolve(marketRoot(r.scope, cwd), r.type === "skill" ? "skills" : "extensions");
    if (path.resolve(r.path).startsWith(root + path.sep)) fs.rmSync(r.path, { recursive: true, force: true });
    return "";
  } catch (err) {
    return (err as Error)?.message ?? String(err);
  }
}

export async function marketUninstall(
  cwd: string | null,
  publisher: string,
  id: string,
): Promise<{ ok: boolean; error?: string }> {
  const rows = installedAll(cwd).filter((r) => keyOf(r.publisher, r.id) === keyOf(publisher, id));
  if (!rows.length) return { ok: false, error: "本机没有装过这个市场的条目" };
  // 先删文件再撤账本（不短路：两个 scope 各一份时都要删）；删不动就留着账本，别让它卸不掉。
  const failed = rows.map((r) => uninstallOne(r, cwd)).find(Boolean) ?? "";
  if (failed) return { ok: false, error: failed };
  dropLedger(cwd, publisher, id);
  return { ok: true };
}
