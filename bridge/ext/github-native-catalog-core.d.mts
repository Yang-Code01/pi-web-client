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
}

export interface CatalogCredential {
  type: string;
  refresh?: string;
  availableModelIds?: string[];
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
  auth?: { oauth?: { toAuth(c: CatalogCredential): Promise<{ apiKey: string; baseUrl: string }> } };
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
