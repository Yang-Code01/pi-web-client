/**
 * `/login` and `/logout` for the web (#27), run by pi's own ModelRuntime in the bridge process.
 *
 * pi's login is UI-agnostic: `ModelRuntime.login(provider, "api_key" | "oauth", interaction)` asks
 * through `interaction.prompt()` (text / secret / select / manual_code) and reports through
 * `interaction.notify()` (auth_url, device_code, info, progress). The terminal draws those as a
 * dialog; here they travel over the WebSocket to the page and the answers come back the same way.
 * The credential is written by pi into `<agentDir>/auth.json` under pi's lock — the bridge never
 * sees a stored secret again, and never sends one to a page.
 *
 * OAuth callbacks land on a localhost server started by the provider's flow, i.e. on the bridge
 * machine. From another device, the flow's own `manual_code` prompt takes the pasted redirect URL
 * or code instead (pi docs/providers.md: "paste the final redirect URL").
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { classifyApiKey, type ApiKeyMeta } from "./api-key-meta.ts";
import { agentDir } from "./paths.ts";
import { piModule } from "./pimods.ts";

export interface ProviderAuthView {
  id: string;
  name: string;
  /** Login methods pi offers for it (an API-key auth without `login` is ambient-only: env vars etc.). */
  methods: { type: "api_key" | "oauth"; label: string }[];
  configured: boolean;
  /** Where the working credential comes from: stored (auth.json), environment, models.json … */
  source: string | null;
  label: string | null;
  /** What auth.json holds for it, if anything (type only — never the value). */
  stored: "api_key" | "oauth" | null;
  /** Whether `<agentDir>/models.json` defines this provider (enables Edit/Delete in web). */
  customDefined?: boolean;
  modelCount?: number;
  baseUrl?: string | null;
  isDefault?: boolean;
  extraKeys?: string[];
  isLlama?: boolean;
  /** 分享面板用：这个 provider 的 key 是明文 / 引用 / 无，且 value 永不回显。 */
  shareKey?: { mode: ApiKeyMeta["mode"]; ref?: string; source: "models" | "auth" };
}

interface PiProviderLike {
  id: string;
  name?: string;
  baseUrl?: string;
  auth?: {
    apiKey?: { name?: string; login?: unknown };
    oauth?: { name?: string; loginLabel?: string };
  };
}

interface PiPromptOptionLike {
  id: string;
  label?: string;
  description?: string;
}

interface PiPromptLike {
  type: string;
  message?: string;
  placeholder?: string;
  options?: PiPromptOptionLike[];
  signal?: AbortSignal;
}

interface PiInteractionLike {
  signal: AbortSignal;
  prompt: (prompt: PiPromptLike) => Promise<string>;
  notify: (event: unknown) => void;
}

interface PiCredentialLike {
  providerId: string;
  type: "api_key" | "oauth";
}

interface PiAuthStatusLike {
  configured?: boolean;
  source?: string;
  label?: string;
}

interface PiRuntimeLike {
  registerNativeProvider?: (provider: unknown) => void;
  getProviders: () => PiProviderLike[];
  listCredentials: () => Promise<PiCredentialLike[]>;
  getProviderAuthStatus: (id: string) => PiAuthStatusLike | undefined;
  login: (
    provider: string,
    type: "api_key" | "oauth",
    interaction: PiInteractionLike,
    opts: { getDeviceId: () => string },
  ) => Promise<void>;
  logout: (provider: string) => Promise<void>;
  /** pi 1.11.0+：停掉刷新与 auth 解析，并等进行中的凭据写盘完成。 */
  dispose?: () => Promise<void> | void;
}

interface PiModelRuntimeMod {
  ModelRuntime: {
    create: (opts: { authPath: string; modelsPath: string; allowModelNetwork: boolean }) => Promise<PiRuntimeLike>;
  };
}

interface PiSettingsManagerMod {
  SettingsManager: {
    create: (cwd: string, dir: string) => { getOrCreateDeviceId: () => string; flush?: () => Promise<void> };
  };
}

interface PiLlamaProviderMod {
  createLlamaProvider?: () => { provider: unknown };
}

const KNOWN_PROVIDER_FIELDS = new Set(["name", "baseUrl", "api", "apiKey", "models"]);

