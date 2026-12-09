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
 *
 * 2026-12-08 用户：「PR 卡片的 dialog 不支持大小拖动，和整个 dialog 拖动」。这一份从此也管
 * **右下角那只抓手**（`resizable`）：与主界面窗口同一只 `.win-grip`（`wingrip.css`），拖它改宽高、
 * 双击 / Enter 复原。宽度高度只写 inline，样式表那套仍是最初的默认值；最大化期间收起来，
 * 还原时铺回去（跟位置一个待遇）。几何**不落盘**：内网通这一页与主界面不同源，`pi.dialogGeom`
 * 在那里是另一份存储，记了也读不回来（要记忆就另开一个键，别偷偷借主界面那条）。
 */
import { dragFloat } from "../floatwin.ts";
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
  /** 右下角那只改宽高的抓手（与主界面窗口同一只），默认不装。 */
  resizable?: boolean;
  /** 抓手的地板：再小就只剩标题栏了；比视口还大的那一半交给视口夹取。 */
  min?: readonly [number, number];
}

/** 顶栏里按在这类东西上时是它们在响应，不是拖窗。 */
const NO_DRAG = "button, a, input, textarea, select, [data-no-drag]";

/** 拖 / 夹时给视口留的边。 */
const MARGIN = 8;

/** 抓手的地板，与 `dialoggeom.ts` 的 `FLOOR_W` / `FLOOR_H` 同一套语义。 */
const MIN_SIZE: readonly [number, number] = [320, 240];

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

/** 最大化前手写的四个 inline 值（位置 + 宽高）：最大化期间全摘掉，还原时铺回去。 */
interface InlineBox {
  left: string;
  top: string;
  width: string;
  height: string;
}

/** 换一份 inline 几何：最大化期间摘掉，还原时铺回去。 */
function swapInlinePos(modal: HTMLElement, pos: InlineBox | null): void {
  modal.style.left = pos?.left ?? "";
  modal.style.top = pos?.top ?? "";
  modal.style.width = pos?.width ?? "";
  modal.style.height = pos?.height ?? "";
  modal.classList.toggle("moved", Boolean(pos?.left && pos?.top));
}

/**
 * 抓手拉出来的宽高：地板是调用方给的，天花板是**这扇窗从当前位置还能长多少**。
 *
 * 天花板不能按整幅视口算：拖过顶栏的窗位置写死在 `left/top` 上（顶栏那条路允许贴到右下角），
 * 按 `innerWidth - 16` 给宽度，右缘 / 下缘就直接伸出视口 —— 角上的抓手自己也跟着跑出去，
 * 只能再拖顶栏把它拽回来（评审打出来的）。没拖过的窗仍然居中，长多少两边各让一半，
 * 所以那种情况的上限才是整幅视口扣两边留白。
 */
function fitSize(modal: HTMLElement, w: number, h: number, min: readonly [number, number]): [number, number] {
  const r = modal.getBoundingClientRect();
  const moved = modal.classList.contains("moved");
  const availW = moved ? window.innerWidth - r.left - MARGIN : window.innerWidth - MARGIN * 2;
  const availH = moved ? window.innerHeight - r.top - MARGIN : window.innerHeight - MARGIN * 2;
  const maxW = Math.max(min[0], availW);
  const maxH = Math.max(min[1], availH);
  return [Math.min(Math.max(w, min[0]), maxW), Math.min(Math.max(h, min[1]), maxH)];
}

/** 抓手的键盘步：方向键各挪一格（Shift 把步子放大 4 倍），与 `windowdrag.ts` 那个 `KEY_STEP` 同义。 */
const GRIP_STEP: Readonly<Record<string, readonly [number, number]>> = {
  ArrowRight: [1, 0],
  ArrowLeft: [-1, 0],
  ArrowDown: [0, 1],
  ArrowUp: [0, -1],
};

interface ResizeCtl {
  grip: HTMLElement;
  dispose: () => void;
}

/**
 * 右下角那只抓手：拖它改宽高，双击 / Enter 复原成样式表的默认尺寸（位置不动）。
 * 与 `dialoggeom.ts` 那只共用视觉（`.win-grip` / `body.win-resizing` 由 `dragFloat` 挂），
 * 但**不借**那边的存盘与顶栏拖动：这一页与主界面不同源，而且拖动已经由本模块管着。
 */
