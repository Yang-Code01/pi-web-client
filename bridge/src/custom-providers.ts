/**
 * 自定义 / 本地 provider 管理（`~/.pi/agent/models.json`）+ 接管 `auth.*` / `customProvider.*` WS 帧。
 *
 * 设计要点：
 * - 明文 `apiKey` 永不回显给网页：仅返回 `none` / `env` / `command` / `literal` 与非明文引用文本；
 *   编辑时留空保留原值，填新值覆盖，显式 `clearApiKey` 才删键。
 * - 无损合并：保留表单不展示的 provider 级 / 模型级高级字段（`compat`、`thinkingLevelMap`、
 *   `samplingParams`、`headers`、`cost`、`inputLimits`、`modelOverrides`、顶层 `$schema` 等），
 *   写盘前通过 `writeModelsWithBackup` 生成 `.bak` 并原子 rename。
 * - 安全边界：写盘、删除、拉取 `/models`、登录、登出全部经 `requireStepUp()`；拉取模型时遇到
 *   `!command` 引用拒绝在 bridge 端执行 shell 命令。
 */
import fs from "node:fs";
import path from "node:path";
import { writeModelsWithBackup } from "./model-refresh.ts";
import { agentDir } from "./paths.ts";
import {
  answer as answerLogin,
  cancel as cancelLogin,
  listBuiltinProviderIds,
  listProviders,
  login as startLogin,
  logout as logoutProvider,
} from "./pilogin.ts";

export type ApiKeyMode = "none" | "env" | "command" | "literal";

export interface ApiKeyMeta {
  mode: ApiKeyMode;
  /** 仅 env / command 模式返回原文；literal 与 none 恒为空串。 */
  display: string;
}

export interface CustomModelInput {
  id: string;
  /** 编辑前原有的模型 ID：用户原地修改 `id` 时据此无损继承高级字段。 */
  origId?: string;
  name?: string;
  contextWindow?: number | string | null;
  maxTokens?: number | string | null;
  reasoning?: boolean;
  image?: boolean;
}

export interface CustomProviderInput {
  id: string;
  name?: string;
  baseUrl: string;
  api?: string;
  apiKeyInput?: string;
  clearApiKey?: boolean;
  models: CustomModelInput[];
}

export interface CustomProviderValidation {
  ok: boolean;
  errors: Record<string, string>;
  conflict: { type: "builtin" | "custom"; id: string } | null;
}

export interface CustomProviderView {
  id: string;
  name: string;
  baseUrl: string;
  api: string;
  keyMeta: ApiKeyMeta;
  models: {
    id: string;
    name: string;
    contextWindow: number | "";
    maxTokens: number | "";
    reasoning: boolean;
    image: boolean;
  }[];
  preservedKeys: string[];
  isDefault: boolean;
  hasAuth: boolean;
  isCopilotProxy: boolean;
}

export interface DeleteImpact {
  id: string;
  isDefault: boolean;
  hasAuth: boolean;
  isCopilotProxy: boolean;
}

export interface FetchedModelItem {
  id: string;
  name?: string;
}

