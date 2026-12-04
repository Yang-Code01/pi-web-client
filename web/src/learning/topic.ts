/**
 * 学习页（#866）：`#/t/<slug>`（可写）与 `#/ro/<根>/<slug>`（只读看另一套根）。
 *
 * 这一版做**中间那一栏**：历史问答 + 边收边画的一条新回答 + 顶上那颗模型按钮。
 * 左目录与右追问链卡片归后续票（#868 之后），所以这里不预留空栏 —— 「页面上不放操作说明」，
 * 只留状态（正在回答 / 中断了）。
 *
 * 模型按钮的来路：点它不会自己画一个下拉，而是经 `learning/frame.ts` 叫**主站那扇真的**模型窗
 * （`learning-sheet.ts` 接住）。选完存进桥的 `settings.json`，之后每次提问都带着它 ——
 * 「选完对后续回答生效」不靠这一页的内存。
 */
import { fmtRelative, tr } from "../i18n/index.ts";
import {
  getSettings,
  readTopic,
  saveSettings,
  type LearningLocation,
  type LearningSettings,
  type TopicDetail,
} from "./api.ts";
import { askTopic, stopTopic } from "./ask.ts";
import { AnswerView, paintAnswer } from "./answer.ts";
import { button, el } from "./dom.ts";
import {
  modelKeyOf,
  modelRefOfKey,
  openModelSheetMessage,
  parseFrame,
  type LearningModelRef,
  type LearningOpenModelSheet,
} from "./frame.ts";
import "./topic.css";

export interface TopicHost {
  /** 当前工作区 key（主站经 `learning:init` 送进来）。 */
  ws(): string;
  /** 回列表。 */
  back(): void;
  /** 只读看另一套根时给那个根的名字；看现在用的这份时是 `null`。 */
  readonly: LearningLocation | null;
}

/** 模型按钮上那颗字：`provider/id` 只留 id 那一段（chip 没地方放来源）。 */
function shortModel(ref: LearningModelRef | null): string {
  if (!ref) return tr("默认模型");
  return ref.id.split("/").pop() ?? ref.id;
}

class TopicPage {
  private readonly root: HTMLElement;
  private readonly slug: string;
  private readonly host: TopicHost;
  /** 历史问答 + 这一轮：滚动区。 */
  private readonly list = el("div", "tp-list");
  private readonly title = el("h1", "ln-title", "");
  private readonly chip = button(tr("默认模型"), "tp-chip");
  private readonly status = el("p", "tp-status");
  private readonly input = document.createElement("textarea");
  private readonly send = button(tr("发一句"), "ln-go tp-send");
  private readonly foot = el("footer", "tp-foot");
  /** 桥现在的设置（存储位置 + 用哪个模型问）。 */
  private settings: LearningSettings = { location: "workspace" };
  /** 模型按钮当下的选择；`null`＝还没挑过，跟着主站默认。 */
  private pick: LearningModelRef | null = null;
  /** 还欠着答复的那一单（模型窗的一次性凭据）。 */
  private reqId = "";
  private reqSeq = 0;
  /** 正在回答时的那一条：`abort()` 就是停止。 */
  private running: AbortController | null = null;
  private closed = false;

  constructor(root: HTMLElement, slug: string, host: TopicHost) {
    this.root = root;
    this.slug = slug;
    this.host = host;
  }

