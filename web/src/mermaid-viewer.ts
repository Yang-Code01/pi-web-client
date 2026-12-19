/**
 * Mermaid 图全屏交互查看器（GitHub 风：适应窗口 + 右下角缩放/平移/重置十字控件 + 拖拽与滚轮缩放）。
 *
 * 复用 `modal.ts` 的 `markSurface` / `mountOverlay` / `pushEscLayer` / `retireOverlay`：
 * 挂进 `#app` 跟随字号缩放，支持 Esc / 点遮罩 / × 关闭。图标一律 24 网格 1.5 stroke 线性 SVG。
 */

import { tr } from "./i18n/index.ts";
import { appZoom, markSurface, mountOverlay, pushEscLayer, retireOverlay } from "./modal.ts";
import { writePlain } from "./richcopy.ts";

const copyTimers = new WeakMap<HTMLButtonElement, number>();

/** 复制 Mermaid 源码：走 writePlain() 兼容 http:// 降级，仅切换 data-state 与 title，保留线性 SVG 图标。 */
export function copyMermaidSource(btn: HTMLButtonElement, source: string): void {
  const baseLabel = btn.dataset.label ?? btn.title;
  btn.dataset.label = baseLabel;
  void writePlain(source).then((ok) => {
    window.clearTimeout(copyTimers.get(btn));
    btn.dataset.state = ok ? "ok" : "fail";
    btn.title = ok ? tr("已复制") : tr("复制失败：这个地址拿不到剪贴板");
    const timer = window.setTimeout(
      () => {
        btn.dataset.state = "";
        btn.title = btn.dataset.label ?? baseLabel;
      },
      ok ? 900 : 1600,
    );
    copyTimers.set(btn, timer);
  });
}

const SVG_NS = "http://www.w3.org/2000/svg";
const MIN_SCALE = 0.12;
const MAX_SCALE = 8;
const ZOOM_STEP = 1.25;
const PAN_STEP = 96;

interface ViewState {
  tx: number;
  ty: number;
  scale: number;
}

export const MERMAID_ICONS = {
  close: "M6 6l12 12M18 6L6 18",
  zoomIn: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4.2-4.2M11 8v6M8 11h6",
  zoomOut: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4.2-4.2M8 11h6",
  reset: "M4 12a8 8 0 1 0 2.3-5.6L4 8.7M4 4v4.7h4.7",
  up: "M6 15l6-6 6 6",
  down: "M6 9l6 6 6-6",
  left: "M15 6l-6 6 6 6",
  right: "M9 6l6 6-6 6",
  copy: "M9 9h10v10H9zM5 15V5h10",
  expand: "M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7",
  code: "M8 9l-4 3 4 3M16 9l4 3-4 3M14 5l-4 14",
} as const;

export function mermaidIcon(pathD: string): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.5");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", pathD);
  svg.appendChild(path);
  return svg;
}

export function mermaidBtn(cls: string, iconPath: string, label: string, onClick: () => void): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = cls;
  btn.title = label;
  btn.setAttribute("aria-label", label);
  btn.appendChild(mermaidIcon(iconPath));
  btn.onclick = (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    onClick();
  };
  return btn;
}

function naturalSize(svg: SVGSVGElement): { w: number; h: number } {
  const vb = svg.viewBox?.baseVal;
  if (vb && vb.width > 0 && vb.height > 0) return { w: vb.width, h: vb.height };
  const w = Number.parseFloat(svg.getAttribute("width") ?? "") || 800;
  const h = Number.parseFloat(svg.getAttribute("height") ?? "") || 600;
  return { w, h };
}

function clampScale(s: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, s));
}

function buildControls(
  onPan: (dx: number, dy: number) => void,
  onZoom: (factor: number) => void,
  onReset: () => void,
): HTMLElement {
  const pad = document.createElement("div");
  pad.className = "md-mermaid-pad";

  const cross = document.createElement("div");
  cross.className = "md-mermaid-cross";
  const up = mermaidBtn("md-mermaid-ctl md-mermaid-ctl-up", MERMAID_ICONS.up, tr("向上平移"), () => onPan(0, PAN_STEP));
  const left = mermaidBtn("md-mermaid-ctl md-mermaid-ctl-left", MERMAID_ICONS.left, tr("向左平移"), () =>
    onPan(PAN_STEP, 0),
  );
  const reset = mermaidBtn("md-mermaid-ctl md-mermaid-ctl-mid", MERMAID_ICONS.reset, tr("重置视图"), onReset);
  const right = mermaidBtn("md-mermaid-ctl md-mermaid-ctl-right", MERMAID_ICONS.right, tr("向右平移"), () =>
    onPan(-PAN_STEP, 0),
  );
  const down = mermaidBtn("md-mermaid-ctl md-mermaid-ctl-down", MERMAID_ICONS.down, tr("向下平移"), () =>
    onPan(0, -PAN_STEP),
  );
  cross.append(up, left, reset, right, down);

  const zoomCol = document.createElement("div");
  zoomCol.className = "md-mermaid-zoom-col";
  const zin = mermaidBtn("md-mermaid-ctl", MERMAID_ICONS.zoomIn, tr("放大"), () => onZoom(ZOOM_STEP));
  const zout = mermaidBtn("md-mermaid-ctl", MERMAID_ICONS.zoomOut, tr("缩小"), () => onZoom(1 / ZOOM_STEP));
  zoomCol.append(zin, zout);

  pad.append(cross, zoomCol);
  return pad;
}