const KNOWN_PROVIDER_FIELDS = new Set(["name", "baseUrl", "api", "apiKey", "models"]);
const ENV_REF_RE = /^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/;
const VALID_ID_RE = /^[a-zA-Z0-9._-]+$/;
const VALID_URL_RE = /^https?:\/\/.+/;
const ALLOWED_APIS = new Set(["openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai"]);

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function strOf(v: unknown, fallback = ""): string {
  return typeof v === "string" ? v : fallback;
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function cloneJson<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

export function classifyApiKey(raw: unknown): ApiKeyMeta {
  if (typeof raw !== "string" || !raw.trim()) return { mode: "none", display: "" };
  const t = raw.trim();
  if (t.startsWith("!")) return { mode: "command", display: t };
  if (ENV_REF_RE.test(t)) return { mode: "env", display: t };
  return { mode: "literal", display: "" };
}

function validateModelRows(models: CustomModelInput[]): string | null {
  const valid = models.filter((m) => typeof m?.id === "string" && m.id.trim());
  if (!valid.length) return "至少需要 1 个模型 ID（拉取失败时可手填）";
  const seen = new Set<string>();
  for (const row of valid) {
    const mid = row.id.trim();
    if (seen.has(mid)) return `存在重复的模型 ID：${mid}`;
    seen.add(mid);
  }
  return null;
}

export function validateCustomProviderInput(
  input: CustomProviderInput,
  ctx: { editingId: string | null; builtinIds: ReadonlySet<string>; existingIds: ReadonlySet<string> },
): CustomProviderValidation {
  const errors: Record<string, string> = {};
  const id = (ctx.editingId ?? input.id).trim();
  let conflict: CustomProviderValidation["conflict"] = null;

  if (!id) errors.id = "请填写 provider ID";
  else if (!VALID_ID_RE.test(id)) errors.id = "ID 仅支持字母、数字、点、短横线、下划线";
  else if (!ctx.editingId && ctx.builtinIds.has(id)) {
    errors.id = `「${id}」是内置云端 provider ID，新建时禁止覆盖`;
    conflict = { type: "builtin", id };
  } else if (!ctx.editingId && ctx.existingIds.has(id)) {
    errors.id = `「${id}」已存在于 models.json 中`;
    conflict = { type: "custom", id };
  }

  const baseUrl = input.baseUrl.trim();
  if (!baseUrl || !VALID_URL_RE.test(baseUrl)) errors.baseUrl = "请填写合法的 http(s):// baseUrl";

  const modelErr = validateModelRows(Array.isArray(input.models) ? input.models : []);
  if (modelErr) errors.models = modelErr;

  return { ok: Object.keys(errors).length === 0, errors, conflict };
}

function positiveIntOrNull(raw: number | string | null | undefined): number | null {
  if (raw === "" || raw == null) return null;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

function applyOptionalNumber(
  entry: Record<string, unknown>,
  key: string,
  raw: number | string | null | undefined,
): void {
  const val = positiveIntOrNull(raw);
  if (val !== null) entry[key] = val;
  else delete entry[key];
}

function applyModelInputFlags(entry: Record<string, unknown>, old: Record<string, unknown>, image?: boolean): void {
  const prevList = Array.isArray(old.input) ? old.input.filter((x): x is string => typeof x === "string") : [];
  if (image) {
    const base = prevList.length ? prevList : ["text"];
    entry.input = base.includes("image") ? base : [...base, "image"];
  } else if (prevList.includes("image")) {
    const rest = prevList.filter((x) => x !== "image");
    entry.input = rest.length ? rest : ["text"];
  }
}

function mergeOneModel(prev: Record<string, unknown> | undefined, row: CustomModelInput): Record<string, unknown> {
  const old = prev ? cloneJson(prev) : {};
  const entry: Record<string, unknown> = { ...old, id: row.id.trim() };

  const name = strOf(row.name).trim();
  if (name) entry.name = name;
  else delete entry.name;

  applyOptionalNumber(entry, "contextWindow", row.contextWindow);
  applyOptionalNumber(entry, "maxTokens", row.maxTokens);

  if (row.reasoning) entry.reasoning = true;
  else if (old.reasoning === true) delete entry.reasoning;

  applyModelInputFlags(entry, old, row.image);
  return entry;
}

function indexPrevModels(prev: Record<string, unknown>): Map<string, Record<string, unknown>> {
  const map = new Map<string, Record<string, unknown>>();
  if (!Array.isArray(prev.models)) return map;
  for (const item of prev.models) {
    if (isRecord(item) && typeof item.id === "string") map.set(item.id, item);
  }
  return map;
}

function resolveMergedApiKey(prevKey: unknown, input: CustomProviderInput): string | undefined {
  const keyIn = strOf(input.apiKeyInput).trim();
  if (keyIn) return keyIn;
  if (input.clearApiKey) return undefined;
  return typeof prevKey === "string" ? prevKey : undefined;
}

export function mergeCustomProviderDoc(
  doc: Record<string, unknown>,
  input: CustomProviderInput,
  editingId: string | null,
): { id: string; nextDoc: Record<string, unknown>; preservedKeys: string[] } {
  const id = (editingId ?? input.id).trim();
  const nextDoc = cloneJson(doc);
  const providers = isRecord(nextDoc.providers) ? nextDoc.providers : {};
  const prev = isRecord(providers[id]) ? cloneJson(providers[id]) : {};
  const prevModels = indexPrevModels(prev);

  const nextCfg: Record<string, unknown> = { ...prev };
  const name = strOf(input.name).trim();
  if (name) nextCfg.name = name;
  else delete nextCfg.name;
  nextCfg.baseUrl = input.baseUrl.trim();
  const reqApi = strOf(input.api);
  nextCfg.api = ALLOWED_APIS.has(reqApi) ? reqApi : strOf(prev.api, "openai-completions");

  const nextApiKey = resolveMergedApiKey(prev.apiKey, input);
  if (nextApiKey !== undefined) nextCfg.apiKey = nextApiKey;
  else delete nextCfg.apiKey;

  nextCfg.models = input.models
    .filter((m) => typeof m?.id === "string" && m.id.trim())
    .map((m) => {
      const lookupId = strOf(m.origId).trim() || m.id.trim();
      return mergeOneModel(prevModels.get(lookupId), m);
    });

  nextDoc.providers = { ...providers, [id]: nextCfg };
  const preservedKeys = Object.keys(prev).filter((k) => !KNOWN_PROVIDER_FIELDS.has(k));
  return { id, nextDoc, preservedKeys };
}

export function computeDeleteImpact(id: string, authIds: ReadonlySet<string>, defaultProvider: string): DeleteImpact {
  return {
    id,
    isDefault: Boolean(defaultProvider && defaultProvider === id),
    hasAuth: authIds.has(id),
    isCopilotProxy: id === "copilot",
  };
}

function readJsonCheckedObject(file: string): { exists: boolean; raw: string; doc: Record<string, unknown> } {
  if (!fs.existsSync(file)) return { exists: false, raw: "{}", doc: { providers: {} } };
  const raw = fs.readFileSync(file, "utf8");
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed)) throw new Error(`${path.basename(file)} 顶层必须是 JSON 对象`);
  return { exists: true, raw, doc: parsed };
}

