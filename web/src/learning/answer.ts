/**
 * 一条回答的边收边画（#866）。
 *
 * 吃的是「目前为止收到的全部文本」：`scanStream` 切出已写完的块 + 末尾那半截。块是**只追加**的
 * （模型一行一个对象），所以已经画好的节点一律不重建 —— 重建会让图闪一下白、把 `steps` 翻回第一页、
 * 把正在读的那一行顶走。只有 `reset`（模型去查资料）才整条清空。
 *
 * 半截的块（`live`）单独一格，画不出来就静默（`blocks.ts` 的约定）：模型写第二张图时，
 * 第一张已经在屏幕上，用户不该看见「这张图没画出来」闪一下。
 */
import { tr } from "../i18n/index.ts";
import { renderBlock } from "./blocks.ts";
import { el } from "./dom.ts";
import { scanStream, type Block } from "./stream.ts";

/** 画完一块之后再给它补点什么（复述页给每张图挂一颗书签，见 #871）。 */
export interface AnswerOpts {
  decorate?: (index: number, block: Block, node: HTMLElement) => void;
  /** 「已存到资料」被点了（#873）。 */
  onSaved?: (path: string) => void;
}

export class AnswerView {
  /** 这一条回答的容器（调用方插到问答那一格里）。 */
  readonly root: HTMLElement;
  private readonly opts: AnswerOpts;
  /** 已画好的块（`null` 表示这一块这一版不画，占个位免得编号错开）。 */
  private readonly blocks: (HTMLElement | null)[] = [];
  /** 末尾那半截。 */
  private live: HTMLElement | null = null;
  /** 连 JSON 都还没开始写时的兜底正文（模型的「好的，我看一下」这类前言）。 */
  private raw: HTMLElement | null = null;
  /** 图 id 的命名空间序号：**只增不减**，`reset` 也不回头（同一条回答里两张图才不会撞）。 */
  private seq = 0;

  constructor(opts: AnswerOpts = {}) {
    this.opts = opts;
    this.root = el("div", "lp-answer");
  }

  /** 收到新的全文：把多出来的块补上，再把末尾那半截换掉。 */
  update(text: string): void {
    const { done, live } = scanStream(text);
    // 块只增不减（`scanStream` 是对同一段文本重扫，已写完的前缀不会变）。万一变少了，那就整条重来。
    if (done.length < this.blocks.length) this.clear();
    for (let i = this.blocks.length; i < done.length; i += 1) {
      const node = this.paintBlock(done[i]);
      this.blocks.push(node);
      if (node) {
        this.root.append(node);
        if (this.opts.decorate) this.opts.decorate(i, done[i], node);
      }
    }
    this.paintLive(live);
    this.paintRaw(text, done.length === 0 && !live);
  }

  /**
   * 画一块。**一块出问题不许把整条回答带崩**：渲染层本来就只干白名单 + 字符串状态机，
   * 真抛了就降级成一句人话，后面的块照画。
   */
  private paintBlock(block: Block): HTMLElement | null {
    try {
      return renderBlock(block, `d${(this.seq += 1)}`, { onSaved: this.opts.onSaved });
    } catch {
      return el("p", "lp-note", tr("这张图没画出来"));
    }
  }

  /** 之前说的话作废（模型去查资料了）：清空重画，别把「我查一下」留在答案里。 */
  reset(): void {
    this.clear();
  }

  /** 收尾：摘掉「还在写」的光标与半截那格。 */
  settle(): void {
    this.root.classList.remove("live");
    this.live?.remove();
    this.live = null;
  }

  private clear(): void {
    this.blocks.length = 0;
    this.live = null;
    this.raw = null;
    this.root.replaceChildren();
  }

  /**
   * 末尾那半截。文字块直接在原地改字（每来一段就换一个节点会让光标一直跳），
   * 图这类就先试试，画不出来什么也不做。
   */
  private paintLive(block: Block | null): void {
    this.root.classList.toggle("live", !!block);
    if (!block) {
      this.live?.remove();
      this.live = null;
      return;
    }
    const node = renderBlock(block, `l${(this.seq += 1)}`, { live: true });
    if (this.live?.className === node?.className && this.live?.tagName === "P" && node) {
      this.live.textContent = node.textContent;
      // 刚补上的已完成块会被 `update()` 追加到末尾，这一格就落到中间了：改完字再挪回末尾。
      if (this.root.lastElementChild !== this.live) this.root.append(this.live);
      return;
    }
    this.live?.replaceWith(node ?? el("span"));
    if (node) {
      this.live = node;
      this.root.append(node);
    } else this.live = null;
  }

  /** 还没切出任何块、但已经有字：先按纯文本显示，别让用户对着空盒子等。 */
  private paintRaw(text: string, want: boolean): void {
    const body = want ? text.trim() : "";
    if (!body) {
      this.raw?.remove();
      this.raw = null;
      return;
    }
    const node = el("p", "lp-text lp-raw", body);
    if (this.raw) this.raw.replaceWith(node);
    else this.root.prepend(node);
    this.raw = node;
  }
}

/** 历史问答（磁盘上那份 `text`）：一次性切块画出来，没有流。 */
export function paintAnswer(text: string, opts: AnswerOpts = {}): HTMLElement {
  const view = new AnswerView(opts);
  view.update(text);
  view.settle();
  return view.root;
}