/** 按 pi 的 `extensions` 规则判断内置扩展 `builtin:llama.cpp` 是否启用（以最后一条匹配项为准）。 */
export function isBuiltinLlamaEnabled(settings: Record<string, unknown> | null | undefined): boolean {
  const list = Array.isArray(settings?.extensions) ? settings.extensions : [];
  let enabled = true;
  for (const raw of list) {
    if (typeof raw !== "string") continue;
    const item = raw.trim();
    if (item === "-builtin:llama.cpp") enabled = false;
    else if (item === "+builtin:llama.cpp" || item === "builtin:llama.cpp") enabled = true;
  }
  return enabled;
}

function readJsonFile(file: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

async function registerLlamaIfEnabled(
  cli: string,
  rt: PiRuntimeLike,
  settings: Record<string, unknown>,
): Promise<void> {
  if (!isBuiltinLlamaEnabled(settings)) return;
  try {
    const mod = await piModule<PiLlamaProviderMod>(cli, "extensions/llama/provider.js");
    if (typeof mod.createLlamaProvider === "function" && typeof rt.registerNativeProvider === "function") {
      rt.registerNativeProvider(mod.createLlamaProvider().provider);
    }
  } catch {
    /* 若未来 pi 调整内置 llama 扩展导出路径，降级跳过而不阻断整个登录列表 */
  }
}

async function runtime(cli: string, includeModels = true): Promise<PiRuntimeLike> {
  const { ModelRuntime } = await piModule<PiModelRuntimeMod>(cli, "core/model-runtime.js");
  const dir = agentDir();
  const modelsPath = includeModels ? path.join(dir, "models.json") : path.join(dir, ".__builtin_only_models__.json");
  const rt = await ModelRuntime.create({
    authPath: path.join(dir, "auth.json"),
    modelsPath,
    allowModelNetwork: false,
  });
  await registerLlamaIfEnabled(cli, rt, readJsonFile(path.join(dir, "settings.json")));
  return rt;
}

async function withRuntime<T>(
  cli: string,
  includeModels: boolean,
  fn: (rt: PiRuntimeLike) => Promise<T> | T,
): Promise<T> {
  const rt = await runtime(cli, includeModels);
  try {
    return await fn(rt);
  } finally {
    await rt.dispose?.();
  }
}

/** 获取 pi 自带的内置 provider ID 集合（含未禁用的 `llama.cpp`）。 */
export async function listBuiltinProviderIds(cli: string): Promise<Set<string>> {
  return withRuntime(cli, false, (rt) => new Set(rt.getProviders().map((p) => String(p.id))));
}

interface CustomMeta {
  modelCount: number;
  baseUrl: string | null;
  extraKeys: string[];
  keyMeta: ApiKeyMeta;
}

function readCustomMeta(dir: string): Map<string, CustomMeta> {
  const doc = readJsonFile(path.join(dir, "models.json"));
  const providers = isRecord(doc.providers) ? doc.providers : {};
  const map = new Map<string, CustomMeta>();
  for (const [id, raw] of Object.entries(providers)) {
    if (!isRecord(raw)) continue;
    const extraKeys = Object.keys(raw).filter((k) => !KNOWN_PROVIDER_FIELDS.has(k));
    map.set(id, {
      modelCount: Array.isArray(raw.models) ? raw.models.length : 0,
      baseUrl: typeof raw.baseUrl === "string" ? raw.baseUrl : null,
      extraKeys,
      keyMeta: classifyApiKey(raw.apiKey),
    });
  }
  return map;
}

/** auth.json 里存的 api_key 凭据分类（不解析 env / 不执行 command，只判形状）。 */
function readAuthKeyMeta(dir: string): Map<string, ApiKeyMeta> {
  const auth = readJsonFile(path.join(dir, "auth.json"));
  const map = new Map<string, ApiKeyMeta>();
  for (const [id, raw] of Object.entries(auth)) {
    if (!isRecord(raw) || raw.type !== "api_key") continue;
    map.set(id, classifyApiKey(raw.key));
  }
  return map;
}

function shareKeyView(meta: ApiKeyMeta, source: "models" | "auth"): NonNullable<ProviderAuthView["shareKey"]> {
  const withRef = meta.mode === "env" || meta.mode === "command";
  return { mode: meta.mode, ...(withRef && meta.display ? { ref: meta.display } : {}), source };
}

function toProviderView(
  p: PiProviderLike,
  rt: PiRuntimeLike,
  stored: Map<string, "api_key" | "oauth">,
  customMeta: Map<string, CustomMeta>,
  authKeyMeta: Map<string, ApiKeyMeta>,
  defaultProvider: string,
): ProviderAuthView {
  const id = String(p.id);
  const methods: ProviderAuthView["methods"] = [];
  if (p.auth?.apiKey?.login) methods.push({ type: "api_key", label: p.auth.apiKey.name ?? "API key" });
  if (p.auth?.oauth) methods.push({ type: "oauth", label: p.auth.oauth.loginLabel ?? p.auth.oauth.name ?? "OAuth" });
  let status: PiAuthStatusLike = {};
  try {
    status = rt.getProviderAuthStatus(id) ?? {};
  } catch {
    /* a provider whose status throws is shown as not configured */
  }
  const meta = customMeta.get(id);
  const storedType = stored.get(id) ?? null;
  const authMeta = authKeyMeta.get(id);
  let shareKey: ProviderAuthView["shareKey"];
  if (meta) {
    if (meta.keyMeta.mode !== "none") shareKey = shareKeyView(meta.keyMeta, "models");
    else if (storedType === "api_key" && authMeta) shareKey = shareKeyView(authMeta, "auth");
    else shareKey = { mode: "none", source: "models" };
  } else if (storedType === "api_key") {
    shareKey = shareKeyView(authMeta ?? { mode: "none", display: "" }, "auth");
  }
  return {
    id,
    name: String(p.name ?? id),
    methods,
    configured: Boolean(status.configured),
    source: status.source ?? null,
    label: status.label ?? null,
    stored: storedType,
    ...(shareKey ? { shareKey } : {}),
    ...(meta
      ? { customDefined: true, modelCount: meta.modelCount, baseUrl: meta.baseUrl, extraKeys: meta.extraKeys }
      : {}),
    ...(defaultProvider && defaultProvider === id ? { isDefault: true } : {}),
    ...(id === "llama.cpp"
      ? { isLlama: true, baseUrl: meta?.baseUrl ?? (typeof p.baseUrl === "string" ? p.baseUrl : null) }
      : {}),
  };
}

export async function listProviders(cli: string): Promise<ProviderAuthView[]> {
  const dir = agentDir();
  return withRuntime(cli, true, async (rt) => {
    const settings = readJsonFile(path.join(dir, "settings.json"));
    const defaultProvider = typeof settings.defaultProvider === "string" ? settings.defaultProvider : "";
    const customMeta = readCustomMeta(dir);
    const authKeyMeta = readAuthKeyMeta(dir);
    const stored = new Map<string, "api_key" | "oauth">();
    for (const c of await rt.listCredentials()) stored.set(c.providerId, c.type);
    const out = rt.getProviders().map((p) => toProviderView(p, rt, stored, customMeta, authKeyMeta, defaultProvider));
    out.sort((a, b) => Number(b.configured) - Number(a.configured) || a.name.localeCompare(b.name));
    return out;
  });
}

/** One running login: the page answers its prompts, or cancels it. */
interface LoginRun {
  id: string;
  provider: string;
  abort: AbortController;
  prompts: Map<string, { resolve: (v: string) => void; reject: (e: Error) => void }>;
}

export interface LoginIo {
  /** Send one message to the page that started the login. */
  send: (msg: Record<string, unknown>) => void;
}

const runs = new Map<string, LoginRun>();

function sendLoginPrompt(run: LoginRun, prompt: PiPromptLike, io: LoginIo): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const promptId = `p${run.prompts.size + 1}_${Date.now().toString(36)}`;
    run.prompts.set(promptId, { resolve, reject });
    prompt.signal?.addEventListener(
      "abort",
      () => {
        if (!run.prompts.delete(promptId)) return;
        io.send({ type: "auth.prompt.cancel", loginId: run.id, promptId });
        reject(new Error("Login cancelled"));
      },
      { once: true },
    );
    io.send({
      type: "auth.prompt",
      loginId: run.id,
      promptId,
      prompt: {
        type: prompt.type,
        message: String(prompt.message ?? ""),
        placeholder: prompt.placeholder ?? null,
        options: Array.isArray(prompt.options)
          ? prompt.options.map((o) => ({
              id: String(o.id),
              label: String(o.label ?? o.id),
              description: o.description ?? null,
            }))
          : null,
      },
    });
  });
}

