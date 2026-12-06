/**
 * 内网通页面里那些居中弹窗的「拖顶栏挪位置 + 最大化 / 还原」。
 *
 * 用户 2026-12-06 报的：「内网通里面预览文件的 dialog 无法最大化，也无法拖动」。
 * 之前 `.modal` 只会 `left/top: 50%` + `translate(-50%,-50%)` 钉在屏幕正中 ——
 * 预览大图 / 长文本时既不能挪开挡住的东西，也不能铺满看细节。
 *
 * 拖动注意两点：
 * - 居中靠的是 `transform`，拖动必须先换成 `left/top` 的像素位置（`.moved`），
 *   否则每帧改 left 都会和 translate 叠加，窗会跳。
 * - 位置按视口夹住，窗口缩小后重新夹一遍，别把标题栏拖到屏幕外就再也抓不回来。
 *
 * 最大化交给样式表的 `.max`（铺满视口、去掉 max-height）；还原回到最大化前的位置。
 *
 * 2026-12-07 用户：内网通是主界面里的一扇 iframe 弹框，`.max` 只能铺满**这扇 iframe**，
 * 他要的是真全屏。所以带 `fullscreen: true` 的弹窗走 Fullscreen API（铺满整块屏幕，
 * 不受外层 iframe / 弹框限制），拿不到全屏权限（iframe 没 `allowfullscreen`、浏览器拒绝）
 * 时退回原来的 `.max`。全屏的进出以 `fullscreenchange` 为准 —— 按 Esc 由浏览器退出全屏，
 * 那条路径不经过按钮，状态也要跟着回来。
 */
import { tr } from "../i18n/index.ts";
import { ic } from "./icons.ts";

export interface ModalMove {
  isMax: () => boolean;
  toggleMax: () => void;
  dispose: () => void;
}

export interface ModalMoveOpts {
  /** 最大化时加的类；样式表据此铺满视口。 */
  maxClass?: string;
  /** 最大化按钮：状态变了要换图标与 title / aria-label。 */
  maxButton?: HTMLButtonElement;
  /** 最大化 = 真·全屏（Fullscreen API），而不是只铺满本视口；不可用时自动退回 `.max`。 */
  fullscreen?: boolean;
}

/** 顶栏里按在这类东西上时是它们在响应，不是拖窗。 */
const NO_DRAG = "button, a, input, textarea, select, [data-no-drag]";

/** 拖 / 夹时给视口留的边。 */
const MARGIN = 8;

/** 把窗口左上角夹回视口：拖出去 / 窗口变小之后标题栏还得抓得回来。 */
function clampToViewport(modal: HTMLElement, l: number, t: number): [number, number] {
  const maxL = Math.max(MARGIN, window.innerWidth - modal.offsetWidth - MARGIN);
  const maxT = Math.max(MARGIN, window.innerHeight - modal.offsetHeight - MARGIN);
  return [Math.min(Math.max(l, MARGIN), maxL), Math.min(Math.max(t, MARGIN), maxT)];
}

/**
 * 把「居中」落成具体的 left/top。
 * 没拖过的窗不写 inline 值 —— 样式表的居中 / 窄屏自适应仍然说了算。
 */
function pinToViewport(modal: HTMLElement, maxClass: string): void {
  if (modal.classList.contains("moved") || modal.classList.contains(maxClass)) return;
  const r = modal.getBoundingClientRect();
  const [l, t] = clampToViewport(modal, r.left, r.top);
  modal.style.left = `${l}px`;
  modal.style.top = `${t}px`;
  modal.classList.add("moved");
}

/** 最大化按钮的两副面孔：铺满 / 收回来。 */
function paintMaxButton(button: HTMLButtonElement | undefined, on: boolean): void {
  if (!button) return;
  const label = on ? tr("还原") : tr("最大化");
  button.title = label;
  button.setAttribute("aria-label", label);
  button.replaceChildren(ic(on ? "restore" : "maximize"));
}

/** 换一份 inline 位置：最大化期间摘掉，还原时铺回去。 */
function swapInlinePos(modal: HTMLElement, pos: { left: string; top: string } | null): void {
  modal.style.left = pos?.left ?? "";
  modal.style.top = pos?.top ?? "";
  modal.classList.toggle("moved", Boolean(pos?.left && pos?.top));
}

interface FullscreenCtl {
  enter: () => void;
  exit: () => void;
  dispose: () => void;
}

/** 退出全屏，且「已经不在全屏 / 浏览器拒绝」都当成功（Esc 与按钮两条路都走它）。 */
export function exitFullscreenQuietly(doc: Document): void {
  if (!doc.fullscreenElement) return;
  void doc.exitFullscreen().catch(() => undefined);
}

/**
 * 真·全屏那一套（Fullscreen API）：进出都收敛到 `applyMax`，所以点「还原」与按 Esc
 * 退出全屏（走 `fullscreenchange`）最后落到同一个状态。拿不到权限时原地退回铺满视口。
 */
