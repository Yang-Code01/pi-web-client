/**
 * 地图（#869）：一条线一块，从左往右长，块里按先后一行一个问题；点一行就跳到那一页。
 *
 * 为什么「一条线一块」而不是「一次问答一块」：主干问上二十句、每句再挂三条链时，后者会横着拉出
 * 一百多块，谁也不看；按线分块之后一个屏能看到「底稿 / 主干 / 三条链」的全貌，
 * 块内那几行仍然按先后排（点一行还是跳到那一行）。
 *
 * 跳之前的位置由页面（`topic.ts`）记下来，跳完在内容顶上给一颗「回到刚才那一页」——
 * 地图自己不记状态：它一收起就得靠别人记住「刚才是从哪儿来的」。
 */
import { tr } from "../i18n/index.ts";
import { el } from "./dom.ts";
import type { JumpKind } from "./toc.ts";
import type { MapBlock, Outline } from "./pages.ts";

/** 跳之前站在哪儿：哪一行 + 当时滚到多深。 */
export interface MapFrom {
  key: string;
  scrollTop: number;
}

export interface MapOpts {
  onJump: (key: string, kind: JumpKind, from: MapFrom) => void;
}

export class LearningMap {
  /** 整块浮层（覆盖在问答区上）。默认 `hidden`。 */
  readonly node = el("div", "tp-map");
  private readonly board = el("div", "tp-map-board");
  private readonly opts: MapOpts;
  private from: MapFrom = { key: "", scrollTop: 0 };

  constructor(opts: MapOpts) {
    this.opts = opts;
    this.node.hidden = true;
    this.node.append(this.board);
  }

  get opened(): boolean {
    return !this.node.hidden;
  }

  /** 打开：按这份模型铺板子，并记住「从哪儿来的」。 */
  open(outline: Outline, from: MapFrom): void {
    this.from = from;
    this.board.replaceChildren(...outline.blocks.map((block) => this.block(block)));
    this.node.hidden = false;
    this.board.scrollLeft = 0;
  }

  close(): void {
    this.node.hidden = true;
  }

  toggle(outline: Outline, from: MapFrom): void {
    if (this.opened) this.close();
    else this.open(outline, from);
  }

  private block(block: MapBlock): HTMLElement {
    const box = el("section", "tp-map-block");
    box.dataset.block = block.key;
    box.dataset.kind = block.kind;
    box.dataset.depth = String(block.depth);
    // 层级用「往下错开」表示：缩进量交给 CSS（字号 80~200% 时跟着自己那一档走）。
    box.style.setProperty("--depth", String(block.depth));
    const head = el("button", "tp-map-head");
    head.type = "button";
    head.append(el("span", "tp-map-title", titleOf(block)));
    // 头上那颗也点得动：一块的第一行就是它的入口（底稿那一块没有行，只能点它）。
    head.onclick = () => this.jump(block.rows[0]?.key ?? block.key, block.kind === "opening" ? "opening" : block.kind);
    box.append(head);
    if (!block.rows.length) {
      box.append(el("p", "tp-map-empty", block.kind === "opening" ? tr("这一段就是底稿") : tr("这一条还没有问答")));
      return box;
    }
    const rows = el("div", "tp-map-rows");
    for (const row of block.rows) {
      const hit = el("button", "tp-map-row");
      hit.type = "button";
      hit.dataset.key = row.key;
      hit.append(el("span", "tp-map-q", row.q || tr("（没有写问题）")));
      hit.onclick = () => this.jump(row.key, block.kind === "opening" ? "opening" : block.kind);
      rows.append(hit);
    }
    box.append(rows);
    return box;
  }

  private jump(key: string, kind: JumpKind): void {
    this.close();
    this.opts.onJump(key, kind, this.from);
  }
}

function titleOf(block: MapBlock): string {
  if (block.kind === "opening") return tr("底稿");
  if (block.kind === "main") return tr("主干");
  return block.title || tr("追问");
}
