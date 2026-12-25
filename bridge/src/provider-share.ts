/**
 * 模型配置分享卡片的载荷（`providerShare`）—— bridge 端协议与纯逻辑。
 *
 * 与 `peer/src/provider-share.ts` 是同一份形状：两包互不 import，各自校验一次。
 * 这里额外负责：从本机 models.json / auth.json 组装载荷、把收到的卡片合并进 models.json。
 */
import { classifyApiKey, ENV_REF_RE } from "./api-key-meta.ts";

export type ProviderShareJson = string | number | boolean | null | ProviderShareJson[] | Record<string, unknown>;

export type ProviderShareModel = { id: string } & Record<string, ProviderShareJson>;

export type ProviderShareKey =
  | { included: true; value: string }
  | { included: false; mode: "literal" | "none" }
  | { included: false; mode: "env" | "command"; ref: string };

export type ProviderShareProvider = {
  id: string;
  name?: string;
  baseUrl: string;
  api?: string;
  models: ProviderShareModel[];
} & Record<string, ProviderShareJson | undefined>;

export interface ProviderSharePayload {
  v: 1;
  builtin: boolean;
  provider: ProviderShareProvider;
  key: ProviderShareKey;
  createdAt: number;
}

export const PROVIDER_SHARE_LIMITS = {
  bytes: 64 * 1024,
  id: 100,
  name: 200,
  url: 1024,
  api: 64,
  ref: 1000,
  keyValue: 8192,
  models: 300,
  depth: 8,
} as const;

const BAD_KEYS = new Set(["__proto__", "prototype", "constructor"]);
const CORE_FIELDS = new Set(["id", "name", "baseUrl", "api", "models", "apiKey"]);
export const PROVIDER_ID_RE = /^[a-zA-Z0-9._-]+$/;

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function text(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t.length > 0 && t.length <= max ? t : null;
}

/** 只收 JSON 字面量；危险键直接剥掉，深度超限 / 非有限数 / 非 JSON 值算坏值。 */
function plainJson(v: unknown, depth = 0): ProviderShareJson | undefined {
  if (v === null || typeof v === "string" || typeof v === "boolean") return v;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (depth >= PROVIDER_SHARE_LIMITS.depth) return undefined;
  if (Array.isArray(v)) {
    const out: ProviderShareJson[] = [];
    for (const item of v) {
      const val = plainJson(item, depth + 1);
      if (val === undefined) return undefined;
      out.push(val);
    }
    return out;
  }
  if (!isRecord(v)) return undefined;
  const out: Record<string, ProviderShareJson> = {};
  for (const [k, val] of Object.entries(v)) {
    if (BAD_KEYS.has(k)) continue;
    const cloned = plainJson(val, depth + 1);
    if (cloned === undefined) return undefined;
    out[k] = cloned;
  }
  return out;
}

function readModels(raw: unknown): ProviderShareModel[] | null {
  if (!Array.isArray(raw) || raw.length > PROVIDER_SHARE_LIMITS.models) return null;
  const out: ProviderShareModel[] = [];
  for (const row of raw) {
    if (!isRecord(row)) return null;
    const cloned = plainJson(row);
    if (!isRecord(cloned) || !text(cloned.id, 200)) return null;
    // SAFETY: plainJson 只产出 ProviderShareJson 值，cloned 是它的对象且 id 已校验为非空字符串。
    out.push(cloned as unknown as ProviderShareModel);
  }
  return out;
}

function copyProviderExtras(it: Record<string, unknown>, out: ProviderShareProvider): boolean {
  for (const [k, val] of Object.entries(it)) {
    if (CORE_FIELDS.has(k) || BAD_KEYS.has(k)) continue;
    const cloned = plainJson(val);
    if (cloned === undefined) return false;
    out[k] = cloned;
  }
  return true;
}

function readProvider(raw: unknown, builtin: boolean): ProviderShareProvider | null {
  const it = isRecord(raw) ? raw : null;
  if (!it) return null;
  const id = text(it.id, PROVIDER_SHARE_LIMITS.id);
  const baseUrl = typeof it.baseUrl === "string" ? it.baseUrl.trim() : null;
  if (!id || baseUrl === null || baseUrl.length > PROVIDER_SHARE_LIMITS.url) return null;
  if (!builtin && !/^https?:\/\/.+/i.test(baseUrl)) return null;
  const models = readModels(it.models);
  if (!models) return null;
  const out: ProviderShareProvider = { id, baseUrl, models };
  const name = text(it.name, PROVIDER_SHARE_LIMITS.name);
  if (name) out.name = name;
  const api = text(it.api, PROVIDER_SHARE_LIMITS.api);
  if (api) out.api = api;
  return copyProviderExtras(it, out) ? out : null;
}