/**
 * Start `pi /login <provider>` with method `type`. Resolves when pi has stored the credential (or
 * rejects with the provider's error / "cancelled"). Prompts and events go out through `io.send`.
 */
export async function login(
  cli: string,
  provider: string,
  type: "api_key" | "oauth",
  io: LoginIo,
): Promise<{ loginId: string; done: Promise<void> }> {
  const rt = await runtime(cli, true);
  let run: LoginRun;
  let settings: ReturnType<PiSettingsManagerMod["SettingsManager"]["create"]>;
  try {
    const p = rt.getProviders().find((x) => x.id === provider);
    if (!p) throw new Error(`pi 不认识这个 provider：${provider}`);
    if (type === "api_key" && !p.auth?.apiKey?.login)
      throw new Error(`${p.name ?? provider} 没有 API key 登录（只能用环境变量等方式）`);
    if (type === "oauth" && !p.auth?.oauth) throw new Error(`${p.name ?? provider} 不支持 OAuth 登录`);
    run = {
      id: `login_${crypto.randomUUID().slice(0, 8)}`,
      provider,
      abort: new AbortController(),
      prompts: new Map(),
    };
    const { SettingsManager } = await piModule<PiSettingsManagerMod>(cli, "core/settings-manager.js");
    settings = SettingsManager.create(process.cwd(), agentDir());
    runs.set(run.id, run);
  } catch (err) {
    await rt.dispose?.();
    throw err;
  }
  const done = (async () => {
    try {
      await rt.login(
        provider,
        type,
        {
          signal: run.abort.signal,
          prompt: (prompt) => sendLoginPrompt(run, prompt, io),
          notify: (event) => io.send({ type: "auth.event", loginId: run.id, event }),
        },
        { getDeviceId: () => settings.getOrCreateDeviceId() },
      );
      await settings.flush?.();
    } finally {
      for (const pending of run.prompts.values()) pending.reject(new Error("Login cancelled"));
      runs.delete(run.id);
      await rt.dispose?.();
    }
  })();
  return { loginId: run.id, done };
}

