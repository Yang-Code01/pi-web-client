/**
 * 地图（#869）：一条线一块，**按树摆** —— 链挂在它长出来的那一块右边，中间连一条线。
 *
 * 以前是「一行并排、越深的往下错开一点」：块之间没有任何关系可看，用户分不出哪条链是从哪一句
 * 长出来的（截图里的两块并排、没有一条线）。现在与左目录、与正文里的划线是同一份层级：
 * 块按 `depth` 分列，子块挨着父块里它引用那一行，横向那段线就是「它从这句长出来」。
 *
 * 位置是量出来再摆的：块高随问题长短变，先全部按静态排版塞进画布量 `offsetHeight`，
 * 再算每一块的 `top`。这样字号 80%~200%、长问题折行，线也不会跑到块外面去。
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
  /**
   * 一块 / 一行被点了：`key` 是页的问答 id，链则是链自己的 id（`kind === "chain"`）；
   * `at` 是链里要落到的那条问答（块头、页都没有）。
   */
  onJump: (key: string, kind: JumpKind, from: MapFrom, at?: string) => void;
}

/** 一块的宽与两列之间的空（线就画在这段空里）。 */
const COL_W = 240;
const COL_GAP = 56;
/** 上下两块之间至少留这么多。 */
const ROW_GAP = 14;
const PAD = 16;

interface Placed {
  block: MapBlock;
  node: HTMLElement;
  top: number;
  height: number;
}

export class LearningMap {
  /** 整块浮层（覆盖在问答区上）。默认 `hidden`。 */
  readonly node = el("div", "tp-map");
  private readonly board = el("div", "tp-map-board");
  private readonly canvas = el("div", "tp-map-canvas");
  private readonly opts: MapOpts;
  private from: MapFrom = { key: "", scrollTop: 0 };

  constructor(opts: MapOpts) {
    this.opts = opts;
    this.node.hidden = true;
    this.board.append(this.canvas);
    this.node.append(this.board);
  }

  get opened(): boolean {
    return !this.node.hidden;
  }

  /** 打开：按这份模型铺板子（`title` 是这一份的名字，主干那块拿它当抬头）。 */
  open(outline: Outline, from: MapFrom, title = ""): void {
    this.from = from;
    // 先露面再量：`hidden` 的盒子里量出来全是 0，块会叠在一起、线也接不上。
    this.node.hidden = false;
    this.layout(outline.blocks, title);
    this.board.scrollLeft = 0;
    this.board.scrollTop = 0;
  }

  close(): void {
    this.node.hidden = true;
  }

  toggle(outline: Outline, from: MapFrom, title = ""): void {
    if (this.opened) this.close();
    else this.open(outline, from, title);
  }

  /** 铺 + 量 + 摆 + 连线。 */
  private layout(blocks: MapBlock[], title: string): void {
    const placed: Placed[] = [];
    const byKey = new Map<string, Placed>();
    for (const block of blocks) {
      const node = this.block(block, title);
      const item: Placed = { block, node, top: 0, height: 0 };
      placed.push(item);
      byKey.set(block.key, item);
    }
    this.canvas.replaceChildren(...placed.map((item) => item.node));
    // 先量一遍：块高由内容决定，线要接在它引用那一行的中线上。
    for (const item of placed) item.height = item.node.offsetHeight;

    // 每一列各自往下排：同一列的块不叠在一起，不同列的块可以并排、各接各的行。
    const cursor = new Map<number, number>();
    let bottom = PAD;
    for (const item of placed) {
      const parent = item.block.parent ? byKey.get(item.block.parent) : undefined;
      const x = xOf(item.block);
      const floor = cursor.get(x) ?? 0;
      if (!parent) item.top = Math.max(bottom, floor);
      else {
        // 挨着父块里它引用那一行：线从那一行横着出来（不再往下推到父块结束之后，
        // 那样右栏会整块沉到父块底下，一条长竖线穿过半张图）。
        const want = parent.top + linkIn(parent, item) - headCenter(item);
        item.top = Math.max(want, floor, PAD);
      }
      cursor.set(x, item.top + item.height + ROW_GAP);
      if (!parent) bottom = item.top + item.height + ROW_GAP;
    }

    const width = Math.max(...placed.map((item) => xOf(item.block) + COL_W), COL_W) + PAD;
    const height = Math.max(...placed.map((item) => item.top + item.height), 0) + PAD;
    this.canvas.style.width = `${width}px`;
    this.canvas.style.height = `${height}px`;
    for (const item of placed) {
      item.node.style.left = `${xOf(item.block)}px`;
      item.node.style.top = `${item.top}px`;
    }
    this.links(placed, byKey);
  }

