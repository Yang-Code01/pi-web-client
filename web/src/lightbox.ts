/**
 * 图片灯箱：黑底、等比缩放、点 × / 点黑底 / Esc 关。
 *
 * 从 `App.openImage()` 搬出来的（会话气泡、待发图、记录面板的截图缩略图都用这一份）：
 * 记录面板原先点截图走 `openBlobImage()`，那是「新开一个标签页」—— 看图把上下文切成两半，
 * 回来还得找路（2026-12-05 的报障）。灯箱在页面里，Esc 一按就回到原来的面板。
 *
 * 挂进 `#app`（跟着字号缩放，D123 / D441）；z-index 88 在 `.sheet-back`（60）与菜单（80）之上。
 */
import { createEl as el } from "./chat.ts";
import { markSurface, mountOverlay, pushEscLayer, retireOverlay } from "./modal.ts";
import { tr } from "./i18n/index.ts";

let activeClose: (() => void) | null = null;

/** 关掉当前灯箱（没开是 no-op）：快捷键「先关掉压住它的层」用。 */
export function closeImageLightbox(): void {
  activeClose?.();
}

export function openImageLightbox(src: string, alt = ""): void {
  if (!src) return;
  const back = el("div", "image-view");
  const img = el("img", "image-view-img");
  img.src = src;
  img.alt = alt || tr("图片");
  const close = el("button", "image-view-x", "×");
  close.type = "button";
  close.title = tr("关闭");
  close.setAttribute("aria-label", tr("关闭"));
  const popEsc = pushEscLayer({ onEsc: () => shut() });
  const shut = (): void => {
    popEsc();
    if (activeClose === shut) activeClose = null;
    retireOverlay(back);
  };
  activeClose = shut;
  close.onclick = shut;
  back.append(img, close);
  // 灯箱是「点遮罩不关」的唯一例外（D437）：看图点黑底退出最自然，误触也不丢东西。
  // dialog-geom: 不装抓手 —— 图片灯箱：图是等比缩放（`max-height: 86vh`），拉窗只是多黑边
  markSurface(back, "window", { dim: "dark", dismiss: shut });
  mountOverlay(back);
  close.focus();
}
