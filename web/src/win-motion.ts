/**
 * Dialog 的「从触发处缩放展开 / 缩回原处」（Zoom from source，D630）。
 *
 * **开关控制接管**：`setSourceZoomEnabled(true)` 才装上触发器监听与弹窗插入观察器；关掉时拆掉监听与
 * Observer，之后新开的窗不再写变量。已经写好 `data-win-zoom` 的窗不受中途拨开关影响（入场 / 退场动画
 * 只认这个属性，避免换 animation-name 重播）。
 *
 * 原理（只用 CSS 独立变换属性 `translate` / `scale`，不碰面板自身的 `transform`）：
 * - 入场 `mac-window-src-in` 与退场 `mac-window-src-out` 都读 `--win-tx / --win-ty / --win-s`。
 * - 源按钮按「**每一扇窗**」在入场时记进 WeakMap（`openSource`），退场重算它的实时位置缩回去 ——
 *   开窗后用户又点了弹窗里的其它按钮，关闭时也不会缩去别处。
 * - 触发器只认 `button, [role='button'], [role='menuitem'], [role='tab'], a[href], summary`；
 *   鼠标/触控点击记一次；键盘只在 Tab 后焦点停在这些控件上按 Enter/Space 才认作触发源；
 *   其它组合键快捷键会清掉旧 `lastTrigger`（避免弹窗沿用一个半小时前点过的按钮）。
 */
import type { SurfaceOpts } from "./modal.ts";

export const LOCAL_ENTER_SCALE = 0.92;
export const MIN_SOURCE_SCALE = 0.22;
export const MAX_SOURCE_SCALE = 0.85;
const VIEWPORT_MARGIN = 16;
const PREP_CLASS = "win-flip-prep";

export interface ZoomVars {
  tx: number;
  ty: number;
  scale: number;
  sourceCx: number | null;
  sourceCy: number | null;
}

interface SourceRect {
  cx: number;
  cy: number;
  w: number;
}
type WriteVars = (vars: ZoomVars) => void;

/** 每扇窗打开时的源按钮（WeakMap：窗摘掉自动回收）。 */
const openSource = new WeakMap<HTMLElement, HTMLElement>();
/** 入场是 source 模式的窗（退场时才重算源点；local 降级的不变）。 */
const sourceWindows = new WeakSet<HTMLElement>();

let lastTrigger: HTMLElement | null = null;
let lastKeyboardNav = false;
let listenersInstalled = false;
let observer: MutationObserver | null = null;

const cleanups = new Set<() => void>();

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

export function computeZoomVars(
  panelRect: { left: number; top: number; width: number; height: number },
  source: SourceRect | null,
): ZoomVars {
  if (!source || panelRect.width <= 0) {
    return { tx: 0, ty: 0, scale: LOCAL_ENTER_SCALE, sourceCx: null, sourceCy: null };
  }
  const scale = clamp(source.w / panelRect.width, MIN_SOURCE_SCALE, MAX_SOURCE_SCALE);
  return {
    tx: source.cx - (panelRect.left + panelRect.width / 2),
    ty: source.cy - (panelRect.top + panelRect.height / 2),
    scale,
    sourceCx: source.cx,
    sourceCy: source.cy,
  };
}

export function refineZoomVars(vars: ZoomVars, measuredCenter: { cx: number; cy: number }, zoomK: number): ZoomVars {
  const k = zoomK > 0 ? zoomK : 1;
  if (vars.sourceCx === null || vars.sourceCy === null) return vars;
  return {
    ...vars,
    tx: vars.tx + (vars.sourceCx - measuredCenter.cx) / k,
    ty: vars.ty + (vars.sourceCy - measuredCenter.cy) / k,
  };
}

function isTriggerUsable(el: HTMLElement | null): el is HTMLElement {
  // 正在退场（`.mac-leaving`）的旧面板里的按钮也算：连点两个按钮时新弹窗仍从刚点的那颗展开。
  if (!el?.isConnected) return false;
  if (el.matches(":disabled, [aria-disabled='true'], input, select, textarea")) return false;
  const r = el.getBoundingClientRect();
  if (r.width < 8 || r.height < 8) return false;
  const vw = window.innerWidth || document.documentElement.clientWidth || 0;
  const vh = window.innerHeight || document.documentElement.clientHeight || 0;
  return (
    r.right > VIEWPORT_MARGIN &&
    r.bottom > VIEWPORT_MARGIN &&
    r.left < vw - VIEWPORT_MARGIN &&
    r.top < vh - VIEWPORT_MARGIN
  );
}

function sourceFromElement(el: HTMLElement): SourceRect {
  const r = el.getBoundingClientRect();
  return { cx: r.left + r.width / 2, cy: r.top + r.height / 2, w: r.width };
}