export function answer(loginId: string, promptId: string, value: string | null): boolean {
  const run = runs.get(loginId);
  const p = run?.prompts.get(promptId);
  if (!run || !p) return false;
  run.prompts.delete(promptId);
  if (value === null) {
    p.reject(new Error("Login cancelled"));
    run.abort.abort();
  } else p.resolve(value);
  return true;
}

export function cancel(loginId: string): boolean {
  const run = runs.get(loginId);
  if (!run) return false;
  run.abort.abort();
  for (const p of run.prompts.values()) p.reject(new Error("Login cancelled"));
  run.prompts.clear();
  return true;
}

/** 导入内置 provider 的分享卡片：沿用 pi 自己的 api_key 登录通道写入 auth.json。 */
export async function saveApiKey(cli: string, provider: string, apiKey: string): Promise<void> {
  const key = apiKey.trim();
  if (!key) throw new Error("API key 不能为空");
  await withRuntime(cli, true, async (rt) => {
    const p = rt.getProviders().find((x) => x.id === provider);
    if (!p) throw new Error(`pi 不认识这个 provider：${provider}`);
    if (!p.auth?.apiKey?.login) throw new Error(`${p.name ?? provider} 不能通过 API key 登录`);
    const { SettingsManager } = await piModule<PiSettingsManagerMod>(cli, "core/settings-manager.js");
    const settings = SettingsManager.create(process.cwd(), agentDir());
    await rt.login(
      provider,
      "api_key",
      {
        signal: new AbortController().signal,
        prompt: (prompt) => {
          if (prompt.type === "secret" || prompt.type === "text") return Promise.resolve(key);
          return Promise.reject(new Error("这个 provider 的登录需要交互选择，不能直接写入 API key"));
        },
        notify: () => undefined,
      },
      { getDeviceId: () => settings.getOrCreateDeviceId() },
    );
    await settings.flush?.();
  });
}

export async function logout(cli: string, provider: string): Promise<void> {
  await withRuntime(cli, true, async (rt) => {
    await rt.logout(provider);
  });
}
