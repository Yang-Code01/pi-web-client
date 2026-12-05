/**
 * 一条追问链的整页（#868）：卡片上点「展开」来到这儿。
 *
 * 这一页就是「一层层挂下去」的那一层：它画这条链自己的问答，而在这一页里再选中一段，
 * 长出来的新链锚在这些问答上，父链自然就是它（桥那边从锚点反推，不另存一份层级）。
 *
 * 与学习页共用 `ThreadBody` —— 两页的差别只有「哪条线程」和头上那行。少一份实现，
 * 就少一处「卡片里能选中、整页里选不中」这种两页漂移。
 */
import { tr } from "../i18n/index.ts";
import { askTopic, stopTopic } from "./ask.ts";
import { AnswerView } from "./answer.ts";
import { deleteChain, getSettings, readTopic, type ChainRow, type TopicDetail } from "./api.ts";
import { button, el } from "./dom.ts";
import { filesOf } from "./blocks.ts";
import { askPrompt } from "./prompt.ts";
import { modelKeyOf, modelRefOfKey, type LearningModelRef } from "./frame.ts";
import { scanStream } from "./stream.ts";
import { saveMarks } from "./save.ts";
import { ThreadBody } from "./thread.ts";

export interface ChainPageHost {
  ws(): string;
  slug: string;
  chainId: string;
  /** 回上一层：主干的链回学习页，嵌在链里的回它父链那一页。 */
  back(parent: string | null): void;
  openChain(chainId: string): void;
  /** 去某条问答的复述页（回答右上角那颗「复述」，#871）。 */
  onRetell(qaId: string): void;
  /** 从复述页「看原回答」跳过来时，要闪一下的那条问答。 */
  flash?: string;
}

class ChainPage {
  private readonly root: HTMLElement;
  private readonly host: ChainPageHost;
  private readonly title = el("h1", "ln-title", "");
  private readonly quote = el("p", "lp-q tp-anchor-quote", "");
  private readonly note = el("p", "tp-status");
  private readonly body: ThreadBody;
  /** 这一份详情：底稿与资料路径要跟着卡片里的提问一起带上。 */
  private detail: TopicDetail | null = null;
  /** 那一闪只做一次：重取一页之后不该再闪。 */
  private flashed = false;
  private chain: ChainRow | null = null;
  /** 卡片里问用什么模型（跟学习页同一个真相：桥上的 `settings.json`）。 */
  private pick: LearningModelRef | null = null;
  /** 两下删除的第一下之后：头上那颗按钮变成「真的删掉」。 */
  private confirming = false;
  private closed = false;
  /** 底栏：在这条链里接着问（展开之后也要能问，用户截图里缺的就是它）。 */
  private readonly input = el("textarea", "ln-input tp-input");
  private readonly send = button(tr("发送"), "ln-go");
  private readonly foot = el("footer", "tp-foot");
  private running: AbortController | null = null;

  constructor(root: HTMLElement, host: ChainPageHost) {
    this.root = root;
    this.host = host;
    this.body = new ThreadBody({
      ws: () => host.ws(),
      slug: host.slug,
      thread: host.chainId,
      writable: true,
      model: () => this.pick,
      draft: () => this.detail?.meta.draft ?? "",
      files: () => filesOf(scanStream(this.detail?.meta.draft ?? "").done),
      onExpand: (id) => host.openChain(id),
      onMark: (qaId, where, mark) => void this.changeMarks(qaId, where, { add: mark }),
      onUnmark: (qaId, where, span) => void this.changeMarks(qaId, where, { remove: span }),
      onChanged: () => void this.load(),
      onRetell: (qaId) => host.onRetell(qaId),
      // 被删的正是当前这一条：页没了，往上一层走。
      onDeleted: (id) => {
        if (id === this.host.chainId) this.leave();
      },
    });
  }

  mount(): () => void {
    const head = el("header", "ln-head tp-head");
    const back = button(tr("返回"), "ln-btn");
    back.onclick = () => this.leave();
    head.append(back, this.title);
    const acts = el("div", "ln-head-acts");
    const del = button(tr("删除"), "ln-btn tp-del");
    del.title = tr("这条链连同挂在它下面的链一起挪进回收处，能改回来");
    del.onclick = () => void this.remove(del, this.note);
    acts.append(del);
    head.append(acts);

    this.note.hidden = true;
    this.input.rows = 2;
    this.input.placeholder = tr("在这条线里接着问…");
    this.input.setAttribute("aria-label", tr("接着问"));
    this.input.onkeydown = (ev) => {
      if (ev.key !== "Enter" || ev.shiftKey || ev.isComposing) return;
      ev.preventDefault();
      void this.submit();
    };
    this.send.onclick = () => {
      if (this.running) this.stop();
      else void this.submit();
    };
    this.foot.append(this.input, this.send);
    // 三栏：左边这条链的正文（含底栏）、右边新长出来的那条线（与学习页同形，`ThreadBody` 里那份 `SidePane`）。
    const col = el("div", "tp-col");
    col.append(this.quote, this.note, this.body.node, this.foot);
    const row = el("div", "tp-cols");
    row.append(col, this.body.pane.node);
    this.root.replaceChildren(head, row);
    void this.load();
    return () => {
      this.closed = true;
      this.body.dispose();
    };
  }

