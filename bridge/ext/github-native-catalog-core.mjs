import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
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

/** @param {string} id */
function parseVersionParts(id) {
  return [...id.matchAll(/\d+(?:\.\d+)*/g)].flatMap((m) => m[0].split(".").map(Number));
}

/**
 * @param {readonly number[]} a
 * @param {readonly number[]} b
 */
function compareVersions(a, b) {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/**
 * @param {{ id: string }} row
 * @param {readonly { id: string; api?: string; compat?: Record<string, unknown>; thinkingLevelMap?: Record<string, unknown> }[]} models
 * @param {string} api
 */
function familyPredecessor(row, models, api) {
  const targetVersion = parseVersionParts(row.id);
  if (targetVersion.length === 0) return undefined;
  const key = stripModelVersions(row.id);
  let best;
  let bestVersion;
  for (const m of models) {
    if (m.id === row.id || m.api !== api || stripModelVersions(m.id) !== key) continue;
    const version = parseVersionParts(m.id);
    if (version.length === 0 || compareVersions(version, targetVersion) > 0) continue;
    if (!bestVersion || compareVersions(version, bestVersion) > 0) {
      best = m;
      bestVersion = version;
    }
  }
  return best;
}

/** @param {Record<string, unknown> | undefined} compat */
function inheritCompat(compat) {
  if (!compat || typeof compat !== "object") return undefined;
  const copy = structuredClone(compat);
  delete copy.allowedFallbackModels;
  return Object.keys(copy).length > 0 ? copy : undefined;
}

/**
 * @param {{ id: string; api: string; provider?: string; baseUrl?: string; type?: string; headers?: Record<string, string>; cost?: unknown; reasoning?: boolean; input?: string[]; contextWindow?: number; maxTokens?: number; name?: string; compat?: Record<string, unknown>; thinkingLevelMap?: Record<string, unknown> }} base
 * @param {{ id: string; api: string; provider?: string; baseUrl?: string; type?: string; headers?: Record<string, string>; cost?: unknown; reasoning?: boolean; input?: string[]; contextWindow?: number; maxTokens?: number; name?: string; compat?: Record<string, unknown>; thinkingLevelMap?: Record<string, unknown> } | undefined} existing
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
 * @param {readonly { id: string; api: string; provider?: string; baseUrl?: string; type?: string; headers?: Record<string, string>; cost?: unknown; reasoning?: boolean; input?: string[]; contextWindow?: number; maxTokens?: number; name?: string; compat?: Record<string, unknown>; thinkingLevelMap?: Record<string, unknown> }[]} chat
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
  const reasoning = row.reasoning ?? existing?.reasoning ?? false;
  /** @type {Record<string, unknown>} */
  const model = {
    ...protocolDefaults(base, existing),
    id: row.id,
    name: existing?.name ?? `${row.id} (estimated cost)`,
    contextWindow: largest(existing?.contextWindow, row.context, family),
    maxTokens: largest(existing?.maxTokens, row.output),
    reasoning,
  };
  if (existing?.api !== api && reasoning) {
    const predecessor = familyPredecessor(row, chat, api);
    const compat = inheritCompat(predecessor?.compat);
    if (compat) model.compat = compat;
    if (predecessor?.thinkingLevelMap) model.thinkingLevelMap = structuredClone(predecessor.thinkingLevelMap);
  }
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

/**
 * 扩展装载时同步读回上次的目录。pi 启动时的离线刷新会并发两次、后起的取消先起的，
 * `--model` 可能在 `refreshModels` 落地前就解析 (D648)。读不到就返回 undefined。
 * @param {string} agentDir
 * @param {Parameters<typeof resolveModel>[1]} chat
 */
export function restoreCachedCatalog(agentDir, chat) {
  try {
    const auth = JSON.parse(readFileSync(join(agentDir, "auth.json"), "utf8"));
    const key = credentialCacheKey(auth["github-copilot"]);
    if (!key) return undefined;
    const snapshot = JSON.parse(readFileSync(catalogCachePath(agentDir, key), "utf8"));
    const models = snapshot.entries.flatMap((r) => resolveModel(r, chat));
    return models.length ? { key, models } : undefined;
  } catch {
    return undefined;
  }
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

export const COPILOT_DIRECT_REFRESH_MS = 30 * 60_000;
export const COPILOT_BASE_HEADERS = {
  accept: "application/json",
  "user-agent": "GitHubCopilotChat/0.35.0",
  "editor-version": "vscode/1.107.0",
  "editor-plugin-version": "copilot-chat/0.35.0",
  "copilot-integration-id": "vscode-chat",
};
const COPILOT_DIRECT_HEADERS = {
  ...COPILOT_BASE_HEADERS,
  "x-github-api-version": "2026-06-01",
};

/** @param {string | undefined} raw */
export function normalizeCopilotDomain(raw) {
  const s = typeof raw === "string" ? raw.trim() : "";
  if (!s) return "";
  try {
    const u = new URL(s.includes("://") ? s : `https://${s}`);
    return u.hostname === "github.com" ? "" : u.hostname;
  } catch {
    return "";
  }
}

/** @param {string | undefined} enterpriseUrl */
export function copilotUserApiBase(enterpriseUrl) {
  const override = process.env.PI_COPILOT_GITHUB_API_BASE?.trim().replace(/\/+$/, "");
  if (override) return override;
  const domain = normalizeCopilotDomain(enterpriseUrl);
  if (!domain) return "https://api.github.com";
  if (domain.endsWith(".ghe.com") || domain.endsWith(".github.com")) return `https://api.${domain}`;
  return `https://${domain}/api/v3`;
}

/**
 * 校验 Copilot API 基地址：仅允许官方 individual/business/enterprise 端点、匹配的 enterpriseUrl 端点，
 * 以及测试桩 `PI_COPILOT_GITHUB_API_BASE` 指定的源。
 * @param {unknown} rawUrl
 * @param {string | undefined} [enterpriseUrl]
 */
export function safeCopilotApiBase(rawUrl, enterpriseUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return undefined;
  const clean = rawUrl.trim().replace(/\/+$/, "");
  const override = process.env.PI_COPILOT_GITHUB_API_BASE?.trim().replace(/\/+$/, "");
  if (override) {
    try {
      if (new URL(clean).origin === new URL(override).origin) return clean;
    } catch {
      /* fall through to standard allowlist */
    }
  }
  if (/^https:\/\/api\.(individual|business|enterprise)\.githubcopilot\.com$/i.test(clean)) return clean;
  const domain = normalizeCopilotDomain(enterpriseUrl);
  if (domain && clean.toLowerCase() === `https://copilot-api.${domain.toLowerCase()}`) return clean;
  return undefined;
}

/**
 * @param {unknown} plan
 * @param {string | undefined} enterpriseUrl
 */
function defaultCopilotApiBase(plan, enterpriseUrl) {
  const domain = normalizeCopilotDomain(enterpriseUrl);
  if (domain) return `https://copilot-api.${domain}`;
  if (plan === "business") return "https://api.business.githubcopilot.com";
  if (plan === "enterprise") return "https://api.enterprise.githubcopilot.com";
  return "https://api.individual.githubcopilot.com";
}

/** @param {unknown} err */
export function isDirectExchangeRejection(err) {
  const status = /** @type {{ status?: unknown } | null} */ (err && typeof err === "object" ? err : null)?.status;
  if (typeof status === "number") return status === 403 || status === 404;
  const msg = String(/** @type {{ message?: unknown } | null} */ (err)?.message ?? err ?? "");
  return /^(?:403|404)(?:\b|\s|:)|\b(?:HTTP|status)\s*:?\s*(?:403|404)\b/i.test(msg);
}

/**
 * 解析官方 `/models` 列表并判断是否需要走 individual 兜底过滤（`picker` 全关时改看 `policy=enabled`）。
 * @param {readonly unknown[]} data
 * @param {string} apiBase
 */
function parseAndSelectCatalog(data, apiBase) {
  const rows = data.flatMap(parseCatalogEntry);
  const fallback = apiBase.includes(".individual.") && !rows.some((r) => r.picker);
  return { rows, fallback };
}

/**
 * @param {string} apiBase
 * @param {string} token
 * @param {typeof fetch} fetcher
 * @param {AbortSignal} signal
 */
async function fetchDirectModelIds(apiBase, token, fetcher, signal) {
  try {
    const res = await fetcher(new URL("/models", apiBase), {
      headers: { ...COPILOT_DIRECT_HEADERS, authorization: `Bearer ${token}` },
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
      redirect: "error",
    });
    if (!res.ok) return {};
    const data = record(await res.json()).data;
    if (!Array.isArray(data)) return {};
    const { rows, fallback } = parseAndSelectCatalog(data, apiBase);
    const availableModelIds = fallback
      ? rows.filter((r) => r.enabled).map((r) => r.id)
      : rows.filter((r) => r.picker).map((r) => r.id);
    const availableClassifierModelIds = data
      .filter((v) => {
        const item = record(v);
        return (
          typeof item.id === "string" &&
          record(item.capabilities).type === "decisions" &&
          record(item.policy).state !== "disabled"
        );
      })
      .map((v) => String(record(v).id));
    return { availableModelIds, availableClassifierModelIds };
  } catch {
    return {};
  }
}

/**
 * direct 模式校验与续期：调 `/copilot_internal/user` 确认 Copilot 权限并取得 `endpoints.api`，
 * 直接把原始 GitHub OAuth token 作为 `access`（每 30 分钟复检）。
 * @param {{ type: string; refresh: string; access?: string; expires?: number; enterpriseUrl?: string; availableModelIds?: string[]; availableClassifierModelIds?: string[] }} credential
 * @param {{ signal?: AbortSignal; fetchImpl?: typeof fetch; now?: number }} [opts]
 */
export async function resolveCopilotDirectAuth(credential, opts = {}) {
  const fetcher = opts.fetchImpl ?? globalThis.fetch;
  const signal = opts.signal ?? new AbortController().signal;
  const now = opts.now ?? Date.now();
  const domain = normalizeCopilotDomain(credential.enterpriseUrl);
  const api = copilotUserApiBase(domain || undefined);
  const res = await fetcher(`${api}/copilot_internal/user`, {
    headers: { ...COPILOT_DIRECT_HEADERS, authorization: `Bearer ${credential.refresh}` },
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  });
  if (res.status === 401 || res.status === 403) {
    throw new Error("该账号凭据已失效或没有 Copilot 权限，请重新 OAuth 授权或粘贴新 token");
  }
  if (!res.ok) throw new Error(`验证 Copilot 直连凭据失败（HTTP ${res.status}）`);
  const body = record(await res.json().catch(() => null));
  const endpoints = record(body.endpoints);
  if (!body.copilot_plan && !endpoints.api) {
    throw new Error("该 GitHub 账号没有可用的 Copilot 权限");
  }
  const apiBase =
    safeCopilotApiBase(endpoints.api, domain || undefined) ??
    defaultCopilotApiBase(body.copilot_plan, domain || undefined);
  const models = await fetchDirectModelIds(apiBase, credential.refresh, fetcher, signal);
  const login = typeof body.login === "string" && body.login ? body.login : undefined;
  /** @type {Record<string, unknown>} */
  const next = {
    type: "oauth",
    refresh: credential.refresh,
    access: credential.refresh,
    expires: now + COPILOT_DIRECT_REFRESH_MS,
    authMode: "direct",
    apiBase,
  };
  if (domain) next.enterpriseUrl = domain;
  const availableModelIds = models.availableModelIds ?? credential.availableModelIds;
  const availableClassifierModelIds = models.availableClassifierModelIds ?? credential.availableClassifierModelIds;
  if (availableModelIds) next.availableModelIds = availableModelIds;
  if (availableClassifierModelIds) next.availableClassifierModelIds = availableClassifierModelIds;
  return { credential: next, apiBase, login, body };
}

/**
 * 包装 pi 内置 `github-copilot` OAuth：
 * - `refresh`：对 `direct` 凭据走 `/copilot_internal/user` 复检；对普通凭据遇到 403/404 自动回落到 `direct`（401 仍报错）。
 * - `toAuth`：对 `direct` 凭据直接返回 `apiBase` 与原始 token，不依赖短期 token 的 `proxy-ep`。
 * @param {{ name?: string; isSubscription?: boolean; login?: Function; refresh?: Function; toAuth: Function }} nativeOAuth
 * @param {{ fetchImpl?: typeof fetch }} [opts]
 */
export function wrapCopilotOAuth(nativeOAuth, opts = {}) {
  return {
    ...nativeOAuth,
    async refresh(credential, signal) {
      if (credential?.authMode === "direct") {
        const res = await resolveCopilotDirectAuth(credential, { signal, fetchImpl: opts.fetchImpl });
        return res.credential;
      }
      if (typeof nativeOAuth.refresh !== "function") {
        const res = await resolveCopilotDirectAuth(credential, { signal, fetchImpl: opts.fetchImpl });
        return res.credential;
      }
      try {
        return await nativeOAuth.refresh(credential, signal);
      } catch (err) {
        if (!isDirectExchangeRejection(err)) throw err;
        const res = await resolveCopilotDirectAuth(credential, { signal, fetchImpl: opts.fetchImpl });
        return res.credential;
      }
    },
    async toAuth(credential) {
      const apiBase = safeCopilotApiBase(credential?.apiBase, credential?.enterpriseUrl);
      const token = credential?.access || credential?.refresh;
      if (credential?.authMode === "direct" && apiBase && typeof token === "string" && token) {
        return { apiKey: token, baseUrl: apiBase };
      }
      return nativeOAuth.toAuth(credential);
    },
  };
}

/**
 * @param {{ auth?: { oauth?: { toAuth(c: Record<string, unknown>): Promise<{ apiKey: string; baseUrl: string }> } }; getModels(): readonly any[] }} native
 * @param {Record<string, unknown>} credential
 * @param {AbortSignal} signal
 */
export async function fetchOfficialCatalog(native, credential, signal) {
  const oauth = native.auth?.oauth ? wrapCopilotOAuth(native.auth.oauth) : undefined;
  const auth = await oauth?.toAuth(credential);
  const safeBase = safeCopilotApiBase(
    auth?.baseUrl,
    typeof credential.enterpriseUrl === "string" ? credential.enterpriseUrl : undefined,
  );
  if (!auth?.apiKey || !safeBase) throw Error("Unsupported Copilot endpoint");
  const response = await fetch(new URL("/models", safeBase), {
    headers: { ...native.getModels()[0]?.headers, Authorization: `Bearer ${auth.apiKey}` },
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
    redirect: "error",
  });
  if (!response.ok) throw Error(`Catalog unavailable (${response.status})`);
  const data = record(await response.json()).data;
  if (!hasValidCatalogShape(data)) throw Error("Invalid catalog");
  const chat = native.getModels();
  const { rows, fallback } = parseAndSelectCatalog(/** @type {unknown[]} */ (data), safeBase);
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
