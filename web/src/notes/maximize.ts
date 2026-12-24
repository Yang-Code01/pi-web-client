/** 笔记弹窗的最大化：铺满整个浏览器窗口，状态记在 localStorage（与内网通 / 学习台同一套口径）。 */
import type { WindowGeomHandle } from "../dialoggeom.ts";
import { tr } from "../i18n/index.ts";
import { icon } from "../icons.ts";

const MAX_KEY = "pi-web.notes.max";

export function storedMax(): boolean {
  try {
    return localStorage.getItem(MAX_KEY) === "1";
  } catch {
    return false; // 隐私模式：只是记不住
  }
}

export function saveMax(on: boolean): void {
  try {
    localStorage.setItem(MAX_KEY, on ? "1" : "0");
  } catch {
    /* 隐私模式：只是记不住 */
  }
}

export function makeMaxButton(toggle: () => void): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "icon-btn";
  btn.onclick = toggle;
  return btn;
}

export interface MaxTarget {
  back: HTMLElement;
  sheet: HTMLElement;
  btn: HTMLButtonElement;
  geom: WindowGeomHandle | null;
}

/** 套上 / 摘下最大化外观，按钮图标、tooltip、aria 与窗口抓手一起跟着换。 */
export function paintMaxState(t: MaxTarget, on: boolean): void {
  t.back.classList.toggle("sheet-max-on", on);
  t.sheet.classList.toggle("max", on);
  t.geom?.suspend(on);
  t.btn.setAttribute("aria-pressed", String(on));
  const tip = on ? tr("还原成弹框") : tr("铺满整个窗口（双击标题栏也行）");
  t.btn.title = tip;
  t.btn.setAttribute("aria-label", tip);
  t.btn.replaceChildren(icon(on ? "collapse" : "expand", { size: 15 }));
}

/**
 * 双击顶栏空白处 = 最大化 / 还原。按钮 / 输入框上的双击仍是它们自己的事。
 * 要在 dialoggeom 注册「双击顶栏复原位置」之前调用并拦下它，否则同一下双击会两件事一起做。
 */
export function wireMaxDblclick(head: HTMLElement, toggle: () => void): void {
  head.addEventListener("dblclick", (ev) => {
    const t = ev.target;
    if (t instanceof Element && t.closest("button, a, input, textarea, select, [contenteditable='true']")) return;
    ev.stopImmediatePropagation();
    toggle();
  });
}
