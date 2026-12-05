/**
 * 一页的问答区（#868）：主干学习页与「展开成一整页」的追问链页共用这一块。
 *
 * 一页 = 某条线程的问答 + 挂在这些问答上的追问卡片。两页的差别只在**哪条线程**：
 * 学习页是主干（`main`），链页是那条链的 id —— 于是「整页里再选中再问」不需要另写一套：
 * 在新页面上选中的那段，锚点落在这一页的问答里，父链自然就是这一页的线程（桥那边推出来的）。
 *
 * 卡片**插在锚点所在的那一块后面**（不是浮层）：要「对齐它引用的那段」，浮层得在滚动、改字号、
 * 换主题时一路跟着重算位置；插进文档流之后这件事由浏览器负责，字号 200% 也不会飘出去。
 */
import { fmtRelative, tr } from "../i18n/index.ts";
import type { ChainRow, QaRow, TopicDetail } from "./api.ts";
import type { Block } from "./stream.ts";
import { locateIn, mergeRanges, type Span } from "./anchor.ts";
import { blockAfter, paintMarks, paintRanges, plainTextOf, rangeOf } from "./anchors-dom.ts";
import { paintAnswer } from "./answer.ts";
import { chainCard, newChainId } from "./cards.ts";
import { button, el } from "./dom.ts";
import type { LearningModelRef } from "./frame.ts";
import { markSpans, toneClass } from "./marks.ts";
import { PickChip, type Pick, type PickWhere } from "./pick.ts";
import { openMarkMenu } from "./popover.ts";
import { openSaved } from "./saved.ts";

export interface ThreadHost {
  ws: () => string;
  slug: string;
  /** 这一页是哪条线程：主干 `main`，链页是那条链的 id。 */
  thread: string;
  writable: boolean;
  model: () => LearningModelRef | null;
  draft: () => string;
  files: () => string[];
  /** 标黄 / 取消标记（#870）：页面负责落盘并重画。 */
  onMark: (qaId: string, where: PickWhere, mark: { start: number; end: number; text: string }) => void;
  onUnmark: (qaId: string, where: PickWhere, span: Span) => void;
  /** 点「展开」：去那条链的整页。 */
  onExpand: (chainId: string) => void;
  /** 点「复述」（#871）：去那条问答的复述页。不给就没有这颗按钮（列表页 / 链页暂时都不给）。 */
  onRetell?: (qaId: string) => void;
  /** 每画完一块再补点什么（复述页给图挂书签）。 */
  decorate?: (qaId: string, index: number, block: Block, node: HTMLElement) => void;
  /** 问完 / 删完之后重取一份再画。 */
  onChanged: () => void;
  /** 被删掉的正是当前这一页的那条链（链页要往上一层走）。 */
  onDeleted: (chainId: string) => void;
}

export class ThreadBody {
  /** 滚动区（页面把它夹在头与底之间）。 */
  readonly node = el("div", "ln-thread");
  private readonly host: ThreadHost;
  private readonly chip: PickChip;

  constructor(host: ThreadHost) {
    this.host = host;
    this.chip = new PickChip({
      scope: () => this.node,
      onPick: (pick, question) => this.compose(pick, question),
      onMark: (pick) => host.onMark(pick.qa, pick.where, { start: pick.start, end: pick.end, text: pick.text }),
    });
    this.chip.start();
  }

  /** 画一页。`before` 是页面上文（底稿、开题），`after` 是下文（起步问题）。 */
  paint(detail: TopicDetail, before: HTMLElement[] = [], after: HTMLElement[] = []): void {
    const roots = new Map<string, HTMLElement>();
    const turns = threadQa(detail.qa, this.host.thread).map((row) => this.turnOf(row, roots));
    const lost: HTMLElement[] = [];
    const grouped = this.groupChains(threadChains(detail.chains, this.host.thread), roots, lost, detail.qa);
    for (const [qaId, group] of grouped) this.paintAnchors(roots.get(qaId)!, group, detail.qa);
    this.node.replaceChildren(...before, ...turns, ...lost, ...after);
  }

