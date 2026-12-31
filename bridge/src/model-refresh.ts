import { randomUUID } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { piAgentDir } from "./paths.ts";
import type { ModelInfo } from "./pi.ts";
import {
  fetchUpstreamModels,
  mergeUpstreamCatalog,
  resolveUpstreamKey,
  type CustomCatalogEntry,
} from "./provider-sync.ts";

export interface ModelRefreshResult {
  type: "models.refresh.result";
  provider: string;
  reqId?: string;
  ok: boolean;
  added?: number;
  removed?: number;
  count?: number;
  upToDate?: boolean;
  error?: string;
}

interface CatalogCore {
  PROTOCOL_BY_ENDPOINT: Map<string, string>;
  largest(...values: (number | undefined)[]): number | undefined;
  stripModelVersions(id: string): string;
  familyContext(
    row: { id: string },
    models: readonly { id: string; api?: string; contextWindow?: number }[],
    api: string,
  ): number | undefined;
  credentialCacheKey(c?: { type: string; refresh?: string }): string | undefined;
  catalogCachePath(agentDir: string, key: string): string;
  fetchOfficialCatalog(
    native: NativeCopilotProvider,
    credential: { type: string; refresh?: string },
    signal: AbortSignal,
  ): Promise<{
    rawRows: OfficialEntry[];
    snapshot: { at: number; entries: OfficialEntry[] };
    nativeIds: Set<string>;
    allDisabled: boolean;
  }>;
  writeCatalogCache(
    file: string,
    snapshot: { at: number; entries: OfficialEntry[] },
    signal?: AbortSignal,
  ): Promise<void>;
}

export interface OfficialEntry {
  id: string;
  endpoints: string[];
  context?: number;
  output?: number;
  vision?: boolean;
  reasoning?: boolean;
  picker: boolean;
  enabled: boolean;
}

export interface NativeCopilotProvider {
  id: string;
  auth?: { oauth?: { toAuth(c: { type: string; refresh?: string }): Promise<{ apiKey: string; baseUrl: string }> } };
  getModels(): readonly {
    id: string;
    api: string;
    contextWindow?: number;
    maxTokens?: number;
    reasoning?: boolean;
    input?: string[];
    headers?: Record<string, string>;
  }[];
}

export interface ProxyModelItem {
  id: string;
  displayName?: string;
  supportedEndpoints: string[];
}

export interface ModelsJsonEntry {
  id: string;
  name?: string;
  api?: string;
  baseUrl?: string;
  reasoning?: boolean;
  input?: string[];
  contextWindow?: number;
  maxTokens?: number;
  cost?: { input: number; output: number; cacheRead: number; cacheWrite: number };
  compat?: Record<string, unknown>;
  thinkingLevelMap?: Record<string, unknown>;
  [k: string]: unknown;
}

export interface ModelRefresherDeps {
  agentDir?: () => string;
  cli?: string;
  env?: () => NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  loadCore?: () => Promise<CatalogCore>;
  loadNative?: () => Promise<NativeCopilotProvider>;
  syncWatch?: () => void;
  currentModels?: () => ModelInfo[];
  reloadCatalog: () => Promise<ModelInfo[]>;
}

const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const ENV_REF_RE = /^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/;

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function cloneObj<T>(v: T): T {
  return v && typeof v === "object" ? (JSON.parse(JSON.stringify(v)) as T) : v;
}

async function defaultLoadCore(): Promise<CatalogCore> {
  const file = path.join(import.meta.dirname, "..", "ext", "github-native-catalog-core.mjs");
  return (await import(pathToFileURL(file).href)) as CatalogCore;
}

async function defaultLoadNative(cli: string): Promise<NativeCopilotProvider> {
  const pkgRoot = path.dirname(path.dirname(path.dirname(cli)));
  const candidates = [
    path.join(pkgRoot, "node_modules", "@earendil-works", "pi-ai", "dist", "providers", "all.js"),
    path.join(path.dirname(pkgRoot), "pi-ai", "dist", "providers", "all.js"),
  ];
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    const mod = (await import(pathToFileURL(file).href)) as { builtinProviders(): NativeCopilotProvider[] };
    const found = mod.builtinProviders().find((p) => p.id === "github-copilot");
    if (found) return found;
  }
  throw new Error("找不到 pi 内置的 github-copilot 提供商定义");
}

