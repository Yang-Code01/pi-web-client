/**
 * 模型配置分享卡片的文字载荷（`providerShare`）。
 *
 * 卡片本身仍是一条 `kind:"text"` 的消息：旧 peer 不认识 `providerShare` 时只落普通文本 fallback。
 * 收发两侧各调一次校验，这里只负责「值不值得画成卡片」与形状安全，不参与送达判定。
 *
 * 安全边界：
 * - `provider` 只收 JSON 可表达的纯数据（剥掉 `__proto__` 等危险键），整包上限 64 KB；
 * - `key` 只收四种形状：附带明文值 / 仅环境变量或命令引用 / 未附带 / 未配置；
 * - 内置 provider（模型定义由 pi 自带）只允许附带明文 key 发送，否则收端无事可做。
 */
export type ProviderShareKey =
  | { included: true; value: string }
  | { included: false; mode: "literal" | "none" }
  | { included: false; mode: "env" | "command"; ref: string };

export type ProviderShareJson = string | number | boolean | null | ProviderShareJson[] | Record<string, unknown>;

export type ProviderShareModel = { id: string } & Record<string, ProviderShareJson>;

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

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function text(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t.length > 0 && t.length <= max ? t : null;
}

/** 只收 JSON 字面量；深度超限 / 函数 / undefined 都算坏值，危险键直接剥掉。 */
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
  return !ref.startsWith("!") && /^\$\{?[A-Za-z_][A-Za-z0-9_]*\}?$/.test(ref) ? { included: false, mode, ref } : null;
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
export function normalizeProviderShare(raw: unknown): ProviderSharePayload | null {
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