  /** 一格问答：问题、回答、标记、复述入口、时间。`roots` 收下它的回答容器（画点划线与卡片要用）。 */
  private turnOf(row: QaRow, roots: Map<string, HTMLElement>): HTMLElement {
    const turn = el("section", "lp-turn");
    // 页颜色（#870）：整格铺一层那支笔的淡色，目录那一行的小色点用的是同一档。
    const tone = toneClass(row.color);
    if (tone) turn.classList.add("has-tone", tone);
    const asked = el("p", "lp-q", row.q);
    // 问题也能标黄：`data-q` 与回答的 `data-qa` 是同一套口径（选区落在谁上面就标谁）。
    asked.dataset.q = row.id;
    turn.append(asked);
    const root = paintAnswer(String(row.text ?? ""), {
      ...(this.host.decorate
        ? { decorate: (index, block, node) => this.host.decorate?.(row.id, index, block, node) }
        : {}),
      // 「已存到资料」：点开就地看（#873）。路径校验在桥那边，这里只管把面板叫出来。
      onSaved: (path) => openSaved({ ws: this.host.ws, slug: this.host.slug }, path),
    });
    root.dataset.qa = row.id;
    turn.append(root);
    // 「复述」挂在回答右上角（悬停才现）：觉得自己懂了的时候才需要它。
    if (this.host.onRetell && this.host.writable) {
      const retell = button(tr("复述"), "lp-retell");
      retell.title = tr("用自己的话讲一遍，看看有没有讲错");
      retell.onclick = () => this.host.onRetell?.(row.id);
      turn.append(retell);
    }
    turn.append(el("p", "lp-when", fmtRelative(row.at)));
    if (row.interrupted) turn.append(el("p", "lp-flag", tr("中断了")));
    // 标记先画、点划线后画（后者要能包在黄底里面，见 `anchors-dom.ts`）。
    this.paintMarksAt(asked, row.id, "question", row.qmarks);
    this.paintMarksAt(root, row.id, "answer", row.marks);
    roots.set(row.id, root);
    return turn;
  }

  /**
   * 把链按「锚在哪条问答上」分组。
   *
   * 无处可挂的卡片（锚点在一条已经不在这一页的问答上 / 原文改了找不回来）留到末尾：
   * 链条目本身不能因为画不出下划线就消失。
   */
  private groupChains(
    chains: ChainRow[],
    roots: Map<string, HTMLElement>,
    lost: HTMLElement[],
    qa: QaRow[],
  ): Map<string, ChainRow[]> {
    const grouped = new Map<string, ChainRow[]>();
    for (const chain of chains) {
      const qaId = chain.anchor?.qa;
      if (!qaId || !roots.has(qaId)) {
        lost.push(this.card(chain, qa));
        continue;
      }
      const group = grouped.get(qaId) ?? [];
      group.push(chain);
      grouped.set(qaId, group);
    }
    return grouped;
  }

  /** 收起来：选区胶囊的监听与胶囊本身都拆掉（换页 / 关窗）。 */
  dispose(): void {
    this.chip.stop();
  }

  // ------------------------------------------------------------ 锚点与卡片

  /** 把这一格的标记画出来（画不出来的不画，数据留着）。 */
  private paintMarksAt(node: HTMLElement, qaId: string, where: PickWhere, raw: unknown): void {
    const spans = markSpans(plainTextOf(node), raw);
    paintMarks(node, spans, (span) => this.markMenu(span, qaId, where, node));
  }

  /** 点一处标记：取消它，或者拿它接着问（问题里的标记只能取消）。 */
  private markMenu(span: Span, qaId: string, where: PickWhere, node: HTMLElement): void {
    const plain = plainTextOf(node);
    const text = plain.slice(span.start, span.end);
    const range = rangeOf(node, span.start, span.end);
    const rect = range?.getBoundingClientRect() ?? node.getBoundingClientRect();
    const actions = [{ label: tr("取消标记"), run: () => this.host.onUnmark(qaId, where, span) }];
    if (where === "answer") {
      actions.push({
        label: tr("用它追问"),
        run: () => this.compose({ qa: qaId, where, root: node, start: span.start, end: span.end, text, rect }),
      });
    }
    openMarkMenu(rect, actions);
  }