function readGithubCredential(agentDir: string): (Record<string, unknown> & { type: string; refresh: string }) | null {
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(path.join(agentDir, "auth.json"), "utf8"));
    const cred = isRecord(raw) && isRecord(raw["github-copilot"]) ? raw["github-copilot"] : null;
    if (cred?.type === "oauth" && typeof cred.refresh === "string" && cred.refresh.trim())
      return { ...cred, type: "oauth", refresh: cred.refresh };
  } catch {
    /* missing or unreadable auth.json */
  }
  return null;
}

export function resolveApiKey(rawKey: unknown, env: NodeJS.ProcessEnv): string {
  if (typeof rawKey !== "string" || !rawKey.trim()) return "";
  const trimmed = rawKey.trim();
  const m = ENV_REF_RE.exec(trimmed);
  if (!m) return trimmed;
  const val = env[m[1]];
  if (!val) throw new Error(`缺少环境变量 ${m[1]}，无法向 copilot 代理鉴权`);
  return val;
}

export async function fetchProxyModels(
  baseUrl: string,
  apiKey: string,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
): Promise<ProxyModelItem[]> {
  const url = `${baseUrl.replace(/\/+$/, "")}/models`;
  const headers: Record<string, string> = {};
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const res = await fetchImpl(url, {
    headers,
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
  }).catch((err: unknown) => {
    throw new Error(`连不上 ${url}（${String((err as { message?: string })?.message ?? err)}）`);
  });
  if (!res.ok) throw new Error(`代理 ${url} 返回 HTTP ${res.status}`);
  const body: unknown = await res.json().catch(() => null);
  const data = isRecord(body) ? body.data : null;
  if (!Array.isArray(data) || !data.length) throw new Error("copilot 代理返回了空的模型列表");
  const seen = new Set<string>();
  const out: ProxyModelItem[] = [];
  for (const raw of data) {
    if (!isRecord(raw) || typeof raw.id !== "string" || !raw.id.trim() || seen.has(raw.id)) continue;
    seen.add(raw.id);
    out.push({
      id: raw.id,
      displayName:
        typeof raw.display_name === "string" && raw.display_name.trim() ? raw.display_name.trim() : undefined,
      supportedEndpoints: Array.isArray(raw.supported_endpoints)
        ? raw.supported_endpoints.filter((e): e is string => typeof e === "string")
        : [],
    });
  }
  if (!out.length) throw new Error("copilot 代理未返回有效模型 id");
  return out;
}

function pickProtocol(endpoints: string[], fallbackEndpoints: string[], core: CatalogCore): string | undefined {
  for (const ep of endpoints) {
    const api = core.PROTOCOL_BY_ENDPOINT.get(ep);
    if (api) return api;
  }
  for (const ep of fallbackEndpoints) {
    const api = core.PROTOCOL_BY_ENDPOINT.get(ep);
    if (api) return api;
  }
  return undefined;
}

function findTemplate(
  id: string,
  api: string,
  existing: readonly ModelsJsonEntry[],
  core: CatalogCore,
): ModelsJsonEntry | undefined {
  const familyKey = core.stripModelVersions(id);
  return (
    existing.find((m) => m.api === api && core.stripModelVersions(m.id) === familyKey) ??
    existing.find((m) => m.api === api)
  );
}

function mergeExistingEntry(
  prev: ModelsJsonEntry,
  off: OfficialEntry,
  allRef: readonly { id: string; api?: string; contextWindow?: number }[],
  core: CatalogCore,
): ModelsJsonEntry {
  const api = prev.api ?? pickProtocol(off.endpoints, [], core) ?? "openai-completions";
  const next: ModelsJsonEntry = {
    ...cloneObj(prev),
    contextWindow: core.largest(prev.contextWindow, off.context, core.familyContext({ id: prev.id }, allRef, api)),
    maxTokens: core.largest(prev.maxTokens, off.output),
  };
  if (off.vision !== undefined) next.input = off.vision ? ["text", "image"] : ["text"];
  if (off.reasoning !== undefined) next.reasoning = off.reasoning;
  return next;
}

