/**
 * 选区浮动格式条：拖选正文里的文字时在选区上方浮出玻璃胶囊，
 * 点击时 `mousedown preventDefault` 保住选区，换算 `appZoom()` 落位。
 *
 * 它挂在 `#app` 顶层且 z-index（220）高于所有 `.sheet-back`（60）与终端 dock（80）：
 * 因此「正文失焦 / 点到正文外 / 被更高层浮层盖住 / Esc 收起」时必须隐藏，否则胶囊会漂到别的窗口上面。
 */
import { tr } from "../i18n/index.ts";
import { appZoom, markSurface, mountOverlay } from "../modal.ts";
import { isOutsideNodes, makeEl } from "./editor-dom.ts";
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
  /** 收起浮条时（点到正文外 / 焦点离开 / Esc / 点完命令）记住当时的选区：同一段选区没变就不重弹，重新拖选或换选区后恢复。 */
  private suppressed: Range | null = null;
  /** 最近一次把浮条弹出来的选区：万一命令触发前选区被改动，包装 HTML 时还能拿到正确文字。 */
  private lastShown: Range | null = null;
  private readonly onMouseUp = (): void => {
    setTimeout(() => this.sync(), 10);
  };
  private readonly onKeyUp = (ev: KeyboardEvent): void => {
    if (ev.key === "Escape" || ev.isComposing) return;
    this.sync();
  };
  private readonly onSelectionChange = (): void => this.sync();
  private readonly onMouseDown = (ev: MouseEvent): void => {
    if (!isOutsideNodes(ev.target, [this.body])) {
      // 用户回到正文重新拖选：取消抑制。
      this.suppressed = null;
      return;
    }
    // 点在正文以外（随手问、标题栏、工具栏、遮罩等）：立即收起，后续 mouseup / selectionchange 也不复活同一选区。
    if (isOutsideNodes(ev.target, [this.bar])) {
      this.suppressCurrent();
      this.hide();
    }
  };
  private readonly onFocusIn = (ev: FocusEvent): void => {
    if (!isOutsideNodes(ev.target, [this.body])) return;
    this.suppressCurrent();
    this.hide();
  };
  private readonly onWindowBlur = (): void => {
    this.suppressCurrent();
    this.hide();
  };
  /**
   * 浮条开着且焦点确在正文里时，Esc 只收浮条、保留选区（方便 Ctrl+C），不把整个笔记面板一起关掉。
   * 挂在 `body` 冒泡阶段：输入法候选（isComposing / keyCode 229）、正文内的 Popover（编辑器 capture 已处理）
   * 以及其它在捕获阶段截 Esc 的上层弹窗都先拿到，浮条不抢。
   */
  private readonly onBodyKeyDown = (ev: KeyboardEvent): void => {
    if (ev.key !== "Escape" || ev.defaultPrevented || ev.isComposing || ev.keyCode === 229) return;
    if (!this.bar?.isConnected) return;
    ev.preventDefault();
    ev.stopPropagation();
    this.suppressed = this.currentRange();
    this.hide();
  };

  constructor(body: HTMLElement, host: FloatBarHost) {
    this.body = body;
    this.host = host;
    document.addEventListener("mouseup", this.onMouseUp, true);
    document.addEventListener("mousedown", this.onMouseDown, true);
    document.addEventListener("selectionchange", this.onSelectionChange);
    document.addEventListener("focusin", this.onFocusIn);
    this.body.addEventListener("keydown", this.onBodyKeyDown);
    window.addEventListener("blur", this.onWindowBlur);
    body.addEventListener("keyup", this.onKeyUp);
  }

  private currentRange(): Range | null {
    const sel = window.getSelection();
    return sel?.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
  }

  private suppressCurrent(): void {
    this.suppressed = this.currentRange();
  }

  private ensure(): HTMLElement {
    if (this.bar?.isConnected) return this.bar;
    const bar = makeEl("div", "nc-float-bar");
    markSurface(bar, "menu");
    const wrapSelected = (tag: "code" | "mark"): void => {
      // mousedown preventDefault 保住了活选区；万一选区已丢则退回浮条上次展示时的选区（该选区在正文内）。
      const live = window.getSelection()?.toString() ?? "";
      const raw = live.trim() ? live : (this.lastShown?.toString() ?? "");
      if (!raw.trim()) return;
      this.host.insertHtml(`<${tag}>${escapeHtml(raw)}</${tag}>`);
    };
    const add = (label: string, title: string, run: () => void, cls = ""): void => {
      const b = makeEl("button", `nc-float-btn${cls ? ` ${cls}` : ""}`, label);
      b.type = "button";
      b.title = title;
      b.onmousedown = (ev) => ev.preventDefault();
      b.onclick = () => {
        run();
        this.hide();
        // 点完命令后抑制当前（命令执行后的）选区：别因 selectionchange / mouseup 又闪出来；重新拖选/扩选后再弹。
        this.suppressed = this.currentRange();
      };
      bar.append(b);
    };
    add("B", tr("粗体"), () => this.host.exec("bold"), "f-b");
    add("I", tr("斜体"), () => this.host.exec("italic"), "f-i");
    add("U", tr("下划线"), () => this.host.exec("underline"), "f-u");
    add("S", tr("删除线"), () => this.host.exec("strikeThrough"), "f-s");
    add("</>", tr("行内代码"), () => wrapSelected("code"));
    add(tr("高亮"), tr("高亮"), () => wrapSelected("mark"));
    add(tr("清除"), tr("清除格式"), () => this.host.exec("removeFormat"));
    this.bar = bar;
    return bar;
  }

  /**
   * 点在视口内且命中的是笔记窗口自己的区域（含正文上方的工具栏、固定头等自家外壳；选第一行时浮条本就落在工具栏一带）。
   * 命中窗口之外的元素（随手问遮罩、终端 dock、新建文件夹弹窗等）说明有上层浮层压在落点上，不该把浮条画上去。
   */
  private hitsOwnWindow(x: number, y: number): boolean {
    if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) return false;
    const hit = document.elementFromPoint(x, y);
    if (!hit) return false;
    if (this.bar?.contains(hit)) return true;
    const scope = this.body.closest(".sheet-back") ?? this.body;
    return scope.contains(hit);
  }

  /** 浮条自己即将占据的胶囊区域也必须没被更高层浮层盖住（比如半盖在选区上的非模态浮窗）。 */
  private barSpotExposed(left: number, top: number, w: number, h: number): boolean {
    const xs = [left + 6, left + w / 2, left + w - 6];
    const ys = [top + 4, top + h / 2, top + h - 4];
    return xs.every((x) => ys.every((y) => this.hitsOwnWindow(x, y)));
  }

  /** 当前在正文内、焦点在正文内、且端点都在正文内的非折叠选区；否则返回 null。 */
  private selectionRange(): Range | null {
    const sel = window.getSelection();
    const active = document.activeElement;
    if (!sel || sel.isCollapsed || !sel.rangeCount || !active || !this.body.contains(active)) return null;
    if (!this.body.contains(sel.anchorNode) || !this.body.contains(sel.focusNode)) return null;
    return sel.getRangeAt(0);
  }

  sync(): void {
    const range = this.selectionRange();
    if (!range) {
      this.hide();
      return;
    }
    if (this.suppressed) {
      if (sameRange(this.suppressed, range)) {
        this.hide();
        return;
      }
      this.suppressed = null;
    }
    const rects = Array.from(range.getClientRects()).filter(
      (r) => r.width > 1 && r.height > 1 && this.hitsOwnWindow(r.left + r.width / 2, r.top + r.height / 2),
    );
    const anchor = rects.at(-1);
    if (!anchor) {
      this.hide();
      return;
    }
    this.lastShown = range.cloneRange();
    const bar = this.ensure();
    if (!bar.isConnected) mountOverlay(bar);
    const z = appZoom();
    const w = bar.offsetWidth || 220;
    const h = bar.offsetHeight || 32;
    const left = Math.max(8, Math.min(window.innerWidth - w * z - 8, anchor.left + anchor.width / 2 - (w * z) / 2));
    const above = anchor.top - h * z - 8;
    const top = above >= 8 ? above : anchor.bottom + 8;
    if (!this.barSpotExposed(left, top, w * z, h * z)) {
      bar.remove();
      return;
    }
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
    window.removeEventListener("blur", this.onWindowBlur);
    this.body.removeEventListener("keyup", this.onKeyUp);
    this.body.removeEventListener("keydown", this.onBodyKeyDown);
    this.hide();
  }
}
