/**
 * 选中一段就冒出来的追问入口（#868）。
 *
 * 跟主站那颗「问一下」（`web/src/selask.ts`，D416）同一个形状，但两条前提不一样：
 *
 * 1. **这里没有 `#app` 的 zoom**：Learning 是独立文档（iframe 里自己的 `zoom` 也没有），
 *    所以量到的 `getBoundingClientRect()` 直接就是布局 px，不必再除一次倍率 —— 那一步只会把它推进墙里。
 * 2. **认范围的方式不同**：主站按「选区是不是落在聊天区里」，这里要按「选中三段字属于哪一条回答」，
 *    因为追加要挂在**那条回答**上（`data-qa`），而卡片长在它的段落下面。
 *
 * 按下那颗胶囊时选区会被浏览器清掉，所以选文与偏移在 `mouseup` 那一刻就记下来。
 */
import { offsetsOf, plainTextOf } from "./anchors-dom.ts";
import { trimRange } from "./anchor.ts";
import { tr } from "../i18n/index.ts";

/** 一次「这段看不懂」的落点：哪条回答、哪几个字、原文、以及最后一行在哪（摆胶囊用）。 */
export interface Pick {
  qa: string;
  root: HTMLElement;
  start: number;
  end: number;
  text: string;
  rect: DOMRect;
}

export interface PickOpts {
  /** 这一页的问答区；选区落在它外面就不弹。 */
  scope: () => HTMLElement | null;
  /** 点了胶囊：把这段交给页面去开一张卡片。 */
  onPick: (pick: Pick) => void;
}

/** 胶囊与选区之间留的缝。 */
const GAP = 6;
/** 离窗口边缘至少留这么多。 */
const EDGE = 8;

export class PickChip {
  private btn: HTMLButtonElement | null = null;
  private pick: Pick | null = null;
  private timer = 0;
  private started = false;
  private readonly opts: PickOpts;

  constructor(opts: PickOpts) {
    this.opts = opts;
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    // 捕获阶段听：回答里的图会自己处理键盘与点击（翻页、折叠），别被它们的 stopPropagation 吞掉。
    document.addEventListener("mouseup", this.onUp, true);
    document.addEventListener("mousedown", this.onDown, true);
    document.addEventListener("selectionchange", this.onSelectionChange);
    document.addEventListener("keydown", this.onKey, true);
    window.addEventListener("scroll", this.hide, true);
    window.addEventListener("resize", this.hide);
  }

  /** 收起来。选区本身不动（用户还能接着 Ctrl+C）。 */
  hide = (): void => {
    window.clearTimeout(this.timer);
    this.timer = 0;
    this.pick = null;
    if (this.btn) this.btn.hidden = true;
  };

  /** 拆掉（换页 / 关窗）：监听与胶囊一起走，不留定时器。 */
  stop = (): void => {
    if (!this.started) return;
    this.started = false;
    this.hide();
    document.removeEventListener("mouseup", this.onUp, true);
    document.removeEventListener("mousedown", this.onDown, true);
    document.removeEventListener("selectionchange", this.onSelectionChange);
    document.removeEventListener("keydown", this.onKey, true);
    window.removeEventListener("scroll", this.hide, true);
    window.removeEventListener("resize", this.hide);
    this.btn?.remove();
    this.btn = null;
  };

  private readonly onUp = (ev: MouseEvent): void => {
    if (ev.button !== 0) return;
    if (this.btn && ev.target instanceof Node && this.btn.contains(ev.target)) return;
    // 拖选的最后一个 range 在 mouseup 之后才落定，这一拍量出来可能还是上一次的位置。
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      this.timer = 0;
      this.sync();
    }, 0);
  };

  private readonly onDown = (ev: MouseEvent): void => {
    // 点胶囊自己：别让它把选区点没（选区没了就没有那段文字可追问了）。
    if (this.btn && ev.target instanceof Node && this.btn.contains(ev.target)) {
      ev.preventDefault();
      return;
    }
    this.hide();
  };

  private readonly onSelectionChange = (): void => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.toString().trim()) this.hide();
  };

  private readonly onKey = (ev: KeyboardEvent): void => {
    if (ev.key === "Escape") this.hide();
  };

  /** 当前选区能不能弹；能的话把胶囊摆到选区最后一行的下方。 */
  private sync(): void {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return this.hide();
    const range = sel.getRangeAt(0);
    const scope = this.opts.scope();
    if (!scope) return this.hide();
    if (!scope.contains(range.commonAncestorContainer)) return this.hide();
    const holder = range.commonAncestorContainer;
    const host = holder.nodeType === Node.ELEMENT_NODE ? (holder as Element) : holder.parentElement;
    // 输入框 / 可编辑区里的选区不算：那是用户在自己写的东西里选字。
    if (host?.closest("textarea, input, [contenteditable]:not([contenteditable='false'])")) return this.hide();
    const root = answerRootOf(scope, range);
    if (!root) return this.hide();
    const spread = offsetsOf(root, range);
    if (!spread) return this.hide();
    const plain = plainTextOf(root);
    const span = trimRange(plain, spread.start, spread.end);
    const text = plain.slice(span.start, span.end);
    if (!text.trim()) return this.hide();
    // 被拆成好几截的选区（跨段落）只认最后一行的位置：胶囊挨着「选到哪儿」，不按整段的框走。
    const rects = Array.from(range.getClientRects()).filter((r) => r.width > 1 && r.height > 1);
    const last = rects[rects.length - 1];
    if (!last) return this.hide();

    this.pick = { qa: root.dataset.qa ?? "", root, start: span.start, end: span.end, text, rect: last };
    const btn = this.ensure();
    btn.hidden = false;
    const w = btn.offsetWidth;
    const h = btn.offsetHeight;
    const left = Math.min(Math.max(last.right - w, EDGE), Math.max(EDGE, window.innerWidth - w - EDGE));
    let top = last.bottom + GAP;
    // 底下放不下就翻到选区上方 —— 拖在屏幕最底部那几行时胶囊不能跑到窗口外面。
    if (top + h > window.innerHeight - EDGE) top = Math.max(EDGE, last.top - h - GAP);
    btn.style.left = `${left}px`;
    btn.style.top = `${top}px`;
  }

  private ensure(): HTMLButtonElement {
    if (this.btn) return this.btn;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "lp-pick";
    btn.hidden = true;
    btn.textContent = tr("追问这段");
    btn.title = tr("把选中的这段单独问一轮，回答落在旁边一张卡片里");
    btn.setAttribute("aria-label", btn.title);
    btn.onclick = (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const pick = this.pick;
      this.hide();
      if (pick) this.opts.onPick(pick);
    };
    document.body.append(btn);
    this.btn = btn;
    return btn;
  }
}

/** 选区跨着的那些回答里，`commonAncestorContainer` 落进去的那一条（端点在两条回答之间时不认）。 */
function answerRootOf(scope: HTMLElement, range: Range): HTMLElement | null {
  const start = answerOf(scope, range.startContainer);
  const end = answerOf(scope, range.endContainer);
  if (!start || start !== end) return null;
  return start;
}

function answerOf(scope: HTMLElement, node: Node): HTMLElement | null {
  const element = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  const found = element?.closest<HTMLElement>("[data-qa]") ?? null;
  return found && scope.contains(found) ? found : null;
}
