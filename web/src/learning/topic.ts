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
  listDeletedChains,
  readTopic,
  restoreChain,
  saveSettings,
  saveTopicMeta,
  type DeletedChainRow,
  type LearningLocation,
  type TopicDetail,
} from "./api.ts";
import { askTopic, stopTopic } from "./ask.ts";
import { askPrompt, openingPrompt } from "./prompt.ts";
import { scanStream } from "./stream.ts";
import { AnswerView, paintAnswer } from "./answer.ts";
import { filesOf, startersOf, titleOf } from "./blocks.ts";
import { button, el } from "./dom.ts";
import { ThreadBody, threadQa } from "./thread.ts";
import { TONE_COUNT } from "./marks.ts";
import { outlineOf, type Outline } from "./pages.ts";
import { saveMarks, saveTone } from "./save.ts";
import { Toc, type JumpKind } from "./toc.ts";
import { LearningMap, type MapFrom } from "./map.ts";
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
  /** 展开某条追问链的整页（`#/t/<slug>/c/<id>`）。 */
  openChain(chainId: string): void;
  /** 去某条问答的复述页（`#/t/<slug>/r/<qaId>`，#871）。 */
  onRetell: (qaId: string) => void;
  /** 「看原回答」要闪的那一条（一次性：这一页画出来之后闪完就没了）。 */
  flash?: string;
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
  /** 历史问答 + 这一轮 + 追问卡片：滚动区（`ThreadBody` 的节点就是它）。 */
  private readonly body: ThreadBody;
  private readonly list: HTMLElement;
  /** 这一份详情（标记与页颜色要知道那一条现在存的是什么）。 */
  private detail: TopicDetail | null = null;
  private readonly title = el("h1", "ln-title", "");
  private readonly chip = button(tr("默认模型"), "tp-chip");
  private readonly trashBtn = button(tr("回收处"), "ln-btn");
  private readonly tocBtn = button(tr("目录"), "ln-btn tp-toc-btn");
  private readonly mapBtn = button(tr("地图"), "ln-btn");
  /** 左目录（#869）：一页一行，追问链缩进挂在它出自的那一页下。 */
  private readonly toc: Toc;
  /** 地图（#869）：一条线一块，点一行跳过去。 */
  private readonly map: LearningMap;
  /** 左目录 + 问答区的容器（窄版里目录是它上面的浮层）。 */
  private readonly main = el("div", "tp-main");
  /** 正文列：问答区 + 底栏（输入框），同一列才能同宽。 */
  private readonly column = el("div", "tp-col");
  /** 「回到刚才那一页」：只有从地图跳过来之后才出现（跳完记住来处，见 `mapJump`）。 */
  private readonly backChip = button(tr("回到刚才那一页"), "ln-btn tp-back");
  private readonly status = el("p", "tp-status");
  private readonly input = document.createElement("textarea");
  private readonly send = button(tr("发一句"), "ln-go tp-send");
  private readonly foot = el("footer", "tp-foot");
  /** 回收处开着（这一页的抽屉，跟列表页同一个手感）。 */
  private trashOpen = false;
  private trash: DeletedChainRow[] = [];
  /** 开题写下的底稿（原文）；之后每次提问都拼进 prompt。 */
  private draft = "";
  /** 开题挑的资料路径。 */
  private files: string[] = [];
  /** 起步问题：只在一个学习台还没有问答时出现。 */
  private starters: string[] = [];
  /** 开题失败的原因（成功后是空串）。 */
  private openNote = "";
  /** 模型按钮当下的选择；`null`＝还没挑过，跟着主站默认。 */
  private pick: LearningModelRef | null = null;
  /** 没挑过模型时真正在用的那个（pi 全局的 `defaultProvider` + `defaultModel`，桥回的）。 */
  private fallback: LearningModelRef | null = null;
  /** 还欠着答复的那一单（模型窗的一次性凭据）。 */
  private reqId = "";
  private reqSeq = 0;
  /** 正在回答时的那一条：`abort()` 就是停止。 */
  private running: AbortController | null = null;
  /** 开题那一条。跟 `running` 分开：开题在跑时用户依然可以问（不然那一句会被静默吞掉）。 */
  private opening: AbortController | null = null;
  /** 目录与地图共用的那份模型（每次 `paint` 重算一次）。 */
  private outline: Outline | null = null;
  /** 从地图跳过来之前的落脚点（`null` 表示现在没有「回去」这件事）。 */
  private mapFrom: MapFrom | null = null;
  /** 「看原回答」要闪的那一条（`paint` 消费一次）。 */
  private pendingFlash: string | null;
  /** 页面已拆 / 已关窗：异步回调据此提前退出。 */
  private closed = false;

  constructor(root: HTMLElement, slug: string, host: TopicHost) {
    this.root = root;
    this.slug = slug;
    this.host = host;
    this.body = new ThreadBody({
      ws: () => host.ws(),
      slug,
      thread: "main",
      writable: !host.readonly,
      model: () => this.pick,
      draft: () => this.draft,
      files: () => this.files,
      onExpand: (chainId) => host.openChain(chainId),
      onRetell: (qaId) => host.onRetell(qaId),
      onMark: (qaId, where, mark) => void this.changeMarks(qaId, where, { add: mark }),
      onUnmark: (qaId, where, span) => void this.changeMarks(qaId, where, { remove: span }),
      // 问完 / 删完之后重取一份：锚点下划线、卡片位置、这一页的问答都要跟着变。
      onChanged: () => void this.load(),
      onDeleted: () => void this.load(),
    });
    this.pendingFlash = root.dataset.flash ?? host.flash ?? null;
    this.body.node.classList.add("tp-list");
    this.list = this.body.node;
    this.toc = new Toc({
      onJump: (key, kind) => this.jumpTo(key, kind),
      colorOf: (key) => this.detail?.qa.find((row) => row.id === key)?.color ?? null,
      onColor: (key, tone) => void this.changeTone(key, tone),
      toneCount: TONE_COUNT,
    });
    this.map = new LearningMap({ onJump: (key, kind, from) => this.mapJump(key, kind, from) });
    this.tocBtn.onclick = () => this.toc.toggle();
    this.mapBtn.onclick = () => {
      if (this.map.opened) this.map.close();
      else if (this.outline) this.map.open(this.outline, this.here(), this.title.textContent ?? "");
    };
    this.backChip.hidden = true;
    this.backChip.onclick = () => {
      const from = this.mapFrom;
      this.mapFrom = null;
      this.backChip.hidden = true;
      if (from) this.backTo(from);
    };
  }

  /** 现在站在哪儿（打开地图前记下来，跳完据此回去）。 */
  private here(): MapFrom {
    return { key: this.currentKey(), scrollTop: this.list.scrollTop };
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
    this.trashBtn.hidden = !writable;
    this.trashBtn.onclick = () => void this.toggleTrash();
    this.mapBtn.title = tr("一条线一块：点一行跳到那一页");
    this.tocBtn.title = tr("页目录");
    acts.append(this.trashBtn, this.tocBtn, this.mapBtn, this.chip);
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
    // 底栏跟问答区放进同一个列里：它以前是 `.learning-root` 的孩子，会横跨整个弹窗（连目录
    // 那一栏也算进去），比正文宽出一整块。现在两者同宽，弹窗怎么拖都对齐。
    this.column.append(this.list, this.foot);
    // 三欄：左目录 / 中主对话 / 右那条线（选文追问、目录里点链都在右欄）。
    this.main.append(this.toc.node, this.map.node, this.column, this.body.pane.node, this.backChip);
    this.root.replaceChildren(head, this.status, this.main);
    // 滚动到哪一页就把目录上哪一行点亮（目录自己是不知道滚动位置的）。
    this.list.onscroll = () => this.syncCurrent();
    // 地图开着时 Esc 先收地图，而不是把整扇 Learning 关掉（主站那条 Esc 在 `main.ts` 里往下传）。
    window.addEventListener("keydown", this.onKey, true);
    window.addEventListener("message", this.onMessage);
    void this.load();
    return () => {
      this.closed = true;
      this.running?.abort();
      this.running = null;
      this.opening?.abort();
      this.opening = null;
      this.body.dispose();
      window.removeEventListener("message", this.onMessage);
      window.removeEventListener("keydown", this.onKey, true);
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
      this.pick = modelRefOfKey(settings.settings.model ?? "", settings.settings.thinking ?? "");
      this.fallback = modelRefOfKey(settings.defaultModel ?? "");
      this.paintChip();
      if (this.trashOpen) {
        await this.loadTrash();
        return;
      }
      this.paint(detail);
      // 开题还没跑完（建台时写下的标记）：这个页面就是跑它的那一头 —— 用户关掉再进来会接着跑。
      if (detail.meta.preparing && !this.host.readonly) void this.prepare(detail.meta.ask);
    } catch (err) {
      if (this.closed) return;
      this.list.replaceChildren(el("p", "ln-note err", tr("读不出这一份：{why}", { why: (err as Error).message })));
    }
  }

  /**
   * 画整页：底稿（或「正在准备」）、失败原因、历史问答、起步问题、挂在问答上的追问卡片。
   *
   * 底稿与起步问题都从**同一份原文**切出来（`scanStream`），不另存一份 —— 于是改格式只有一个地方。
   * 问答与卡片交给 `ThreadBody`（链页用的是同一个），这里只管学习台自己的那几块。
   */
  private paint(detail: TopicDetail): void {
    this.detail = detail;
    this.title.textContent = detail.meta.title;
    this.draft = detail.meta.draft ?? "";
    this.openNote = detail.meta.note ?? "";
    this.files = filesOf(scanStream(this.draft).done);
    const asks = threadQa(detail.qa, "main");
    this.solveStarters(detail);
    const before: HTMLElement[] = [el("p", "lp-ask", detail.meta.ask)];
    if (this.draft) before.push(this.draftBox(this.draft));
    else if (detail.meta.preparing) before.push(this.preparingBox());
    if (this.openNote) before.push(el("p", "ln-note err", tr("开题没成功：{why}", { why: this.openNote })));
    const after: HTMLElement[] = [];
    if (!asks.length) {
      after.push(el("p", "ln-muted", tr("还没问过。第一句就是你现在想问的那个问题。")));
      if (this.starters.length) after.push(this.starterBox());
    }
    this.body.paint(detail, before, after);
    // 目录与地图用同一份模型：两处各推一遍层级，迟早对不上（见 `pages.ts` 开头那段）。
    this.outline = outlineOf({ qa: detail.qa, chains: detail.chains, hasOpening: Boolean(this.draft) });
    this.toc.paint(this.outline);
    this.tocBtn.hidden = this.outline.toc.length === 0;
    this.toc.setCurrent(this.currentKey());
    this.backChip.hidden = this.mapFrom === null;
    // 「看原回答」刚从复述页跳回来：滚到那一条并闪一下（只做一次）。
    if (this.pendingFlash) {
      const at = this.pendingFlash;
      this.pendingFlash = null;
      this.jumpTo(at, "main");
    }
    if (!this.host.readonly) this.input.focus();
    this.scrollToEnd();
  }

  // ------------------------------------------------------------ 标记与页颜色（#870）

  /** 标一处 / 取消一处：存完重取一份（标记与点划线都得按新的那份重画）。 */
  private async changeMarks(
    qaId: string,
    where: "answer" | "question",
    change: { add?: { start: number; end: number; text: string }; remove?: { start: number; end: number } },
  ): Promise<void> {
    const row = this.detail?.qa.find((item) => item.id === qaId);
    try {
      await saveMarks({
        ws: this.host.ws(),
        slug: this.slug,
        id: qaId,
        where,
        existing: where === "answer" ? row?.marks : row?.qmarks,
        ...change,
      });
    } catch (err) {
      this.status.textContent = (err as Error).message;
      this.status.hidden = false;
      return;
    }
    await this.load();
  }

  /** 换一档页颜色（`null` 是清掉）。 */
  private async changeTone(qaId: string, tone: number | null): Promise<void> {
    try {
      await saveTone({ ws: this.host.ws(), slug: this.slug, id: qaId, tone });
    } catch (err) {
      this.status.textContent = (err as Error).message;
      this.status.hidden = false;
      return;
    }
    await this.load();
  }

  // ------------------------------------------------------------ 目录与地图（#869）

  /** Esc：地图开着先收地图，窄版目录开着先收目录 —— 别一按就把整扇 Learning 关掉。 */
  private readonly onKey = (ev: KeyboardEvent): void => {
    if (ev.key !== "Escape") return;
    if (this.map.opened) {
      this.map.close();
    } else if (this.toc.node.classList.contains("open")) {
      this.toc.toggle(false);
    } else return;
    ev.preventDefault();
    ev.stopPropagation();
  };

  /** 现在站在哪一行：滚动位置推到的那一页。没有目录时是空串。 */
  private currentKey(): string {
    const pages = this.outline?.toc ?? [];
    if (!pages.length) return "";
    const top = this.list.getBoundingClientRect().top + 24;
    let current = pages[0].key;
    for (const page of pages) {
      const at = this.target(page.key);
      if (at && at.getBoundingClientRect().top <= top) current = page.key;
    }
    return current;
  }

  private syncCurrent(): void {
    // 地图盖着的时候别在背后改「当前页」：那会变成地图关掉时的落点。
    if (this.map.opened) return;
    this.toc.setCurrent(this.currentKey());
  }

  /** 一行指向的节点：开题那段是底稿那一格，其余是那条回答。 */
  private target(key: string): HTMLElement | null {
    if (key === "opening") {
      return this.list.querySelector<HTMLElement>(".lp-open") ?? this.list.querySelector<HTMLElement>(".lp-ask");
    }
    return this.list.querySelector<HTMLElement>(`[data-qa="${key}"]`);
  }

  /**
   * 跳到那一页 / 那条链：页是就地滚过去，链是换到右欄（不再换路由；要整页点卡片上的「展开」）。
   * `at` 是链里要落到的那条问答（地图上点的就是那一行）。
   */
  private jumpTo(key: string, kind: JumpKind, at?: string): void {
    this.toc.toggle(false);
    if (kind === "chain") {
      const chain = (this.detail?.chains ?? []).find((row) => row.id === key);
      if (chain) this.body.pane.showChain(chain, this.detail?.qa ?? [], at);
      else this.host.openChain(key);
      return;
    }
    const node = this.target(key);
    if (!node) return;
    const delta = node.getBoundingClientRect().top - this.list.getBoundingClientRect().top - 8;
    this.list.scrollTop += delta;
    // 闪的是整格（`[data-qa]` 是回答本体，整格的底才是能看见的那一层）。
    flash(node.closest<HTMLElement>(".lp-turn") ?? node);
    this.toc.setCurrent(key);
  }

  /** 从地图跳过来：记下来处，跳完给一颗「回到刚才那一页」（链是在右欄打开，不用这颗）。 */
  private mapJump(key: string, kind: JumpKind, from: MapFrom, at?: string): void {
    this.mapFrom = from;
    this.jumpTo(key, kind, at);
    if (kind !== "chain") this.backChip.hidden = false;
  }

  /** 回到跳之前那一页与滚动位置（「回到刚才那一页」那颗按钮）。 */
  private backTo(from: MapFrom): void {
    this.toc.setCurrent(from.key);
    this.list.scrollTop = from.scrollTop;
    const at = this.target(from.key);
    if (at) flash(at.closest<HTMLElement>(".lp-turn") ?? at);
  }

  /** 底稿那一格：照回答的画法画（同一套块），标题写「底稿」。 */
  private draftBox(draft: string): HTMLElement {
    const box = el("section", "lp-open");
    box.append(el("p", "lp-open-cap", tr("底稿")));
    box.append(paintAnswer(draft));
    if (this.files.length) {
      const links = el("p", "lp-open-files");
      links.append(el("span", "lp-open-cap", tr("资料")));
      for (const file of this.files) links.append(el("span", "lp-open-file", file));
      box.append(links);
    }
    return box;
  }

  /** 开题还在跑（页面自己就是跑它的那一头）。 */
  private preparingBox(): HTMLElement {
    const box = el("section", "lp-open");
    box.append(el("p", "lp-open-cap", tr("正在准备这个学习台…")));
    box.append(el("p", "ln-muted", tr("题目、底稿与三个起步问题正在写；现在就能问。")));
    return box;
  }

  /** 起步问题：点一下就是问那一句（它们是内容，不是操作说明）。 */
  private starterBox(): HTMLElement {
    const box = el("div", "lp-starters");
    for (const text of this.starters) {
      const chip = button(text, "lp-starter");
      chip.onclick = () => {
        this.input.value = text;
        void this.submit();
      };
      box.append(chip);
    }
    return box;
  }

  /** 起步问题只在一个学习台还没有问答时摆出来（有过问答之后它们就不再是「起步」）。 */
  private solveStarters(detail: TopicDetail): void {
    this.starters = threadQa(detail.qa, "main").length ? [] : startersOf(scanStream(this.draft).done);
  }

  /**
   * 跑一遍开题（#872）：页面上直接看它长出来，跑完就地换标题、留底稿、摆起步问题。
   *
   * 失败不算灾难：把原因写进 meta（`preparing` 也一起摘掉），学习台照样能问。
   */
  private async prepare(ask: string): Promise<void> {
    const controller = new AbortController();
    this.opening = controller;
    let text = "";
    const ref = this.pick;
    await askTopic(
      {
        ws: this.host.ws(),
        slug: this.slug,
        q: ask,
        prompt: openingPrompt(ask),
        thread: "opening",
        model: ref ? modelKeyOf(ref) : undefined,
        thinking: ref?.level,
        signal: controller.signal,
      },
      {
        onDelta: (chunk) => {
          text += chunk;
        },
        onReset: () => {
          text = "";
        },
        onDone: (reply) => {
          void this.finishOpening(reply.text || text, "");
        },
        onFailure: (message) => {
          void this.finishOpening("", message);
        },
      },
    );
    if (this.opening === controller) this.opening = null;
  }

  /** 开题有结论了：存进 meta，再就地重画（标题不用刷新就换了）。 */
  private async finishOpening(draft: string, note: string): Promise<void> {
    if (this.closed) return;
    const title = titleOf(scanStream(draft).done);
    try {
      await saveTopicMeta({
        ws: this.host.ws(),
        slug: this.slug,
        title: title || undefined,
        draft,
        note: note || undefined,
      });
    } catch {
      // 存不下去也照样把这一轮画出来：用户眼前有东西比落盘更重要。
    }
    if (title) this.title.textContent = title;
    const detail = await readTopic({ ws: this.host.ws(), slug: this.slug }).catch(() => null);
    if (detail && !this.closed) this.paint(detail);
    else if (note) {
      this.openNote = note;
      this.list.prepend(el("p", "ln-note err", tr("开题没成功：{why}", { why: note })));
    }
  }

  // ------------------------------------------------------------ 回收处（追问链）

  /**
   * 这一页的回收处：删掉的追问链都在这儿（连同挂在它下面的链合成一条）。
   *
   * 跟列表页那个抽屉同一个手感：再次点那颗按钮回到这一页。学习台自己的回收处（整台）在列表页，
   * 两处分开是因为删整台与删一条链的后果不一样。
   */
  private async toggleTrash(): Promise<void> {
    this.trashOpen = !this.trashOpen;
    this.trashBtn.classList.toggle("on", this.trashOpen);
    this.trashBtn.textContent = this.trashOpen ? tr("回到这一页") : tr("回收处");
    this.foot.hidden = this.trashOpen || Boolean(this.host.readonly);
    if (this.trashOpen) await this.loadTrash();
    else await this.load();
  }

  private async loadTrash(): Promise<void> {
    // 回收处开着时把目录收起：那一栏的每一行都指不到东西（那些页已经不在这一页上）。
    this.toc.node.hidden = true;
    this.tocBtn.hidden = true;
    try {
      this.trash = (await listDeletedChains({ ws: this.host.ws(), slug: this.slug })).items;
    } catch (err) {
      this.trash = [];
      this.list.replaceChildren(el("p", "ln-note err", (err as Error).message));
      return;
    }
    this.paintTrash();
  }

  private paintTrash(): void {
    if (!this.trash.length) {
      this.list.replaceChildren(el("p", "ln-muted", tr("回收处里还没有删掉的追问。")));
      return;
    }
    this.list.replaceChildren(
      ...this.trash.map((row) => {
        const item = el("div", "ln-row");
        const body = el("div", "ln-row-hit");
        body.append(el("span", "ln-row-title", row.lastQuestion || row.chain));
        body.append(
          el("span", "ln-row-meta", tr("{n} 轮 · 删于 {p1}", { n: row.qaCount, p1: fmtRelative(row.deletedAt) })),
        );
        item.append(body);
        const acts = el("div", "ln-row-acts");
        const back = button(tr("恢复"), "ln-restore");
        back.onclick = () => void this.restore(row.name);
        acts.append(back);
        item.append(acts);
        return item;
      }),
    );
  }

  private async restore(name: string): Promise<void> {
    try {
      await restoreChain({ ws: this.host.ws(), slug: this.slug, name });
    } catch (err) {
      this.status.textContent = (err as Error).message;
      this.status.hidden = false;
    }
    await this.loadTrash();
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
    // 刚发出去的这一句必须当场露出来：`scrollToEnd()` 只在本来就贴着底时才滚，
    // 人还在上面读的时候发一句，答完之前他会以为没发出去。
    this.list.scrollTop = this.list.scrollHeight;
    // 起步问题只属于「还没有问答」的那一刻：第一句问出去，它们就该收起来了。
    if (this.starters.length) {
      this.starters = [];
      this.list.querySelector(".lp-starters")?.remove();
    }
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
        // `q` 是历史里显示的那一句；`prompt` 才带底稿与资料路径。
        q,
        prompt: askPrompt(this.draft, this.files, q),
        model: ref ? modelKeyOf(ref) : undefined,
        thinking: ref?.level,
        signal: controller.signal,
      },
      {
        onDelta: (chunk) => {
          text += chunk;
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
          // 刚答完的这一条也能当场被选中追问：桥把落盘的 id 带回来了（不用等刷新）。
          if (reply.id) view.root.dataset.qa = reply.id;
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
    // 没挑过模型时把「默认」写具体：chip 上只放 id，全串（含来源）进 title ——
    // 用户以前只知道「默认模型」四个字，根本不知道是谁在讲。
    const shown = this.pick ?? this.fallback;
    this.chip.textContent = shortModel(shown);
    this.chip.title = this.pick
      ? tr("现在用 {p1} 讲；点开是主站那扇模型窗", { p1: modelKeyOf(this.pick) })
      : this.fallback
        ? tr("跟随 pi 默认（{p1}）；点开是主站那扇模型窗", { p1: modelKeyOf(this.fallback) })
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

  /**
   * 主站的消息：关窗通知（先把在途那一句停掉）与模型窗的答复。
   *
   * 关窗这条不能省：窗一关 iframe 就没了，只靠「连接断开」通知桥并不可靠（真跑实测过），
   * 会白白把这一句跑完还落成「没中断」。
   */
  private readonly onMessage = (ev: MessageEvent): void => {
    if (ev.origin !== location.origin || ev.source !== window.parent) return;
    const msg = parseFrame(ev.data);
    if (msg?.type === "learning:closing") {
      this.stop();
      this.closed = true;
      return;
    }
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
      await saveSettings({ model: modelKeyOf(ref), thinking: ref.level });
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

/** 跳过去的那一块闪一下，让人知道「到的是这儿」（只改背景，不位移）。 */
function flash(node: HTMLElement): void {
  node.classList.add("flash");
  window.setTimeout(() => node.classList.remove("flash"), 900);
}
