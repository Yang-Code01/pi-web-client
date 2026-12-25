/**
 * Dialog 的「从触发处缩放展开 / 缩回原处」（Zoom from source）。
 *
 * 原理（只用 CSS 独立变换属性 `translate` / `scale`，不碰面板自身的 `transform`）：
 * - `mac-window-in` 与 `mac-window-out` 共用三个 CSS 变量 `--win-tx`、`--win-ty`（面板局部 px）
 *   与 `--win-s`（源点处的缩放比）：入场 `from` 读它们，退场 `to` 也读它们。
 * - `translate` 在 CSS 变换合成顺序里排在 `transform` **外层**（不被 `scale` 乘），所以面板中心
 *   在 `--win-tx/ty` 的约束下精确落在触发按钮中心，`scale: 1` 时精确回到弹窗原位。
 * - 面板若自带 `transform` 偏移（如 `translate(-50%,-50%)`），其平移分量会被 `scale` 缩放，
 *   单靠公式会差一点：这里先在 `.win-flip-prep`（`animation: none !important`）态写初值，
 *   再短暂把动画钉在端点帧实测中心偏差、扣回 `tx / ty`，随即取消试播重新起播。全程同步、不跨帧。
 *
 * 降级（改走原地轻微缩放，tx/ty = 0）：
 * - 抽屉 `drawer` / 侧边推进 `side` / 显式 `none`、暗场灯箱 `data-mac-dim="dark"`；
 * - 找不到触发元素（快捷键 / 推送自动打开），或源按钮已移除、滚出视口。
 */
import type { SurfaceOpts } from "./modal.ts";

/** 局部降级时的缩放（不带位移的原地弹开）。 */
export const LOCAL_ENTER_SCALE = 0.92;
/** 源点缩放下限：源按钮与弹窗面积比可能极小，限制在 ≥ 0.22 避免文字缩成黑点一闪。 */
export const MIN_SOURCE_SCALE = 0.22;
export const MAX_SOURCE_SCALE = 0.85;
const VIEWPORT_MARGIN = 16;