function resolveEntryInput(vision: boolean | undefined, tpl: ModelsJsonEntry | undefined): string[] {
  if (vision !== undefined) return vision ? ["text", "image"] : ["text"];
  return cloneObj(tpl?.input ?? ["text"]);
}

function buildNewEntry(
  proxy: ProxyModelItem,
  off: OfficialEntry,
  providerBaseUrl: string,
  existing: readonly ModelsJsonEntry[],
  nativeModels: readonly { id: string; api?: string; contextWindow?: number; maxTokens?: number }[],
  core: CatalogCore,
): ModelsJsonEntry | null {
  const api = pickProtocol(off.endpoints, proxy.supportedEndpoints, core);
  if (!api) return null;
  const tpl = findTemplate(proxy.id, api, existing, core);
  const allRef = [...existing, ...nativeModels];
  const entry: ModelsJsonEntry = {
    id: proxy.id,
    name: proxy.displayName ? `${proxy.displayName} (Copilot)` : proxy.id,
    reasoning: off.reasoning ?? tpl?.reasoning ?? false,
    input: resolveEntryInput(off.vision, tpl),
    contextWindow: core.largest(off.context, core.familyContext({ id: proxy.id }, allRef, api), tpl?.contextWindow),
    maxTokens: core.largest(off.output, tpl?.maxTokens),
    cost: { ...ZERO_COST },
    api,
  };
  if (tpl?.thinkingLevelMap) entry.thinkingLevelMap = cloneObj(tpl.thinkingLevelMap);
  if (api === "anthropic-messages") {
    entry.baseUrl = providerBaseUrl.replace(/\/v1\/?$/i, "").replace(/\/+$/, "");
  }
  if (tpl?.compat) entry.compat = cloneObj(tpl.compat);
  return entry;
}

export function mergeCopilotModels(params: {
  proxyModels: readonly ProxyModelItem[];
  officialRows: readonly OfficialEntry[];
  nativeIds: ReadonlySet<string>;
  allDisabled: boolean;
  existingModels: readonly ModelsJsonEntry[];
  nativeModels: readonly { id: string; api?: string; contextWindow?: number; maxTokens?: number }[];
  providerBaseUrl: string;
  core: CatalogCore;
}): { models: ModelsJsonEntry[]; added: number; removed: number; changed: boolean } {
  const { proxyModels, officialRows, nativeIds, allDisabled, existingModels, nativeModels, providerBaseUrl, core } =
    params;
  const officialById = new Map(officialRows.map((r) => [r.id, r]));
  const existingById = new Map(existingModels.map((m) => [m.id, m]));
  const allRef = [...existingModels, ...nativeModels];
  const next: ModelsJsonEntry[] = [];

  for (const proxy of proxyModels) {
    const off = officialById.get(proxy.id);
    if (!off) continue;
    const prev = existingById.get(proxy.id);
    if (!off.picker && !nativeIds.has(proxy.id) && !prev) continue;
    const entry = prev
      ? mergeExistingEntry(prev, off, allRef, core)
      : buildNewEntry(proxy, off, providerBaseUrl, existingModels, nativeModels, core);
    if (entry) next.push(entry);
  }

  if (!next.length && !allDisabled) throw new Error("过滤后没有可用模型，已中止且未修改 models.json");

  const nextIds = new Set(next.map((m) => m.id));
  const added = next.filter((m) => !existingById.has(m.id)).length;
  const removed = existingModels.filter((m) => !nextIds.has(m.id)).length;
  const changed = JSON.stringify(existingModels) !== JSON.stringify(next);
  return { models: next, added, removed, changed };
}

export function writeModelsWithBackup(modelsFile: string, originalRaw: string, nextDoc: unknown): void {
  const backupFile = `${modelsFile}.bak`;
  const tmpFile = `${modelsFile}.tmp.${randomUUID()}`;
  fs.writeFileSync(backupFile, originalRaw, "utf8");
  try {
    fs.writeFileSync(tmpFile, `${JSON.stringify(nextDoc, null, 2)}\n`, "utf8");
    fs.renameSync(tmpFile, modelsFile);
  } catch (err) {
    fs.rmSync(tmpFile, { force: true });
    throw err;
  }
}

function providerIdsOf(list: readonly ModelInfo[], provider: string): Set<string> {
  return new Set(list.filter((m) => m.provider === provider).map((m) => m.id));
}

