/**
 * 局域网市场 · 发布弹窗来源收藏的页面侧控制器。
 *
 * 真数据在桥接端 `<state>/market/favorites.json`（走 `market.favorites.get` / `market.favorites.set` 帧）；
 * 这里只持页面这一份：点星标先本地反转生效（不等回包），桥回包再全量校准。
 * git 仓库目录的仓名集合跟着 `market.list` 回包刷新，供发布面板「git 发布」芯片用。
 */
import type { LanMarketItem } from "./ext-manager.ts";
import type { LanMarketSource } from "./lan-market-publish-ops.ts";
import type { LanPublishModalHandle, LanPublishSources } from "./lan-publish-form.ts";
import { gitRepoNamesFromItems } from "./lan-publish-filter.ts";

export interface LanPublishFavoritesHost {
  send: (frame: Record<string, unknown>) => void;
  reqId: () => string;
  modal: () => LanPublishModalHandle | null;
  onChanged?: () => void;
}

const SCOPE_ORDER: Record<string, number> = { project: 0, global: 1, user: 1, other: 2 };

export function marketFavKey(it: Pick<LanMarketItem, "publisher" | "id">): string {
  return `market:${it.publisher}:${it.id}`;
}

function normPath(p: string): string {
  return p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

function sourceListForType(type: LanMarketItem["type"], sources: LanPublishSources): LanMarketSource[] {
  if (type === "skill") return sources.skills;
  if (type === "extension") return sources.extensions;
  if (type === "mcp") return sources.mcp;
  return [];
}

/** 按「当前项目 > 全局 > 其他项目」解析与市场条目匹配的本地候选来源。 */
export function resolveLocalSourcesForItem(it: LanMarketItem, sources: LanPublishSources): LanMarketSource[] {
  const list = sourceListForType(it.type, sources);
  if (it.installed && it.installedPath) {
    const want = normPath(it.installedPath);
    const exact = list.find((s) => normPath(s.path) === want);
    if (exact) return [exact];
    return [
      {
        id: it.id,
        name: it.name || it.id,
        description: it.description,
        path: it.installedPath,
        scope: "global",
        kind: it.type,
      },
    ];
  }
  if (!it.localExists) return [];
  const idLow = it.id.trim().toLowerCase();
  const nameLow = (it.name || it.id).trim().toLowerCase();
  return list
    .filter((s) => {
      const sid = s.id.trim().toLowerCase();
      const sname = s.name.trim().toLowerCase();
      return sid === idLow || sname === idLow || sname === nameLow;
    })
    .sort((a, b) => (SCOPE_ORDER[a.scope] ?? 9) - (SCOPE_ORDER[b.scope] ?? 9));
}

/** 精确联动规则：账本 installedPath 优先；否则仅在同名本地副本恰好唯一时联动 kind:path。 */
export function linkedFavKeysForItem(it: LanMarketItem, sources: LanPublishSources): string[] {
  if (it.type === "e2e") return [];
  if (it.installed && it.installedPath) return [`${it.type}:${it.installedPath}`];
  if (!it.installed && it.localExists) {
    const copies = resolveLocalSourcesForItem(it, sources);
    if (copies.length === 1) return [`${it.type}:${copies[0].path}`];
  }
  return [];
}

export class LanPublishFavorites {
  private readonly h: LanPublishFavoritesHost;
  private keys: string[] = [];
  private loaded = false;
  /** git 仓库目录的仓名（小写），发布面板拿来判「git 发布」。 */
  gitRepos: ReadonlySet<string> = new Set();

  constructor(h: LanPublishFavoritesHost) {
    this.h = h;
  }

  keySet(): ReadonlySet<string> {
    return new Set(this.keys);
  }

  /** 打开发布弹窗时拉一次桥端收藏名单。 */
  load(): void {
    this.loaded = true;
    this.h.send({ type: "market.favorites.get", reqId: this.h.reqId() });
  }

  ensureLoaded(): void {
    if (!this.loaded) this.load();
  }

  /** 点星标：先本地反转，再带 `on` 写给桥（幂等，连点不打架）。 */
  toggle(key: string): void {
    const next = new Set(this.keys);
    const on = !next.has(key);
    if (on) next.add(key);
    else next.delete(key);
    this.apply([...next]);
    this.h.send({ type: "market.favorites.set", reqId: this.h.reqId(), key, on });
  }

  isItemFavorited(it: LanMarketItem, sources: LanPublishSources): boolean {
    const cur = new Set(this.keys);
    if (cur.has(marketFavKey(it))) return true;
    return linkedFavKeysForItem(it, sources).some((k) => cur.has(k));
  }

  toggleItem(it: LanMarketItem, sources: LanPublishSources): void {
    const key = marketFavKey(it);
    const linkedKeys = linkedFavKeysForItem(it, sources);
    const on = !this.isItemFavorited(it, sources);
    const targets = [key, ...linkedKeys];
    const next = on
      ? [...this.keys, ...targets.filter((t) => !this.keys.includes(t))]
      : this.keys.filter((k) => !targets.includes(k));
    this.apply(next);
    this.h.send({
      type: "market.favorites.set",
      reqId: this.h.reqId(),
      key,
      on,
      ...(linkedKeys.length ? { linkedKeys } : {}),
    });
  }

  /** 市场清单刷新后重算 git 仓名并通知弹窗。 */
  refreshGitRepos(items: readonly { type?: unknown; publisher?: unknown; id?: unknown }[]): void {
    this.gitRepos = gitRepoNamesFromItems(items);
    this.h.modal()?.updateGitRepos(this.gitRepos);
  }

  /** `market.favorites` 回包（读或切换的响应）：带 keys 且没报错就校准。 */
  onFrame(msg: Record<string, unknown>): void {
    const keys = Array.isArray(msg.keys) ? msg.keys.filter((k): k is string => typeof k === "string") : null;
    if (keys && !msg.error) this.apply(keys);
  }

  private apply(keys: readonly string[]): void {
    this.keys = [...keys];
    this.h.modal()?.updateFavorites(this.keys);
    this.h.onChanged?.();
  }
}
