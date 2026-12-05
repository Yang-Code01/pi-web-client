/**
 * 锚点的 DOM 那一侧（#868）：把一段选区换成字符偏移，再把存下来的偏移画回点划线。
 *
 * 为什么偏移要自己数：`Range.toString()` 会把卡片里的字也算进去（卡片就长在回答中间），
 * 于是「同一个词第二次出现」这类偏移会整体往后挪。这里只数回答自己的文字 —— 标了 `data-nosel`
 * 的子树（卡片、工具栏）整棵跳过，装文字的容器（点划线那一层 `<button>`）照常数 ——
 * 因为包一层按钮不改 `textContent`，偏移在「画过」和「没画过」两种状态下是一样的。
 *
 * 跨段落、跨代码块：不按 DOM 结构去找，而是把整份回答的文字按文档顺序拉成一条字符串，
 * 于是「从第二段中间选到图后面那一段」仍然是一段连续区间 —— 画回去时按文字节点逐段包，
 * 不会硬塞一个包着 `<p>` / `<figure>` 的按钮（那也是不合法的 HTML 嵌套）。
 */
import type { RangeSpan, Span } from "./anchor.ts";

/** 画下划线时整棵跳过的子树（卡片、图例、任何不该算进回答正文的东西）。 */
const NO_SELECT = "data-nosel";

/** 回答自己的文字：按文档顺序把文本节点拼起来，跳过 `data-nosel` 子树。 */
export function plainTextOf(root: HTMLElement): string {
  let out = "";
  walk(root, (node) => {
    out += node.data;
  });
  return out;
}

/** 按文档顺序访问文本节点（跳过 `data-nosel` 子树）。 */
function walk(root: Node, visit: (node: Text) => void): void {
  for (const child of Array.from(root.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) {
      visit(child as Text);
      continue;
    }
    if (child.nodeType !== Node.ELEMENT_NODE) continue;
    if ((child as Element).hasAttribute(NO_SELECT)) continue;
    walk(child, visit);
  }
}

/** 文本节点 + 它在整份回答里的起点。 */
interface Piece {
  node: Text;
  at: number;
}

function piecesOf(root: HTMLElement): Piece[] {
  const pieces: Piece[] = [];
  let at = 0;
  walk(root, (node) => {
    pieces.push({ node, at });
    at += node.data.length;
  });
  return pieces;
}

/**
 * 选区的两个端点 → 整份回答里的字符偏移。两端都在回答外面时返回 `null`（调用方据此不弹入口）。
 *
 * 端点可能落在元素上（拖到段尾、或者选到最后一个字后面），所以元素那一路要按「第几个子节点之前」
 * 把前面的字加总 —— 只认文本节点会在跨段落到边界时算少一段。
 */
export function offsetsOf(root: HTMLElement, range: Range): { start: number; end: number } | null {
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;
  const start = pointOf(root, range.startContainer, range.startOffset);
  const end = pointOf(root, range.endContainer, range.endOffset);
  if (start === null || end === null) return null;
  return start <= end ? { start, end } : { start: end, end: start };
}

/** 一个端点（容器 + 偏移）在回答里的字符偏移。 */
function pointOf(root: HTMLElement, container: Node, offset: number): number | null {
  if (container.nodeType === Node.TEXT_NODE) {
    for (const piece of piecesOf(root)) {
      if (piece.node !== container) continue;
      return piece.at + Math.max(0, Math.min(offset, piece.node.data.length));
    }
    return null;
  }
  // 端点是元素：它的 offset 是「第几个子节点之前」——把前几个子节点里的字加总。
  let total = 0;
  let hit: number | null = null;
  const visit = (node: Node): void => {
    if (hit !== null) return;
    if (node === container) {
      const kids = Array.from(node.childNodes).slice(0, Math.max(0, offset));
      for (const kid of kids) countInto(kid);
      hit = total;
      return;
    }
    // 文本节点要先计数：以前只递归、不累加，走到容器之前的那几段（以及前面的元素里的字）全没算进去，
    // 端点落在元素上时偏移就偏小，锚点存错、下划线画到别处。
    if (node.nodeType === Node.TEXT_NODE) {
      total += (node as Text).data.length;
      return;
    }
    if (node.nodeType === Node.ELEMENT_NODE && (node as Element).hasAttribute(NO_SELECT)) return;
    for (const kid of Array.from(node.childNodes)) {
      visit(kid);
      if (hit !== null) return;
    }
  };
  const countInto = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      total += (node as Text).data.length;
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    if ((node as Element).hasAttribute(NO_SELECT)) return;
    for (const kid of Array.from(node.childNodes)) countInto(kid);
  };
  visit(root);
  return hit;
}

/** 字符偏移 → DOM Range（画下划线用）。越界或落在空白里给 `null`。 */
export function rangeOf(root: HTMLElement, start: number, end: number): Range | null {
  const pieces = piecesOf(root);
  const from = pointNode(pieces, start, false);
  const to = pointNode(pieces, end, true);
  if (!from || !to) return null;
  const range = document.createRange();
  try {
    range.setStart(from.node, from.offset);
    range.setEnd(to.node, to.offset);
  } catch {
    return null;
  }
  return range;
}

