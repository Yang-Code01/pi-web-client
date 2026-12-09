/**
 * 局域网市场的筛选与分批的**纯逻辑**（D552）：分类 / 类型 / 只看已安装 / 搜索 / 排序 / 持久化。
 *
 * 与画界面分开是为了能在 node 里单测（`web/tests/lan-market-query-unit.mjs`）：这一份不 import
 * `chat.ts`（那里有 DOM 依赖），界面那半边在 `lan-market-filter.ts`。
 *
 * 原始说明：局域网市场的筛选与分批（D552，界面取原型 C：左侧竖排筛选栏 + 右侧行列表）。
 *
 * 为什么是独立模块：`ext-manager.ts` 已在 `size-budget.json` 里登记（只许变小），而这一栏的
 * 筛选状态机 + 三块控件本身就有几百行；`ExtManager` 只负责把条目与「点一下要重画」交给这里。
 *
 * 分类按 `category` 的**第一段**取一级值（`公司/售后/Jira` → `公司`）：发布表单的 category 是
 * 发布者自由填的字符串，实际数据多数只有一段；真正写得细的交给搜索框，不再往竖栏里塞几十颗胶囊。
 *
 * 状态只存本机 `localStorage`，不动 `market.list` 回包、不动协议（D552）。
 */
import type { LanMarketItem } from "./ext-manager.ts";

export type LanSort = "at" | "name" | "size" | "publisher";

export type LanMarketType = "skill" | "extension" | "mcp" | "e2e";

export interface LanFilter {
  /** 选中的一级分类；空数组 = 全部。 */
  cats: string[];
  /** 类型单选；空串 = 全部。 */
  type: "" | LanMarketType;
  installed: boolean;
  q: string;
  sort: LanSort;
}

/** D552：一批 30 条，不做虚拟滚动（`web/src` 里没有列表虚拟化的先例）。 */
export const LAN_PAGE = 30;

/** 筛选栏的持久化键。前缀跟插件市场那几颗（`pi.pluginMarket.*`）一致。 */
const KEY = "pi.lanMarket.filter";

/**
 * 筛选栏的类型与排序。`label` 存的是**中文原文**，用的时候再过 `tr()`：模块加载时 `bootLang()`
 * 还没跑，直接把 `tr()` 写在这里会永远停在中文（D110；`web/src/e2e/panel.ts` 的 `RESULT_KEY` 同理）。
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
  return { cats: [], type: "", installed: false, q: "", sort: "at" };
}

/** 读回上次的筛选；坏 JSON / 非本机写入的值一律退回默认，不让一个脏值把列表清空。 */
export function readLanFilter(): LanFilter {
  const base = emptyLanFilter();
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<LanFilter> | null;
    if (!raw || typeof raw !== "object") return base;
    return {
      // 空串是「未分类」那一档：别当假值剔掉，否则刷新页面后筛选会静默变成「全部」。
      cats: Array.isArray(raw.cats) ? raw.cats.filter((x): x is string => typeof x === "string") : [],
      type: LAN_TYPES.some((t) => t.id === raw.type) ? raw.type! : "",
      installed: raw.installed === true,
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

/** 命中判据：名称 + 描述 + 发布者 + 分类（D552 右侧搜索框的口径）。 */
function matches(it: LanMarketItem, q: string): boolean {
  if (!q) return true;
  // 行上显示的是 `publisher.slice(0, 8)`（节点 id），所以它也得能搜到。
  const hay = [it.name, it.id, it.description, it.nickname, it.hostname, it.publisher, it.category]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return hay.includes(q);
}

/**
 * 只按「分类以外」的维度过滤（类型 / 只看已安装 / 关键字）。
 * 分类胶囊的条数要用它：把类型切到「回归用例」后，「公司 (12)」得变成「公司 (0)」，
 * 否则点下去列表直接空，用户以为数据丢了。
 */
export function filterExceptCats(items: LanMarketItem[], f: LanFilter): LanMarketItem[] {
  const q = f.q.trim().toLowerCase();
  return items.filter((it) => {
    if (f.installed && !it.installed) return false;
    if (f.type && it.type !== f.type) return false;
    return matches(it, q);
  });
}

/** 筛选 + 排序；返回新数组，调用方拿它做分批。 */
export function applyLanFilter(items: LanMarketItem[], f: LanFilter): LanMarketItem[] {
  const out = filterExceptCats(items, f).filter((it) => !f.cats.length || f.cats.includes(topCat(it.category)));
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