const TRIGGER_SELECTOR = "button, [role='button'], [role='menuitem'], [role='tab'], a[href], summary";

function currentTrigger(): HTMLElement | null {
  return lastTrigger && isTriggerUsable(lastTrigger) ? lastTrigger : null;
}

function handleKeyDown(ev: KeyboardEvent): void {
  if (ev.key === "Tab") {
    lastKeyboardNav = true;
    return;
  }
  if ((ev.key === "Enter" || ev.key === " ") && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
    const active = document.activeElement;
    // 键盘激活只认 Tab 之后聚焦到的按钮类控件（input / textarea 里敲回车不算弹窗触发源）
    lastTrigger =
      lastKeyboardNav && active instanceof HTMLElement && active.matches(TRIGGER_SELECTOR) && isTriggerUsable(active)
        ? active
        : null;
    return;
  }
  // 其它快捷键（字母 / Ctrl / Meta 组合）：清掉旧鼠标源，快捷键打开的弹窗原地降级
  lastTrigger = null;
}

function installListeners(): void {
  if (listenersInstalled || typeof document === "undefined") return;
  listenersInstalled = true;

  const onPointerDown = (ev: Event) => {
    lastKeyboardNav = false;
    // 图标按钮里点到的是 svg / path（SVGElement，不是 HTMLElement）：按 Element 判，再 closest 回按钮。
    if (!(ev.target instanceof Element)) return;
    const hit = ev.target.closest<HTMLElement>(TRIGGER_SELECTOR);
    if (isTriggerUsable(hit)) lastTrigger = hit;
  };
  const onKeyDown = handleKeyDown;
  document.addEventListener("pointerdown", onPointerDown, true);
  document.addEventListener("keydown", onKeyDown, true);
  cleanups.add(() => {
    document.removeEventListener("pointerdown", onPointerDown, true);
    document.removeEventListener("keydown", onKeyDown, true);
  });
}

function teardownListeners(): void {
  for (const fn of cleanups) fn();
  cleanups.clear();
  listenersInstalled = false;
  lastTrigger = null;
  lastKeyboardNav = false;
}

function panelOf(root: HTMLElement): HTMLElement | null {
  const surface = root.dataset.macSurface;
  // dock（终端 / 预览 / GitHub 面板）：根节点自己就是面板。隐藏着的不算（附录入时它会走回原位）。
  if (surface === "dock") return root.hidden || root.getClientRects().length === 0 ? null : root;
  if (surface !== "window") return null;
  const child = root.firstElementChild;
  return child instanceof HTMLElement && !child.hidden ? child : null;
}

export function sourceZoomEnabled(): boolean {
  return typeof document !== "undefined" && document.documentElement.dataset.dialogZoom === "1";
}

export function hasVisibleZoomPanel(root: HTMLElement): boolean {
  return panelOf(root) !== null;
}

/** 判断这扇窗是否走源点缩放；抽屉 / 侧边推进 / 显式 none / 暗场灯箱保持各自的专属入场。 */
export function usesSourceZoom(root: HTMLElement, enter?: SurfaceOpts["enter"]): boolean {
  if (enter === "drawer" || enter === "side" || enter === "none") return false;
  if (root.dataset.macDim === "dark") return false;
  return true;
}

/**
 * 给根节点写变量，必要时在 prep（无动画）态用内联 `translate` + `scale` 实测一次中心偏差并扣回。
 * 全程同步完成，结束后撤掉内联值，不启动任何额外动画。
 */
function writeCalibrated(target: HTMLElement, panel: HTMLElement, vars: ZoomVars, write: WriteVars): ZoomVars {
  write(vars);
  if (vars.sourceCx === null) return vars;
  const baseW = panel.getBoundingClientRect().width;
  panel.style.translate = `${vars.tx}px ${vars.ty}px`;
  panel.style.scale = String(vars.scale);
  const r = panel.getBoundingClientRect();
  panel.style.removeProperty("translate");
  panel.style.removeProperty("scale");
  const zoomK = panel.offsetWidth > 0 ? baseW / panel.offsetWidth : 1;
  const refined = refineZoomVars(vars, { cx: r.left + r.width / 2, cy: r.top + r.height / 2 }, zoomK);
  write(refined);
  return refined;
}

function writeVarsOn(el: HTMLElement): WriteVars {
  return (v) => {
    el.style.setProperty("--win-tx", `${v.tx.toFixed(2)}px`);
    el.style.setProperty("--win-ty", `${v.ty.toFixed(2)}px`);
    el.style.setProperty("--win-s", v.scale.toFixed(4));
  };
}