function attachPanZoom(
  stage: HTMLElement,
  state: ViewState,
  apply: () => void,
  onZoomAt: (factor: number, cx: number, cy: number) => void,
  onReset: () => void,
): void {
  let drag: { x: number; y: number; tx: number; ty: number; id: number } | null = null;
  stage.addEventListener("pointerdown", (ev) => {
    if (ev.button !== 0) return;
    if ((ev.target as HTMLElement | null)?.closest("button")) return;
    drag = { x: ev.clientX, y: ev.clientY, tx: state.tx, ty: state.ty, id: ev.pointerId };
    stage.classList.add("is-dragging");
    stage.setPointerCapture?.(ev.pointerId);
  });
  stage.addEventListener("pointermove", (ev) => {
    if (drag?.id !== ev.pointerId) return;
    const z = appZoom();
    state.tx = drag.tx + (ev.clientX - drag.x) / z;
    state.ty = drag.ty + (ev.clientY - drag.y) / z;
    apply();
  });
  const end = (ev: PointerEvent) => {
    if (drag?.id !== ev.pointerId) return;
    drag = null;
    stage.classList.remove("is-dragging");
  };
  stage.addEventListener("pointerup", end);
  stage.addEventListener("pointercancel", end);
  stage.addEventListener("dblclick", (ev) => {
    if ((ev.target as HTMLElement | null)?.closest("button")) return;
    onReset();
  });
  stage.addEventListener(
    "wheel",
    (ev) => {
      ev.preventDefault();
      const rect = stage.getBoundingClientRect();
      const z = appZoom();
      const factor = ev.deltaY < 0 ? 1.15 : 1 / 1.15;
      onZoomAt(factor, (ev.clientX - rect.left) / z, (ev.clientY - rect.top) / z);
    },
    { passive: false },
  );
}

function buildHeader(
  source: string,
  onClose: () => void,
): { bar: HTMLElement; pct: HTMLElement; close: HTMLButtonElement } {
  const bar = document.createElement("div");
  bar.className = "md-mermaid-modal-bar";
  const pct = document.createElement("span");
  pct.className = "md-mermaid-pct";
  pct.textContent = "100%";
  const copy = mermaidBtn("md-mermaid-ctl", MERMAID_ICONS.copy, tr("复制源码"), () => {
    copyMermaidSource(copy, source);
  });
  const close = mermaidBtn("md-mermaid-ctl md-mermaid-close", MERMAID_ICONS.close, tr("关闭"), onClose);
  bar.append(pct, copy, close);
  return { bar, pct, close };
}

export function openMermaidViewer(svgEl: SVGSVGElement, source: string): void {
  const back = document.createElement("div");
  back.className = "md-mermaid-modal";
  const panel = document.createElement("div");
  panel.className = "md-mermaid-modal-panel";
  const stage = document.createElement("div");
  stage.className = "md-mermaid-modal-stage";
  const canvas = document.createElement("div");
  canvas.className = "md-mermaid-modal-canvas";

  const clone = svgEl.cloneNode(true) as SVGSVGElement;
  const { w, h } = naturalSize(clone);
  clone.setAttribute("width", String(Math.ceil(w)));
  clone.setAttribute("height", String(Math.ceil(h)));
  canvas.appendChild(clone);
  stage.appendChild(canvas);

  const state: ViewState = { tx: 0, ty: 0, scale: 1 };
  let pctEl: HTMLElement | null = null;
  const apply = () => {
    canvas.style.transform = `translate(${state.tx}px, ${state.ty}px) scale(${state.scale})`;
    if (pctEl) pctEl.textContent = `${Math.round(state.scale * 100)}%`;
  };
  const fit = () => {
    const sw = Math.max(240, stage.clientWidth - 96);
    const sh = Math.max(180, stage.clientHeight - 168);
    state.scale = clampScale(Math.min(sw / w, sh / h, 1.8));
    state.tx = (stage.clientWidth - w * state.scale) / 2;
    state.ty = Math.max(48, (stage.clientHeight - 88 - h * state.scale) / 2);
    apply();
  };
  const zoomAt = (factor: number, cx: number, cy: number) => {
    const next = clampScale(state.scale * factor);
    const ratio = next / state.scale;
    state.tx = cx - (cx - state.tx) * ratio;
    state.ty = cy - (cy - state.ty) * ratio;
    state.scale = next;
    apply();
  };
  const popEsc = pushEscLayer({ onEsc: () => shut() });
  const shut = () => {
    popEsc();
    retireOverlay(back);
  };
  const { bar, pct, close } = buildHeader(source, shut);
  pctEl = pct;
  const controls = buildControls(
    (dx, dy) => {
      state.tx += dx;
      state.ty += dy;
      apply();
    },
    (factor) => zoomAt(factor, stage.clientWidth / 2, stage.clientHeight / 2),
    fit,
  );
  attachPanZoom(stage, state, apply, zoomAt, fit);

  panel.append(stage, bar, controls);
  back.appendChild(panel);
  // dialog-geom: 不装抓手 —— Mermaid 全屏查看器：图靠缩放/平移浏览，固定铺满视口即可
  markSurface(back, "window", { dim: "dark", dismiss: shut });
  mountOverlay(back);
  requestAnimationFrame(fit);
  close.focus();
}