function deltaResult(
  provider: string,
  reqId: string | undefined,
  before: readonly ModelInfo[],
  after: readonly ModelInfo[],
): ModelRefreshResult {
  const prevIds = providerIdsOf(before, provider);
  const nextIds = providerIdsOf(after, provider);
  let added = 0;
  let removed = 0;
  for (const id of nextIds) if (!prevIds.has(id)) added += 1;
  for (const id of prevIds) if (!nextIds.has(id)) removed += 1;
  return { type: "models.refresh.result", provider, reqId, ok: true, added, removed, count: nextIds.size };
}

async function refreshOfficialCache(
  deps: Required<Pick<ModelRefreshDepsInner, "agentDir" | "loadCore" | "loadNative">>,
  signal: AbortSignal,
) {
  const agentDir = deps.agentDir();
  const cred = readGithubCredential(agentDir);
  if (!cred) throw new Error("未登录 GitHub Copilot，请先登录后再刷新");
  const [core, native] = await Promise.all([deps.loadCore(), deps.loadNative()]);
  const key = core.credentialCacheKey(cred);
  if (!key) throw new Error("GitHub Copilot 登录凭据无效，请重新登录");
  const official = await core.fetchOfficialCatalog(native, cred, signal);
  const cacheFile = core.catalogCachePath(agentDir, key);
  await fsp.mkdir(path.dirname(cacheFile), { recursive: true, mode: 0o700 });
  await core.writeCatalogCache(cacheFile, official.snapshot, signal);
  return { core, native, official };
}

interface ModelRefreshDepsInner {
  agentDir: () => string;
  env: () => NodeJS.ProcessEnv;
  fetchImpl: typeof fetch;
  loadCore: () => Promise<CatalogCore>;
  loadNative: () => Promise<NativeCopilotProvider>;
  syncWatch: () => void;
  currentModels: () => ModelInfo[];
  reloadCatalog: () => Promise<ModelInfo[]>;
}

async function runCopilotSync(
  deps: ModelRefreshDepsInner,
  reqId: string | undefined,
  signal: AbortSignal,
): Promise<ModelRefreshResult> {
  const modelsFile = path.join(deps.agentDir(), "models.json");
  if (!fs.existsSync(modelsFile)) throw new Error("未找到 models.json，无法刷新 copilot");
  const originalRaw = fs.readFileSync(modelsFile, "utf8");
  const doc = JSON.parse(originalRaw) as Record<string, unknown>;
  const providers = isRecord(doc.providers) ? doc.providers : null;
  const copilotCfg = providers && isRecord(providers.copilot) ? providers.copilot : null;
  if (!copilotCfg || typeof copilotCfg.baseUrl !== "string" || !copilotCfg.baseUrl.trim()) {
    throw new Error("models.json 中未配置 copilot.baseUrl");
  }
  const apiKey = resolveApiKey(copilotCfg.apiKey, deps.env());
  const existingModels = Array.isArray(copilotCfg.models) ? (copilotCfg.models as ModelsJsonEntry[]) : [];

  // 先确认原生 Copilot 登录与官方目录，失败则立即中止，不向代理发带鉴权请求也不改动 models.json。
  const { core, native, official } = await refreshOfficialCache(deps, signal);
  const proxyModels = await fetchProxyModels(copilotCfg.baseUrl, apiKey, deps.fetchImpl, signal);
  const merged = mergeCopilotModels({
    proxyModels,
    officialRows: official.rawRows,
    nativeIds: official.nativeIds,
    allDisabled: official.allDisabled,
    existingModels,
    nativeModels: native.getModels(),
    providerBaseUrl: copilotCfg.baseUrl,
    core,
  });
  if (merged.changed) {
    const nextDoc = {
      ...doc,
      providers: {
        ...providers,
        copilot: { ...copilotCfg, models: merged.models },
      },
    };
    writeModelsWithBackup(modelsFile, originalRaw, nextDoc);
    deps.syncWatch();
  }
  await deps.reloadCatalog();
  return {
    type: "models.refresh.result",
    provider: "copilot",
    reqId,
    ok: true,
    added: merged.added,
    removed: merged.removed,
    count: merged.models.length,
    upToDate: !merged.changed,
  };
}