  /** 挂上去：先画骨架（历史那一格写「正在读取…」），再去取数据。 */
  mount(): () => void {
    const writable = !this.host.readonly;
    const head = el("header", "ln-head tp-head");
    const back = button(tr("返回"), "ln-btn");
    back.onclick = () => this.host.back();
    head.append(back, this.title);
    if (this.host.readonly) head.append(el("span", "ln-badge", tr("只读")));
    const acts = el("div", "ln-head-acts");
    this.chip.hidden = !writable;
    this.chip.title = tr("用哪个模型讲：点开是主站那扇模型窗");
    this.chip.onclick = () => this.askModel();
    acts.append(this.chip);
    head.append(acts);

    this.input.className = "ln-input tp-input";
    this.input.rows = 2;
    this.input.placeholder = tr("接着问：这张图里哪一块还不明白？");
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
    this.foot.hidden = !writable;

    this.status.hidden = true;
    this.list.append(el("p", "ln-muted", tr("正在读取…")));
    this.root.replaceChildren(head, this.status, this.list, this.foot);
    window.addEventListener("message", this.onMessage);
    void this.load();
    return () => {
      this.closed = true;
      this.running?.abort();
      this.running = null;
      window.removeEventListener("message", this.onMessage);
    };
  }

  /** 取详情与设置：两件事互不依赖，一起等。 */
  private async load(): Promise<void> {
    try {
      const [detail, settings] = await Promise.all([
        readTopic({ ws: this.host.ws(), slug: this.slug, location: this.host.readonly ?? undefined }),
        getSettings(),
      ]);
      if (this.closed) return;
      this.settings = settings.settings;
      this.pick = modelRefOfKey(this.settings.model ?? "", this.settings.thinking ?? "");
      this.paintChip();
      this.paint(detail);
    } catch (err) {
      if (this.closed) return;
      this.list.replaceChildren(el("p", "ln-note err", tr("读不出这一份：{why}", { why: (err as Error).message })));
    }
  }

  /** 历史问答画完，输入框抢焦点（进来就是要接着问的）。 */
  private paint(detail: TopicDetail): void {
    this.title.textContent = detail.meta.title;
    const turns: HTMLElement[] = [];
    const ask = el("p", "lp-ask", detail.meta.ask);
    turns.push(ask);
    for (const qa of detail.qa) {
      const turn = this.turn(qa.q);
      turn.body.append(paintAnswer(String(qa.text ?? "")));
      const at = el("p", "lp-when", fmtRelative(qa.at));
      turn.node.append(at);
      if (qa.interrupted) turn.node.append(el("p", "lp-flag", tr("中断了")));
      turns.push(turn.node);
    }
    if (!detail.qa.length) turns.push(el("p", "ln-muted", tr("还没问过。第一句就是你现在想问的那个问题。")));
    this.list.replaceChildren(...turns);
    if (!this.host.readonly) this.input.focus();
    this.scrollToEnd();
  }

  /** 一格问答：用户那句 + 回答的容器。 */
  private turn(question: string): { node: HTMLElement; body: HTMLElement } {
    const node = el("section", "lp-turn");
    node.append(el("p", "lp-q", question));
    const body = el("div", "lp-body");
    node.append(body);
    return { node, body };
  }

  /** 发一句：先把它挂到列表上，再边收边画。 */
  private async submit(): Promise<void> {
    if (this.running || this.host.readonly) return;
    const q = this.input.value.trim();
    if (!q) return;
    this.input.value = "";
    const turn = this.turn(q);
    const view = new AnswerView();
    turn.body.append(view.root);
    this.list.append(turn.node);
    this.scrollToEnd();
    this.setBusy(true, tr("正在回答…"));

    const controller = new AbortController();
    this.running = controller;
    let text = "";
    const ref = this.pick;
    await askTopic(
      {
        ws: this.host.ws(),
        slug: this.slug,
        q,
        model: ref ? modelKeyOf(ref) : undefined,
        thinking: ref?.level,
        signal: controller.signal,
      },
      {
        onDelta: (chunk) => {
          text += chunk;
          console.log("[learning] DEBUG delta", chunk.length, "->", text.length, JSON.stringify(chunk.slice(0, 60)));
          view.update(text);
          this.scrollToEnd();
        },
        onReset: () => {
          // 模型去查资料了：之前那句作废（别让「我查一下」混进答案）。
          text = "";
          view.reset();
        },
        onDone: (reply) => {
          // 桥给的那份是权威的（可能带上「中断了」）：重画一遍，块与磁盘上的一致。
          view.update(reply.text || text);
          view.settle();
          if (reply.interrupted) turn.node.append(el("p", "lp-flag", tr("中断了")));
          this.setBusy(false);
          this.scrollToEnd();
        },
        onFailure: (message, partial) => {
          if (partial) view.update(partial);
          view.settle();
          turn.node.append(el("p", "ln-note err", message));
          this.setBusy(false);
        },
      },
    );
    this.running = null;
    view.settle();
  }

