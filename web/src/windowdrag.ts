/**
 * 窗口的「拖走」（D536）：按住顶栏把整扇窗挪到别处，位置记在 `pi.dialogGeom` 的 `l` / `t`。
 *
 * 从 `dialoggeom.ts` 拆出来只为体积（那边已经贴着八百行的线）。这一份只管**位置**：抓手那半
 * （宽高）仍在 `dialoggeom.ts` 里，两边写的是同一条记忆，所以**合并写、不整条覆盖**。
 *
 * 单位与 `dialoggeom.ts` 一致，全是**布局 px**：`l` / `t` 是面板左上角相对遮罩左上角的偏移，除以
 * 面板自己的缩放（`#app` 的字号倍率、`.st-console` 的 `--st-zoom`）。遮罩与面板的缩放不一定相等，
 * 所以「量出来」和「写进去」都要过面板的那一份。
 */

import { clampNum, dragFloat } from "./floatwin.ts";
import { tr } from "./i18n/index.ts";

/** `pi.dialogGeom` 里一条记录（与 `dialoggeom.ts` 的 `Geom` 同形）。 */
export interface WindowGeomLike {
  w?: number;
  h?: number;
  l?: number;
  t?: number;
}

export interface WindowDragOpts {
  panel: HTMLElement;
  /** 这扇窗的遮罩（`l` / `t` 的原点）。 */
  back: HTMLElement;
  /** 面板自己的缩放：量 rect、换算偏移都用它。 */
  scale: () => number;
  /** 窄屏或最大化：这一下拖 / 挪不算数（位置已经被摘掉了，再写就是凭空写 inline）。 */
  blocked: () => boolean;
  /** 只表示「最大化期间」：那时候连「复原」都不该清记忆。 */
  frozen: () => boolean;
  /** 几何缓存失效（动手前一帧都要调一次，见 `dialoggeom.ts` 的 `newTick`）。 */
  tick: () => void;
  load: () => WindowGeomLike | null;
  save: (geom: WindowGeomLike) => void;
  clear: () => void;
  /** 重新铺一遍尺寸与位置（忘了位置之后要它把窗放回样式表给的地方）。 */
  reapply: () => void;
  /** 位置动过之后：抓手贴回面板角上（`dialoggeom.ts` 的 `place`）。 */
  onMove: () => void;
}

export interface WindowDragHandle {
  setPos: (l: number, t: number) => void;
  clearPos: () => void;
  applyPos: () => void;
  savePos: () => void;
  /** 只忘位置（双击顶栏 / 顶栏上按 Enter）。 */
  resetPos: () => void;
  /** 关窗时摘掉顶栏观察器（不调也不会拖坏，只是白留一个 MutationObserver）。 */
  dispose: () => void;
}

/**
 * 窗顶那条「拖动条」的候选：先认已知家族的标题栏类名，认不出来就用面板的第一个子元素
 * （`findHead` 里还有两道排除：本身是交互控件、或者是个滚动正文容器）。
 * `:scope >` 是刻意的：窗里嵌着别的 `.sheet`（分支工作台里的详情卡那类）时，别把里层的标题栏拖走。
 */
const HEAD_SEL = [
  ":scope > .sheet-head",
  ":scope > .rv-sheet-head",
  ":scope > .st-head",
  ":scope > .mc-head",
  ":scope > .jc-head",
  ":scope > header",
].join(", ");

/**
 * 顶栏里「按下去算它自己」的东西：按钮、链接、输入框、页签。双击、Enter、拖动都要让开。
 * 顶栏本身不是控件，所以它自己要接事件 —— 不能用 `<button>` 那种「整个顶栏就是一个按钮」的写法。
 */
const HEAD_IGNORE = "button, a, input, textarea, select, [contenteditable='true'], [role='tab']";

/**
 * 按在顶栏的控件上这一下就归它。`Element` 而不是 `HTMLElement`：按钮里的 SVG 图标是
 * `SVGElement`，按在笔画上也是「这个按钮的」，双击不该顺手把整扇窗的位置复原（D530 回归）。
 */
export function onControl(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(HEAD_IGNORE) !== null;
}

/** 方向键各挪一步（Shift 把步子放大 4 倍；抓手与顶栏共用这一份）。 */
export const KEY_STEP: Readonly<Record<string, readonly [number, number]>> = {
  ArrowRight: [1, 0],
  ArrowLeft: [-1, 0],
  ArrowDown: [0, 1],
  ArrowUp: [0, -1],
};

