/**
 * #121 标签行只画 N 个 + `＋N`；#124 加横向落点；#173 起顺序只有一份 `order`（左栏 / 标签行共用）；
 * #174 每一颗可见标签都能拖；#175 横条 ＋ 建的组
 * 直接进 `＋N` 时由 `newTabFold()` 报出它被收在第几行（提示用）。
 * 这里只做几何与集合运算（一份 order + 名额 + 当前组 → 可见标签 + 被折叠的组 + 拖动落点 + 松手后的
 * 新 order），碰不到 DOM —— 边界（当前组替最后一格、落点、原位松手）脱离页面就能核对。
 */

import { moveTo } from "./drag.ts";

/** 名额的兜底值：桥端没下发 `max`（旧桥 / 还没连上）时按 6 画。权威值在桥端 `Workspaces.max`。 */
export const TABS_DEFAULT = 6;

/** 名额的上下界，与桥 `setTabs()` 的接受范围 1–12 是同一对数（#176）。 */
export const TABS_MIN = 1;
export const TABS_MAX = 12;

/** 名额进页面先过这一道：步进器 / `ws.tabs` 都只认这个范围。 */
export function clampMax(next: number): number {
  return Math.min(TABS_MAX, Math.max(TABS_MIN, Math.trunc(next)));
}

export interface TabModel {
  /** 标签行依次画哪几组（组 id，顺序即显示顺序）。 */
  visible: string[];
  /** 收进 `＋N` 的组，仍是 order 里的相对顺序。 */
  more: string[];
}

export interface TabRowModel extends TabModel {
  /** 与父接口的差别：这里是成员里装不下的（多一道 `inRow` 过滤），含当前组。 */
  more: string[];
  /** 不在横条里、且没有临时占位的组（inRow=false），按 order 的相对顺序。 */
  offRow: string[];
  /** 当前组本身不在横条里：它仍占最后一格，但画虚线、名字划掉。 */
  currentOffRow: boolean;
}

/**
 * #276 横条成员模型：先按 `inRow` 过滤出成员，再在成员里取前 `max` 颗；当前组不在可见段里时
 * **占最后一格**（原第 `max` 颗退进 `more`），所以横条永远不超过名额。
 *
 * `members` 为 `null` / `undefined` 表示旧桥不认识 `inRow`：所有组都当成员，`offRow` 为空。
 * `offRow` 是 ＋N 右段「不在横条里」：被移出的当前组仍占最后一格，所以不在这一份里，
 * 由 `currentOffRow` 单独标出。
 */
export function rowModel(o: {
  order: readonly string[];
  max: number;
  current?: string;
  members?: readonly string[] | null;
}): TabRowModel {
  const max = Number.isFinite(o.max) ? Math.max(0, Math.trunc(o.max)) : 0;
  // 坏快照里的重复 id 只认第一次出现的那颗。
  const order: string[] = [];
  for (const id of o.order) if (!order.includes(id)) order.push(id);

  const memberSet = o.members == null ? null : new Set(o.members);
  const rowOrder = memberSet ? order.filter((id) => memberSet.has(id)) : order;
  const visible = rowOrder.slice(0, max);
  const current = o.current && order.includes(o.current) ? o.current : null;
  // 当前组是成员但排在名额之外，或干脆被移出了横条：两种情况都占最后一格。
  if (current && max > 0 && !visible.includes(current)) {
    visible.splice(Math.max(0, max - 1), 1, current);
  }

  const shown = new Set(visible);
  const more = rowOrder.filter((id) => !shown.has(id));
  // 当前组被移出后仍要占最后一格：它算 visible，不再进「不在横条里」那一段（否则 ＋N 会重复数）。
  const offRow = memberSet ? order.filter((id) => !memberSet.has(id) && !shown.has(id)) : [];
  return {
    visible,
    more,
    offRow,
    currentOffRow: current !== null && memberSet !== null && !memberSet.has(current),
  };
}