interface ModelsProviderSnapshot {
  raw: string;
  doc: Record<string, unknown>;
  providers: Record<string, unknown>;
  cfg: Record<string, unknown> & { baseUrl: string };
  models: CustomCatalogEntry[];
}

/** models 里可能混入非对象 / 无 id 的无效元素：只取可用的条目参与合并与统计。 */
function modelEntriesOf(raw: unknown): CustomCatalogEntry[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((m): m is CustomCatalogEntry => isRecord(m) && typeof m.id === "string" && m.id.trim() !== "");
}

function readModelsProvider(file: string, provider: string): ModelsProviderSnapshot | null {
  if (!fs.existsSync(file)) return null;
  const raw = fs.readFileSync(file, "utf8");
  let doc: unknown;
  try {
    doc = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(doc) || !isRecord(doc.providers)) return null;
  const providers = doc.providers;
  const cfg = providers[provider];
  if (!isRecord(cfg) || typeof cfg.baseUrl !== "string" || !cfg.baseUrl.trim()) return null;
  return { raw, doc, providers, cfg: { ...cfg, baseUrl: cfg.baseUrl }, models: modelEntriesOf(cfg.models) };
}

/**
 * 自定义 / 本地供应商（models.json 里带 baseUrl 的 provider）：向上游 `/models` 拉最新清单并同步
 * 回 models.json。返回 null 表示该供应商不在 models.json 里（或没有 baseUrl），交回旧的重读目录逻辑。
 * 上游失败时抛出，不改 models.json 与 .bak。
 */
async function runCustomProviderSync(
  deps: ModelRefreshDepsInner,
  provider: string,
  reqId: string | undefined,
  signal: AbortSignal,
): Promise<ModelRefreshResult | null> {
  const modelsFile = path.join(deps.agentDir(), "models.json");
  const first = readModelsProvider(modelsFile, provider);
  if (!first) return null;
  const apiKey = resolveUpstreamKey(first.cfg.apiKey, deps.env());
  const upstream = await fetchUpstreamModels(first.cfg.baseUrl, apiKey, deps.fetchImpl, signal);
  // 请求期间 models.json 可能被其它供应商的刷新或外部改过：写回前重读，只替换本 provider 的 models 列表。
  const latest = readModelsProvider(modelsFile, provider);
  if (!latest) throw new Error("models.json 在刷新期间已变更，未写回");
  const merged = mergeUpstreamCatalog(latest.models, upstream);
  if (merged.changed) {
    const nextDoc = {
      ...latest.doc,
      providers: {
        ...latest.providers,
        [provider]: { ...latest.cfg, models: merged.models },
      },
    };
    writeModelsWithBackup(modelsFile, latest.raw, nextDoc);
    deps.syncWatch();
  }
  await deps.reloadCatalog();
  return {
    type: "models.refresh.result",
    provider,
    reqId,
    ok: true,
    added: merged.added,
    removed: merged.removed,
    count: merged.models.length,
    upToDate: !merged.changed,
  };
}

export function createModelRefresher(raw: ModelRefresherDeps) {
  const deps: ModelRefreshDepsInner = {
    agentDir: raw.agentDir ?? piAgentDir,
    env: raw.env ?? (() => process.env),
    fetchImpl: raw.fetchImpl ?? globalThis.fetch,
    loadCore: raw.loadCore ?? defaultLoadCore,
    loadNative: raw.loadNative ?? (() => defaultLoadNative(raw.cli ?? "")),
    syncWatch: raw.syncWatch ?? (() => undefined),
    currentModels: raw.currentModels ?? (() => []),
    reloadCatalog: raw.reloadCatalog,
  };
  const inFlight = new Set<string>();

  return {
    async refresh(
      provider: string,
      reqId?: string,
      signal = new AbortController().signal,
    ): Promise<ModelRefreshResult> {
      const target = String(provider ?? "").trim();
      if (!target) return { type: "models.refresh.result", provider: target, reqId, ok: false, error: "缺少供应商 id" };
      if (inFlight.has(target)) {
        return {
          type: "models.refresh.result",
          provider: target,
          reqId,
          ok: false,
          error: "该供应商正在刷新中，请稍候",
        };
      }
      inFlight.add(target);
      try {
        if (target === "copilot") return await runCopilotSync(deps, reqId, signal);
        const before = deps.currentModels();
        if (target === "github-copilot") {
          await refreshOfficialCache(deps, signal);
        } else {
          const synced = await runCustomProviderSync(deps, target, reqId, signal);
          if (synced) return synced;
        }
        const after = await deps.reloadCatalog();
        return deltaResult(target, reqId, before, after);
      } catch (err) {
        const msg = String((err as { message?: string })?.message ?? err);
        return { type: "models.refresh.result", provider: target, reqId, ok: false, error: msg };
      } finally {
        inFlight.delete(target);
      }
    },
  };
}

