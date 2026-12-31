/**
 * 自定义 / 本地供应商（models.json 里带 baseUrl 的 provider）刷新时向上游 `/models` 拉清单的纯逻辑。
 *
 * 语义：以上游为准 —— 上游新增的模型加进来、上游已没有的删掉；已有模型条目原样保留
 * （名称、thinkingLevelMap、compat 等自定义字段不动）；新增条目用上游元数据，并继承同家族
 * 已有模型的模板字段（thinkingLevelMap / cost / compat / 缺失的上下文与输出上限）。
 */
import { ENV_REF_RE } from "./api-key-meta.ts";
import { stripModelVersions } from "../ext/github-native-catalog-core.mjs";

const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
const VALID_URL_RE = /^https?:\/\/.+/;

export interface UpstreamModelRow {
  id: string;
  name?: string;
  credits?: string;
  contextWindow?: number;
  maxTokens?: number;
  vision?: boolean;
  reasoning?: boolean;
  onlyReasoning?: boolean;
  efforts?: string[];
}

export interface CustomCatalogEntry {
  id: string;
  name?: string;
  reasoning?: boolean;
  input?: string[];
  contextWindow?: number;
  maxTokens?: number;
  cost?: Record<string, number>;
  compat?: Record<string, unknown>;
  thinkingLevelMap?: Record<string, unknown>;
  [k: string]: unknown;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function strOf(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

function positive(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v) : undefined;
}

function boolOf(v: unknown): boolean | undefined {
  return typeof v === "boolean" ? v : undefined;
}

function effortsOf(raw: Record<string, unknown>): string[] | undefined {
  if (!Array.isArray(raw.reasoning_supported_efforts)) return undefined;
  const list = raw.reasoning_supported_efforts.map((e) => strOf(e).toLowerCase()).filter(Boolean);
  return list.length ? [...new Set(list)] : undefined;
}

function rowOf(id: string, raw: Record<string, unknown>): UpstreamModelRow {
  const efforts = effortsOf(raw);
  const reasoning =
    boolOf(raw.supports_reasoning) ??
    (typeof raw.only_reasoning === "boolean" ? raw.only_reasoning : undefined) ??
    (efforts ? true : undefined);
  return {
    id,
    name: strOf(raw.display_name) || strOf(raw.name) || undefined,
    credits: strOf(raw.credits) || undefined,
    contextWindow: positive(raw.context_length) ?? positive(raw.context_window),
    maxTokens: positive(raw.max_output_tokens) ?? positive(raw.max_tokens),
    vision: boolOf(raw.supports_images),
    reasoning,
    onlyReasoning: raw.only_reasoning === true,
    efforts,
  };
}

export function parseUpstreamCatalog(body: unknown): UpstreamModelRow[] {
  const rawList = isRecord(body) && Array.isArray(body.data) ? body.data : null;
  if (!rawList) throw new Error("上游响应不是 OpenAI 兼容的 { data: [...] }");
  const seen = new Set<string>();
  const out: UpstreamModelRow[] = [];
  for (const raw of rawList) {
    if (!isRecord(raw)) continue;
    const id = strOf(raw.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(rowOf(id, raw));
  }
  if (!out.length) throw new Error("上游返回了空的模型列表");
  return out;
}

export async function fetchUpstreamModels(
  baseUrl: string,
  apiKey: string,
  fetchImpl: typeof fetch = globalThis.fetch,
  signal?: AbortSignal,
): Promise<UpstreamModelRow[]> {
  const clean = baseUrl.trim().replace(/\/+$/, "");
  if (!VALID_URL_RE.test(clean)) throw new Error(`baseUrl 不是合法的 http(s) 地址：${baseUrl}`);
  const url = `${clean}/models`;
  const headers: Record<string, string> = apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
  const sig = signal ? AbortSignal.any([signal, AbortSignal.timeout(8000)]) : AbortSignal.timeout(8000);
  const res = await fetchImpl(url, { headers, signal: sig }).catch((err: unknown) => {
    throw new Error(`连不上 ${url}（${err instanceof Error ? err.message : String(err)}）`);
  });
  if (!res.ok) throw new Error(`上游 ${url} 返回 HTTP ${res.status}`);
  const body: unknown = await res.json().catch(() => null);
  return parseUpstreamCatalog(body);
}

/** 与 `resolveApiKey` 同样的 `$ENV` / `${ENV}` 引用解析；`!command` 为安全起见不执行。 */
export function resolveUpstreamKey(rawKey: unknown, env: NodeJS.ProcessEnv): string {
  const trimmed = strOf(rawKey);
  if (!trimmed) return "";
  if (trimmed.startsWith("!")) {
    throw new Error("apiKey 是命令引用（!command），为安全起见不在服务端执行");
  }
  const m = ENV_REF_RE.exec(trimmed);
  if (!m) return trimmed;
  const val = env[m[1]];
  if (!val) throw new Error(`缺少环境变量 ${m[1]}，无法向上游鉴权`);
  return val;
}

function templateFor(id: string, existing: readonly CustomCatalogEntry[]): CustomCatalogEntry | undefined {
  const key = stripModelVersions(id);
  return existing.find((m) => m.id !== id && stripModelVersions(m.id) === key);
}

function thinkingLevelMapFor(
  row: UpstreamModelRow,
  tpl: CustomCatalogEntry | undefined,
): Record<string, unknown> | undefined {
  if (!row.efforts?.length) return tpl?.thinkingLevelMap ? clone(tpl.thinkingLevelMap) : undefined;
  const supported = new Set(row.efforts);
  const map: Record<string, unknown> = {};
  for (const lv of THINKING_LEVELS) {
    if (lv === "off") {
      if (row.onlyReasoning) map.off = null;
      continue;
    }
    map[lv] = supported.has(lv) ? lv : null;
  }
  return map;
}

function entryName(row: UpstreamModelRow): string {
  const base = row.name ?? row.id;
  return row.credits ? `${base}（${row.credits}）` : base;
}

function entryInput(row: UpstreamModelRow, tpl: CustomCatalogEntry | undefined): string[] {
  if (row.vision !== undefined) return row.vision ? ["text", "image"] : ["text"];
  return clone(tpl?.input ?? ["text"]);
}

function addLimits(entry: CustomCatalogEntry, row: UpstreamModelRow, tpl: CustomCatalogEntry | undefined): void {
  const contextWindow = row.contextWindow ?? tpl?.contextWindow;
  if (contextWindow) entry.contextWindow = contextWindow;
  const maxTokens = row.maxTokens ?? tpl?.maxTokens;
  if (maxTokens) entry.maxTokens = maxTokens;
}

function buildEntry(row: UpstreamModelRow, existing: readonly CustomCatalogEntry[]): CustomCatalogEntry {
  const tpl = templateFor(row.id, existing);
  const reasoning = row.reasoning ?? Boolean(tpl?.reasoning);
  const entry: CustomCatalogEntry = {
    id: row.id,
    name: entryName(row),
    input: entryInput(row, tpl),
    cost: clone(tpl?.cost ?? ZERO_COST),
  };
  if (reasoning) {
    entry.reasoning = true;
    const map = thinkingLevelMapFor(row, tpl);
    if (map) entry.thinkingLevelMap = map;
  }
  addLimits(entry, row, tpl);
  if (tpl?.compat) entry.compat = clone(tpl.compat);
  return entry;
}

export function mergeUpstreamCatalog(
  existing: readonly CustomCatalogEntry[],
  upstream: readonly UpstreamModelRow[],
): { models: CustomCatalogEntry[]; added: number; removed: number; changed: boolean } {
  const existingById = new Map(existing.map((m) => [m.id, m]));
  const next = upstream.map((row) => {
    const prev = existingById.get(row.id);
    return prev ? clone(prev) : buildEntry(row, existing);
  });
  const nextIds = new Set(next.map((m) => m.id));
  const added = next.filter((m) => !existingById.has(m.id)).length;
  const removed = existing.filter((m) => !nextIds.has(m.id)).length;
  const changed = JSON.stringify(existing) !== JSON.stringify(next);
  return { models: next, added, removed, changed };
}