/**
 * 标签行画哪几颗（#173）：按 `order` 取前 `max` 颗；当前组不在其中时**占最后一格**，
 * 原来第 `max` 颗退进 `more`，所以横条永远不超过名额。
 * #276 起这只是全员都在横条里的旧视图；带成员过滤请用 `rowModel()`。
 */
export function tabModel(o: { order: readonly string[]; max: number; current?: string }): TabModel {
  const { visible, more } = rowModel({ ...o, members: null });
  return { visible, more };
}

/**
 * #175：刚从横条 ＋ 建出来的组，是不是已经收进了 ＋N。桥把新组追加到 `order` 末尾，末尾还放得下
 * 它就在横条上，返回 null；名额坐满时它直接进 `more`，返回 `more` 的条数（提示里的 N）。
 * 快照里根本没这颗（旧广播 / 已删）也当「没什么好说」，不给一句对不上的提示。
 */
export function newTabFold(
  order: readonly string[],
  max: number,
  id: string,
  members?: readonly string[] | null,
): number | null {
  const model = rowModel({ order, max, members });
  // #276：＋N 现在数的是「装不下 + 不在横条里」两段的总数。
  const folded = [...model.more, ...model.offRow];
  return folded.includes(id) ? folded.length : null;
}

/**
 * #478：刚建 / 刚定位的组落在哪 —— 横条第几颗、被收在 `＋N` 的第几条、还是压根不在横条里。
 * 排序的权威在桥端；这里只回答「照现在这份快照画出来，用户该去哪里找它」。
 */
export interface BirthReveal {
  /** `row` = 横条可见段；`more` = 名额装不下；`off` = 被移出横条（inRow=false）；`unknown` = 快照里没有。 */
  where: "row" | "more" | "off" | "unknown";
  /** `where="row"`：横条第几颗（1 起，与屏幕上数的一致）。 */
  row: number | null;
  /** `where="more" | "off"`：＋N 下拉里的第几条（1 起，含「不在横条里」那一段）。 */
  folded: number | null;
  /** ＋N 上的角标数字（与渲染同源，别在别处重算）。 */
  outside: number;
}

export function birthReveal(o: {
  order: readonly string[];
  max: number;
  current?: string;
  members?: readonly string[] | null;
  id: string;
}): BirthReveal {
  const model = rowModel({ order: o.order, max: o.max, current: o.current, members: o.members });
  const foldedIds = [...model.more, ...model.offRow];
  const outside = foldedIds.length;
  const row = model.visible.indexOf(o.id);
  if (row >= 0) return { where: "row", row: row + 1, folded: null, outside };
  const folded = foldedIds.indexOf(o.id);
  if (folded >= 0) {
    return { where: model.offRow.includes(o.id) ? "off" : "more", row: null, folded: folded + 1, outside };
  }
  return { where: "unknown", row: null, folded: null, outside };
}

/**
 * #177 组头「移到最前」：把 `id` 搬到 `order` 第一位，其余（含折叠组）相对位置不变。
 * `null` = 已经是最前 / 不在这份 order 里，调用方一个字都不用发。
 */
export function moveToFront(order: readonly string[], id: string): string[] | null {
  const at = order.indexOf(id);
  if (at <= 0) return null;
  return [id, ...order.slice(0, at), ...order.slice(at + 1)];
}

/** #124 横向落点：`x` 落在哪一颗标签、插在它前面还是后面。 */
export interface TabHit {
  id: string;
  side: "before" | "after";
}

/** 一颗标签在 viewport 里的横向占位。 */
export interface TabRect {
  id: string;
  left: number;
  right: number;
}

/**
 * #124 标签行的横向落点。`rects` 按左→右排，**拖动源自己要在调用前剔除**（不然它会一直吸住自己）。
 *
 * 左半 = before、右半 = after（正中线算右半）。第一颗之前贴第一颗的 before，最后一颗之后贴最后一颗
 * 的 after —— 拖出标签行也仍是「排到那一端」，和纵向 `hitTest()` 的「拖太远返回 null」不同：标签行
 * 只有一条轴，没有「拖到树外面」这回事。标签之间的空隙归右边那颗的 before，它和「左边那颗的
 * after」是同一个插入位，所以不必挑。
 */
