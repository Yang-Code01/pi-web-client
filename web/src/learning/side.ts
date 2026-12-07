/**
 * 右栏那一条线（#868「另开一条线」）：三栏里的右栏。
 *
 * 以前选中一段之后，输入框和回答都长在正文里 —— 卡片插在锚点下面，正文被挤、被挡，
 * 「另开一条线」只剩个名字。现在选文只在正文上留一条参考线（`thread.ts` 的 `paintAnchors`），
 * 问与答一律发生在这一栏：先是一张「这段问什么」的小卡，发出去就换成那条链本身。
 *
 * 这一栏只是个容器：问答的排版、流式、追问输入框全交给 `cards.ts` 的 `chainCard`，
 * 与链页用的是同一份实现 —— 免得「栏里能问、整页不能问」这种两处漂移。
 */
import { tr } from "../i18n/index.ts";
import type { ChainRow, QaRow } from "./api.ts";
import { chainCard, newChainId } from "./cards.ts";
import { button, el } from "./dom.ts";
import type { LearningModelRef } from "./frame.ts";
import type { Pick } from "./pick.ts";

export interface SideHost {
  ws: () => string;
  slug: string;
  writable: boolean;
  model: () => LearningModelRef | null;
  draft: () => string;
  files: () => string[];
  /** 卡片上点「展开」：去那条链的整页。 */
  onExpand: (chainId: string) => void;
  /** 问完一轮：让页面重取一份（左边目录要多出一行）。 */
  onChanged: () => void;
}

/** 这一栏现在挂着的是哪条链（没开就是空串）。 */
export class SidePane {
  readonly node = el("aside", "tp-side");
  private readonly cap = el("p", "tp-side-cap");
  private readonly body = el("div", "tp-side-body");
  private readonly host: SideHost;
  private open = false;
  /** 现在栏里摆的是哪一条链（重画时要按它把新的轮数换上去）。 */
  private showing: string | null = null;

