/**
 * 左目录（#869）：一页一行，追问链挂在它出自的那一页下面、往右缩一格。
 *
 * 三条自己定的规矩（都在验收里）：
 * - **只列页**：目录里的每一行要么是一页（主干的一次问答 / 开题那一页），要么是挂在页上的某条链。
 *   叙述性的东西（底稿正文、图、按钮）不进来。
 * - **层级只靠缩进**：不画树线、不画箭头 —— 缩进就是层级，deep 一级多缩一格。
 * - **当前页可辨认**：`.on` 那一行加底色；滚动时由页面那边（`topic.ts` 的 scroll spy）告诉我们换到哪一行。
 *
 * 窄弹窗（容器 < 640px）里这一栏收成顶上一颗按钮 + 浮层：`topic.ts` 调 `toggle()`，
 * 样式在 `topic.css` 的 `@container` 那一节。
 */
import { tr } from "../i18n/index.ts";
import { el } from "./dom.ts";
import type { ChainNode, Outline, TocPage } from "./pages.ts";

export type JumpKind = "opening" | "main" | "chain";

export interface TocOpts {
  /** 一行被点了：跳过去（页给问答 id / `opening`，链给链 id）。 */
  onJump: (key: string, kind: JumpKind) => void;
}

export class Toc {
  /** 左栏本体（`aside.tp-toc`）。 */
  readonly node = el("aside", "tp-toc");
  /** 每一行：`key → 那一行的按钮`（`setCurrent` 只动这里的两个类）。 */
  private readonly rows = new Map<string, HTMLElement>();
  private readonly opts: TocOpts;

  constructor(opts: TocOpts) {
    this.opts = opts;
    this.node.setAttribute("aria-label", tr("页目录"));
  }

  /** 换一份模型重画。空目录整栏收起来（一页都没有时它只是一条占位，白占宽度）。 */
  paint(outline: Outline): void {
    this.rows.clear();
    this.node.replaceChildren();
    const lines: HTMLElement[] = [];
    for (const page of outline.toc) {
      lines.push(this.pageRow(page));
      for (const node of page.chains) this.pushChain(lines, node);
    }
    if (outline.orphans.length) {
      // 锚点那一页已经不在了的链：照样列出，但说明它找不到出处（不然用户会以为目录漏了）。
      lines.push(el("p", "toc-cap", tr("找不到出处")));
      for (const node of outline.orphans) this.pushChain(lines, node);
    }
    this.node.hidden = lines.length === 0;
    if (lines.length) this.node.append(...lines);
  }

  /** 标出当前页（滚动时调，点击时也调）。 */
  setCurrent(key: string): void {
    for (const [id, row] of this.rows) row.classList.toggle("on", id === key);
  }

  /** 窄版：开 / 合浮层。宽的时候它不起作用（CSS 只在窄容器里认 `.open`）。 */
  toggle(open?: boolean): void {
    const next = open ?? !this.node.classList.contains("open");
    this.node.classList.toggle("open", next);
  }

  private pageRow(page: TocPage): HTMLElement {
    const row = el("button", "toc-row toc-page");
    row.type = "button";
    row.dataset.key = page.key;
    row.dataset.kind = page.kind;
    row.append(el("span", "toc-q", page.kind === "opening" ? tr("底稿") : page.q));
    row.onclick = () => this.opts.onJump(page.key, page.kind);
    this.rows.set(page.key, row);
    return row;
  }

  private pushChain(lines: HTMLElement[], node: ChainNode): void {
    const row = el("button", "toc-row toc-chain");
    row.type = "button";
    row.dataset.key = node.id;
    row.dataset.kind = "chain";
    row.dataset.depth = String(node.depth);
    // 缩进只用 CSS 变量，不在 JS 里算像素：字号 80~200% 与窄版都要跟着自己那一档走。
    row.style.setProperty("--depth", String(node.depth));
    row.append(el("span", "toc-q", node.q || tr("追问")));
    if (node.anchor) {
      const from = el("span", "toc-from", tr("出处于「{p1}」", { p1: shortQuote(node.anchor) }));
      from.title = node.anchor;
      row.append(from);
    }
    row.onclick = () => this.opts.onJump(node.id, "chain");
    this.rows.set(node.id, row);
    lines.push(row);
    for (const child of node.children) this.pushChain(lines, child);
  }
}

/** 出处那一行小字：太长就截，全句在 `title` 里。 */
function shortQuote(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 18 ? `${flat.slice(0, 18)}…` : flat;
}
