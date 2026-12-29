export interface CatalogModel {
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
  compat?: Record<string, unknown>;
  thinkingLevelMap?: Record<string, unknown>;
}

export interface CatalogCredential {
  type: string;
  refresh?: string;
  access?: string;
  expires?: number;
  authMode?: "exchange" | "direct";
  apiBase?: string;
  enterpriseUrl?: string;
  availableModelIds?: string[];
  availableClassifierModelIds?: string[];
}

export interface CatalogEntry {
  id: string;
  endpoints: string[];
  context?: number;
  output?: number;
  vision?: boolean;
  reasoning?: boolean;
  picker: boolean;
  enabled: boolean;
}

export interface CatalogSnapshot {
  at: number;
  entries: CatalogEntry[];
}

export interface CatalogProvider {
  id: string;
  auth?: {
    oauth?: {
      name?: string;
      isSubscription?: boolean;
      login?: (...args: unknown[]) => Promise<unknown>;
      refresh?: (c: CatalogCredential, signal: AbortSignal) => Promise<CatalogCredential>;
      toAuth(c: CatalogCredential): Promise<{ apiKey: string; baseUrl: string }>;
    };
  };
  getModels(): readonly CatalogModel[];
  getAllModels?(): readonly CatalogModel[];
  filterModels?: (models: readonly CatalogModel[], credential?: CatalogCredential) => readonly CatalogModel[];
  filterAllModels?: (models: readonly CatalogModel[], credential?: CatalogCredential) => readonly CatalogModel[];
  refreshModels?(ctx: {
    credential?: CatalogCredential;
    allowNetwork: boolean;
    force?: boolean;
    signal: AbortSignal;
    publish(change: { update(): void }): Promise<boolean>;
  }): Promise<void>;
}

export interface OfficialCatalogResult {
  rawRows: CatalogEntry[];
  snapshot: CatalogSnapshot;
  nativeIds: Set<string>;
  allDisabled: boolean;
}

export const PROTOCOL_BY_ENDPOINT: Map<string, string>;
export function positive(n: unknown): number | undefined;
export function parseCatalogEntry(value: unknown): CatalogEntry[];
export function largest(...values: (number | undefined)[]): number | undefined;
export function stripModelVersions(id: string): string;
export function familyContext(
  row: { id: string },
  models: readonly { id: string; api?: string; contextWindow?: number }[],
  api: string,
): number | undefined;
export function resolveModel(row: CatalogEntry, chat: readonly CatalogModel[]): CatalogModel[];
export function credentialCacheKey(c?: CatalogCredential): string | undefined;
export function catalogCachePath(agentDir: string, key: string): string;
export function restoreCachedCatalog(
  agentDir: string,
  chat: readonly CatalogModel[],
): { key: string; models: CatalogModel[] } | undefined;
export const COPILOT_DIRECT_REFRESH_MS: number;
export const COPILOT_BASE_HEADERS: Record<string, string>;
export function normalizeCopilotDomain(raw?: string): string;
export function copilotUserApiBase(enterpriseUrl?: string): string;
export function safeCopilotApiBase(rawUrl: unknown, enterpriseUrl?: string): string | undefined;
export function isDirectExchangeRejection(err: unknown): boolean;
export function resolveCopilotDirectAuth(
  credential: CatalogCredential & { refresh: string },
  opts?: { signal?: AbortSignal; fetchImpl?: typeof fetch; now?: number },
): Promise<{ credential: CatalogCredential; apiBase: string; login?: string; body: Record<string, unknown> }>;
export function wrapCopilotOAuth<
  T extends { toAuth(c: CatalogCredential): Promise<{ apiKey: string; baseUrl: string }> },
>(nativeOAuth: T, opts?: { fetchImpl?: typeof fetch }): T;
export function fetchOfficialCatalog(
  native: CatalogProvider,
  credential: CatalogCredential,
  signal: AbortSignal,
): Promise<OfficialCatalogResult>;
export function readCachedCatalog(path: string): Promise<CatalogSnapshot | undefined>;
export function writeCatalogCache(path: string, snapshot: CatalogSnapshot, signal?: AbortSignal): Promise<void>;
export function loadOrRefreshCatalog(
  path: string,
  ctx: { allowNetwork: boolean; force?: boolean; signal: AbortSignal },
  fetchRows: () => Promise<CatalogSnapshot>,
): Promise<CatalogSnapshot | undefined>;
