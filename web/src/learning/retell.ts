/**
 * 复述页（#871）：`#/t/<slug>/r/<qaId>`。
 *
 * 三条硬要求写在验收里，落到实现上就是三件事：
 *
 * 1. **看不到原回答**：这一页只画「你讲的模型 / 改过来的模型」那一轮（线段 `retell-<qaId>`），
 *    原本那条回答一个字都不渲。原文会随提示词发给模型 —— 它要拿它对账，但页面上不显示。
 * 2. **两张图的约定**在提示词那边（`spec.md` 第六节：讲错的标红、漏的画虚线空框、改动处黄圈），
 *    页面这边只负责画出来。
 * 3. **图和普通页一样能用**：复述那一轮本身就是一条真问答（`thread = retell-<qaId>`），
 *    所以标黄、页颜色、追问卡片、点划线都是现成的 —— 这也是当初把它存成问答而不是另立一种文件的原因。
 *
 * 每张图右上角那颗书签：「收进思维模型」（列表页最下面能看到，再点一下取消）。
 */
import { tr } from "../i18n/index.ts";
import { askTopic } from "./ask.ts";
import { getSettings, readTopic, saveQa, type QaRow, type TopicDetail } from "./api.ts";
import { filesOf } from "./blocks.ts";
import { button, el } from "./dom.ts";
import { modelKeyOf, modelRefOfKey, type LearningModelRef } from "./frame.ts";
import { retellPrompt } from "./prompt.ts";
import { saveMarks } from "./save.ts";
import { scanStream, type Block } from "./stream.ts";
import { ThreadBody } from "./thread.ts";

/** 复述那一轮的线程名：一条问答一条（`retell-<出自的问答 id>`）。桥那边不当它是追问链。 */
export const RETELL_PREFIX = "retell-";

export function retellThreadOf(qaId: string): string {
  return `${RETELL_PREFIX}${qaId}`;
}

export interface RetellPageHost {
  ws(): string;
  slug: string;
  /** 被复述的那条问答。 */
  qaId: string;
  /** 回学习页（不闪）。 */
  back(): void;
  /** 「看原回答」：回那条回答所在的页并闪一下；在链里的回链页。 */
  openTopic(qaId: string, thread?: string): void;
  openChain(chainId: string): void;
}

class RetellPage {
  private readonly root: HTMLElement;
  private readonly host: RetellPageHost;
  private readonly thread: string;
  private readonly title = el("h1", "ln-title", tr("复述"));
  private readonly asked = el("p", "lp-q rl-question", "");
  private readonly note = el("p", "tp-status");
  private readonly input = document.createElement("textarea");
  private readonly send = button(tr("讲完了"), "ln-go tp-send");
  private readonly foot = el("footer", "tp-foot");
  private readonly body: ThreadBody;
  /** 这一份详情：原文与底稿要从这儿取。 */
  private detail: TopicDetail | null = null;
  /** 被复述的那一条（它的 `q` 与 `text` 就是对照物）。 */
  private source: QaRow | null = null;
  private pick: LearningModelRef | null = null;
  private running = false;
  private closed = false;

  constructor(root: HTMLElement, host: RetellPageHost) {
    this.root = root;
    this.host = host;
    this.thread = retellThreadOf(host.qaId);
    this.body = new ThreadBody({
      ws: () => host.ws(),
      slug: host.slug,
      thread: this.thread,
      writable: true,
      model: () => this.pick,
      draft: () => this.detail?.meta.draft ?? "",
      files: () => filesOf(scanStream(this.detail?.meta.draft ?? "").done),
      onExpand: (chainId) => host.openChain(chainId),
      onMark: (qaId, where, mark) => void this.changeMarks(qaId, where, { add: mark }),
      onUnmark: (qaId, where, span) => void this.changeMarks(qaId, where, { remove: span }),
      onChanged: () => void this.load(),
      onDeleted: () => void this.load(),
      // 每张图右上角一颗书签：收进思维模型，或再点一下取消。
      decorate: (qaId, index, block, node) => this.decorate(qaId, index, block, node),
    });
    this.body.node.classList.add("rl-list");
  }

