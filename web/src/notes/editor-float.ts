/**
 * 选区浮动格式条：拖选正文里的文字时在选区上方浮出玻璃胶囊，
 * 点击时 `mousedown preventDefault` 保住选区，换算 `appZoom()` 落位。
 */
import { tr } from "../i18n/index.ts";
import { appZoom, markSurface, mountOverlay } from "../modal.ts";
import { escapeHtml } from "./rich.ts";

function makeEl<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = ""): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text) n.textContent = text;
  return n;
}

export interface FloatBarHost {
  exec(cmd: string): void;
  insertHtml(html: string): void;
  changed(): void;
}

export class EditorFloatBar {
  private readonly body: HTMLElement;
  private readonly host: FloatBarHost;
  private bar: HTMLElement | null = null;
  private readonly onMouseUp = (): void => {
    setTimeout(() => this.sync(), 10);
  };
  private readonly onKeyUp = (): void => this.sync();

  constructor(body: HTMLElement, host: FloatBarHost) {
    this.body = body;
    this.host = host;
    document.addEventListener("mouseup", this.onMouseUp, true);
    body.addEventListener("keyup", this.onKeyUp);
  }

  private ensure(): HTMLElement {
    if (this.bar?.isConnected) return this.bar;
    const bar = makeEl("div", "nc-float-bar");
    markSurface(bar, "menu");
    const add = (label: string, title: string, run: () => void, cls = ""): void => {
      const b = makeEl("button", `nc-float-btn${cls ? ` ${cls}` : ""}`, label);
      b.type = "button";
      b.title = title;
      b.onmousedown = (ev) => ev.preventDefault();
      b.onclick = () => {
        run();
        this.hide();
      };
      bar.append(b);
    };
    add("B", tr("粗体"), () => this.host.exec("bold"), "f-b");
    add("I", tr("斜体"), () => this.host.exec("italic"), "f-i");
    add("U", tr("下划线"), () => this.host.exec("underline"), "f-u");
    add("S", tr("删除线"), () => this.host.exec("strikeThrough"), "f-s");
    add("</>", tr("行内代码"), () => {
      const txt = window.getSelection()?.toString() ?? "";
      this.host.insertHtml(`<code>${escapeHtml(txt)}</code>`);
    });
    add(tr("高亮"), tr("高亮"), () => {
      const txt = window.getSelection()?.toString() ?? "";
      this.host.insertHtml(`<mark>${escapeHtml(txt)}</mark>`);
    });
    add(tr("清除"), tr("清除格式"), () => this.host.exec("removeFormat"));
    this.bar = bar;
    return bar;
  }

  sync(): void {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount || !this.body.contains(sel.anchorNode)) {
      this.hide();
      return;
    }
    const range = sel.getRangeAt(0);
    const rects = Array.from(range.getClientRects()).filter((r) => r.width > 1 && r.height > 1);
    const anchor = rects.at(-1);
    if (!anchor) {
      this.hide();
      return;
    }
    const bar = this.ensure();
    if (!bar.isConnected) mountOverlay(bar);
    const z = appZoom();
    const w = bar.offsetWidth || 220;
    const h = bar.offsetHeight || 32;
    const left = Math.max(8, Math.min(window.innerWidth - w * z - 8, anchor.left + anchor.width / 2 - (w * z) / 2));
    const above = anchor.top - h * z - 8;
    const top = above >= 8 ? above : anchor.bottom + 8;
    bar.style.left = `${left / z}px`;
    bar.style.top = `${top / z}px`;
  }

  hide(): void {
    this.bar?.remove();
  }

  destroy(): void {
    document.removeEventListener("mouseup", this.onMouseUp, true);
    this.body.removeEventListener("keyup", this.onKeyUp);
    this.hide();
  }
}