function writeModelsNewFile(file: string, nextDoc: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmpFile = `${file}.tmp.${Date.now().toString(36)}`;
  try {
    fs.writeFileSync(tmpFile, `${JSON.stringify(nextDoc, null, 2)}\n`, "utf8");
    fs.renameSync(tmpFile, file);
  } catch (err) {
    fs.rmSync(tmpFile, { force: true });
    throw err;
  }
}

function readAuxMeta(dir: string): { authIds: Set<string>; defaultProvider: string } {
  let authIds = new Set<string>();
  let defaultProvider = "";
  try {
    const auth: unknown = JSON.parse(fs.readFileSync(path.join(dir, "auth.json"), "utf8"));
    if (isRecord(auth)) authIds = new Set(Object.keys(auth));
  } catch {
    /* auth.json missing or unreadable */
  }
  try {
    const settings: unknown = JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8"));
    if (isRecord(settings) && typeof settings.defaultProvider === "string") {
      defaultProvider = settings.defaultProvider;
    }
  } catch {
    /* settings.json missing or unreadable */
  }
  return { authIds, defaultProvider };
}

export function getCustomProviderView(id: string, dir = agentDir()): CustomProviderView | null {
  const { doc } = readJsonCheckedObject(path.join(dir, "models.json"));
  const providers = isRecord(doc.providers) ? doc.providers : {};
  const cfg = isRecord(providers[id]) ? providers[id] : null;
  if (!cfg) return null;
  const { authIds, defaultProvider } = readAuxMeta(dir);
  const models = Array.isArray(cfg.models) ? cfg.models : [];
  return {
    id,
    name: strOf(cfg.name),
    baseUrl: strOf(cfg.baseUrl),
    api: strOf(cfg.api, "openai-completions"),
    keyMeta: classifyApiKey(cfg.apiKey),
    models: models
      .filter((m): m is Record<string, unknown> => isRecord(m) && typeof m.id === "string")
      .map((m) => ({
        id: strOf(m.id),
        name: strOf(m.name),
        contextWindow: typeof m.contextWindow === "number" ? m.contextWindow : "",
        maxTokens: typeof m.maxTokens === "number" ? m.maxTokens : "",
        reasoning: Boolean(m.reasoning),
        image: Array.isArray(m.input) && m.input.includes("image"),
      })),
    preservedKeys: Object.keys(cfg).filter((k) => !KNOWN_PROVIDER_FIELDS.has(k)),
    isDefault: Boolean(defaultProvider && defaultProvider === id),
    hasAuth: authIds.has(id),
    isCopilotProxy: id === "copilot",
  };
}