  mount(): () => void {
    const head = el("header", "ln-head tp-head");
    const back = button(tr("返回"), "ln-btn");
    back.onclick = () => this.host.back();
    head.append(back, this.title);
    const acts = el("div", "ln-head-acts");
    const see = button(tr("看原回答"), "ln-btn");
    see.title = tr("回到那条回答（会闪一下）");
    see.onclick = () => this.host.openTopic(this.host.qaId, this.source?.thread);
    acts.append(see);
    head.append(acts);

    this.note.hidden = true;
    this.asked.classList.add("rl-asked");
    this.input.className = "ln-input tp-input rl-input";
    this.input.rows = 3;
    this.input.placeholder = tr("用你自己的话讲一遍：它是什么、为什么、怎么走。");
    this.input.setAttribute("aria-label", tr("你的复述"));
    this.input.onkeydown = (ev) => {
      if (ev.key !== "Enter" || ev.shiftKey || ev.isComposing) return;
      ev.preventDefault();
      void this.submit();
    };
    this.send.onclick = () => void this.submit();
    this.foot.append(this.input, this.send);
    this.foot.classList.add("rl-foot");

    // 复述页也有那条右栏：选中一段想问，回答进右栏，不打断这段复述。
    const col = el("div", "tp-col");
    col.append(this.asked, this.note, this.body.node, this.foot);
    const row = el("div", "tp-cols");
    row.append(col, this.body.pane.node);
    this.root.replaceChildren(head, row);
    void this.load();
    return () => {
      this.closed = true;
      this.body.dispose();
    };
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
      this.source = detail.qa.find((row) => row.id === this.host.qaId) ?? null;
      if (!this.source) {
        this.missing();
        return;
      }
      this.asked.textContent = tr("你刚才问的：{q}", { q: this.source.q });
      this.body.paint(detail);
      this.title.textContent = tr("复述");
    } catch (err) {
      if (this.closed) return;
      this.missing((err as Error).message);
    }
  }

  private missing(why = ""): void {
    const box = el("div", "tp-missing");
    box.append(el("p", "ln-note", why || tr("这条回答不在了（可能被删掉了）。")));
    const go = button(tr("回到学习台"), "ln-btn");
    go.onclick = () => this.host.back();
    box.append(go);
    this.root.replaceChildren(box);
  }

  /** 讲完了：把原文与这段复述一起发给模型，它去画两张图。 */
  private async submit(): Promise<void> {
    if (this.running || !this.source) return;
    const recap = this.input.value.trim();
    if (!recap) return;
    this.running = true;
    this.setBusy(true);
    this.input.value = "";
    const ref = this.pick;
    try {
      await askTopic(
        {
          ws: this.host.ws(),
          slug: this.host.slug,
          // 复述那一轮显示 / 落盘的「问题」就是他讲的那段话（复述页那一格写的就是它）。
          q: recap,
          prompt: retellPrompt({
            draft: this.detail?.meta.draft ?? "",
            files: filesOf(scanStream(this.detail?.meta.draft ?? "").done),
            question: this.source.q,
            answer: String(this.source.text ?? ""),
            recap,
          }),
          thread: this.thread,
          model: ref ? modelKeyOf(ref) : undefined,
          thinking: ref?.level,
        },
        {
          onDone: () => {
            void this.load();
          },
          onFailure: (message) => {
            // 失败了就把刚打的那段放回去：桥没起来 / 409 这类失败不该让人重讲一遍。
            if (!this.input.value.trim()) this.input.value = recap;
            this.note.textContent = message;
            this.note.hidden = false;
          },
        },
      );
    } finally {
      this.running = false;
      if (!this.closed) this.setBusy(false);
    }
  }

  private setBusy(busy: boolean): void {
    this.input.disabled = busy;
    this.send.disabled = busy;
    this.send.textContent = busy ? tr("正在对照…") : tr("讲完了");
  }

  /** 每张图右上角那颗书签：状态来自这一条问答的 `kept`（块序号）。 */
  private decorate(qaId: string, index: number, block: Block, node: HTMLElement): void {
    if (block.t !== "view") return;
    const row = this.detail?.qa.find((item) => item.id === qaId);
    const on = Array.isArray(row?.kept) && row.kept.includes(index);
    const btn = button(on ? tr("已收进思维模型") : tr("收进思维模型"), `lp-keep${on ? " on" : ""}`);
    btn.dataset.keep = String(index);
    btn.title = on ? tr("再点一下从「思维模型」里取消") : tr("把这张图收进列表页的「思维模型」");
    btn.onclick = () => void this.toggleKeep(qaId, index, !on);
    node.append(btn);
  }

  private async toggleKeep(qaId: string, index: number, on: boolean): Promise<void> {
    const row = this.detail?.qa.find((item) => item.id === qaId);
    if (!row) return;
    const now = Array.isArray(row.kept) ? row.kept : [];
    const next = on ? [...new Set([...now, index])].sort((a, b) => a - b) : now.filter((item) => item !== index);
    try {
      await saveQa({ ws: this.host.ws(), slug: this.host.slug, id: qaId, kept: next });
    } catch (err) {
      this.note.textContent = (err as Error).message;
      this.note.hidden = false;
      return;
    }
    await this.load();
  }

  /** 标黄 / 取消（复述页里同样能标）。 */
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
}

/** 打开某条问答的复述页。返回「拆掉这一页」的函数。 */
export function mountRetell(root: HTMLElement, host: RetellPageHost): () => void {
  return new RetellPage(root, host).mount();
}