function makeResizeGrip(modal: HTMLElement, min: readonly [number, number], maxClass: string): ResizeCtl {
  const grip = modal.ownerDocument.createElement("div");
  grip.className = "win-grip";
  grip.setAttribute("role", "separator");
  grip.tabIndex = 0;
  const label = tr("拖动调整窗口大小（双击复原）");
  grip.setAttribute("aria-label", label);
  grip.title = label;
  modal.classList.add("win-grip-panel");
  modal.append(grip);

  const apply = (w: number, h: number): void => {
    const [fw, fh] = fitSize(modal, w, h, min);
    modal.style.width = `${Math.round(fw)}px`;
    modal.style.height = `${Math.round(fh)}px`;
  };

  // `scale: () => 1`：内网通这一页没有 `#app` 的 zoom，量到的就是写进去的。
  dragFloat(grip, modal, "size", (box, dx, dy) => apply(box.w + dx, box.h + dy), {
    scale: () => 1,
    inset: () => 0,
    pin: false,
    save: () => undefined,
  });

  /** 复原 = 摘掉 inline 宽高（位置留着，两支「复原」各管一半）。 */
  const reset = (): void => {
    if (modal.classList.contains(maxClass)) return;
    modal.style.width = "";
    modal.style.height = "";
  };
  grip.addEventListener("dblclick", reset);
  // 键盘用户：Tab 到角上，方向键 ±16（Shift ±64），Enter 复原 —— 与主界面抓手同一套手法。
  grip.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      reset();
      return;
    }
    const dir = GRIP_STEP[ev.key];
    if (!dir) return;
    const step = ev.shiftKey ? 64 : 16;
    const [ux, uy] = dir;
    const dx = ux * step;
    const dy = uy * step;
    if (!dx && !dy) return;
    ev.preventDefault();
    ev.stopPropagation();
    if (modal.classList.contains(maxClass)) return;
    apply(modal.offsetWidth + dx, modal.offsetHeight + dy);
  });

  return {
    grip,
    dispose: () => {
      grip.remove();
      modal.classList.remove("win-grip-panel");
    },
  };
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

/**
 * 顶栏拖动 + 双击最大化 + 窗口变小夹回可视区；返回摘掉监听的函数。
 * 单独拆出来只为行数（`makeModalMovable` 凑一条 `max-lines-per-function`）。
 */
function wireDrag(modal: HTMLElement, head: HTMLElement, maxClass: string, toggleMax: () => void): () => void {
  let drag: { id: number; dx: number; dy: number } | null = null;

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
  return () => {
    head.removeEventListener("pointerdown", onDown);
    head.removeEventListener("pointermove", onMove);
    head.removeEventListener("pointerup", endDrag);
    head.removeEventListener("pointercancel", endDrag);
    head.removeEventListener("dblclick", onDouble);
    window.removeEventListener("resize", onResize);
    head.classList.remove("modal-drag");
  };
}

export function makeModalMovable(modal: HTMLElement, head: HTMLElement, opts: ModalMoveOpts = {}): ModalMove {
  const maxClass = opts.maxClass ?? "max";
  const maxButton = opts.maxButton;
  /** 最大化前的几何：还原时放回去（没拖过、没拉过就是空，交回样式表）。 */
  let saved: InlineBox | null = null;
  const resize = opts.resizable === true ? makeResizeGrip(modal, opts.min ?? MIN_SIZE, maxClass) : null;

  /** 只改视觉状态（类 + 位置 + 按钮）；全屏的进出在外面，这里两边都调它，所以必须幂等。 */
  const applyMax = (on: boolean): void => {
    if (modal.classList.contains(maxClass) === on) return;
    if (on) {
      saved = { left: modal.style.left, top: modal.style.top, width: modal.style.width, height: modal.style.height };
      modal.classList.add(maxClass);
      swapInlinePos(modal, null);
    } else {
      modal.classList.remove(maxClass);
      // 三个 inline 值一个都没有就整份交回样式表（占位的空字符串不算「铺过」）。
      const restore = saved && Object.values(saved).some(Boolean) ? saved : null;
      swapInlinePos(modal, restore);
      saved = null;
    }
    // 最大化期间抓手收起（铺满的窗没有「角」可拉）；还原时露回来。
    if (resize) resize.grip.hidden = on;
    paintMaxButton(maxButton, on);
  };

  const fs = opts.fullscreen === true ? makeFullscreen(modal, applyMax) : null;

  const toggleMax = (): void => {
    if (!fs) applyMax(!modal.classList.contains(maxClass));
    else if (modal.classList.contains(maxClass)) fs.exit();
    else fs.enter();
  };

  const unwireDrag = wireDrag(modal, head, maxClass, toggleMax);
  paintMaxButton(maxButton, modal.classList.contains(maxClass));

  return {
    isMax: () => modal.classList.contains(maxClass),
    toggleMax,
    dispose: () => {
      fs?.dispose();
      resize?.dispose();
      unwireDrag();
    },
  };
}