/**
 * 这扇窗的顶栏；没有就 `null`（这扇窗不能拖）。
 *
 * 兜底那条要排除两类第一子元素：
 * - 按钮 / 输入框本身（按上去是点它，不是拖窗）；
 * - 自己会滚的容器（「正文排在最上面」的窗，按一下就跑整扇，比拖不动更糟）。
 * 也排除绝对定位的那几个（拖不了，动的是遮罩里的装饰）。
 */
export function findHead(panel: HTMLElement): HTMLElement | null {
  const named = panel.querySelector<HTMLElement>(HEAD_SEL);
  if (named) return named;
  const first = panel.firstElementChild;
  if (!(first instanceof HTMLElement)) return null;
  if (first.matches("button, a, input, textarea, select, [contenteditable]")) return null;
  const cs = getComputedStyle(first);
  if (cs.overflowY === "auto" || cs.overflowY === "scroll") return null;
  if (cs.position === "absolute" || cs.position === "fixed") return null;
  return first;
}

/**
 * 记过位置的窗改成遮罩里的**绝对定位**（`left/top` 布局 px）：居中的窗自己走、贴底的抽屉也随之
 * 由 inline 值说了算。没拖过的窗一个字节都不碰 —— 位置仍归样式表（D536）。
 *
 * `left` 的量法是 `(面板 rect - 遮罩 rect) ÷ 面板缩放`：遮罩与面板的缩放不一定相等（控制台式宿主，
 * 遮罩吃 `--ui-scale`、面板自己吃 `--st-zoom`），而 `left` 是按**面板自己的**缩放渲染的。
 */
function positionTools(opts: WindowDragOpts): Omit<WindowDragHandle, "dispose"> {
  const { panel, back } = opts;
  /** 钉宽时写进去的 inline 值（`null` = 没钉过）；只有它还等于我们写的那个才摘掉。 */
  let pinnedWidth: string | null = null;

  const setPos = (l: number, t: number): void => {
    panel.classList.add("win-moved");
    opts.tick();
    const s = opts.scale();
    const br = back.getBoundingClientRect();
    const w = panel.offsetWidth;
    const h = panel.offsetHeight;
    // 夹在视口里，但只夹显示、不写盘（D536）：换回大屏时位置还在原来的地方。
    const minL = -br.left / s;
    const minT = -br.top / s;
    const maxL = (window.innerWidth - br.left) / s - w;
    const maxT = (window.innerHeight - br.top) / s - h;
    panel.style.position = "absolute";
    panel.style.margin = "0";
    panel.style.right = "auto";
    panel.style.bottom = "auto";
    // 全宽的窗靠遮罩的网格 stretch 撑开，绝对定位之后 `width:auto` 变成「贴着内容的宽」——
    // 拖一下就窄一圈（还窄得不落盘，重开又变回去）。把当时的宽钉住，位置换了、宽一点不动（D536）。
    // 只钉「本来没有显式宽」的：用户拉过抓手的窗已经有 inline 宽，别去覆盖它。
    if (!panel.style.width) {
      panel.style.width = `${w}px`;
      pinnedWidth = panel.style.width;
    }
    panel.style.left = `${Math.round(clampNum(l, minL, Math.max(minL, maxL)))}px`;
    panel.style.top = `${Math.round(clampNum(t, minT, Math.max(minT, maxT)))}px`;
  };

  /** 把 inline 位置摘干净，位置交回样式表（居中 / 贴底）。 */
  const clearPos = (): void => {
    if (!panel.classList.contains("win-moved")) return;
    panel.classList.remove("win-moved");
    panel.classList.remove("win-enter");
    for (const prop of ["position", "margin", "left", "top", "right", "bottom"]) {
      panel.style.removeProperty(prop);
    }
    if (pinnedWidth !== null && panel.style.width === pinnedWidth) panel.style.removeProperty("width");
    pinnedWidth = null;
  };

  /** 把记过的位置铺回去；没记过就交还样式表。 */
  const applyPos = (): void => {
    const geom = opts.load();
    if (geom?.l === undefined || geom?.t === undefined) {
      clearPos();
      return;
    }
    // 落过位置的窗在打开的这一刻淡入（不位移）；拖第一下的时候不能再淡一次，所以这个类只在这里加。
    panel.classList.add("win-enter");
    setPos(geom.l, geom.t);
  };

  /** 把当前位置写进记忆（尺寸那一半由 `dialoggeom.ts` 的 `save()` 管，两边合并写）。 */
  const savePos = (): void => {
    if (!panel.classList.contains("win-moved")) return;
    opts.tick();
    const s = opts.scale();
    const br = back.getBoundingClientRect();
    const pr = panel.getBoundingClientRect();
    opts.save({
      ...(opts.load() ?? {}),
      l: Math.round((pr.left - br.left) / s),
      t: Math.round((pr.top - br.top) / s),
    });
  };

  /** 只忘位置（双击顶栏 / 顶栏上按 Enter）：大小留着 —— 两支「复原」各管一半（D536）。 */
  const resetPos = (): void => {
    if (opts.frozen()) return;
    const geom = opts.load();
    if (!geom || (geom.l === undefined && geom.t === undefined)) return;
    if (geom.w === undefined && geom.h === undefined) opts.clear();
    else opts.save({ w: geom.w, h: geom.h });
    opts.reapply();
  };

  return { setPos, clearPos, applyPos, savePos, resetPos };
}