  /** 在这条链里接着问：先挂到列表上，边收边画，答完重取一遍。 */
  private async submit(): Promise<void> {
    if (this.running || this.closed) return;
    const q = this.input.value.trim();
    if (!q) return;
    this.input.value = "";
    const turn = el("section", "lp-turn");
    turn.append(el("p", "lp-q", q));
    const view = new AnswerView();
    turn.append(view.root);
    this.body.node.append(turn);
    this.body.node.scrollTop = this.body.node.scrollHeight;
    this.note.textContent = tr("正在回答…");
    this.note.hidden = false;
    this.setBusy(true);

    const controller = new AbortController();
    this.running = controller;
    let text = "";
    try {
      await askTopic(
        {
          ws: this.host.ws(),
          slug: this.host.slug,
          thread: this.host.chainId,
          q,
          prompt: askPrompt(this.detail?.meta.draft ?? "", filesOf(scanStream(this.detail?.meta.draft ?? "").done), q),
          model: this.pick ? modelKeyOf(this.pick) : undefined,
          thinking: this.pick?.level,
          signal: controller.signal,
        },
        {
          onDelta: (chunk) => {
            text += chunk;
            view.update(text);
          },
          onReset: () => {
            text = "";
          },
          onDone: () => undefined,
        },
      );
    } catch (err) {
      this.note.textContent = (err as Error).message;
      this.note.hidden = false;
    } finally {
      if (this.running === controller) this.running = null;
      this.setBusy(false);
      void this.load();
    }
  }

  /** 停：按钮在跑的时候变成「停」。 */
  private stop(): void {
    stopTopic({ ws: this.host.ws(), slug: this.host.slug, thread: this.host.chainId });
    this.running?.abort();
  }

  private setBusy(on: boolean): void {
    this.send.textContent = on ? tr("停") : tr("发送");
    this.send.classList.toggle("stop", on);
  }

  /** 标一处 / 取消一处（链页里也一样能标黄）。 */
  private async changeMarks(
    qaId: string,
    where: "answer" | "question",
    change: { add?: { start: number; end: number; text: string }; remove?: { start: number; end: number } },
  ): Promise<void> {
    const row = this.detail?.qa.find((item) => item.id === qaId);
    try {
      await saveMarks({
        ws: this.host.ws(),
        slug: this.host.slug,
        id: qaId,
        where,
        existing: where === "answer" ? row?.marks : row?.qmarks,
        ...change,
      });
    } catch (err) {
      this.note.textContent = (err as Error).message;
      this.note.hidden = false;
      return;
    }
    await this.load();
  }

  private leave(): void {
    this.host.back(this.chain?.parent ?? null);
  }

  private async load(): Promise<void> {
    try {
      const [detail, settings] = await Promise.all([
        readTopic({ ws: this.host.ws(), slug: this.host.slug }),
        getSettings(),
      ]);
      if (this.closed) return;
      this.detail = detail;
      this.pick = modelRefOfKey(settings.settings.model ?? "", settings.settings.thinking ?? "");
      this.chain = (detail.chains ?? []).find((chain) => chain.id === this.host.chainId) ?? null;
      if (!this.chain) {
        this.missing();
        return;
      }
      this.title.textContent = firstQuestion(detail, this.host.chainId) || tr("追问");
      this.quote.textContent = this.chain.anchor ? `“${this.chain.anchor.text}”` : "";
      this.quote.hidden = !this.chain.anchor;
      this.body.paint(this.detail);
      this.flashOnce();
    } catch (err) {
      if (this.closed) return;
      this.missing((err as Error).message);
    }
  }

  /** 「看原回答」跳过来：把这一条闪一下，人就知道落到了哪儿。 */
  private flashOnce(): void {
    const at = this.host.flash;
    if (!at || this.flashed) return;
    this.flashed = true;
    const rows = (this.detail?.qa ?? []).filter((row) => row.thread === this.host.chainId);
    const index = rows.findIndex((row) => row.id === at);
    if (index < 0) return;
    const turn = this.body.node.querySelectorAll<HTMLElement>(".lp-turn")[index];
    if (!turn) return;
    turn.classList.add("flash");
    window.setTimeout(() => turn.classList.remove("flash"), 900);
  }

  /** 这条链已经不在了（被删掉、或者链接是手写的）：说清楚，并给一条回去的路。 */
  private missing(why = ""): void {
    const box = el("div", "tp-missing");
    box.append(el("p", "ln-note", why || tr("这条追问链不在了（可能被删掉了）。")));
    const go = button(tr("回到学习台"), "ln-btn");
    go.onclick = () => this.leave();
    box.append(go);
    this.root.replaceChildren(box);
  }

  /** 头上那颗删除：两下才真删（跟卡片、跟主站删会话同一个手感）。 */
  private async remove(del: HTMLButtonElement, note: HTMLElement): Promise<void> {
    if (!this.confirming) {
      this.confirming = true;
      del.textContent = tr("真的删掉");
      note.textContent = tr("再点一下就连同下面挂着的链一起挪进回收处。");
      note.hidden = false;
      return;
    }
    del.disabled = true;
    try {
      await deleteChain({ ws: this.host.ws(), slug: this.host.slug, chainId: this.host.chainId });
      // 删完就不必留在这儿了（页面上那条链没了，留着只剩一句「不在了」）。
      this.host.back(this.chain?.parent ?? null);
    } catch (err) {
      del.disabled = false;
      note.textContent = (err as Error).message;
      note.hidden = false;
    }
  }
}

/** 这条链的第一句问题（卡片上写的也是它）。 */
function firstQuestion(detail: TopicDetail, chainId: string): string {
  return detail.qa.find((row) => row.thread === chainId)?.q ?? "";
}

/** 打开一条追问链的整页。返回「拆掉这一页」的函数。 */
export function mountChain(root: HTMLElement, host: ChainPageHost): () => void {
  return new ChainPage(root, host).mount();
}