  /**
   * 连线：父块右边 → 子块左边。
   *
   * 水平那段接在「它引用的那一行」上；子块想让线正好落在自己抬头那行，位置通常算得刚好，
   * 被上下一挤（同列撞车）时再补一小段竖线 —— 不然线会停在半空。
   */
  private links(placed: Placed[], byKey: Map<string, Placed>): void {
    for (const item of placed) {
      const parent = item.block.parent ? byKey.get(item.block.parent) : undefined;
      if (!parent) continue;
      const y = parent.top + linkIn(parent, item);
      const from = xOf(parent.block) + COL_W;
      const to = xOf(item.block);
      const h = el("div", "tp-map-link h");
      h.style.left = `${from}px`;
      h.style.top = `${y}px`;
      h.style.width = `${Math.max(to - from - 8, 8)}px`;
      this.canvas.append(h);
      const head = item.top + headCenter(item);
      if (Math.abs(head - y) < 2) continue;
      const v = el("div", "tp-map-link v");
      v.style.left = `${to - 8}px`;
      v.style.top = `${Math.min(head, y)}px`;
      v.style.height = `${Math.abs(head - y)}px`;
      this.canvas.append(v);
    }
  }

  private block(block: MapBlock, title: string): HTMLElement {
    const box = el("section", "tp-map-block");
    box.dataset.block = block.key;
    box.dataset.kind = block.kind;
    box.dataset.depth = String(block.depth);
    const head = el("button", "tp-map-head");
    head.type = "button";
    head.append(el("span", "tp-map-title", headOf(block, title)));
    // 头上那颗也点得动：主干那块的入口是它的第一行，链那块的入口是这条链自己 —— 链里的问答 id
    // 不是链 id，以前把它当链 id 跳，落到一整页「这条追问链不在了」（块内那几行也一样）。
    head.onclick = () =>
      block.kind === "chain" ? this.jump(block.key, "chain") : this.jump(block.rows[0]?.key ?? block.key, block.kind);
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
      // 链里的行：打开那条链，并落在这条问答上（链里的问答不在正文里，只有右栏 / 链页看得见）。
      hit.onclick = () =>
        block.kind === "chain" ? this.jump(block.key, "chain", row.key) : this.jump(row.key, block.kind);
      rows.append(hit);
    }
    box.append(rows);
    return box;
  }

  private jump(key: string, kind: JumpKind, at?: string): void {
    this.close();
    this.opts.onJump(key, kind, this.from, at);
  }
}

/** 块在画布上的横坐标：一级一列。 */
function xOf(block: MapBlock): number {
  return PAD + block.depth * (COL_W + COL_GAP);
}

/** 块头的中线（相对块）：线接不上引用的那一行时退到这儿。 */
function headCenter(item: Placed): number {
  const head = item.node.querySelector<HTMLElement>(".tp-map-head");
  return head ? head.offsetTop + head.offsetHeight / 2 : 12;
}

/** 子块从父块哪一行长出来：父块里那一行（锚点问答）的中线；找不到就接块头。 */
function linkIn(parent: Placed, child: Placed): number {
  const key = child.block.anchorQa;
  const row = key ? parent.node.querySelector<HTMLElement>(`[data-key="${cssSafe(key)}"]`) : null;
  return row ? row.offsetTop + row.offsetHeight / 2 : headCenter(parent);
}

/**
 * 块头写什么：主干是这一份的名字（没给就写「主干」），链是它从哪段话长出来的。
 *
 * 链以前把头写成「第一句问题」，下面第一行又是同一句 —— 打开地图第一眼就是同一句话写两遍。
 * 现在头是引文（「函数」），行才是问题（「函数是什么？」）。
 */
function headOf(block: MapBlock, title: string): string {
  if (block.kind === "opening") return tr("底稿");
  if (block.kind === "main") return title.trim() || tr("主干");
  const quote = block.anchor?.trim() ?? "";
  return quote || block.title || tr("追问");
}

/** 选择器里用得到的那几个字符转义（问答 id 是 `q-xxx` 这种，正常用不上，兜个底）。 */
function cssSafe(value: string): string {
  return value.replace(/["\\]/g, "\\$&");
}