function readRefKey(mode: "env" | "command", raw: unknown): ProviderShareKey | null {
  const ref = text(raw, PROVIDER_SHARE_LIMITS.ref);
  if (!ref) return null;
  if (mode === "command") return ref.startsWith("!") ? { included: false, mode, ref } : null;
  return !ref.startsWith("!") && ENV_REF_RE.test(ref) ? { included: false, mode, ref } : null;
}

function readKey(raw: unknown, builtin: boolean): ProviderShareKey | null {
  if (!isRecord(raw)) return null;
  if (raw.included === true) {
    const value = typeof raw.value === "string" ? raw.value : "";
    return value && value.length <= PROVIDER_SHARE_LIMITS.keyValue ? { included: true, value } : null;
  }
  if (builtin) return null;
  if (raw.mode === "literal" || raw.mode === "none") return { included: false, mode: raw.mode };
  return raw.mode === "env" || raw.mode === "command" ? readRefKey(raw.mode, raw.ref) : null;
}

/** 只认协议认识的字段与形状；多出来的字段丢掉，整包超过 64 KB 也拒绝。 */
export function readProviderShare(raw: unknown): ProviderSharePayload | null {
  if (!isRecord(raw)) return null;
  const builtin = raw.builtin;
  if (raw.v !== 1 || typeof builtin !== "boolean") return null;
  const provider = readProvider(raw.provider, builtin);
  const key = readKey(raw.key, builtin);
  const createdAt = typeof raw.createdAt === "number" && Number.isSafeInteger(raw.createdAt) ? raw.createdAt : 0;
  if (!provider || !key || createdAt <= 0) return null;
  const out: ProviderSharePayload = { v: 1, builtin, provider, key, createdAt };
  return Buffer.byteLength(JSON.stringify(out), "utf8") > PROVIDER_SHARE_LIMITS.bytes ? null : out;
}

/** 按本机配置里的 apiKey 文本决定卡片上的 key 字段（明文只在 includeKey 时才带值）。 */
export function shareKeyOf(rawKey: unknown, includeKey: boolean): ProviderShareKey {
  const meta = classifyApiKey(rawKey);
  if (meta.mode === "none") return { included: false, mode: "none" };
  if (meta.mode === "env") return { included: false, mode: "env", ref: meta.display };
  if (meta.mode === "command") return { included: false, mode: "command", ref: meta.display };
  const value = typeof rawKey === "string" ? rawKey.trim() : "";
  if (includeKey && value) return { included: true, value };
  return { included: false, mode: "literal" };
}

export interface BuildProviderShareOpts {
  providerId: string;
  includeKey: boolean;
  modelsDoc: Record<string, unknown>;
  authDoc: Record<string, unknown>;
  /** 内置 provider 的名称 / baseUrl（来自 listProviders）；自定义 provider 用 models.json 里的定义。 */
  builtinInfo?: { name?: string; baseUrl?: string };
  now?: number;
}

/**
 * 从本机 models.json / auth.json 组装卡片载荷。
 * - models.json 里有定义 → 自定义 provider（完整定义，去掉 apiKey；额外字段原样带）；
 * - 只有 auth.json 的 api_key 凭据 → 内置 provider（只传 key，模型定义由 pi 自带，必须带 key）。
 */
function customRawPayload(
  cfg: Record<string, unknown>,
  authCred: Record<string, unknown> | null,
  providerId: string,
  includeKey: boolean,
  createdAt: number,
): Record<string, unknown> {
  const def: Record<string, unknown> = { ...cfg, id: providerId };
  delete def.apiKey;
  let rawKey: unknown = cfg.apiKey;
  if (classifyApiKey(rawKey).mode === "none" && authCred?.type === "api_key") rawKey = authCred.key;
  return { v: 1, builtin: false, provider: def, key: shareKeyOf(rawKey, includeKey), createdAt };
}