function makeFullscreen(modal: HTMLElement, applyMax: (on: boolean) => void): FullscreenCtl {
  const doc = modal.ownerDocument;
  // 全屏是能力不是意愿：iframe 没被授予 allowfullscreen 时 `fullscreenEnabled` 就是 false。
  const enabled = doc.fullscreenEnabled;
  const onChange = (): void => {
    if (enabled) applyMax(doc.fullscreenElement === modal);
  };
  if (enabled) doc.addEventListener("fullscreenchange", onChange);

  return {
    enter: (): void => {
      // 被浏览器拒绝（权限策略 / 没有用户手势）就退回铺满视口，不要什么都不发生。
      if (enabled) void modal.requestFullscreen().catch(() => undefined);
      applyMax(true);
    },
    exit: (): void => {
      if (enabled && doc.fullscreenElement === modal) exitFullscreenQuietly(doc);
      applyMax(false);
    },
    dispose: (): void => {
      if (!enabled) return;
      doc.removeEventListener("fullscreenchange", onChange);
      // 关预览时人还在全屏里的话先退出来，不然整块屏幕还停在黑了的那一页。
      if (doc.fullscreenElement === modal) exitFullscreenQuietly(doc);
    },
  };
}

export function makeModalMovable(modal: HTMLElement, head: HTMLElement, opts: ModalMoveOpts = {}): ModalMove {
  const maxClass = opts.maxClass ?? "max";
  const maxButton = opts.maxButton;
  let drag: { id: number; dx: number; dy: number } | null = null;
  /** 最大化前的位置：还原时放回去（没拖过就是空，交回样式表的居中）。 */
  let saved: { left: string; top: string } | null = null;

  /** 只改视觉状态（类 + 位置 + 按钮）；全屏的进出在外面，这里两边都调它，所以必须幂等。 */
  const applyMax = (on: boolean): void => {
    if (modal.classList.contains(maxClass) === on) return;
    if (on) {
      saved = { left: modal.style.left, top: modal.style.top };
      modal.classList.add(maxClass);
      swapInlinePos(modal, null);
    } else {
      modal.classList.remove(maxClass);
      swapInlinePos(modal, saved?.left && saved?.top ? saved : null);
      saved = null;
    }
    paintMaxButton(maxButton, on);
  };

  const fs = opts.fullscreen === true ? makeFullscreen(modal, applyMax) : null;

  const toggleMax = (): void => {
    if (!fs) applyMax(!modal.classList.contains(maxClass));
    else if (modal.classList.contains(maxClass)) fs.exit();
    else fs.enter();
  };

  const onDown = (ev: PointerEvent): void => {
    if (ev.button !== 0 || modal.classList.contains(maxClass)) return;
    if ((ev.target as Element | null)?.closest(NO_DRAG)) return;
    pinToViewport(modal, maxClass);
    const r = modal.getBoundingClientRect();
    drag = { id: ev.pointerId, dx: ev.clientX - r.left, dy: ev.clientY - r.top };
    head.setPointerCapture(ev.pointerId);
    modal.classList.add("dragging");
    ev.preventDefault();
  };

  const onMove = (ev: PointerEvent): void => {
    if (drag?.id !== ev.pointerId) return;
    const [l, t] = clampToViewport(modal, ev.clientX - drag.dx, ev.clientY - drag.dy);
    modal.style.left = `${l}px`;
    modal.style.top = `${t}px`;
  };

  const endDrag = (ev: PointerEvent): void => {
    if (drag?.id !== ev.pointerId) return;
    drag = null;
    modal.classList.remove("dragging");
    if (head.hasPointerCapture(ev.pointerId)) head.releasePointerCapture(ev.pointerId);
  };

  const onDouble = (ev: MouseEvent): void => {
    if ((ev.target as Element | null)?.closest(NO_DRAG)) return;
    toggleMax();
  };

  /** 窗口变小后把窗夹回可视区（拖到右下的窗不该整扇跑到屏幕外）。 */
  const onResize = (): void => {
    if (modal.classList.contains(maxClass) || !modal.classList.contains("moved")) return;
    const [l, t] = clampToViewport(modal, modal.offsetLeft, modal.offsetTop);
    modal.style.left = `${l}px`;
    modal.style.top = `${t}px`;
  };

  head.classList.add("modal-drag");
  head.addEventListener("pointerdown", onDown);
  head.addEventListener("pointermove", onMove);
  head.addEventListener("pointerup", endDrag);
  head.addEventListener("pointercancel", endDrag);
  head.addEventListener("dblclick", onDouble);
  window.addEventListener("resize", onResize);
  paintMaxButton(maxButton, modal.classList.contains(maxClass));

  return {
    isMax: () => modal.classList.contains(maxClass),
    toggleMax,
    dispose: () => {
      fs?.dispose();
      head.removeEventListener("pointerdown", onDown);
      head.removeEventListener("pointermove", onMove);
      head.removeEventListener("pointerup", endDrag);
      head.removeEventListener("pointercancel", endDrag);
      head.removeEventListener("dblclick", onDouble);
      window.removeEventListener("resize", onResize);
      head.classList.remove("modal-drag");
    },
  };
}