function resolveKeyForFetch(rawKey: unknown, env: NodeJS.ProcessEnv): string {
  const trimmed = strOf(rawKey).trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("!")) {
    throw new Error("apiKey 是命令引用（!command），为安全起见不在服务端执行；请手动填写模型 ID 或临时输入密钥");
  }
  const m = ENV_REF_RE.exec(trimmed);
  if (!m) return trimmed;
  const val = env[m[1]];
  if (!val) throw new Error(`缺少环境变量 ${m[1]}，无法向目标服务鉴权`);
  return val;
}

function displayNameOf(row: Record<string, unknown>): string | undefined {
  const disp = strOf(row.display_name).trim();
  if (disp) return disp;
  const name = strOf(row.name).trim();
  return name || undefined;
}

function parseFetchedModels(body: unknown): FetchedModelItem[] {
  const rawList = isRecord(body) && Array.isArray(body.data) ? body.data : null;
  if (!rawList) throw new Error("响应格式不是 OpenAI 兼容的 { data: [...] }");
  const seen = new Set<string>();
  const out: FetchedModelItem[] = [];
  for (const row of rawList) {
    if (!isRecord(row) || typeof row.id !== "string") continue;
    const id = row.id.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const name = displayNameOf(row);
    out.push(name ? { id, name } : { id });
  }
  if (!out.length) throw new Error("目标服务返回了空的模型列表");
  return out;
}

export async function fetchCompatibleModels(
  baseUrl: string,
  apiKey: string,
  fetchImpl: typeof fetch = globalThis.fetch,
  signal?: AbortSignal,
): Promise<FetchedModelItem[]> {
  const clean = baseUrl.trim().replace(/\/+$/, "");
  if (!VALID_URL_RE.test(clean)) throw new Error("请先填写合法的 http(s):// baseUrl");
  const url = `${clean}/models`;
  const headers: Record<string, string> = apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
  const sig = signal ? AbortSignal.any([signal, AbortSignal.timeout(8000)]) : AbortSignal.timeout(8000);
  const res = await fetchImpl(url, { headers, signal: sig }).catch((err: unknown) => {
    throw new Error(`连不上 ${url}（${errMsg(err)}）`);
  });
  if (!res.ok) throw new Error(`请求 ${url} 返回 HTTP ${res.status}`);
  const body: unknown = await res.json().catch(() => null);
  return parseFetchedModels(body);
}

export async function fetchModelsForDraft(
  params: { baseUrl: string; apiKeyInput?: string; editingId?: string | null },
  deps: { dir?: string; env?: NodeJS.ProcessEnv; fetchImpl?: typeof fetch } = {},
): Promise<FetchedModelItem[]> {
  const dir = deps.dir ?? agentDir();
  const env = deps.env ?? process.env;
  let rawKey: unknown = strOf(params.apiKeyInput).trim();
  if (!rawKey && params.editingId) {
    const { doc } = readJsonCheckedObject(path.join(dir, "models.json"));
    const providers = isRecord(doc.providers) ? doc.providers : {};
    const cfg = providers[params.editingId];
    rawKey = isRecord(cfg) ? (cfg.apiKey ?? "") : "";
  }
  const resolved = resolveKeyForFetch(rawKey, env);
  return fetchCompatibleModels(params.baseUrl, resolved, deps.fetchImpl);
}

export async function saveCustomProviderToDisk(
  cli: string,
  input: CustomProviderInput,
  editingId: string | null,
  dir = agentDir(),
): Promise<{ ok: boolean; validation?: CustomProviderValidation; id?: string; preservedKeys?: string[] }> {
  const file = path.join(dir, "models.json");
  const { exists, raw, doc } = readJsonCheckedObject(file);
  const providers = isRecord(doc.providers) ? doc.providers : {};
  const builtinIds = await listBuiltinProviderIds(cli);
  const validation = validateCustomProviderInput(input, {
    editingId,
    builtinIds,
    existingIds: new Set(Object.keys(providers)),
  });
  if (!validation.ok) return { ok: false, validation };
  const merged = mergeCustomProviderDoc(doc, input, editingId);
  if (exists) writeModelsWithBackup(file, raw, merged.nextDoc);
  else writeModelsNewFile(file, merged.nextDoc);
  return { ok: true, id: merged.id, preservedKeys: merged.preservedKeys };
}

