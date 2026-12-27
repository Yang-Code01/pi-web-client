/**
 * 选区浮动格式条：拖选正文里的文字时在选区上方浮出玻璃胶囊，
 * 点击时 `mousedown preventDefault` 保住选区，换算 `appZoom()` 落位。
 *
 * 它挂在 `#app` 顶层且 z-index（220）高于所有 `.sheet-back`（60）与终端 dock（80）：
 * 因此「正文失焦 / 点到正文外 / 被更高层浮层盖住 / Esc 收起」时必须隐藏，否则胶囊会漂到别的窗口上面。
 */
import { tr } from "../i18n/index.ts";
import { appZoom, markSurface, mountOverlay } from "../modal.ts";
import { makeEl } from "./editor-dom.ts";
import { escapeHtml } from "./rich.ts";

export interface FloatBarHost {
  exec(cmd: string): void;
  insertHtml(html: string): void;
  changed(): void;
}

function sameRange(a: Range, b: Range): boolean {
  try {
    return a.compareBoundaryPoints(Range.START_TO_START, b) === 0 && a.compareBoundaryPoints(Range.END_TO_END, b) === 0;
  } catch {
    return false;
  }
}

export class EditorFloatBar {
  private readonly body: HTMLElement;
  private readonly host: FloatBarHost;
  private bar: HTMLElement | null = null;
  /** 在正文外按下鼠标 / 焦点离开正文 / 按 Esc 时记住当时的选区：选区没变就不重新弹，选区变了（或重新在正文操作）再恢复。 */
  private suppressed: Range | null = null;
  private readonly onMouseUp = (): void => {
    setTimeout(() => this.sync(), 10);
  };
  private readonly onKeyUp = (ev: KeyboardEvent): void => {
    if (ev.key === "Escape") return;
    this.sync();
  };
  private readonly onSelectionChange = (): void => this.sync();
  private readonly onMouseDown = (ev: MouseEvent): void => {
    const t = ev.target;
    if (!(t instanceof Node)) return;
    if (this.body.contains(t)) {
      // 用户回到正文重新拖选：取消抑制。
      this.suppressed = null;
      return;
    }
    // 点在正文以外（随手问、标题栏、工具栏、遮罩等）：立即收起，后续 mouseup / selectionchange 也不复活同一选区。
    if (this.bar && !this.bar.contains(t)) {
      this.suppressCurrent();
      this.hide();
    }
  };
  private readonly onFocusIn = (ev: FocusEvent): void => {
    const t = ev.target;
    if (!(t instanceof Node)) return;
    if (this.body.contains(t)) {
      this.suppressed = null;
      return;
    }
    this.suppressCurrent();
    this.hide();
  };
  private readonly onWindowBlur = (): void => {
    this.suppressCurrent();
    this.hide();
  };
  private readonly onKeyDown = (ev: KeyboardEvent): void => {
    const bar = this.bar;
    if (!bar || !bar.isConnected || ev.key !== "Escape") return;
    // 浮条开着时 Esc 只收浮条、保留选区（方便 Ctrl+C），不把整个笔记面板一起关掉。
    ev.preventDefault();
    ev.stopPropagation();
    this.suppressCurrent();
    this.hide();
  };

  constructor(body: HTMLElement, host: FloatBarHost) {
    this.body = body;
    this.host = host;
    document.addEventListener("mouseup", this.onMouseUp, true);
    document.addEventListener("mousedown", this.onMouseDown, true);
    document.addEventListener("selectionchange", this.onSelectionChange);
    document.addEventListener("focusin", this.onFocusIn);
    document.addEventListener("keydown", this.onKeyDown, true);
    window.addEventListener("blur", this.onWindowBlur);
    body.addEventListener("keyup", this.onKeyUp);
  }

  private suppressCurrent(): void {
    const sel = window.getSelection();
    this.suppressed = sel?.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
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

  /** 矩形中心点在视口内且命中的是正文本身（没被随手问遮罩、终端 dock 等更高层浮层盖住）。 */
  private isExposed(r: DOMRect): boolean {
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) return false;
    const hit = document.elementFromPoint(x, y);
    return Boolean(hit && this.body.contains(hit));
  }

  sync(): void {
    const active = document.activeElement;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount || !active || !this.body.contains(active)) {
      this.hide();
      return;
    }
    if (!this.body.contains(sel.anchorNode) || !this.body.contains(sel.focusNode)) {
      this.hide();
      return;
    }
    const range = sel.getRangeAt(0);
    if (this.suppressed) {
      if (sameRange(this.suppressed, range)) {
        this.hide();
        return;
      }
      this.suppressed = null;
    }
    const rects = Array.from(range.getClientRects()).filter((r) => r.width > 1 && r.height > 1 && this.isExposed(r));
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
    document.removeEventListener("mousedown", this.onMouseDown, true);
    document.removeEventListener("selectionchange", this.onSelectionChange);
    document.removeEventListener("focusin", this.onFocusIn);
    document.removeEventListener("keydown", this.onKeyDown, true);
    window.removeEventListener("blur", this.onWindowBlur);
    this.body.removeEventListener("keyup", this.onKeyUp);
    this.hide();
  }
}
