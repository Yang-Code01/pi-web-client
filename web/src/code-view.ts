/**
 * 预览里的代码视图：小文件整份渲染（原有行为）；大文件走虚拟滚动，只给视口附近几十行建 DOM。
 *
 * 几万行文本一次性塞进 DOM 会让样式/布局卡住主线程好几秒（右上方关闭按钮点不动），而且
 * highlight.js 超过 200 KB 就整份放弃高亮。虚拟滚动把 DOM 和排版压到百来行，高亮也只做
 * 当前窗口（窗口自带上下 overscan，多行注释这类跨行语法不会轻易被截断）。
 */
import { highlightFragment, HL_MAX_BYTES, langOf } from "./highlight.ts";

export interface CodeView {
  destroy(): void;
}

/** 行数超过这个值也走虚拟滚动（不只看字节数：短行的大文件一样能撑爆布局）。 */
const VIRTUAL_LINES = 1200;
const OVERSCAN = 60;
const QUANTUM = 30;
const BASE_PAD = 12;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** 超过 200 KB 或行数超过阈值就走虚拟滚动；数行数遇到阈值就停，不扫完整份文本。 */
export function shouldVirtualize(text: string): boolean {
  if (text.length > HL_MAX_BYTES) return true;
  let lines = 1;
  for (let i = 0; i < text.length && lines <= VIRTUAL_LINES; i++) {
    if (text.charCodeAt(i) === 10) lines++;
  }
  return lines > VIRTUAL_LINES;
}

/** Q-031: 代码/配置类文件按扩展名上色；不认识的语言、小文件整份高亮。 */
function mountPlainPreview(body: HTMLElement, text: string, name: string): void {
  const pre = el("pre", "viewer-src");
  const hl = highlightFragment(text, name);
  const lines = text.split(/\r?\n/);
  const gutter = el("div", "ln-gutter", lines.map((_, k) => k + 1).join("\n"));
  const code = el("code");
  if (hl === null) {
    code.textContent = text;
  } else {
    code.className = "hl";
    code.append(hl);
    pre.classList.add("hl");
    pre.dataset.lang = langOf(name) ?? "";
  }
  pre.append(gutter, code);
  body.append(pre);
}

class VirtualCodeView implements CodeView {
  private readonly body: HTMLElement;
  private readonly name: string;
  private readonly lines: string[];
  private readonly pre: HTMLPreElement;
  private readonly gutter: HTMLDivElement;
  private readonly code: HTMLElement;
  private readonly lh: number;
  private readonly ro: ResizeObserver;
  private start = -1;
  private end = -1;
  private raf = 0;
  private dead = false;

  constructor(body: HTMLElement, text: string, name: string) {
    this.body = body;
    this.name = name;
    this.lines = text.split(/\r?\n/);
    this.pre = el("pre", "viewer-src virt");
    this.gutter = el("div", "ln-gutter");
    this.gutter.setAttribute("aria-hidden", "true");
    this.code = el("code");
    this.pre.append(this.gutter, this.code);
    body.append(this.pre);
    this.lh = parseFloat(getComputedStyle(this.pre).lineHeight) || 18.6;
    this.ro = new ResizeObserver(() => this.paint());
    this.ro.observe(body);
    body.addEventListener("scroll", this.onScroll, { passive: true });
    this.paint();
  }

  private readonly onScroll = (): void => {
    if (this.dead || this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      if (!this.dead) this.paint();
    });
  };

  private paint(): void {
    if (this.dead) return;
    const total = this.lines.length;
    const viewH = this.body.clientHeight || 600;
    const first = Math.max(0, Math.floor(this.body.scrollTop / this.lh));
    const s = Math.max(0, Math.floor((first - OVERSCAN) / QUANTUM) * QUANTUM);
    const count = Math.ceil(viewH / this.lh) + OVERSCAN * 2 + 2;
    const e = Math.min(total, s + count);
    if (s === this.start && e === this.end) return;
    this.start = s;
    this.end = e;
    const shown = this.lines.slice(s, e);
    const chunk = shown.join("\n");
    const frag = highlightFragment(chunk, this.name);
    const sx = this.code.scrollLeft;
    if (frag) {
      this.code.className = "hl";
      this.code.replaceChildren(frag);
      this.pre.classList.add("hl");
      this.pre.dataset.lang = langOf(this.name) ?? "";
    } else {
      this.code.className = "";
      this.code.textContent = chunk;
      this.pre.classList.remove("hl");
      delete this.pre.dataset.lang;
    }
    this.gutter.textContent = shown.map((_, k) => s + k + 1).join("\n");
    const top = `${BASE_PAD + s * this.lh}px`;
    const bottom = `${BASE_PAD + (total - e) * this.lh}px`;
    for (const cell of [this.gutter, this.code]) {
      cell.style.paddingTop = top;
      cell.style.paddingBottom = bottom;
    }
    this.code.scrollLeft = sx;
  }

  destroy(): void {
    if (this.dead) return;
    this.dead = true;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.body.removeEventListener("scroll", this.onScroll);
    this.ro.disconnect();
  }
}

/** 把一份代码文本挂进 `.viewer-body`；返回需要清理的视图（小文件同步渲染，返回 null）。 */
export function mountCodePreview(body: HTMLElement, text: string, name: string): CodeView | null {
  if (!shouldVirtualize(text)) {
    mountPlainPreview(body, text, name);
    return null;
  }
  return new VirtualCodeView(body, text, name);
}