  constructor(host: SideHost) {
    this.host = host;
    this.node.hidden = true;
    const close = button(tr("收起"), "ln-btn tp-side-close");
    close.dataset.act = "side-close";
    close.onclick = () => this.close();
    const head = el("header", "tp-side-head");
    head.append(this.cap, close);
    this.node.append(head, this.body);
    this.node.setAttribute("aria-label", tr("另开一条线"));
    // Esc 收起来：跟胶囊、跟主站那几扇弹层同一个手感。
    this.node.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") {
        ev.stopPropagation();
        this.close();
      }
    });
  }

  /** 选了一段、点了「追问」：先把输入框摆出来（`question` 非空就直接发）。 */
  show(pick: Pick, question = ""): void {
    this.showing = null;
    this.cap.textContent = brief(pick.text);
    this.cap.title = pick.text.trim();
    this.reveal();
    if (question) this.ship(pick, question);
    else this.form(pick);
  }

  /**
   * 目录里点一行链、或者点正文里那条划线、或者从地图点进来：把那条线换到栏里（已问过的轮次一起）。
   * `at` 是地图上点的那条问答：滚到它、闪一下 —— 链里的问答不在正文里，只有这一栏看得见。
   */
  showChain(chain: ChainRow, qa: QaRow[], at?: string): void {
    this.showing = chain.id;
    this.cap.textContent = brief(chain.anchor?.text ?? chain.lastQuestion ?? "");
    this.cap.title = chain.anchor?.text ?? chain.lastQuestion ?? "";
    this.reveal();
    this.body.replaceChildren(
      chainCard({
        ws: this.host.ws,
        slug: this.host.slug,
        chainId: chain.id,
        anchor: chain.anchor ?? { qa: "", start: 0, end: 0, text: "" },
        qa: qa.filter((row) => row.thread === chain.id),
        writable: this.host.writable,
        model: this.host.model,
        draft: this.host.draft,
        files: this.host.files,
        onExpand: this.host.onExpand,
        onChanged: this.host.onChanged,
        onDeleted: () => this.close(),
      }),
    );
    // 点划线进来时手已经在「问这一条」上了：输入框直接拿焦点（跟以前卡片那条路一样）。
    // 从地图点一行进来是「看这一条」，焦点留在原地，别把人从落点上带走。
    if (at) this.land(at);
    else this.body.querySelector<HTMLElement>(".lp-card-input")?.focus({ preventScroll: true });
  }

  /** 落到链里的某一条问答：滚进视野并闪一下（跟正文里跳页同一个手感）。 */
  private land(qaId: string): void {
    const turn = this.body.querySelector<HTMLElement>(`.lp-card-turn[data-qa="${qaId}"]`);
    if (!turn) return;
    turn.scrollIntoView({ block: "nearest" });
    turn.classList.add("flash");
    window.setTimeout(() => turn.classList.remove("flash"), 900);
  }

  /** 页面重取之后叫一声：栏里那条线换上新的轮数，用户打了一半的字别丢。 */
  refresh(chains: ChainRow[], qa: QaRow[]): void {
    if (!this.open || !this.showing) return;
    const chain = chains.find((row) => row.id === this.showing);
    if (!chain) {
      this.close();
      return;
    }
    const typed = this.body.querySelector<HTMLInputElement>(".lp-card-input")?.value ?? "";
    this.showChain(chain, qa);
    const input = this.body.querySelector<HTMLInputElement>(".lp-card-input");
    if (input && typed) input.value = typed;
  }

  close(): void {
    this.open = false;
    this.showing = null;
    this.node.hidden = true;
    this.node.classList.remove("on");
    this.body.replaceChildren();
  }

  private reveal(): void {
    this.open = true;
    this.node.hidden = false;
    // 窄弹窗里这一栏是盖在正文上的浮层（`@container` 那一段），父节点据此决定要不要留位置。
    this.node.classList.add("on");
  }

  /** 输入那一张：选中的那段 + 一个问题 + 取消。回车发，跟卡片里那个输入框同一个手感。 */
  private form(pick: Pick): void {
    // 抬头就是这一栏的标题（），卡里不再重复一遍选文。
    const input = el("input", "lp-pick-input");
    input.type = "text";
    input.placeholder = tr("想问这段什么？");
    input.setAttribute("aria-label", tr("想问这段什么？"));
    input.dataset.act = "ask-input";
    input.autocomplete = "off";
    const ask = button(tr("问"), "ln-go lp-pick-go");
    ask.dataset.act = "ask-go";
    const cancel = button(tr("取消"), "lp-pick-btn");
    cancel.dataset.act = "cancel";
    const foot = el("div", "lp-pick-foot");
    foot.append(cancel, ask);

    const send = (): void => {
      const question = input.value.trim();
      if (!question) {
        input.focus();
        return;
      }
      this.ship(pick, question);
    };
    ask.onclick = send;
    input.onkeydown = (ev) => {
      if (ev.key !== "Enter" || ev.isComposing) return;
      ev.preventDefault();
      send();
    };
    cancel.onclick = () => this.close();

    const card = el("div", "lp-pick lp-pick-form");
    card.append(input, foot);
    this.body.replaceChildren(card);
    input.focus({ preventScroll: true });
  }

  /** 发出去：这一栏当场换成那条链（第一轮答完桥那边才真落盘，跟卡片那条路一样）。 */
  private ship(pick: Pick, question: string): void {
    this.showing = null;
    const anchor = { qa: pick.qa, start: pick.start, end: pick.end, text: pick.text };
    const chain: ChainRow = {
      id: newChainId(),
      at: Date.now(),
      anchor,
      parent: null,
      qaCount: 0,
      lastQuestion: question,
    };
    const card = chainCard({
      ws: this.host.ws,
      slug: this.host.slug,
      chainId: chain.id,
      anchor,
      qa: [],
      writable: this.host.writable,
      model: this.host.model,
      draft: this.host.draft,
      files: this.host.files,
      onExpand: this.host.onExpand,
      onChanged: this.host.onChanged,
      onDeleted: () => this.close(),
      first: question,
    });
    this.showing = chain.id;
    this.body.replaceChildren(card);
  }

  /** 这一栏现在是不是开着（窄版浮层要靠它挡一下后面的正文）。 */
  get shown(): boolean {
    return this.open;
  }
}

/** 选中的那段压成一行小标签：空白折起来，超过 18 个字截断（右栏比胶囊宽，能多看几个字）。 */
export function brief(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 18 ? `${flat.slice(0, 18)}…` : flat;
}