/** 清掉源点缩放留下的标记与变量（开关关掉后重开的 dock 要退回它自己的入场动画）。 */
function clearWindowZoom(root: HTMLElement): void {
  delete root.dataset.winZoom;
  root.style.removeProperty("--win-tx");
  root.style.removeProperty("--win-ty");
  root.style.removeProperty("--win-s");
  sourceWindows.delete(root);
  openSource.delete(root);
}

export function prepareWindowZoom(root: HTMLElement, opts?: { enter?: SurfaceOpts["enter"] }): void {
  if (!sourceZoomEnabled() || document.documentElement.dataset.ui !== "mac") {
    clearWindowZoom(root);
    return;
  }
  const panel = panelOf(root);
  if (!panel) {
    // 隐藏中的 dock 先清掉旧变量，等它显示时再按当时的触发按钮重算。
    if (root.dataset.macSurface === "dock") clearWindowZoom(root);
    return;
  }

  // 拖过位置的窗（D536）打开在记住的位置上，保持 :has(> .win-moved.win-enter) 的原地淡入，
  // 不能被源点规则压过；残留变量要在下一次打开时退回去。
  if (panel.classList.contains("win-moved")) {
    clearWindowZoom(root);
    return;
  }
  const local = !usesSourceZoom(root, opts?.enter);
  const srcEl = local ? null : currentTrigger();
  if (srcEl) openSource.set(root, srcEl);
  else openSource.delete(root);
  // 首帧前先摘掉原版入场动画（mac-window-in 带 scale/.94 与 transform-origin 50% 0），
  // 否则量到的 rect0 是被动画变形过的，源点中心会算偏。
  root.classList.add(PREP_CLASS);
  try {
    const rect0 = panel.getBoundingClientRect();
    const vars = computeZoomVars(rect0, srcEl ? sourceFromElement(srcEl) : null);
    // 先挂 data-win-zoom 再写变量：摘 prep 类时动画立刻按最终变量入场。
    root.dataset.winZoom = srcEl ? "source" : "local";
    const finalVars = writeCalibrated(root, panel, vars, writeVarsOn(root));
    if (finalVars.sourceCx !== null) sourceWindows.add(root);
    else sourceWindows.delete(root);
  } finally {
    root.classList.remove(PREP_CLASS);
    void root.offsetWidth;
  }
}

/** 内网通 `.modal`（自己就是面板、变量写在自己身上）的入场源点准备。 */
export function prepareInlineModalZoom(modal: HTMLElement): void {
  if (!sourceZoomEnabled() || document.documentElement.dataset.ui !== "mac") return;
  const srcEl = currentTrigger();
  if (srcEl) openSource.set(modal, srcEl);
  else openSource.delete(modal);
  modal.classList.add("win-flip-prep-self");
  try {
    const rect0 = modal.getBoundingClientRect();
    const vars = computeZoomVars(rect0, srcEl ? sourceFromElement(srcEl) : null);
    const finalVars = writeCalibrated(modal, modal, vars, writeVarsOn(modal));
    modal.dataset.winZoom = finalVars.sourceCx !== null ? "source" : "local";
    if (finalVars.sourceCx !== null) sourceWindows.add(modal);
    else sourceWindows.delete(modal);
  } finally {
    modal.classList.remove("win-flip-prep-self");
    void modal.offsetWidth;
  }
}

/** 退场前同步执行：重算「这扇窗当初从哪颗按钮打开」的实时位置缩回去；按钮不在了就就地缩小。 */
export function prepareLeaveZoom(root: HTMLElement): void {
  const panel = panelOf(root);
  if (!panel || !sourceWindows.has(root)) return;

  const srcEl = openSource.get(root) ?? null;
  const usable = isTriggerUsable(srcEl) ? srcEl : null;
  root.classList.add(PREP_CLASS);
  try {
    const rect = panel.getBoundingClientRect();
    const vars = computeZoomVars(rect, usable ? sourceFromElement(usable) : null);
    writeCalibrated(root, panel, vars, writeVarsOn(root));
  } finally {
    root.classList.remove(PREP_CLASS);
    void root.offsetWidth;
  }
}

/** 开关切换总闸：开 → 装监听与 DOM 观察器；关 → 立刻全部拆干净。 */
export function setSourceZoomEnabled(on: boolean, onWindowInserted: (root: HTMLElement) => void): void {
  if (!on) {
    teardownListeners();
    observer?.disconnect();
    observer = null;
    return;
  }
  installListeners();
  if (!observer && typeof MutationObserver !== "undefined") {
    observer = new MutationObserver((records) => {
      for (const rec of records) {
        for (const added of rec.addedNodes) {
          if (!(added instanceof HTMLElement)) continue;
          onWindowInserted(added);
          for (const sub of added.querySelectorAll<HTMLElement>('[data-mac-surface="window"]')) {
            onWindowInserted(sub);
          }
        }
      }
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
  }
}