/** 偏移落在哪个文本节点的第几个字。`isEnd` 决定「正好在边界上」归前一段还是后一段。 */
function pointNode(pieces: Piece[], at: number, isEnd: boolean): { node: Text; offset: number } | null {
  for (const piece of pieces) {
    const stop = piece.at + piece.node.data.length;
    const inside = isEnd ? at > piece.at && at <= stop : at >= piece.at && at < stop;
    if (inside) return { node: piece.node, offset: at - piece.at };
  }
  return null;
}

/**
 * 把若干互不重叠的区间画成能点的下划线，返回造出来的按钮。
 *
 * **一次按文本节点切完**：同一段文字上可能叠着两条链（合并过之后不会重叠，但相邻的会有），
 * 逐个区间去 `Range.surroundContents` 会把前面算好的偏移弄坏；这里按节点走一遍，
 * 每个节点上把要包的那几截切出来，切完再挂回去，`textContent` 一个字都不多不少。
 */
export function paintRanges(root: HTMLElement, spans: RangeSpan[], onPick: (id: string) => void): HTMLButtonElement[] {
  return wrapSpans(root, spans, (span, text) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "lp-anchor";
    // 用 `data-anchor` 而不是 `data-chain`：卡片上也挂着 `data-chain`，两个同名的属性会让
    // 「点划线 → 打开它那张卡片」找到按钮自己（真跑撞出来的：焦点落在了点划线那颗按钮上）。
    btn.dataset.anchor = span.id;
    btn.textContent = text;
    btn.title = text.trim().slice(0, 120);
    btn.addEventListener("click", () => onPick(span.id));
    return btn;
  });
}

/**
 * 荧光笔标记（#870）：把区间画成 `<mark>`。点它交给 `onPick`（取消 / 用它追问都在那一层）。
 *
 * 画在点划线**之前**：先铺黄底，再让点划线在黄底里面包一层 —— 反过来会把 `<mark>` 塞进按钮里，
 * 黄底就只覆盖按钮的内容区，交接处会露出白缝。
 */
export function paintMarks(root: HTMLElement, spans: Span[], onPick: (span: Span) => void): HTMLElement[] {
  return wrapSpans(
    root,
    spans.map((span, index) => ({ id: String(index), start: span.start, end: span.end })),
    (span, text) => {
      const mark = document.createElement("mark");
      mark.className = "lp-mark";
      mark.dataset.markStart = String(span.start);
      mark.dataset.markEnd = String(span.end);
      mark.textContent = text;
      mark.addEventListener("click", () => onPick({ start: span.start, end: span.end }));
      return mark;
    },
  );
}

/**
 * 把若干互不重叠的区间按**文本节点**切出来包上一层（点划线与荧光笔共用）。
 *
 * 逐个区间去 `Range.surroundContents` 会把前面算好的偏移弄坏，也会在跨段落时塞出不合法的嵌套；
 * 这里是走一遍文本节点、每个节点上把要包的那几截切出来再挂回去，`textContent` 一个字都不多不少。
 */
function wrapSpans<T extends HTMLElement>(
  root: HTMLElement,
  spans: { id: string; start: number; end: number }[],
  make: (span: { id: string; start: number; end: number }, text: string) => T,
): T[] {
  if (!spans.length) return [];
  const made: T[] = [];
  for (const piece of piecesOf(root)) {
    const cuts = spans
      .map((span) => ({
        span,
        from: Math.max(0, span.start - piece.at),
        to: Math.min(piece.node.data.length, span.end - piece.at),
      }))
      .filter((cut) => cut.to > cut.from)
      .sort((a, b) => a.from - b.from);
    if (!cuts.length) continue;
    const text = piece.node.data;
    const fragment = document.createDocumentFragment();
    let at = 0;
    for (const cut of cuts) {
      if (cut.from > at) fragment.append(text.slice(at, cut.from));
      const node = make(cut.span, text.slice(cut.from, cut.to));
      fragment.append(node);
      made.push(node);
      at = cut.to;
    }
    if (at < text.length) fragment.append(text.slice(at));
    piece.node.replaceWith(fragment);
  }
  return made;
}

/**
 * 这段文字在哪儿收尾：跨段落时取 `end` 那一侧所在的块（卡片刻在它下面，才算「对齐它引用的那段」）。
 *
 * 找不到就返回 `null`，调用方把卡片放到回答末尾 —— 链条目不能因为画不出来就消失。
 */
export function blockAfter(root: HTMLElement, span: RangeSpan): HTMLElement | null {
  const range = rangeOf(root, span.start, span.end);
  if (!range) return null;
  let node: Node | null = range.endContainer;
  while (node && node.parentNode !== root) node = node.parentNode;
  if (node?.nodeType !== Node.ELEMENT_NODE) return null;
  const block = node as HTMLElement;
  return block.hasAttribute(NO_SELECT) ? null : block;
}