/** 按下顶栏 -> 挪窗；双击 / Enter 忘位置；Alt+方向键细调。 */
function wireHead(head: HTMLElement, pos: Omit<WindowDragHandle, "dispose">, opts: WindowDragOpts): void {
  const { panel, back } = opts;
  head.classList.add("win-head-drag");
  head.tabIndex = 0;
  head.setAttribute("aria-label", tr("窗口顶栏：按住拖动窗口，方向键移动，回车复原位置"));
  // 顶栏里的按钮 / 搜索框按下去是它们自己的事（`dragFloat` 也跳过它们）。
  head.addEventListener("dblclick", (ev) => {
    if (onControl(ev.target)) return;
    pos.resetPos();
  });
  head.addEventListener("keydown", (ev) => {
    // 焦点在顶栏的按钮上时，Enter 是那个按钮的 —— 不能既吞掉它的点击又顺手抹了位置。
    if (onControl(ev.target)) return;
    if (ev.key === "Enter") {
      ev.preventDefault();
      pos.resetPos();
      return;
    }
    // 只认 Alt+方向键：普通方向键在顶栏里是中间那块内容的（页签 / 列表），不能抢。
    if (!ev.altKey || opts.blocked()) return;
    const [ux, uy] = KEY_STEP[ev.key] ?? [0, 0];
    if (!ux && !uy) return;
    ev.preventDefault();
    ev.stopPropagation();
    const step = ev.shiftKey ? 64 : 16;
    opts.tick();
    const s = opts.scale();
    const br = back.getBoundingClientRect();
    const pr = panel.getBoundingClientRect();
    pos.setPos((pr.left - br.left) / s + ux * step, (pr.top - br.top) / s + uy * step);
    pos.savePos();
    opts.onMove();
  });
  dragFloat(
    head,
    panel,
    "move",
    (box, dx, dy) => {
      // 窄屏 / 最大化期间不挪：按下去时还没进拖动分支（窄屏的变化可能就在拖动前一刻）。
      if (opts.blocked()) return;
      opts.tick();
      const s = opts.scale();
      const br = back.getBoundingClientRect();
      // `box` 是视口系的（rect ÷ 面板缩放），`back` 的原点要减掉 —— 选人浮层的遮罩不是从 (0,0) 开始的。
      pos.setPos(box.l + dx - br.left / s, box.t + dy - br.top / s);
      opts.onMove();
    },
    {
      scale: () => opts.scale(),
      inset: () => 0,
      pin: false,
      save: pos.savePos,
      ignore: HEAD_IGNORE,
    },
  );
}

/**
 * 装好这扇窗的拖动。
 *
 * 顶栏**不是接线那一刻就必须在**：邮箱与 Jira 的外壳先建、顶栏由之后的 `render()` 才画出来，
 * 而且每次重画整个换掉（旧顶栏连同监听一起没了）。所以这里挂一个观察器，顶栏一出现 / 一换新
 * 就重新接一遍 —— 否则那两扇窗永远拖不动（用户 2026-12-06 报的「邮箱、Jira 拖不动」）。
 *
 * 没有顶栏的窗只是白挂一个观察器：不写盘、不动位置；关窗时由 `dispose()` 摘掉。
 */
export function attachWindowDrag(opts: WindowDragOpts): WindowDragHandle {
  const pos = positionTools(opts);
  /** 接过的那一个：同一元素不重复接（重复接 = 一次拖动跑两遍）。 */
  const wired = new WeakSet<HTMLElement>();
  const sync = (): void => {
    const head = findHead(opts.panel);
    if (!head || wired.has(head)) return;
    wired.add(head);
    wireHead(head, pos, opts);
  };
  sync();
  const mo = new MutationObserver(sync);
  mo.observe(opts.panel, { childList: true });
  return { ...pos, dispose: () => mo.disconnect() };
}