  /** 一条回答上的下划线 + 每张卡片插在它引用那一块的后面。 */
  private paintAnchors(root: HTMLElement, group: ChainRow[], qa: QaRow[]): void {
    const plain = plainTextOf(root);
    const known = group.filter((chain) => chain.anchor);
    const spans = known
      .map((chain) => {
        const found = locateIn(plain, chain.anchor!);
        return found ? { id: chain.id, start: found.start, end: found.end } : null;
      })
      .filter((span): span is { id: string; start: number; end: number } => span !== null);
    const merged = mergeRanges(spans, plain.length);
    paintRanges(root, merged, (id) => this.focusCard(id));

    // 插卡片：同一块上挂多条链时按顺序往下摆，别让后插的那张挤到前面去。
    let last: ChildNode | null = null;
    for (const chain of group) {
      const card = this.card(chain, qa);
      const span = merged.find((item) => item.ids.includes(chain.id));
      const block = span ? blockAfter(root, span) : null;
      const at: ChildNode | null = last ?? block;
      if (at) at.after(card);
      else root.append(card);
      last = card;
    }
  }

  /**
   * 一条链的卡片：先把这条链**已经问过的那几轮**摆进去（新链是空的）。
   *
   * `all` 要是**这一份详情里的全部问答**，不是这一页过滤后的那些 —— 链的问答不在这一页的线程里。
   */
  private card(chain: ChainRow, all: QaRow[], first = ""): HTMLElement {
    const host = this.host;
    return chainCard({
      ws: host.ws,
      slug: host.slug,
      chainId: chain.id,
      anchor: chain.anchor ?? { qa: "", start: 0, end: 0, text: "" },
      qa: all.filter((row) => row.thread === chain.id),
      writable: host.writable,
      model: host.model,
      draft: host.draft,
      files: host.files,
      onExpand: host.onExpand,
      onChanged: host.onChanged,
      onDeleted: () => host.onDeleted(chain.id),
      first,
    });
  }

  /**
   * 点划线的字：打开它那一张卡片并聚焦输入框。
   *
   * 「点一段字」与「点展开」是两件事：前者是「我要接着问这一段」，后者是「我要看完整那一页」。
   */
  private focusCard(chainId: string): void {
    const card = this.node.querySelector<HTMLElement>(`[data-chain="${chainId}"]`);
    if (!card) return;
    card.scrollIntoView({ block: "nearest", behavior: "smooth" });
    card.classList.add("on");
    window.setTimeout(() => card.classList.remove("on"), 900);
    card.querySelector<HTMLTextAreaElement>("textarea")?.focus();
  }

  /**
   * 选中一段 + 在入口里打的那句 → 当场摆一张卡片，并把问题发出去（还没落盘：第一轮答完才是一条真的链）。
   *
   * `question` 为空是「用它追问」那条路：只摆空卡片、把光标放进去，问什么由用户在卡里打。
   */
  private compose(pick: Pick, question = ""): void {
    const id = newChainId();
    const chain: ChainRow = {
      id,
      at: Date.now(),
      anchor: { qa: pick.qa, start: pick.start, end: pick.end, text: pick.text },
      parent: null,
      qaCount: 0,
      lastQuestion: "",
    };
    const card = this.card(chain, [], question);
    const span = { id: chain.id, start: pick.start, end: pick.end, ids: [chain.id] };
    const block = blockAfter(pick.root, span);
    if (block) block.after(card);
    else pick.root.append(card);
    card.scrollIntoView({ block: "nearest" });
    if (!question) card.querySelector<HTMLTextAreaElement>("textarea")?.focus();
  }
}

/** 这一页要画的问答：主干页是不带 `thread`（或 `main`）的那些，链页是 `thread === id` 的那些。 */
export function threadQa(qa: QaRow[] | undefined, thread: string): QaRow[] {
  // 旧桥 / 半截响应里可能没有这两样：页面上少画一点也不要抛（一片异常堆在列表里比空白更难查）。
  return (qa ?? []).filter((row) => (row.thread ?? "main") === thread);
}

/** 这一页要画的链：主干的链条目 `parent === null`，链页的是锚在它上面的那些。 */
export function threadChains(chains: ChainRow[] | undefined, thread: string): ChainRow[] {
  const parent = thread === "main" ? null : thread;
  return (chains ?? []).filter((chain) => chain.parent === parent);
}
