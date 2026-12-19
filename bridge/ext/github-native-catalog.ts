import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

// pi supplies the SDK at extension load time. Never persist request headers or credentials.
interface Model {
  id: string;
  api: string;
  type?: string;
  provider?: string;
  baseUrl?: string;
  cost?: unknown;
  headers?: Record<string, string>;
  reasoning?: boolean;
  input?: string[];
  contextWindow?: number;
  maxTokens?: number;
  name?: string;
}
interface Credential {
  type: string;
  refresh?: string;
  availableModelIds?: string[];
}
interface Context {
  credential?: Credential;
  allowNetwork: boolean;
  force?: boolean;
  signal: AbortSignal;
  publish(change: { update(): void }): Promise<boolean>;
}
type Filter = (models: readonly Model[], credential?: Credential) => readonly Model[];
export interface Provider {
  id: string;
  auth?: { oauth?: { toAuth(c: Credential): Promise<{ apiKey: string; baseUrl: string }> } };
  getModels(): readonly Model[];
  getAllModels?(): readonly Model[];
  filterModels?: Filter;
  filterAllModels?: Filter;
  refreshModels?(ctx: Context): Promise<void>;
}
interface Registry {
  refresh(options: { providers: string[]; allowNetwork: boolean; signal: AbortSignal }): Promise<unknown>;
}
interface ExtensionAPI {
  on(event: "session_start", listener: (event: unknown, ctx: { modelRegistry: Registry }) => Promise<void>): void;
  registerProvider(provider: Provider): void;
}
interface Entry {
  id: string;
  endpoints: string[];
  context?: number;
  output?: number;
  vision?: boolean;
  reasoning?: boolean;
  picker: boolean;
  enabled: boolean;
}
interface Snapshot {
  at: number;
  entries: Entry[];
}
function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}
function positive(n: unknown) {
  return typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? n : undefined;
}
function flag(v: unknown) {
  return typeof v === "boolean" ? v : undefined;
}
function parseCatalogEntry(value: unknown): Entry[] {
  const item = record(value),
    cap = record(item.capabilities),
    limits = record(cap.limits),
    supports = record(cap.supports);
  const policy = record(item.policy).state;
  if (typeof item.id !== "string" || !/^[\w.-]{1,128}$/.test(item.id) || cap.type !== "chat") return [];
  if (policy === "disabled" || supports.tool_calls === false) return [];
  return [
    {
      id: item.id,
      endpoints: Array.isArray(item.supported_endpoints)
        ? item.supported_endpoints.filter((v): v is string => typeof v === "string")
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
const protocols = new Map([
  ["/responses", "openai-responses"],
  ["/v1/responses", "openai-responses"],
  ["/chat/completions", "openai-completions"],
  ["/v1/chat/completions", "openai-completions"],
  ["/v1/messages", "anthropic-messages"],
  ["/messages", "anthropic-messages"],
]);
function resolveModel(row: Entry, chat: readonly Model[]): Model[] {
  const existing = chat.find((m) => m.id === row.id);
  const supported = row.endpoints.map((e) => protocols.get(e)).filter(Boolean);
  const api = existing && (!row.endpoints.length || supported.includes(existing.api)) ? existing.api : supported[0];
  if (!api) return [];
  const base = existing?.api === api ? existing : chat.find((m) => m.api === api);
  if (!base) return [];
  if (!existing && (!row.context || !row.output)) return [];
  return [applyCapabilities(row, base, existing, existing ? undefined : familyContext(row, chat, api))];
}
function protocolDefaults(base: Model, existing?: Model) {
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
function largest(...values: (number | undefined)[]) {
  const best = Math.max(...values.map((v) => v ?? 0));
  return best > 0 ? best : undefined;
}
function familyContext(row: Entry, chat: readonly Model[], api: string) {
  const stripVersions = (id: string) => id.replace(/\d+(?:\.\d+)*/g, "#");
  const key = stripVersions(row.id);
  return largest(
    ...chat.filter((m) => m.id !== row.id && m.api === api && stripVersions(m.id) === key).map((m) => m.contextWindow),
  );
}
function applyCapabilities(row: Entry, base: Model, existing?: Model, family?: number) {
  const model: Model = {
    ...protocolDefaults(base, existing),
    id: row.id,
    name: existing?.name ?? `${row.id} (estimated cost)`,
    contextWindow: largest(existing?.contextWindow, row.context, family),
    maxTokens: largest(existing?.maxTokens, row.output),
    reasoning: row.reasoning ?? existing?.reasoning ?? false,
  };
  if (row.vision !== undefined || !existing) model.input = row.vision ? ["text", "image"] : ["text"];
  return model;
}
function credentialCacheKey(c?: Credential) {
  return c?.type === "oauth" && c.refresh ? createHash("sha256").update(c.refresh).digest("hex") : undefined;
}
async function download(native: Provider, c: Credential, signal: AbortSignal): Promise<Snapshot> {
  const auth = await native.auth?.oauth?.toAuth(c);
  if (!auth?.apiKey || !/^https:\/\/api\.(individual|business|enterprise)\.githubcopilot\.com\/?$/.test(auth.baseUrl))
    throw Error("Unsupported Copilot endpoint");
  const response = await fetch(new URL("/models", auth.baseUrl), {
    headers: { ...native.getModels()[0]?.headers, Authorization: `Bearer ${auth.apiKey}` },
    signal: AbortSignal.any([signal, AbortSignal.timeout(4500)]),
    redirect: "error",
  });
  if (!response.ok) throw Error("Catalog unavailable");
  const data: unknown = record(await response.json()).data;
  if (
    !Array.isArray(data) ||
    !data.length ||
    !data.some(
      (v) => record(record(v).capabilities).type === "chat" && typeof record(v).model_picker_enabled === "boolean",
    )
  )
    throw Error("Invalid catalog");
  const chat = native.getModels();
  const rows = data.flatMap(parseCatalogEntry);
  const fallback = auth.baseUrl.includes(".individual.") && !rows.some((r) => r.picker);
  const nativeIds = new Set(chat.map((m) => m.id));
  // picker 是 GitHub 的官方「可选」清单；账号下 picker=false 但服务端没禁用、且 pi 内置已有的模型
  // （如 gpt-5.4-nano）仍可用，保留；服务端不认识、只在内置表里的模型（未开通/已废弃）不出现。
  const entries = rows.filter((r) => (fallback ? r.enabled : r.picker || nativeIds.has(r.id)));
  const usable = entries.filter((r) => resolveModel(r, chat).length > 0);
  if (
    !usable.length &&
    !data
      .filter((v) => record(record(v).capabilities).type === "chat")
      .every((v) => record(record(v).policy).state === "disabled")
  )
    throw Error("Unusable catalog");
  return { at: Date.now(), entries: [...new Map(usable.map((r) => [r.id, r])).values()] };
}
async function readCachedCatalog(path: string): Promise<Snapshot | undefined> {
  try {
    const s = JSON.parse(await readFile(path, "utf8")) as Snapshot;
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
// A single refresh owner across the model probe and all RPC processes.
async function tryAcquireCatalogLock(lock: string) {
  try {
    await mkdir(lock);
    return true;
  } catch {
    const info = await stat(lock).catch(() => undefined);
    if (info && Date.now() - info.mtimeMs > 30000) await rm(lock, { recursive: true, force: true });
    return false;
  }
}
async function loadOrRefreshCatalog(path: string, ctx: Context, fetchRows: () => Promise<Snapshot>) {
  const start = Date.now();
  const previous = await readCachedCatalog(path);
  if (!ctx.allowNetwork || (!ctx.force && previous && start - previous.at < 300000)) return previous;
  const lock = path + ".lock";
  const tmp = path + "." + randomUUID();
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
export default function install(pi: ExtensionAPI) {
  const native = builtinProviders().find((p) => p.id === "github-copilot");
  if (native?.refreshModels || !native?.filterModels || !native.filterAllModels || !native.getAllModels) return;
  let active: { key: string; models: Model[] } | undefined;
  function filter(
    models: readonly Model[],
    credential: Credential | undefined,
    original: Filter,
    fallback: () => readonly Model[],
  ) {
    if (!active) return original(models, credential);
    if (credentialCacheKey(credential) !== active.key) return original(fallback(), credential);
    return original(models, { ...credential!, availableModelIds: active.models.map((m) => m.id) });
  }
  pi.on("session_start", async (_, ctx) => {
    await ctx.modelRegistry
      .refresh({ providers: [native.id], allowNetwork: true, signal: AbortSignal.timeout(5500) })
      .catch(() => undefined);
  });
  pi.registerProvider({
    ...native,
    getModels: () => active?.models ?? native.getModels(),
    getAllModels: () =>
      active
        ? [...active.models, ...native.getAllModels!().filter((m) => m.type !== "chat" && m.type !== undefined)]
        : native.getAllModels!(),
    filterModels: (ms, c) => filter(ms, c, native.filterModels!, () => native.getModels()),
    filterAllModels: (ms, c) => filter(ms, c, native.filterAllModels!, () => native.getAllModels!()),
    async refreshModels(ctx) {
      const c = ctx.credential,
        key = credentialCacheKey(c);
      if (!key || !c) {
        await ctx.publish({
          update: () => {
            active = undefined;
          },
        });
        return;
      }
      const dir = join(process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent"), "cache", "web-copilot-v2");
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const snapshot = await loadOrRefreshCatalog(join(dir, key + ".json"), ctx, () => download(native, c, ctx.signal));
      const chat = native.getModels();
      const models = snapshot?.entries.flatMap((r) => resolveModel(r, chat));
      await ctx.publish({
        update: () => {
          if (models) active = { key, models };
          else if (active?.key !== key) active = undefined;
        },
      });
    },
  });
}