interface CatalogSocket {
  readyState: number;
  send(data: string): void;
}

function shouldSendFast(prev: { sig: string; full: boolean } | undefined, fastSig: string, resend?: boolean): boolean {
  return Boolean(fastSig) && !prev?.full && (Boolean(resend) || prev?.sig !== fastSig);
}

function sendIfOpen(socket: CatalogSocket, payload: unknown): void {
  if (socket.readyState === 1) socket.send(JSON.stringify(payload));
}

function pushSummaryLine(fastCount: number, fullCount: number, failed: readonly string[]): string {
  const err = failed.length ? ` / 失败 ${failed.join("；")}` : "";
  return `catalog: fast ${fastCount} / full ${fullCount}${err}`;
}

export function createCatalogHub(opts: {
  cli: string;
  modelsFast(force?: boolean): Promise<ModelInfo[]>;
  models(force?: boolean): Promise<ModelInfo[]>;
  clients(): Iterable<CatalogSocket>;
  log(line: string): void;
  watchModels(onChange: () => void): { sync(): void };
}) {
  const sigOf = (list: ModelInfo[]): string =>
    list
      .map(
        (m) =>
          `${m.provider}/${m.id}|${m.name}|${m.contextWindow ?? ""}|${(m.levels ?? []).join(",")}|${m.supportsImages ? 1 : 0}`,
      )
      .join("\n");
  const sent = new WeakMap<CatalogSocket, { sig: string; full: boolean }>();
  let latest: ModelInfo[] = [];

  const push = async (socket: CatalogSocket, req: { resend?: boolean; bustCache?: boolean } = {}): Promise<void> => {
    const failed: string[] = [];
    const take = (err: unknown): ModelInfo[] => {
      const msg = String((err as { message?: string })?.message ?? err);
      failed.push(msg);
      opts.log(`catalog: ${msg}`);
      return [];
    };
    const fast = await opts.modelsFast(req.bustCache).catch(take);
    const fastSig = fast.length ? sigOf(fast) : "";
    if (shouldSendFast(sent.get(socket), fastSig, req.resend)) {
      sent.set(socket, { sig: fastSig, full: false });
      sendIfOpen(socket, { type: "catalog", models: fast, phase: "fast" });
    }
    const full = await opts.models(req.bustCache).catch(take);
    const fullSig = full.length ? sigOf(full) : "";
    if (fullSig) {
      latest = full;
      const changed = sent.get(socket)?.sig !== fullSig;
      sent.set(socket, { sig: fullSig, full: true });
      if (changed) sendIfOpen(socket, { type: "catalog", models: full, phase: "full" });
    }
    if (!fast.length && !full.length) {
      sendIfOpen(socket, {
        type: "catalog",
        models: [],
        error: failed[0] ?? "pi 没返回任何模型（可能还没登录任何 provider）",
      });
    }
    opts.log(pushSummaryLine(fast.length, full.length, failed));
  };

  const broadcast = (bustCache: boolean): void => {
    for (const client of opts.clients()) void push(client, { bustCache });
  };
  const watch = opts.watchModels(() => broadcast(true));
  const refresher = createModelRefresher({
    cli: opts.cli,
    syncWatch: () => watch.sync(),
    currentModels: () => latest,
    reloadCatalog: async () => {
      await opts.modelsFast(true).catch(() => []);
      const full = await opts.models(true);
      if (full.length) latest = full;
      broadcast(false);
      return full;
    },
  });

  return {
    push,
    broadcast,
    syncWatch: () => watch.sync(),
    refresh: (provider: string, reqId?: string) => refresher.refresh(provider, reqId),
  };
}