export function deleteCustomProviderFromDisk(id: string, dir = agentDir()): { ok: boolean; error?: string } {
  const file = path.join(dir, "models.json");
  if (!fs.existsSync(file)) return { ok: false, error: "未找到 models.json" };
  const { raw, doc } = readJsonCheckedObject(file);
  const providers = isRecord(doc.providers) ? doc.providers : {};
  if (!providers[id]) return { ok: false, error: `models.json 中不存在 ${id}` };
  const nextDoc = cloneJson(doc);
  const nextProviders = isRecord(nextDoc.providers) ? nextDoc.providers : {};
  delete nextProviders[id];
  nextDoc.providers = nextProviders;
  writeModelsWithBackup(file, raw, nextDoc);
  return { ok: true };
}

export interface ProviderFrameCtx {
  cli: string;
  ws: { logins?: string[] };
  send: (msg: Record<string, unknown>) => void;
  log: (line: string) => void;
  requireStepUp: () => Promise<boolean>;
  refreshCatalog: (bustCache: boolean) => void;
  syncModelsWatch: () => void;
}

function parseProviderInput(raw: Record<string, unknown>): CustomProviderInput {
  return {
    id: strOf(raw.id),
    name: strOf(raw.name),
    baseUrl: strOf(raw.baseUrl),
    api: strOf(raw.api, "openai-completions"),
    apiKeyInput: strOf(raw.apiKeyInput),
    clearApiKey: raw.clearApiKey === true,
    models: Array.isArray(raw.models) ? (raw.models as CustomModelInput[]) : [],
  };
}

async function handleAuthLogin(msg: Record<string, unknown>, ctx: ProviderFrameCtx): Promise<void> {
  if (!(await ctx.requireStepUp())) return;
  const provider = strOf(msg.provider);
  const method = msg.method === "oauth" ? "oauth" : "api_key";
  try {
    const { loginId, done } = await startLogin(ctx.cli, provider, method, { send: ctx.send });
    ctx.ws.logins = [...(ctx.ws.logins ?? []), loginId];
    ctx.send({ type: "auth.started", loginId, provider, method });
    ctx.log(`login ${provider} (${method}) started`);
    void done
      .then(async () => {
        ctx.log(`login ${provider} ok`);
        ctx.send({ type: "auth.done", loginId, provider, ok: true });
        ctx.send({ type: "auth.providers", providers: await listProviders(ctx.cli) });
        ctx.refreshCatalog(true);
      })
      .catch((err: unknown) => {
        const message = errMsg(err);
        ctx.log(`login ${provider} failed: ${message}`);
        ctx.send({
          type: "auth.done",
          loginId,
          provider,
          ok: false,
          error: /cancel|abort/i.test(message) ? "已取消" : message,
        });
      });
  } catch (err: unknown) {
    ctx.send({ type: "auth.done", loginId: null, provider, ok: false, error: errMsg(err) });
  }
}

function handleCustomGet(msg: Record<string, unknown>, ctx: ProviderFrameCtx): void {
  const id = strOf(msg.id).trim();
  try {
    const view = id ? getCustomProviderView(id) : null;
    if (!view) {
      ctx.send({ type: "customProvider.get.result", ok: false, id, error: `models.json 中未找到 ${id}` });
      return;
    }
    ctx.send({ type: "customProvider.get.result", ok: true, provider: view });
  } catch (err: unknown) {
    ctx.send({ type: "customProvider.get.result", ok: false, id, error: errMsg(err) });
  }
}

