/**
 * 选中一段就冒出来的入口（#868 追问 / #870 标黄）。
 *
 * 跟主站那颗「问一下」（`web/src/selask.ts`，D416）同一个形状，但三条前提不一样：
 *
 * 1. **这里没有 `#app` 的 zoom**：Learning 是独立文档，量到的 `getBoundingClientRect()` 直接就是布局 px。
 * 2. **认范围的方式不同**：回答里看 `[data-qa]`、问题里看 `[data-q]` —— 标记与追问都要挂在**那一条问答**上。
 * 3. **两个动作**：标黄（回答与问题都行）、追问（只有回答行 —— 问题本身就是「要问的东西」，
 *    再拿它开一条链没有意义）。追问**不在这儿发生**：点一下就把这段交给右栏（`side.ts`），
 *    输入框与回答都在那边，正文一个字也不让。
 *
 * 按下那颗胶囊时选区会被浏览器清掉，所以选文与偏移在 `mouseup` 那一刻就记下来。
 */
import { tr } from "../i18n/index.ts";
import { offsetsOf, plainTextOf } from "./anchors-dom.ts";
import { trimRange } from "./anchor.ts";
import { button, el } from "./dom.ts";

/** 选区落在哪儿：回答里（能标黄 + 追问）还是问题里（只能标黄）。 */
export type PickWhere = "answer" | "question";

/** 一次选区的落点：哪条问答、哪几个字、原文、以及最后一行在哪（摆胶囊用）。 */
export interface Pick {
  qa: string;
  where: PickWhere;
  root: HTMLElement;
  start: number;
  end: number;
  text: string;
  rect: DOMRect;
}

export interface PickOpts {
  /** 这一页的问答区；选区落在它外面就不弹。 */
  scope: () => HTMLElement | null;
  /** 回车了：把这段选文和刚打的这句交给页面去开一张卡片（会当场发出去）。 */
  onAsk: (pick: Pick) => void;
  /** 点了「标黄」：把这段存成一处标记。 */
  onMark: (pick: Pick) => void;
}

/** 卡片与选区之间留的缝。 */
const GAP = 6;
/** 离窗口边缘至少留这么多。 */
const EDGE = 8;

export class PickChip {
  private readonly node = el("div", "lp-pick");
  private readonly askBtn = button(tr("追问"), "lp-pick-btn");
  private readonly markBtn = button(tr("标黄"), "lp-pick-btn");
  private pick: Pick | null = null;
  private timer = 0;
  private started = false;
  private readonly opts: PickOpts;

  constructor(opts: PickOpts) {
    this.opts = opts;
    this.node.hidden = true;
    this.node.setAttribute("role", "group");
    this.node.setAttribute("aria-label", tr("选中的这一段"));

    this.askBtn.dataset.act = "ask";
    this.askBtn.title = tr("在右边另开一条线，就这段问一句");
    this.askBtn.onclick = () => this.fire(this.opts.onAsk);
    this.markBtn.title = tr("用荧光笔标这一段（再点一次标记能取消）");
    this.markBtn.dataset.act = "mark";
    this.markBtn.onclick = () => this.fire(this.opts.onMark);
    this.node.append(this.askBtn, this.markBtn);
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    document.body.append(this.node);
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
    this.node.hidden = true;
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
    this.node.remove();
  };

  private readonly onUp = (ev: MouseEvent): void => {
    if (ev.button !== 0) return;
    if (ev.target instanceof Node && this.node.contains(ev.target)) return;
    // 拖选的最后一个 range 在 mouseup 之后才落定，这一拍量出来可能还是上一次的位置。
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      this.timer = 0;
      this.sync();
    }, 0);
  };

  private readonly onDown = (ev: MouseEvent): void => {
    // 点胶囊自己：别让它把选区点没（选区没了就没有那段文字可标 / 可追问了）。
    if (ev.target instanceof Node && this.node.contains(ev.target)) {
      ev.preventDefault();
      return;
    }
    this.hide();
  };

  private readonly onSelectionChange = (): void => {
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.toString().trim()) return;
    this.hide();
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
    const found = rangeRoot(scope, range);
    if (!found) return this.hide();
    const spread = offsetsOf(found.root, range);
    if (!spread) return this.hide();
    const plain = plainTextOf(found.root);
    const span = trimRange(plain, spread.start, spread.end);
    const text = plain.slice(span.start, span.end);
    if (!text.trim()) return this.hide();
    // 被拆成好几截的选区（跨段落）只认最后一行的位置：胶囊挨着「选到哪儿」，不按整段的框走。
    const rects = Array.from(range.getClientRects()).filter((r) => r.width > 1 && r.height > 1);
    const last = rects[rects.length - 1];
    if (!last) return this.hide();

    this.pick = {
      qa: found.qa,
      where: found.where,
      root: found.root,
      start: span.start,
      end: span.end,
      text,
      rect: last,
    };
    // 问题里只能标黄：追问那颗收起来（问了也只会再开一条问这条问题的链）。
    this.askBtn.hidden = found.where !== "answer";
    this.node.hidden = false;
    const w = this.node.offsetWidth;
    const h = this.node.offsetHeight;
    const left = Math.min(Math.max(last.right - w, EDGE), Math.max(EDGE, window.innerWidth - w - EDGE));
    let top = last.bottom + GAP;
    // 底下放不下就翻到选区上方 —— 拖在屏幕最底部那几行时胶囊不能跑到窗口外面。
    if (top + h > window.innerHeight - EDGE) top = Math.max(EDGE, last.top - h - GAP);
    this.node.style.left = `${left}px`;
    this.node.style.top = `${top}px`;
  }

  private fire(run: (pick: Pick) => void): void {
    const pick = this.pick;
    this.hide();
    if (pick) run(pick);
  }
}

/** 选区跨着的那条问答（落在回答里看 `[data-qa]`，落在问题里看 `[data-q]`）。 */
function rangeRoot(scope: HTMLElement, range: Range): { root: HTMLElement; qa: string; where: PickWhere } | null {
  const start = holderOf(scope, range.startContainer);
  const end = holderOf(scope, range.endContainer);
  if (!start || !end) return null;
  if (start.root !== end.root) return null;
  return { root: start.root, qa: start.qa, where: start.where };
}

function holderOf(scope: HTMLElement, node: Node): { root: HTMLElement; qa: string; where: PickWhere } | null {
  const element = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  const answer = element?.closest<HTMLElement>("[data-qa]") ?? null;
  if (answer && scope.contains(answer)) return { root: answer, qa: answer.dataset.qa ?? "", where: "answer" };
  const question = element?.closest<HTMLElement>("[data-q]") ?? null;
  if (question && scope.contains(question)) return { root: question, qa: question.dataset.q ?? "", where: "question" };
  return null;
}
