/**
 * 局域网市场的筛选与分批的**纯逻辑**（D558）：分类 / 类型 / 只看已安装 / 搜索 / 排序 / 持久化。
 *
 * 与画界面分开是为了能在 node 里单测（`web/tests/lan-market-query-unit.mjs`）：这一份不 import
 * `chat.ts`（那里有 DOM 依赖），界面那半边在 `lan-market-filter.ts`。
 *
 * 原始说明：局域网市场的筛选与分批（D558，界面取原型 C：左侧竖排筛选栏 + 右侧行列表）。
 *
 * 为什么是独立模块：`ext-manager.ts` 已在 `size-budget.json` 里登记（只许变小），而这一栏的
 * 筛选状态机 + 三块控件本身就有几百行；`ExtManager` 只负责把条目与「点一下要重画」交给这里。
 *
 * 分类按 `category` 的**第一段**取一级值（`公司/售后/Jira` → `公司`）：发布表单的 category 是
 * 发布者自由填的字符串，实际数据多数只有一段；真正写得细的交给搜索框，不再往竖栏里塞几十颗胶囊。
 *
 * 状态只存本机 `localStorage`，不动 `market.list` 回包、不动协议（D558）。
 */
import { tr } from "./i18n/index.ts";
import { topoSortCases, type SuiteInfo } from "./e2e/order.ts";
import type { LanMarketItem } from "./ext-manager.ts";

export type LanSort = "at" | "name" | "size" | "publisher";

export type LanMarketType = "skill" | "extension" | "mcp" | "e2e";

export type LanQuickChip = "all" | "installed" | "updates" | "git" | "fav";

export const LAN_QUICK_CHIPS: readonly LanQuickChip[] = ["all", "installed", "updates", "git", "fav"];

export interface LanFilter {
  /** 选中的一级分类；空数组 = 全部。 */
  cats: string[];
  /** 类型单选；空串 = 全部。 */
  type: "" | LanMarketType;
  installed: boolean;
  /** 可选：只看已安装且有新版本的条目（兼容旧字段与持久化迁移）。 */
  onlyUpdates?: boolean;
  /** 互斥 5 颗快捷芯片：全部 / 已安装 / 可更新 / git / 收藏。 */
  chip?: LanQuickChip;
  q: string;
  sort: LanSort;
}

/** D558：一批 30 条，不做虚拟滚动（`web/src` 里没有列表虚拟化的先例）。 */
export const LAN_PAGE = 30;

/** 筛选栏的持久化键。前缀跟插件市场那几颗（`pi.pluginMarket.*`）一致。 */
const KEY = "pi.lanMarket.filter";

/**
 * 筛选栏的类型与排序。`label` 存的是**中文原文**，用的时候再过 `tr()`：模块加载时 `bootLang()`
 * 还没跑，直接把 `tr()` 写在这里会永远停在中文（D110；`web/src/e2e/runs.ts` 的 `RESULT_KEY` 同理）。
 */
export const LAN_TYPES: { id: "" | LanMarketType; label: string }[] = [
  { id: "", label: "全部" },
  { id: "skill", label: "技能" },
  { id: "extension", label: "扩展" },
  { id: "mcp", label: "MCP 服务" },
  { id: "e2e", label: "回归用例" },
];

/** 一个类型的显示名（中文原文，展示前过 `tr()`）。行上的标签与筛选栏同源，不两处各写一遍。 */
export function lanTypeLabel(t: LanMarketType): string {
  return LAN_TYPES.find((x) => x.id === t)?.label ?? t;
}

export const SORTS: { id: LanSort; label: string }[] = [
  { id: "at", label: "发布时间" },
  { id: "name", label: "名称" },
  { id: "size", label: "大小" },
  { id: "publisher", label: "发布者" },
];

export function emptyLanFilter(): LanFilter {
  return { cats: [], type: "", installed: false, chip: "all", q: "", sort: "at" };
}

/** 规范当前激活的互斥芯片；显式非 "all" 的 `chip` 优先，其次兼容旧 `onlyUpdates` / `installed`。 */
export function lanChipOf(f: LanFilter): LanQuickChip {
  if (f.chip && f.chip !== "all" && LAN_QUICK_CHIPS.includes(f.chip)) return f.chip;
  if (f.onlyUpdates) return "updates";
  if (f.installed) return "installed";
  return "all";
}

