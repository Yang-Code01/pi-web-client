/**
 * viewer · pdf iframe 挂载：整块搬出 app.ts（给体积棘轮腾行数），行为不变。
 * 浏览器内建查看器就是最好的阅读器：不解析、不转换，iframe 直接指向 /raw 的字节。
 * 不加 sandbox 属性（查看器要自己的 origin）；/raw 的 CSP sandbox 在 Chrome / Edge 的
 * iframe 里不影响 PDF 渲染（实测，D50 补记），所以不必像表格/幻灯片那样单开端点。
 */
import { createEl as el } from "../chat.ts";
import type { PreviewInfo } from "../types.ts";

export function mountPdfFrame(body: HTMLElement, info: PreviewInfo, url: string): HTMLIFrameElement {
  const f = el("iframe", "viewer-frame");
  f.src = url;
  f.dataset.src = url;
  body.classList.add("frame");
  body.append(f);
  return f;
}
