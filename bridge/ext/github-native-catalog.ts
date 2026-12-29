import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  catalogCachePath,
  credentialCacheKey,
  fetchOfficialCatalog,
  loadOrRefreshCatalog,
  resolveModel,
  restoreCachedCatalog,
  wrapCopilotOAuth,
  type CatalogCredential,
  type CatalogModel,
  type CatalogProvider,
} from "./github-native-catalog-core.mjs";
import { requireInSubagents, type SessionKeys } from "./require-in-subagents.mjs";

const agentDirPath = () => process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");

// pi supplies the SDK at extension load time. Never persist request headers or credentials.
export type Provider = CatalogProvider;
interface Context {
  credential?: CatalogCredential;
  allowNetwork: boolean;
  force?: boolean;
  signal: AbortSignal;
  publish(change: { update(): void }): Promise<boolean>;
}
type Filter = (models: readonly CatalogModel[], credential?: CatalogCredential) => readonly CatalogModel[];
interface Registry {
  refresh(options: { providers: string[]; allowNetwork: boolean; signal: AbortSignal }): Promise<unknown>;
}
interface ExtensionAPI {
  on(
    event: "session_start",
    listener: (event: unknown, ctx: { modelRegistry: Registry; sessionManager: SessionKeys }) => Promise<void>,
  ): void;
  on(event: "session_shutdown", listener: () => void): void;
  registerProvider(provider: Provider): void;
}

export default function install(pi: ExtensionAPI) {
  const native = builtinProviders().find((p) => p.id === "github-copilot");
  if (native?.refreshModels || !native?.filterModels || !native.filterAllModels || !native.getAllModels) return;
  let active: { key: string; models: CatalogModel[] } | undefined = restoreCachedCatalog(
    agentDirPath(),
    native.getModels(),
  );
  function filter(
    models: readonly CatalogModel[],
    credential: CatalogCredential | undefined,
    original: Filter,
    fallback: () => readonly CatalogModel[],
  ) {
    if (!active) return original(models, credential);
    if (credentialCacheKey(credential) !== active.key) return original(fallback(), credential);
    return original(models, { ...credential!, availableModelIds: active.models.map((m) => m.id) });
  }
  let release: (() => void) | undefined;
  pi.on("session_shutdown", () => release?.());
  pi.on("session_start", async (_, ctx) => {
    release?.();
    release = await requireInSubagents(ctx.sessionManager, "pi-web-copilot-catalog", fileURLToPath(import.meta.url));
    await ctx.modelRegistry
      .refresh({ providers: [native.id], allowNetwork: true, signal: AbortSignal.timeout(5500) })
      .catch(() => undefined);
  });
  const wrappedAuth = native.auth?.oauth ? { ...native.auth, oauth: wrapCopilotOAuth(native.auth.oauth) } : native.auth;
  pi.registerProvider({
    ...native,
    auth: wrappedAuth,
    getModels: () => active?.models ?? native.getModels(),
    getAllModels: () =>
      active
        ? [...active.models, ...native.getAllModels!().filter((m) => m.type !== "chat" && m.type !== undefined)]
        : native.getAllModels!(),
    filterModels: (ms, c) => filter(ms, c, native.filterModels!, () => native.getModels()),
    filterAllModels: (ms, c) => filter(ms, c, native.filterAllModels!, () => native.getAllModels!()),
    async refreshModels(ctx: Context) {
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
      const file = catalogCachePath(agentDirPath(), key);
      await mkdir(dirname(file), { recursive: true, mode: 0o700 });
      const snapshot = await loadOrRefreshCatalog(file, ctx, async () => {
        const result = await fetchOfficialCatalog(native, c, ctx.signal);
        return result.snapshot;
      });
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