function builtinRawPayload(opts: BuildProviderShareOpts, authCred: Record<string, unknown>): Record<string, unknown> {
  if (!opts.includeKey) throw new Error("内置 provider 只能附带 API key 发送");
  const rawKey = authCred.key;
  if (classifyApiKey(rawKey).mode !== "literal")
    throw new Error("这个内置 provider 的 API key 是环境变量 / 命令引用，不能附带发送");
  const name = opts.builtinInfo?.name;
  return {
    v: 1,
    builtin: true,
    provider: { id: opts.providerId, ...(name ? { name } : {}), baseUrl: opts.builtinInfo?.baseUrl ?? "", models: [] },
    key: shareKeyOf(rawKey, true),
    createdAt: opts.now ?? Date.now(),
  };
}

export function buildProviderSharePayload(opts: BuildProviderShareOpts): ProviderSharePayload {
  const providers = isRecord(opts.modelsDoc.providers) ? opts.modelsDoc.providers : {};
  const cfgRaw = providers[opts.providerId];
  const cfg = isRecord(cfgRaw) ? cfgRaw : null;
  const authRaw = opts.authDoc[opts.providerId];
  const authCred = isRecord(authRaw) ? authRaw : null;
  const createdAt = opts.now ?? Date.now();
  let raw: Record<string, unknown>;
  if (cfg) raw = customRawPayload(cfg, authCred, opts.providerId, opts.includeKey, createdAt);
  else if (authCred?.type === "api_key") raw = builtinRawPayload(opts, authCred);
  else if (authCred?.type === "oauth") throw new Error("OAuth 登录凭据不能分享，请让对方自行登录");
  else throw new Error("这个 provider 没有可分享的配置");
  const payload = readProviderShare(raw);
  if (!payload)
    throw new Error("provider 配置不符合分享要求（需要 http(s) baseUrl、JSON 可表达的 models、整包不超过 64 KB）");
  return payload;
}

/** 旧版客户端看到的退化正文（认识 providerShare 的客户端画卡片，不显示它）。 */
export function providerShareFallback(payload: ProviderSharePayload): string {
  const name = payload.provider.name ?? payload.provider.id;
  const models = payload.provider.models.length;
  const keyText = payload.key.included ? " · 含 API key" : payload.key.mode === "env" ? " · 仅含环境变量名" : "";
  const modelText = payload.builtin ? "内置 provider" : `${models} 个模型`;
  return `我分享了一个模型配置：「${name}」 · ${modelText}${keyText}。用新版 pi-web-client 可预览并导入。`;
}

export interface MergedProviderResult {
  nextDoc: Record<string, unknown>;
  cfg: Record<string, unknown>;
}

/**
 * 把卡片里的自定义 provider 合并进 models.json 文档（不落盘）。
 * - `finalId` 是接收方确认后的写入 id；同名冲突不在 this 层判，由调用方按 overwrite 传。
 * - key：附带明文 → 写明文；env 引用 → 写引用原文；命令引用 / 未附带 key → 新 provider 不写 apiKey，
 *   覆盖旧配置时保留本机原有的非空 apiKey（命令引用不会被写进接收方配置）。
 */
export function mergeProviderShareIntoModelsDoc(
  doc: Record<string, unknown>,
  payload: ProviderSharePayload,
  finalId: string,
  overwrite: boolean,
): MergedProviderResult {
  const id = finalId.trim();
  if (!id || id.length > PROVIDER_SHARE_LIMITS.id || !PROVIDER_ID_RE.test(id))
    throw new Error("provider id 只能包含字母、数字、点、下划线和连字符");
  const providers = isRecord(doc.providers) ? doc.providers : {};
  const existing = isRecord(providers[id]) ? providers[id] : null;
  if (existing && !overwrite) throw new Error(`本机已有同名 provider：${id}`);
  const cfg: Record<string, unknown> = { ...payload.provider };
  delete cfg.id;
  delete cfg.apiKey;
  let apiKey: string | undefined;
  if (payload.key.included) apiKey = payload.key.value;
  else if (payload.key.mode === "env") apiKey = payload.key.ref;
  else if (existing && typeof existing.apiKey === "string" && existing.apiKey.trim()) apiKey = existing.apiKey;
  if (apiKey !== undefined) cfg.apiKey = apiKey;
  const nextDoc: Record<string, unknown> = { ...doc, providers: { ...providers, [id]: cfg } };
  return { nextDoc, cfg };
}