async function handleCustomFetch(msg: Record<string, unknown>, ctx: ProviderFrameCtx): Promise<void> {
  if (!(await ctx.requireStepUp())) return;
  const reqId = typeof msg.reqId === "string" ? msg.reqId : undefined;
  const editRaw = strOf(msg.editingId).trim();
  try {
    const models = await fetchModelsForDraft({
      baseUrl: strOf(msg.baseUrl),
      apiKeyInput: strOf(msg.apiKeyInput),
      editingId: editRaw || null,
    });
    ctx.send({ type: "customProvider.fetchModels.result", reqId, ok: true, models });
  } catch (err: unknown) {
    ctx.send({ type: "customProvider.fetchModels.result", reqId, ok: false, error: errMsg(err) });
  }
}

async function handleCustomSave(msg: Record<string, unknown>, ctx: ProviderFrameCtx): Promise<void> {
  if (!(await ctx.requireStepUp())) return;
  const editingId = strOf(msg.editingId).trim() || null;
  const input = parseProviderInput(isRecord(msg.input) ? msg.input : {});
  try {
    const res = await saveCustomProviderToDisk(ctx.cli, input, editingId);
    if (!res.ok) {
      ctx.send({ type: "customProvider.save.result", ok: false, validation: res.validation });
      return;
    }
    ctx.syncModelsWatch();
    ctx.refreshCatalog(true);
    ctx.log(`customProvider ${editingId ? "updated" : "created"}: ${res.id}`);
    ctx.send({ type: "customProvider.save.result", ok: true, id: res.id, preservedKeys: res.preservedKeys ?? [] });
    ctx.send({ type: "auth.providers", providers: await listProviders(ctx.cli) });
  } catch (err: unknown) {
    ctx.send({ type: "customProvider.save.result", ok: false, error: errMsg(err) });
  }
}

async function handleCustomDelete(msg: Record<string, unknown>, ctx: ProviderFrameCtx): Promise<void> {
  if (!(await ctx.requireStepUp())) return;
  const id = strOf(msg.id).trim();
  try {
    const res = deleteCustomProviderFromDisk(id);
    if (!res.ok) {
      ctx.send({ type: "customProvider.delete.result", ok: false, id, error: res.error });
      return;
    }
    ctx.syncModelsWatch();
    ctx.refreshCatalog(true);
    ctx.log(`customProvider deleted: ${id}`);
    ctx.send({ type: "customProvider.delete.result", ok: true, id });
    ctx.send({ type: "auth.providers", providers: await listProviders(ctx.cli) });
  } catch (err: unknown) {
    ctx.send({ type: "customProvider.delete.result", ok: false, id, error: errMsg(err) });
  }
}

async function handleAuthFrame(mType: string, msg: Record<string, unknown>, ctx: ProviderFrameCtx): Promise<boolean> {
  switch (mType) {
    case "auth.list":
      ctx.send({ type: "auth.providers", providers: await listProviders(ctx.cli) });
      return true;
    case "auth.login":
      await handleAuthLogin(msg, ctx);
      return true;
    case "auth.answer":
      if (!(await ctx.requireStepUp())) return true;
      answerLogin(strOf(msg.loginId), strOf(msg.promptId), typeof msg.value === "string" ? msg.value : null);
      return true;
    case "auth.cancel":
      cancelLogin(strOf(msg.loginId));
      return true;
    case "auth.logout": {
      if (!(await ctx.requireStepUp())) return true;
      const provider = strOf(msg.provider);
      await logoutProvider(ctx.cli, provider);
      ctx.log(`logout ${provider}`);
      ctx.send({ type: "auth.providers", providers: await listProviders(ctx.cli) });
      ctx.refreshCatalog(true);
      return true;
    }
    default:
      return false;
  }
}

/** 处理全部 `auth.*` 与 `customProvider.*` WS 帧；非此类帧返回 false。 */
export async function handleProviderFrame(
  mType: string,
  msg: Record<string, unknown>,
  ctx: ProviderFrameCtx,
): Promise<boolean> {
  if (mType.startsWith("auth.")) return handleAuthFrame(mType, msg, ctx);
  switch (mType) {
    case "customProvider.get":
      handleCustomGet(msg, ctx);
      return true;
    case "customProvider.fetchModels":
      await handleCustomFetch(msg, ctx);
      return true;
    case "customProvider.save":
      await handleCustomSave(msg, ctx);
      return true;
    case "customProvider.delete":
      await handleCustomDelete(msg, ctx);
      return true;
    default:
      return false;
  }
}
