import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
// pi injects this module at runtime; bridge does not install a second SDK.
interface Model {
  id: string;
  api: string;
}
type Filter = (models: readonly Model[], credential: unknown) => readonly Model[];
interface Provider {
  id: string;
  getModels(): readonly Model[];
  getAllModels?(): readonly Model[];
  filterModels?: Filter;
  filterAllModels?: Filter;
  refreshModels?(ctx: { credential?: unknown; publish(change: { update(): void }): Promise<boolean> }): Promise<void>;
}
interface ExtensionAPI {
  registerProvider(provider: Provider): void;
}

// Use only the IDs pi itself obtained during OAuth login/refresh. No token handling.
export default function install(pi: ExtensionAPI) {
  const providers = builtinProviders as () => Provider[];
  const native = providers().find((p) => p.id === "github-copilot");
  if (native?.refreshModels) return;
  if (!native?.filterModels || !native.filterAllModels || !native.getAllModels) return;
  const chat = native.getModels();
  const all = native.getAllModels();
  const known = new Set(all.map((m) => m.id));
  const family = (id: string) => id.replace(/\d+(?:\.\d+)?/g, "#");
  let extra = chat.slice(0, 0);
  function sync(credential: unknown) {
    const c = credential as { type?: string; availableModelIds?: unknown } | undefined;
    const ids = c?.type === "oauth" ? c.availableModelIds : undefined;
    if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string")) {
      extra = [];
      return;
    }
    extra = [...new Set<string>(ids)].flatMap((id) => {
      if (known.has(id) || !/^[a-z0-9.-]{1,100}$/.test(id)) return [];
      const matches = chat.filter((m) => family(m.id) === family(id));
      const base = matches.at(-1);
      if (!base || matches.some((m) => m.api !== base.api)) return [];
      return [{ ...base, id, name: `${id} (estimated)` }];
    });
  }
  function merge<T extends { id: string }>(models: readonly T[]) {
    const kept = models.filter((m) => known.has(m.id));
    return [...kept, ...extra];
  }
  pi.registerProvider({
    ...native,
    getModels: () => [...chat, ...extra],
    getAllModels: () => [...all, ...extra],
    filterModels(models, credential) {
      sync(credential);
      return native.filterModels!(merge(models), credential);
    },
    filterAllModels(models, credential) {
      sync(credential);
      return native.filterAllModels!(merge(models), credential);
    },
    async refreshModels(context) {
      await context.publish({ update: () => sync(context.credential) });
    },
  });
}
