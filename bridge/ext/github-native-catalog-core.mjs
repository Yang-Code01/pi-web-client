import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

/** @type {Map<string, string>} */
export const PROTOCOL_BY_ENDPOINT = new Map([
  ["/responses", "openai-responses"],
  ["/v1/responses", "openai-responses"],
  ["/chat/completions", "openai-completions"],
  ["/v1/chat/completions", "openai-completions"],
  ["/v1/messages", "anthropic-messages"],
  ["/messages", "anthropic-messages"],
]);

/** @param {unknown} value */
function record(value) {
  return value && typeof value === "object" ? /** @type {Record<string, unknown>} */ (value) : {};
}

/** @param {unknown} n */
export function positive(n) {
  return typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

/** @param {unknown} v */
function flag(v) {
  return typeof v === "boolean" ? v : undefined;
}

/** @param {unknown} value */
export function parseCatalogEntry(value) {
  const item = record(value);
  const cap = record(item.capabilities);
  const limits = record(cap.limits);
  const supports = record(cap.supports);
  const policy = record(item.policy).state;
  if (typeof item.id !== "string" || !/^[\w.-]{1,128}$/.test(item.id) || cap.type !== "chat") return [];
  if (policy === "disabled" || supports.tool_calls === false) return [];
  return [
    {
      id: item.id,
      endpoints: Array.isArray(item.supported_endpoints)
        ? item.supported_endpoints.filter((v) => typeof v === "string")
        : [],
      context: positive(limits.max_context_window_tokens),
      output: positive(limits.max_output_tokens),
      vision: flag(supports.vision),
      reasoning:
        flag(supports.reasoning) ??
        (Array.isArray(supports.reasoning_effort) ? supports.reasoning_effort.length > 0 : undefined),
      picker: item.model_picker_enabled === true,
      enabled: policy === "enabled",
    },
  ];
}

/** @param {...(number | undefined)} values */
export function largest(...values) {
  const best = Math.max(...values.map((v) => v ?? 0));
  return best > 0 ? best : undefined;
}

/** @param {string} id */
export function stripModelVersions(id) {
  return id.replace(/\d+(?:\.\d+)*/g, "#");
}

/**
 * @param {{ id: string }} row
 * @param {readonly { id: string; api?: string; contextWindow?: number }[]} models
 * @param {string} api
 */
export function familyContext(row, models, api) {
  const key = stripModelVersions(row.id);
  return largest(
    ...models
      .filter((m) => m.id !== row.id && m.api === api && stripModelVersions(m.id) === key)
      .map((m) => m.contextWindow),
  );
}

/**
 * @param {{ id: string; api: string; provider?: string; baseUrl?: string; type?: string; headers?: Record<string, string>; cost?: unknown; reasoning?: boolean; input?: string[]; contextWindow?: number; maxTokens?: number; name?: string }} base
 * @param {{ id: string; api: string; provider?: string; baseUrl?: string; type?: string; headers?: Record<string, string>; cost?: unknown; reasoning?: boolean; input?: string[]; contextWindow?: number; maxTokens?: number; name?: string } | undefined} existing
 */
function protocolDefaults(base, existing) {
  return existing?.api === base.api
    ? existing
    : {
        api: base.api,
        provider: base.provider,
        baseUrl: base.baseUrl,
        type: "chat",
        headers: base.headers,
        cost: existing?.cost ?? base.cost,
      };
}

/**
 * @param {{ id: string; endpoints: string[]; context?: number; output?: number; vision?: boolean; reasoning?: boolean; picker: boolean; enabled: boolean }} row
 * @param {readonly { id: string; api: string; provider?: string; baseUrl?: string; type?: string; headers?: Record<string, string>; cost?: unknown; reasoning?: boolean; input?: string[]; contextWindow?: number; maxTokens?: number; name?: string }[]} chat
 */
export function resolveModel(row, chat) {
  const existing = chat.find((m) => m.id === row.id);
  const supported = row.endpoints.map((e) => PROTOCOL_BY_ENDPOINT.get(e)).filter(Boolean);
  const api = existing && (!row.endpoints.length || supported.includes(existing.api)) ? existing.api : supported[0];
  if (!api) return [];
  const base = existing?.api === api ? existing : chat.find((m) => m.api === api);
  if (!base) return [];
  if (!existing && (!row.context || !row.output)) return [];
  const family = existing ? undefined : familyContext(row, chat, api);
  const model = {
    ...protocolDefaults(base, existing),
    id: row.id,
    name: existing?.name ?? `${row.id} (estimated cost)`,
    contextWindow: largest(existing?.contextWindow, row.context, family),
    maxTokens: largest(existing?.maxTokens, row.output),
    reasoning: row.reasoning ?? existing?.reasoning ?? false,
  };
  if (row.vision !== undefined || !existing) model.input = row.vision ? ["text", "image"] : ["text"];
  return [model];
}

/** @param {{ type: string; refresh?: string } | undefined} c */
export function credentialCacheKey(c) {
  return c?.type === "oauth" && c.refresh ? createHash("sha256").update(c.refresh).digest("hex") : undefined;
}

/**
 * @param {string} agentDir
 * @param {string} key
 */
export function catalogCachePath(agentDir, key) {
  return join(agentDir, "cache", "web-copilot-v2", `${key}.json`);
}

/** @param {unknown} data */
function hasValidCatalogShape(data) {
  return (
    Array.isArray(data) &&
    data.length > 0 &&
    data.some(
      (v) => record(record(v).capabilities).type === "chat" && typeof record(v).model_picker_enabled === "boolean",
    )
  );
}

/**
 * @param {{ auth?: { oauth?: { toAuth(c: { type: string; refresh?: string }): Promise<{ apiKey: string; baseUrl: string }> } }; getModels(): readonly any[] }} native
 * @param {{ type: string; refresh?: string }} credential
 * @param {AbortSignal} signal
 */
export async function fetchOfficialCatalog(native, credential, signal) {
  const auth = await native.auth?.oauth?.toAuth(credential);
  if (!auth?.apiKey || !/^https:\/\/api\.(individual|business|enterprise)\.githubcopilot\.com\/?$/.test(auth.baseUrl))
    throw Error("Unsupported Copilot endpoint");
  const response = await fetch(new URL("/models", auth.baseUrl), {
    headers: { ...native.getModels()[0]?.headers, Authorization: `Bearer ${auth.apiKey}` },
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
    redirect: "error",
  });
  if (!response.ok) throw Error(`Catalog unavailable (${response.status})`);
  const data = record(await response.json()).data;
  if (!hasValidCatalogShape(data)) throw Error("Invalid catalog");
  const chat = native.getModels();
  const rows = /** @type {unknown[]} */ (data).flatMap(parseCatalogEntry);
  const fallback = auth.baseUrl.includes(".individual.") && !rows.some((r) => r.picker);
  const nativeIds = new Set(chat.map((m) => m.id));
  // picker 是官方可选清单；picker=false 但 policy=enabled、或 pi 内置已有的模型仍可用，一并保留；
  // 服务端不认识、只在内置表里的模型（未开通/已废弃）不出现。
  const entries = rows.filter((r) => (fallback ? r.enabled : r.picker || nativeIds.has(r.id) || r.enabled));
  const usable = entries.filter((r) => resolveModel(r, chat).length > 0);
  const allDisabled = /** @type {unknown[]} */ (data)
    .filter((v) => record(record(v).capabilities).type === "chat")
    .every((v) => record(v).policy && record(record(v).policy).state === "disabled");
  if (!usable.length && !allDisabled) throw Error("Unusable catalog");
  const snapshot = { at: Date.now(), entries: [...new Map(usable.map((r) => [r.id, r])).values()] };
  const rawRows = [...new Map(rows.map((r) => [r.id, r])).values()];
  return { rawRows, snapshot, nativeIds, allDisabled };
}

/** @param {string} path */
export async function readCachedCatalog(path) {
  try {
    const s = JSON.parse(await readFile(path, "utf8"));
    if (
      positive(s.at) &&
      Array.isArray(s.entries) &&
      s.entries.every((r) => typeof r.id === "string" && Array.isArray(r.endpoints))
    )
      return s;
  } catch {
    /* cold or damaged cache */
  }
  return undefined;
}

/** @param {string} lock */
async function tryAcquireCatalogLock(lock) {
  try {
    await mkdir(lock);
    return true;
  } catch {
    const info = await stat(lock).catch(() => undefined);
    if (info && Date.now() - info.mtimeMs > 30000) await rm(lock, { recursive: true, force: true });
    return false;
  }
}

/**
 * 写盘缓存（与扩展进程共用锁与原子替换）。
 * @param {string} path
 * @param {{ at: number; entries: unknown[] }} snapshot
 * @param {AbortSignal} [signal]
 */
export async function writeCatalogCache(path, snapshot, signal) {
  const start = Date.now();
  const lock = `${path}.lock`;
  const tmp = `${path}.${randomUUID()}`;
  while (!(await tryAcquireCatalogLock(lock))) {
    if (Date.now() - start > 5000) break;
    await delay(100, undefined, signal ? { signal } : undefined);
  }
  try {
    await writeFile(tmp, JSON.stringify(snapshot), { mode: 0o600 });
    await rename(tmp, path);
  } finally {
    await rm(tmp, { force: true });
    await rm(lock, { recursive: true, force: true });
  }
}

/**
 * @param {string} path
 * @param {{ allowNetwork: boolean; force?: boolean; signal: AbortSignal }} ctx
 * @param {() => Promise<{ at: number; entries: any[] }>} fetchRows
 */
export async function loadOrRefreshCatalog(path, ctx, fetchRows) {
  const start = Date.now();
  const previous = await readCachedCatalog(path);
  if (!ctx.allowNetwork || (!ctx.force && previous && start - previous.at < 300000)) return previous;
  const lock = `${path}.lock`;
  const tmp = `${path}.${randomUUID()}`;
  try {
    while (!(await tryAcquireCatalogLock(lock))) {
      if (Date.now() - start > 5000) return (await readCachedCatalog(path)) ?? previous;
      await delay(100, undefined, { signal: ctx.signal });
      if (!(await stat(lock).catch(() => undefined))) {
        const latest = await readCachedCatalog(path);
        if (latest) return latest;
      }
    }
    try {
      const newer = await readCachedCatalog(path);
      if (newer && newer.at >= start && newer.at !== previous?.at) return newer;
      const fresh = await fetchRows();
      await writeFile(tmp, JSON.stringify(fresh), { mode: 0o600 });
      await rename(tmp, path);
      return fresh;
    } finally {
      await rm(tmp, { force: true });
      await rm(lock, { recursive: true, force: true });
    }
  } catch {
    return previous;
  }
}