/** 切换互斥芯片并同步清理旧布尔字段，防止两套状态打架。 */
export function setLanChip(f: LanFilter, chip: LanQuickChip): void {
  f.chip = chip;
  f.installed = chip === "installed";
  f.onlyUpdates = chip === "updates";
}

function readChip(raw: Partial<LanFilter>): LanQuickChip {
  if (raw.chip && LAN_QUICK_CHIPS.includes(raw.chip)) return raw.chip;
  if (raw.onlyUpdates === true) return "updates";
  if (raw.installed === true) return "installed";
  return "all";
}

/** 读回上次的筛选；坏 JSON / 非本机写入的值一律退回默认，不让一个脏值把列表清空。 */
export function readLanFilter(): LanFilter {
  const base = emptyLanFilter();
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<LanFilter> | null;
    if (!raw || typeof raw !== "object") return base;
    const chip = readChip(raw);
    return {
      // 空串是「未分类」那一档：别当假值剔掉，否则刷新页面后筛选会静默变成「全部」。
      cats: Array.isArray(raw.cats) ? raw.cats.filter((x): x is string => typeof x === "string") : [],
      type: LAN_TYPES.some((t) => t.id === raw.type) ? raw.type! : "",
      installed: chip === "installed",
      ...(chip === "updates" ? { onlyUpdates: true } : {}),
      chip,
      q: typeof raw.q === "string" ? raw.q : "",
      sort: SORTS.some((s) => s.id === raw.sort) ? raw.sort! : "at",
    };
  } catch {
    return base;
  }
}

export function saveLanFilter(f: LanFilter): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(f));
  } catch {
    /* 隐私模式 / 配额：这一次照样能用，只是下次打开不记得 */
  }
}

/** `category` 的第一段。全角斜杠也算分隔符（发布表单里中文输入法常给这个）。 */
export function topCat(category: string): string {
  const seg = String(category ?? "")
    .split(/[/／]/)[0]
    ?.trim();
  return seg ?? "";
}