  /**
   * 停止：先明着告诉桥「别跑了」，再把本地这条流掐掉。
   *
   * 两条都要：只 abort 的话桥那边看不见（浏览器掐流不等于服务器看到 close），模型会跑完并
   * 按「没中断」落盘，紧接着再问还会被 409 拒；只上报不停本地流，页面会继续画已经不要的那句话。
   */
  private stop(): void {
    stopTopic({ ws: this.host.ws(), slug: this.slug });
    this.running?.abort();
    this.setBusy(false, tr("停下来了"));
  }

  private setBusy(busy: boolean, said = ""): void {
    this.input.disabled = busy;
    this.send.textContent = busy ? tr("停止") : tr("发一句");
    this.send.classList.toggle("tp-stop", busy);
    this.status.textContent = said;
    this.status.hidden = !said;
    if (!busy) this.input.focus();
  }

  /** 滚动区贴着底走 —— 但只在本来就快到底的时候（用户往上翻着读，别把他拽回来）。 */
  private scrollToEnd(): void {
    const near = this.list.scrollHeight - this.list.scrollTop - this.list.clientHeight;
    if (near < 120) this.list.scrollTop = this.list.scrollHeight;
  }

  private paintChip(): void {
    this.chip.textContent = shortModel(this.pick);
    this.chip.title = this.pick
      ? tr("现在用 {p1} 讲；点开是主站那扇模型窗", { p1: modelKeyOf(this.pick) })
      : tr("用哪个模型讲：点开是主站那扇模型窗");
  }

  /** 点模型按钮：叫主站那扇真窗（这一页不画下拉，两份 UI 一定会漂）。 */
  private askModel(): void {
    if (this.host.readonly) return;
    if (window.parent === window) {
      this.status.textContent = tr("模型窗要在客户端里才打得开");
      this.status.hidden = false;
      return;
    }
    this.reqSeq += 1;
    this.reqId = `m${this.reqSeq}`;
    const message: LearningOpenModelSheet = openModelSheetMessage(this.reqId, this.pick);
    window.parent.postMessage(message, location.origin);
  }

  /** 主站回来的答复：选完存进设置（对后续回答生效），取消就保持原值。 */
  private readonly onMessage = (ev: MessageEvent): void => {
    if (ev.origin !== location.origin || ev.source !== window.parent) return;
    const msg = parseFrame(ev.data);
    if (!msg || !this.reqId) return;
    if (msg.type !== "learning:model-picked" && msg.type !== "learning:model-cancelled") return;
    if (msg.reqId !== this.reqId) return; // 过期的答复：`reqId` 一次性用完即弃
    this.reqId = "";
    if (msg.type === "learning:model-cancelled") return;
    this.pick = msg.model;
    this.paintChip();
    void this.remember(msg.model);
  };

  /** 记进桥的设置：刷新 / 换个窗口打开同一个学习台都还算数。 */
  private async remember(ref: LearningModelRef): Promise<void> {
    try {
      const saved = await saveSettings({ model: modelKeyOf(ref), thinking: ref.level });
      this.settings = saved.settings;
    } catch (err) {
      this.status.textContent = tr("这一台记不住模型（{why}），这次先用着", { why: (err as Error).message });
      this.status.hidden = false;
    }
  }
}

/**
 * 打开某个学习台：先画骨架，再拿详情填进去。返回「拆掉这一页」的函数（换路由时摘掉监听与在途请求）。
 */
export function mountTopic(root: HTMLElement, slug: string, host: TopicHost): () => void {
  return new TopicPage(root, slug, host).mount();
}