export function tabHitTest(x: number, rects: TabRect[]): TabHit | null {
  if (!rects.length) return null;
  for (const r of rects) {
    if (x < r.left) return { id: r.id, side: "before" };
    if (x <= r.right) return { id: r.id, side: x < (r.left + r.right) / 2 ? "before" : "after" };
  }
  const last = rects[rects.length - 1];
  return { id: last.id, side: "after" };
}

/**
 * #174 松手后的新 order；`null` = 松在原处（落点就是它的现位置），一个字都不用发。
 *
 * 只在**可见段**里搬 `id` 一颗：折叠组没有 DOM，谁也不该把它们拖进来（#172 R14 / R21）。落点是可见段里的
 * 一颗（`tabHitTest()` 量的是画出来的标签，天然夹在 `[0, max-1]`），插位算完后把「重排过的可见段 +
 * 原封不动的折叠段」整份交回去。所以拖到最右端 = 排在可见段最后；替位组也能拖，拖完它就从「临时占
 * 最后一格」变成顺序里的一员，被它顶下去的那颗回 ＋N，横条不涨颗数（#172 R18）。拖拽只重排、不增删
 * （#118 R7）。#276 带了「不在横条里」的组时，再多交一份 `order`：成员的重排按原位置写回去，
 * 非成员的顺序一格都不动。
 */
export function tabReorder(
  model: TabModel,
  id: string,
  hit: TabHit | null,
  order?: readonly string[],
): string[] | null {
  if (!hit) return null;
  const at = model.visible.indexOf(id);
  const target = model.visible.indexOf(hit.id);
  if (at < 0 || target < 0 || target === at) return null;
  const next = moveTo(model.visible, id, (at < target ? target - 1 : target) + (hit.side === "after" ? 1 : 0));
  if (next.every((x, i) => x === model.visible[i])) return null;
  const offRow = "offRow" in model ? (model as TabRowModel).offRow : [];
  if (order && offRow.length) {
    // 只把可见段的新次序替换回原位置，不在横条里的组留在原格。
    const visible = new Set(model.visible);
    let cursor = 0;
    return order.map((x) => (visible.has(x) ? next[cursor++] : x));
  }
  return [...next, ...model.more];
}

/** #277 标签改名浮层的高度与贴边距（与 `.ws-tab-rename-input` 的 CSS 保持一致）。 */
export const TAB_RENAME_HEIGHT = 30;
const TAB_RENAME_GAP = 4;
const TAB_RENAME_EDGE = 8;
const TAB_RENAME_MIN_WIDTH = 160;

export interface TabRenameBox {
  left: number;
  top: number;
  width: number;
}

/**
 * #277 改名浮层贴在哪：以标签的视口矩形为锚，宽度至少 160px；右边 / 下边放不下就往回收，
 * 窄窗口先缩宽度，保证整只输入框留在视口里。返回的是 `position: fixed` 的坐标 —— 浮层挂在
 * `document.body` 上，不进标签行，所以不会把整行撑高或推走。
 */
export function tabRenameBox(
  anchor: { left: number; top: number; bottom: number; width: number },
  viewport: { width: number; height: number },
): TabRenameBox {
  const room = Math.max(0, viewport.width - TAB_RENAME_EDGE * 2);
  const width = Math.max(0, Math.min(Math.max(anchor.width, TAB_RENAME_MIN_WIDTH), room));
  const left = Math.max(TAB_RENAME_EDGE, Math.min(anchor.left, viewport.width - width - TAB_RENAME_EDGE));
  let top = anchor.bottom + TAB_RENAME_GAP;
  if (top + TAB_RENAME_HEIGHT > viewport.height - TAB_RENAME_EDGE)
    top = anchor.top - TAB_RENAME_GAP - TAB_RENAME_HEIGHT;
  top = Math.max(TAB_RENAME_EDGE, Math.min(top, viewport.height - TAB_RENAME_HEIGHT - TAB_RENAME_EDGE));
  return { left, top, width };
}