/** 一级分类 + 条数，按条数从多到少；没有分类的条目合成一颗「未分类」。 */
export function lanCategories(items: LanMarketItem[]): { name: string; n: number }[] {
  const counts = new Map<string, number>();
  for (const it of items) {
    const name = topCat(it.category);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  // 次级排序显式给 zh-Hans-CN：不写的话跟随系统区域设置，同一份数据在不同机器上顺序会不一样。
  return [...counts]
    .map(([name, n]) => ({ name, n }))
    .sort((a, b) => b.n - a.n || a.name.localeCompare(b.name, "zh-Hans-CN"));
}

/** 命中判据：名称 + 描述 + 发布者 + 分类（D558 右侧搜索框的口径）。 */
function matches(it: LanMarketItem, q: string): boolean {
  if (!q) return true;
  // 行上显示的是 `publisher.slice(0, 8)`（节点 id），所以它也得能搜到。
  const hay = [it.name, it.id, it.description, it.nickname, it.hostname, it.publisher, it.category]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return hay.includes(q);
}

function matchesChip(it: LanMarketItem, chip: LanQuickChip, isFav?: (it: LanMarketItem) => boolean): boolean {
  if (chip === "installed") return it.installed;
  if (chip === "updates") return it.installed && it.hasUpdate;
  if (chip === "git") return it.delivery === "git";
  if (chip === "fav") return Boolean(isFav?.(it));
  return true;
}

/**
 * 只按「分类以外」的维度过滤（互斥芯片 / 类型 / 关键字）。
 * 分类胶囊的条数要用它：把类型切到「回归用例」或切到「git」后，「公司 (12)」得跟着变，
 * 否则点下去列表直接空，用户以为数据丢了。
 */
export function filterExceptCats(
  items: LanMarketItem[],
  f: LanFilter,
  isFav?: (it: LanMarketItem) => boolean,
): LanMarketItem[] {
  const q = f.q.trim().toLowerCase();
  const chip = lanChipOf(f);
  return items.filter((it) => {
    if (!matchesChip(it, chip, isFav)) return false;
    if (f.type && it.type !== f.type) return false;
    return matches(it, q);
  });
}

/** 筛选 + 排序；返回新数组，调用方拿它做分批。 */
export function applyLanFilter(
  items: LanMarketItem[],
  f: LanFilter,
  isFav?: (it: LanMarketItem) => boolean,
): LanMarketItem[] {
  const out = filterExceptCats(items, f, isFav).filter((it) => !f.cats.length || f.cats.includes(topCat(it.category)));
  const byName = (a: LanMarketItem, b: LanMarketItem) => (a.name || a.id).localeCompare(b.name || b.id, "zh-Hans-CN");
  out.sort((a, b) => {
    if (f.sort === "name") return byName(a, b);
    if (f.sort === "size") return (b.size || 0) - (a.size || 0) || byName(a, b);
    if (f.sort === "publisher") {
      const pa = `${a.nickname || a.hostname}`.localeCompare(`${b.nickname || b.hostname}`, "zh-Hans-CN");
      return pa || byName(a, b);
    }
    return (b.at || 0) - (a.at || 0) || byName(a, b);
  });
  return out;
}

/* --------------------------------------------------------------- 回归用例那一页（D566） */

/** 局域网市场的三颗子页签（D566 / D571）：标签存中文原文，画的时候过 `tr()`。 */
export const LAN_SUBTABS: { id: "plugin" | "e2e" | "library"; label: string }[] = [
  { id: "plugin", label: "技能与插件" },
  { id: "e2e", label: "回归用例" },
  { id: "library", label: "我的用例库" },
];

/** 「技能与插件」那一页的类型档：回归用例挪去了它自己的子页，不再混在类型里（D566）。 */
export const LAN_PLUGIN_TYPES = LAN_TYPES.filter((t) => t.id !== "e2e");

/** 回归用例市场默认就有的两颗分类（D566）：jira 的用例、以及其他组。存中文原文，展示前过 `tr()`。 */
const E2E_CATS: { label: string }[] = [{ label: "jira" }, { label: "其他组" }];

export const E2E_DEFAULT_CATS: string[] = E2E_CATS.map((c) => c.label);

/** 没有分类的条目落在这一颗（存的是键，不是译文）。 */
const CAT_OTHER = E2E_DEFAULT_CATS[1];

/** 一条 e2e 条目落在哪颗分类：发布的人没选就落到「其他组」。**整段**比，不切第一段。 */
export function e2eCatOf(it: LanMarketItem): string {
  return String(it.category ?? "").trim() || CAT_OTHER;
}

/** 分类名怎么显示：默认那两颗过 `tr()`，别人自建的分类原样显示（那是用户数据）。 */
export function e2eCatLabel(name: string): string {
  return name === CAT_OTHER ? tr(name) : name;
}

/**
 * 回归用例那一页的分类：两颗默认分类永远在最前（0 条也显示），其余按条数接在后面。
 * 不做「只列已经有的」：一个新装的市场里 jira / 其他组 两颗胶囊就是入口，空了也得看得见。
 */
export function lanE2eCategories(items: LanMarketItem[]): { name: string; n: number }[] {
  const counts = new Map<string, number>();
  for (const it of items) counts.set(e2eCatOf(it), (counts.get(e2eCatOf(it)) ?? 0) + 1);
  const fixed = E2E_DEFAULT_CATS.map((name) => ({ name, n: counts.get(name) ?? 0 }));
  const rest = [...counts]
    .filter(([name]) => !E2E_DEFAULT_CATS.includes(name))
    .map(([name, n]) => ({ name, n }))
    .sort((a, b) => b.n - a.n || a.name.localeCompare(b.name, "zh-Hans-CN"));
  return [...fixed, ...rest];
}

/** 回归用例那一页的筛选：只有分类 / 关键字 / 排序（类型恒为 e2e，没有「只看已安装」）。 */
export interface LanE2eFilter {
  cats: string[];
  q: string;
  sort: LanSort;
}

export function emptyLanE2eFilter(): LanE2eFilter {
  return { cats: [], q: "", sort: "at" };
}

const E2E_KEY = "pi.lanMarket.e2eFilter";

export function readLanE2eFilter(): LanE2eFilter {
  const base = emptyLanE2eFilter();
  try {
    const raw = JSON.parse(localStorage.getItem(E2E_KEY) ?? "null") as Partial<LanE2eFilter> | null;
    if (!raw || typeof raw !== "object") return base;
    return {
      cats: Array.isArray(raw.cats) ? raw.cats.filter((x): x is string => typeof x === "string") : [],
      q: typeof raw.q === "string" ? raw.q : "",
      sort: SORTS.some((s) => s.id === raw.sort) ? raw.sort! : "at",
    };
  } catch {
    return base;
  }
}

export function saveLanE2eFilter(f: LanE2eFilter): void {
  try {
    localStorage.setItem(E2E_KEY, JSON.stringify(f));
  } catch {
    /* 隐私模式 / 配额：这一次照样能用，只是下次打开不记得 */
  }
}

/** 回归用例那一页的过滤 + 排序：类型恒 e2e，分类按整段名字比（不切斜杠）。 */
export function applyLanE2eFilter(items: LanMarketItem[], f: LanE2eFilter): LanMarketItem[] {
  const sorted = applyLanFilter(items, { cats: [], type: "e2e", installed: false, q: f.q, sort: f.sort });
  return f.cats.length ? sorted.filter((it) => f.cats.includes(e2eCatOf(it))) : sorted;
}

/** 回归用例市场三栏按 `(publisher, group)` 聚合后的用例组。 */
export interface LanMarketE2eGroup {
  key: string;
  group: string;
  publisher: string;
  publisherLabel: string;
  isMine: boolean;
  items: LanMarketItem[];
  suites: SuiteInfo[];
  installedCount: number;
  updatableCount: number;
  latestAt: number;
}

/** 一条市场回归用例归属的组名：优先读公告的 `e2e.group`，缺省退回分类名。 */
export function lanE2eGroupName(it: LanMarketItem): string {
  const g = it.e2e?.group?.trim() ?? "";
  return g || e2eCatOf(it);
}

function itemCaseName(it: LanMarketItem): string {
  const n = it.e2e?.name?.trim() ?? "";
  return n || it.name || it.id;
}

function sortMarketCases(items: LanMarketItem[]): LanMarketItem[] {
  const wrapped = items.map((item) => ({
    name: itemCaseName(item),
    suite: item.e2e?.suite?.trim() ?? "",
    dependsOn: item.e2e?.dependsOn ?? [],
    item,
  }));
  return topoSortCases(wrapped).map((w) => w.item);
}

function groupSuitesOf(items: LanMarketItem[]): SuiteInfo[] {
  if (!items.some((it) => Boolean(it.e2e?.suite?.trim()))) return [];
  const counts = new Map<string, number>();
  for (const it of items) {
    const s = it.e2e?.suite?.trim() ?? "";
    counts.set(s, (counts.get(s) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([suite, count]) => ({ suite, count }))
    .sort((a, b) => {
      if (!a.suite) return 1;
      if (!b.suite) return -1;
      return a.suite.localeCompare(b.suite, "zh-Hans-CN");
    });
}

/** 将回归用例市场条目按 `(publisher, group)` 聚合，组内按 `dependsOn` 拓扑排序。 */
export function lanE2eGroups(items: LanMarketItem[], selfNodeId: string | null): LanMarketE2eGroup[] {
  const map = new Map<string, LanMarketItem[]>();
  for (const it of items) {
    const group = lanE2eGroupName(it);
    const key = `${it.publisher}\u0000${group}`;
    const list = map.get(key) ?? [];
    list.push(it);
    map.set(key, list);
  }
  const out: LanMarketE2eGroup[] = [];
  for (const [key, list] of map) {
    const first = list[0];
    const group = lanE2eGroupName(first);
    const sorted = sortMarketCases(list);
    const who = first.nickname || first.hostname || first.publisher.slice(0, 8);
    out.push({
      key,
      group,
      publisher: first.publisher,
      publisherLabel: `${who} · ${first.publisher.slice(0, 8)}`,
      isMine: Boolean(selfNodeId && first.publisher === selfNodeId),
      items: sorted,
      suites: groupSuitesOf(sorted),
      installedCount: sorted.filter((x) => x.installed).length,
      updatableCount: sorted.filter((x) => x.installed && x.hasUpdate).length,
      latestAt: sorted.reduce((m, x) => Math.max(m, x.at || 0), 0),
    });
  }
  return out.sort((a, b) => b.latestAt - a.latestAt || a.group.localeCompare(b.group, "zh-Hans-CN"));
}

/** 取某一组在指定子组下的用例列表（`suite === null` 表示整组）。 */
export function lanE2eGroupCases(group: LanMarketE2eGroup, suite: string | null): LanMarketItem[] {
  if (suite === null) return group.items;
  return group.items.filter((it) => (it.e2e?.suite?.trim() ?? "") === suite);
}