export interface ZoomVars {
  /** 面板局部 px 的水平 / 垂直位移。 */
  tx: number;
  ty: number;
  /** 缩放比。 */
  scale: number;
  /** 源按钮中心的视口视觉坐标（null 表示本地降级）。 */
  sourceCx: number | null;
  sourceCy: number | null;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

/**
 * 纯函数：由面板未缩放 rect 与源按钮视觉中心算出 `tx / ty / scale`（`transform: none` 的精确解）。
 * 传入 `null` 源时返回原地降级参数。
 */
export function computeZoomVars(
  panelRect: { left: number; top: number; width: number; height: number },
  source: { cx: number; cy: number; w: number } | null,
  scaleRange: readonly [number, number] = [MIN_SOURCE_SCALE, MAX_SOURCE_SCALE],
): ZoomVars {
  if (!source || panelRect.width <= 0) {
    return { tx: 0, ty: 0, scale: LOCAL_ENTER_SCALE, sourceCx: null, sourceCy: null };
  }
  const scale = clamp(source.w / panelRect.width, scaleRange[0], scaleRange[1]);
  // 第一遍先按 transform 无偏移估算（k 由校准阶段或 panelCssWidth 给出，这里先按 1 估再由校准精修）
  return {
    tx: source.cx - (panelRect.left + panelRect.width / 2),
    ty: source.cy - (panelRect.top + panelRect.height / 2),
    scale,
    sourceCx: source.cx,
    sourceCy: source.cy,
  };
}

/**
 * 纯函数：把端点帧实测到的面板中心偏差换算成局部 px 并扣回 `tx / ty`。
 * `zoomK` 为「不含动画 scale 的祖先 zoom 链倍率」（视觉 px ÷ 局部 px）。
 */
export function refineZoomVars(vars: ZoomVars, measuredCenter: { cx: number; cy: number }, zoomK: number): ZoomVars {
  const k = zoomK > 0 ? zoomK : 1;
  if (vars.sourceCx === null || vars.sourceCy === null) return vars;
  return {
    ...vars,
    tx: vars.tx + (vars.sourceCx - measuredCenter.cx) / k,
    ty: vars.ty + (vars.sourceCy - measuredCenter.cy) / k,
  };
}

let lastTrigger: HTMLElement | null = null;
let triggerTrackerInstalled = false;
const PREP_CLASS = "win-flip-prep";

function isTriggerUsable(el: HTMLElement | null): el is HTMLElement {
  if (!el || !el.isConnected || el.closest(".mac-leaving")) return false;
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

function sourceFromElement(el: HTMLElement): { cx: number; cy: number; w: number } {
  const r = el.getBoundingClientRect();
  return { cx: r.left + r.width / 2, cy: r.top + r.height / 2, w: r.width };
}

/** 全局只装一次捕获监听，记住最近一次点击 / 键盘激活的触发按钮。 */
export function ensureTriggerTracker(): void {
  if (triggerTrackerInstalled || typeof document === "undefined") return;
  triggerTrackerInstalled = true;
  const record = (target: EventTarget | null): void => {
    if (!(target instanceof HTMLElement)) return;
    const hit = target.closest<HTMLElement>(
      "button, [role='button'], [role='menuitem'], [role='tab'], a, summary, li, [tabindex]",
    );
    const el = hit && isTriggerUsable(hit) ? hit : isTriggerUsable(target) ? target : null;
    if (el) lastTrigger = el;
  };
  document.addEventListener("pointerdown", (ev) => record(ev.target), true);
  document.addEventListener("click", (ev) => record(ev.target), true);
  document.addEventListener(
    "keydown",
    (ev) => {
      if ((ev.key === "Enter" || ev.key === " ") && document.activeElement instanceof HTMLElement) {
        record(document.activeElement);
      }
    },
    true,
  );
}

// 模块加载就装好监听：否则「本次打开页面后的第一扇弹窗」在点击发生时还没有记录器。
if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
  ensureTriggerTracker();
}

function panelOf(root: HTMLElement): HTMLElement | null {
  if (root.dataset.macSurface === "window") {
    const child = root.firstElementChild;
    return child instanceof HTMLElement && !child.hidden ? child : null;
  }
  return root.classList.contains("win-flip-modal") ? root : null;
}

/** 判断这扇窗是否走源点缩放；抽屉 / 侧边推进 / 显式 none / 暗场灯箱保持各自的专属入场。 */
export function usesSourceZoom(root: HTMLElement, enter?: SurfaceOpts["enter"]): boolean {
  if (enter === "drawer" || enter === "side" || enter === "none") return false;
  if (root.dataset.macDim === "dark") return false;
  return true;
}

function writeVars(root: HTMLElement, vars: ZoomVars): void {
  root.style.setProperty("--win-tx", `${vars.tx.toFixed(2)}px`);
  root.style.setProperty("--win-ty", `${vars.ty.toFixed(2)}px`);
  root.style.setProperty("--win-s", vars.scale.toFixed(4));
}

/**
 * 在 `.win-flip-prep`（CSS 动画被禁用）态给面板临时设内联 `translate` + `scale`，
 * 量出此刻屏幕中心与源按钮中心的偏差并扣回 `tx / ty`，最后擦掉内联值。
 * `getBoundingClientRect()` 会强制刷新样式，全程同步、不启动任何动画。
 */
function applyVarsCalibrated(root: HTMLElement, panel: HTMLElement, vars: ZoomVars): ZoomVars {
  writeVars(root, vars);
  if (vars.sourceCx === null) return vars;
  try {
    const baseW = panel.getBoundingClientRect().width;
    panel.style.translate = `${vars.tx}px ${vars.ty}px`;
    panel.style.scale = String(vars.scale);
    const r = panel.getBoundingClientRect();
    const zoomK = panel.offsetWidth > 0 ? baseW / panel.offsetWidth : 1;
    vars = refineZoomVars(vars, { cx: r.left + r.width / 2, cy: r.top + r.height / 2 }, zoomK);
    writeVars(root, vars);
  } finally {
    panel.style.removeProperty("translate");
    panel.style.removeProperty("scale");
  }
  void root.offsetWidth;
  return vars;
}

/**
 * 挂载后同步执行：写入 `--win-tx / --win-ty / --win-s` 并校准第 0 帧中心对准源按钮。
 * 非 Mac 主题直接返回（CSS 动画也不会启动）。
 */
export function sourceZoomEnabled(): boolean {
  return typeof document !== "undefined" && document.documentElement.dataset.dialogZoom === "1";
}

export function prepareWindowZoom(root: HTMLElement, opts?: { enter?: SurfaceOpts["enter"] }): void {
  if (!sourceZoomEnabled()) return;
  ensureTriggerTracker();
  const panel = panelOf(root);
  if (!panel || document.documentElement.dataset.ui !== "mac") return;

  const local = !usesSourceZoom(root, opts?.enter);
  root.classList.add(PREP_CLASS);
  try {
    const rect0 = panel.getBoundingClientRect();
    const srcEl = local ? null : lastTrigger && isTriggerUsable(lastTrigger) ? lastTrigger : null;
    const vars = computeZoomVars(rect0, srcEl ? sourceFromElement(srcEl) : null);
    const finalVars = applyVarsCalibrated(root, panel, vars);
    root.dataset.winZoom = finalVars.sourceCx !== null ? "source" : "local";
  } finally {
    root.classList.remove(PREP_CLASS);
  }
}

/**
 * 内网通（`.modal` 自己是面板、不走 `data-mac-surface` 包裹层）的入场源点准备：
 * 变量写在 `modal` 自己身上（`mac-window-in` 直接读它自己的 CSS 变量），首帧 paint 前同步完成。
 * 关闭时内网通 `closeLayer()` 是整层 `replaceChildren()`（经常关完马上开下一层），不强插延迟退场。
 */
export function prepareInlineModalZoom(modal: HTMLElement): void {
  if (!sourceZoomEnabled()) return;
  ensureTriggerTracker();
  if (document.documentElement.dataset.ui !== "mac") return;
  modal.classList.add("win-flip-prep-self");
  try {
    const rect0 = modal.getBoundingClientRect();
    const srcEl = lastTrigger && isTriggerUsable(lastTrigger) ? lastTrigger : null;
    let vars = computeZoomVars(rect0, srcEl ? sourceFromElement(srcEl) : null);
    writeSelfOn(modal, vars);
    if (vars.sourceCx !== null) {
      const baseW = modal.getBoundingClientRect().width;
      const zoomK = modal.offsetWidth > 0 ? baseW / modal.offsetWidth : 1;
      modal.style.translate = `${vars.tx}px ${vars.ty}px`;
      modal.style.scale = String(vars.scale);
      const r = modal.getBoundingClientRect();
      vars = refineZoomVars(vars, { cx: r.left + r.width / 2, cy: r.top + r.height / 2 }, zoomK);
      modal.style.removeProperty("translate");
      modal.style.removeProperty("scale");
      writeSelfOn(modal, vars);
    }
    modal.dataset.winZoom = vars.sourceCx !== null ? "source" : "local";
  } finally {
    modal.style.removeProperty("translate");
    modal.style.removeProperty("scale");
    modal.classList.remove("win-flip-prep-self");
  }
}

/**
 * 退场前同步执行（加 `.mac-leaving` 之前调用）：重算此刻源按钮位置写回同一组变量。
 * 源按钮已移除或滚出视口时退回就地缩小（tx=ty=0），不往旧坐标飞。
 */
export function prepareLeaveZoom(root: HTMLElement): void {
  const panel = panelOf(root);
  if (!panel) return;
  if (root.dataset.winZoom !== "source") return;

  const srcEl = lastTrigger && isTriggerUsable(lastTrigger) ? lastTrigger : null;
  root.classList.add(PREP_CLASS);
  try {
    const rect = panel.getBoundingClientRect();
    const vars = computeZoomVars(rect, srcEl ? sourceFromElement(srcEl) : null);
    applyVarsCalibrated(root, panel, vars);
    root.dataset.winZoom = vars.sourceCx !== null ? "source" : "local";
  } finally {
    root.classList.remove(PREP_CLASS);
  }
}

function writeSelfOn(modal: HTMLElement, v: ZoomVars): void {
  modal.style.setProperty("--win-tx", `${v.tx.toFixed(2)}px`);
  modal.style.setProperty("--win-ty", `${v.ty.toFixed(2)}px`);
  modal.style.setProperty("--win-s", v.scale.toFixed(4));
}
