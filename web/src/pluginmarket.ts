/**
 * 插件市场：主从详情界面（左清单 + 右详情）。
 *
 * 纯函数（分类 / 排序 / 搜索分层 / 计数）保留给单测与筛选菜单用；DOM 渲染从
 * `renderPluginMarket` 开始，骨架积木来自 ext-md.ts。
 */
import { tr } from "./i18n/index.ts";
import { createEl as el } from "./chat.ts";
import { mdBtn, mdEmpty, mdFilter, mdMenuGroup, mdNote, mdRoot, mdRow, mdSearch } from "./ext-md.ts";
import {
  CATEGORY_DEFS,
  categoriesOf,
  formatCount,
  howLabel,
  scopeLabel,
  type MarketDir,
  type MarketPackage,
  type MarketSort,
  type PluginItem,
  type PluginMarketActions,
  type PluginMarketState,
} from "./pluginmarket-shared.ts";
import { fillPluginDetail } from "./pluginmarket-detail.ts";

export type {
  MarketDir,
  MarketOp,
  MarketPackage,
  MarketSort,
  PluginDetailTab,
  PluginInstalledPkg,
  PluginItem,
  PluginLooseExt,
  PluginMarketActions,
  PluginMarketState,
} from "./pluginmarket-shared.ts";
export { categoriesOf, categoryLabel, formatCount } from "./pluginmarket-shared.ts";

export const FAVORITES_KEY = "pi.pluginMarket.favorites";
export const BLOCKED_KEY = "pi.pluginMarket.blocked";

/** Read a persisted name set; bad JSON is an empty set, never a crash. */
export function loadMarketSet(key: string): Set<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(key) ?? "[]") as unknown;
    return new Set(Array.isArray(raw) ? raw.map(String).filter(Boolean) : []);
  } catch {
    return new Set();
  }
}

export function saveMarketSet(key: string, set: Set<string>): void {
  try {
    localStorage.setItem(key, JSON.stringify([...set]));
  } catch {
    // Private mode / quota: the UI still works for this tab.
  }
}

/** 1.2m / 3257.3k / 483.9k — dshmarket's own short scale. */
export function sortPackages(items: MarketPackage[], sort: MarketSort, dir: MarketDir): MarketPackage[] {
  const mul = dir === "asc" ? 1 : -1;
  return [...items].sort((a, b) => {
    if (sort === "name") return mul * a.name.localeCompare(b.name);
    if (sort === "published") return mul * ((a.published ?? 0) - (b.published ?? 0));
    return mul * (a.monthly - b.monthly) || a.name.localeCompare(b.name);
  });
}

export function filterPackages(
  items: MarketPackage[],
  category: string,
  onlyInstalled: boolean,
  installed: Set<string>,
  blocked = new Set<string>(),
): MarketPackage[] {
  let list = items.filter((p) => !blocked.has(p.name));
  if (category !== "all") list = list.filter((p) => categoriesOf(p).includes(category));
  if (onlyInstalled) list = list.filter((p) => installed.has(p.name));
  return list;
}

/**
 * Search ranking, not a leaderboard: a cold package whose *name* matches the query has to come before a
 * popular one that merely mentions the word in its description (npm answers in download order, so
 * `rankSearchResults` is the only place relevance can win). Tiers, best first; the chosen sort only
 * orders *inside* a tier:
 *
 *   0 名字就是它 / 1 名字前缀 / 2 名字里含它 / 3 描述或关键词里含它 / 4 npm 因为别的原因返回了它
 *
 * Without a query this is just `sortPackages()`.
 */
export function rankSearchResults(
  items: MarketPackage[],
  query: string,
  sort: MarketSort,
  dir: MarketDir,
): MarketPackage[] {
  const q = query.trim().toLowerCase();
  if (!q) return sortPackages(items, sort, dir);
  const tiers: MarketPackage[][] = [[], [], [], [], []];
  for (const pkg of items) {
    const name = pkg.name.toLowerCase();
    const tail = name.split("/").pop() ?? name;
    const text = `${pkg.description ?? ""} ${(pkg.keywords ?? []).join(" ")}`.toLowerCase();
    const tier =
      name === q || tail === q
        ? 0
        : name.startsWith(q) || tail.startsWith(q)
          ? 1
          : name.includes(q)
            ? 2
            : text.includes(q)
              ? 3
              : 4;
    tiers[tier].push(pkg);
  }
  return tiers.flatMap((tier) => sortPackages(tier, sort, dir));
}

/** Deal items alternately into N columns, like dshmarket's Masonry. */
export function distributeColumns<T>(items: T[], columns: number): T[][] {
  const n = Math.max(1, Math.floor(columns) || 1);
  const buckets: T[][] = Array.from({ length: n }, () => []);
  items.forEach((item, i) => buckets[i % n].push(item));
  return buckets;
}

/** dshmarket's own formula: 2 columns normally, a third once every column can hold a full card. */
export function masonryColumns(width: number): number {
  if (width <= 680) return 1;
  return Math.min(3, Math.max(2, Math.floor((width + 10) / 290)));
}

// ------------------------------------------------------------------ view model

interface PluginList {
  items: PluginItem[];
  more: number;
}

function fmtClock(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function installedNameSet(state: PluginMarketState): Set<string> {
  const names = new Set(state.installed);
  for (const p of state.installedPkgs) if (p.name) names.add(p.name);
  return names;
}

function blockedPluginItems(state: PluginMarketState): PluginItem[] {
  const pkgs = new Map((state.items ?? []).map((p) => [p.name, p]));
  return [...state.blocked].sort().map((name) => {
    const pkg = pkgs.get(name) ?? null;
    const instPkg = state.installedPkgs.find((p) => p.name === name) ?? null;
    return { key: `blk:${name}`, name, pkg, instPkg, instExt: null, installed: !!instPkg, blocked: true };
  });
}

function appendInstalledOnly(
  out: PluginItem[],
  state: PluginMarketState,
  listed: Set<string>,
  pkgByName: Map<string, MarketPackage>,
): void {
  const q = state.query.trim().toLowerCase();
  for (const p of state.installedPkgs) {
    const name = p.name ?? p.source;
    if (listed.has(name) || state.blocked.has(name)) continue;
    if (q && !name.toLowerCase().includes(q)) continue;
    listed.add(name);
    const pkg = pkgByName.get(name) ?? null;
    out.push({ key: `inst:${p.source}`, name, pkg, instPkg: p, instExt: null, installed: true });
  }
  for (const x of state.installedExts) {
    const label = x.label || x.id;
    if (q && !`${label} ${x.id}`.toLowerCase().includes(q)) continue;
    out.push({ key: `ext:${x.id}`, name: label, pkg: null, instPkg: null, instExt: x, installed: true });
  }
}

function pluginItems(state: PluginMarketState): PluginList {
  if (state.showBlocked) return { items: blockedPluginItems(state), more: 0 };
  const catalog = filterPackages(
    state.items ?? [],
    state.category,
    state.onlyInstalled,
    installedNameSet(state),
    new Set(state.blocked),
  );
  let ranked = rankSearchResults(catalog, state.query, state.sort, state.dir);
  if (state.onlyFavorites) ranked = ranked.filter((p) => state.favorites.has(p.name));
  const visiblePkgs = ranked.slice(0, state.visible);
  const listed = new Set<string>();
  const items: PluginItem[] = visiblePkgs.map((pkg) => {
    listed.add(pkg.name);
    const instPkg = state.installedPkgs.find((p) => p.name === pkg.name || p.source === `npm:${pkg.name}`) ?? null;
    return {
      key: `pkg:${pkg.name}`,
      name: pkg.name,
      pkg,
      instPkg,
      instExt: null,
      installed: !!instPkg || state.installed.has(pkg.name),
    };
  });
  if (state.category === "all" && !state.onlyFavorites) {
    appendInstalledOnly(items, state, listed, new Map((state.items ?? []).map((p) => [p.name, p])));
  }
  return { items, more: Math.max(0, ranked.length - visiblePkgs.length) };
}

function itemSub(item: PluginItem): string {
  if (item.instPkg) return `${item.instPkg.version ?? "—"} · ${scopeLabel(item.instPkg.scope)}`;
  if (item.pkg) {
    return `${item.pkg.owner ?? item.pkg.publisher ?? "—"} · ${item.pkg.version} · ${formatCount(item.pkg.monthly)}`;
  }
  if (item.instExt) return `${howLabel(item.instExt.how)} · ${scopeLabel(item.instExt.scope)}`;
  return "";
}

function itemEnd(item: PluginItem): { text: string; tone?: "ok" | "warn" } | null {
  if (item.instPkg) {
    if (item.instPkg.disabled) return { text: tr("已停用"), tone: "warn" };
    if (item.instPkg.update) return { text: tr("可更新"), tone: "warn" };
    return { text: tr("已安装"), tone: "ok" };
  }
  if (item.instExt) {
    return item.instExt.enabled ? { text: tr("已启用"), tone: "ok" } : { text: tr("已停用"), tone: "warn" };
  }
  return item.installed ? { text: tr("已安装"), tone: "ok" } : null;
}

// ------------------------------------------------------------------ list head

function chipButton(label: string, on: boolean, onclick: () => void): HTMLButtonElement {
  const b = el("button", `md-chip${on ? " on" : ""}`, label);
  b.type = "button";
  b.onclick = onclick;
  return b;
}

function pluginFilterMenu(state: PluginMarketState, actions: PluginMarketActions): HTMLDetailsElement {
  const dirty = state.category !== "all" || state.onlyInstalled || state.onlyFavorites || state.showBlocked;
  return mdFilter(tr("筛选"), dirty, (menu) => {
    const total = state.items?.length ?? 0;
    const counts = new Map<string, number>();
    for (const pkg of state.items ?? []) {
      for (const id of categoriesOf(pkg)) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    const cats = [
      {
        label: `${tr("全部")} (${formatCount(total)})`,
        active: state.category === "all",
        onclick: () => actions.onCategory("all"),
      },
      ...CATEGORY_DEFS.map((def) => ({
        label: `${tr(def.label)} (${formatCount(counts.get(def.id) ?? 0)})`,
        active: state.category === def.id,
        onclick: () => actions.onCategory(def.id),
      })),
    ];
    menu.append(
      mdMenuGroup(tr("分类"), cats),
      mdMenuGroup(tr("排序字段"), [
        {
          label: tr("下载量"),
          active: state.sort === "downloads",
          onclick: () => actions.onSort("downloads", state.dir),
        },
        {
          label: tr("收录时间"),
          active: state.sort === "published",
          onclick: () => actions.onSort("published", state.dir),
        },
        { label: tr("名称"), active: state.sort === "name", onclick: () => actions.onSort("name", state.dir) },
      ]),
      mdMenuGroup(tr("排序方向"), [
        { label: tr("降序"), active: state.dir === "desc", onclick: () => actions.onSort(state.sort, "desc") },
        { label: tr("升序"), active: state.dir === "asc", onclick: () => actions.onSort(state.sort, "asc") },
      ]),
      mdMenuGroup(tr("操作"), [
        { label: tr("按来源安装…"), onclick: () => actions.onSelect("__source__") },
        { label: tr("刷新已装清单"), onclick: () => actions.onRefreshInventory() },
        { label: tr("刷新目录"), onclick: () => actions.onRefresh() },
        { label: tr("导出日志"), onclick: () => actions.onExportLog() },
      ]),
    );
  });
}

function pluginStamp(state: PluginMarketState): string {
  if (state.checking) return tr("检查版本中…");
  if (state.checkedAt != null) return tr("检查于 {p1}", { p1: fmtClock(state.checkedAt) });
  if (!state.inventoryReady) return tr("读取已安装…");
  if (state.packagesReady === false) return tr("读取中…");
  return "";
}

function buildPluginListHead(
  head: HTMLElement,
  state: PluginMarketState,
  actions: PluginMarketActions,
  count: number,
): void {
  const tools = el("div", "md-list-tools");
  tools.append(
    mdSearch(tr("搜索插件…"), state.query, (v) => actions.onQuery(v)),
    pluginFilterMenu(state, actions),
  );
  head.append(tools);
  const meta = el("div", "md-list-meta");
  const total = state.showBlocked ? tr("已屏蔽 {p1} 个", { p1: count }) : tr("共 {p1} 项", { p1: count });
  meta.append(el("span", "", total));
  const stamp = pluginStamp(state);
  if (stamp) meta.append(el("span", "", stamp));
  meta.append(el("span", "md-grow"));
  meta.append(chipButton(tr("只看已安装"), state.onlyInstalled, () => actions.onOnlyInstalled(!state.onlyInstalled)));
  meta.append(chipButton(tr("只看收藏"), state.onlyFavorites, () => actions.onOnlyFavorites(!state.onlyFavorites)));
  if (state.blocked.size) {
    meta.append(
      chipButton(tr("已屏蔽 {p1}", { p1: state.blocked.size }), state.showBlocked, () =>
        actions.onShowBlocked(!state.showBlocked),
      ),
    );
  }
  head.append(meta);
  if (!state.showBlocked && state.updates > 0) {
    const banner = el("div", "md-banner");
    banner.append(el("span", "", tr("有 {p1} 项可更新", { p1: state.updates })), el("span", "md-grow"));
    banner.append(
      mdBtn(tr("全部更新（{p1}）", { p1: state.updates }), { kind: "primary", onclick: () => actions.onUpdateAll() }),
    );
    head.append(banner);
  }
  if (state.showBlocked) head.append(mdNote(tr("被屏蔽的插件不会出现在列表和搜索结果里。")));
  if (state.error) head.append(mdNote(state.error, "danger"));
  if (state.moreRemote) head.append(mdNote(tr("npm 还有更多结果，加载更多会继续取。")));
}

// ------------------------------------------------------------------ entry

function pluginEmptyText(state: PluginMarketState): string {
  if (state.loading) return tr("正在加载插件目录…");
  if (state.error) return tr("插件目录加载失败");
  return tr("没有找到匹配的插件。");
}

function pluginListRow(item: PluginItem, active: boolean, onSelect: () => void): HTMLButtonElement {
  const end = itemEnd(item);
  return mdRow({
    active,
    iconName: item.instExt ? "layers" : "box",
    iconKind: item.instExt ? "ext" : "plugin",
    name: item.name,
    sub: itemSub(item),
    end: end?.text,
    endTone: end?.tone,
    title: item.name,
    onclick: onSelect,
  });
}

function fillPluginList(
  listBody: HTMLElement,
  items: PluginItem[],
  state: PluginMarketState,
  actions: PluginMarketActions,
  selected: PluginItem | null,
  sourceOpen: boolean,
): void {
  if (!items.length) {
    if (!state.showBlocked && !state.loading) listBody.append(mdEmpty(pluginEmptyText(state)));
    return;
  }
  for (const item of items) {
    const active = !sourceOpen && selected?.key === item.key;
    listBody.append(pluginListRow(item, active, () => actions.onSelect(item.key)));
  }
}

function pickPlugin(items: PluginItem[], selectedKey: string | null, sourceOpen: boolean): PluginItem | null {
  const hit = items.find((i) => i.key === selectedKey);
  if (hit) return hit;
  if (sourceOpen || !items.length) return null;
  return items[0];
}

export function renderPluginMarket(state: PluginMarketState, actions: PluginMarketActions): HTMLElement {
  const { root, listHead, listBody, listFoot, detail } = mdRoot();
  const { items, more } = pluginItems(state);
  const sourceOpen = state.selected === "__source__";
  const selected = pickPlugin(items, state.selected, sourceOpen);
  buildPluginListHead(listHead, state, actions, items.length);
  fillPluginList(listBody, items, state, actions, selected, sourceOpen);
  if (more > 0) {
    listFoot.append(mdBtn(tr("加载更多（还有 {p1} 个）", { p1: more }), { onclick: () => actions.onMoreRemote() }));
  }
  fillPluginDetail(detail, state, actions, selected, sourceOpen);
  return root;
}
