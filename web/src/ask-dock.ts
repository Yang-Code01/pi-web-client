/**
 * 「问一下」问卷（D189）：宽屏时题目住在「需要你」栏，窄屏 / 右栏收起时退回输入框上方的面板；
 * 单选 / 多选 / 自填草稿按会话记住，答完把右栏宽度还给用户；预览浮窗在旁边时往左让出这一栏。
 *
 * 从 app.ts 拆出（docs/PLAN-app-split.md 第 3 阶段）。只搬代码不改逻辑：对 App 的依赖都在 `AskDockHost` 里；
 * `asks` / `askDrafts` / `askFolded` 等是 FrameView 的字段（frames.ts 直接读写 App），所以留在 App、经 Host 读写。
 */
import { type Viewer } from "./viewer-state.ts";
import { ChatView, createEl as el } from "./chat.ts";
import { cardPieces } from "./ask-text.ts";
import { type FrameView, lostAskHere } from "./frames.ts";
import { type AskAnswer, type AskQuestion, type AskRequest } from "./types.ts";
import type { PendingImage } from "./images.ts";

/** 草稿里的一题作答；带的图片只留在内存里（不进 localStorage）。 */
export type AskDraft = AskAnswer & { images?: PendingImage[] };
import { tr } from "./i18n/index.ts";
import { previewTargetOf } from "./ask-preview.ts";
import { FailLedgerUi } from "./fail-ledger-ui.ts";

export interface AskDockHost {
  send(msg: unknown): void;
  act: (run: () => void) => void;
  askAutoFolded: boolean;
  askAutoOpened: boolean;
  askDockMuted: boolean;
  readonly askDrafts: Map<string, { active: number; drafts: Map<string, AskDraft> }>;
  askFolded: boolean;
  askLost: { sessionId: string; id: string; title: string; reason: string; lines: string[] } | null;
  asks: AskRequest[];
  readonly chat: ChatView;
  readonly collapsed: { sessions: boolean; queue: boolean };
  compact: () => boolean;
  composerPlaceholder: () => string;
  composerText: string;
  readonly currentId: string | null;
  readonly els: Record<string, HTMLElement>;
  readonly fails: FailLedgerUi;
  fillHintStatus: () => void;
  fitComposer: (preGrowHeight?: number) => void;
  frameView: () => FrameView;
  go: (tab: "sessions" | "chat" | "queue", updateHash?: boolean) => void;
  lastAnsweredAsk: string | null;
  noteDraft: () => void;
  openPreview: (path: string, sessionId?: string | null, replace?: boolean) => Promise<boolean>;
  renderPanes: () => void;
  renderQueue: () => void;
  renderTabs: () => void;
  renderTop: () => void;
  refreshAttachments: () => void;
  syncWorkflowHint: () => void;
  readonly textarea: HTMLTextAreaElement | null;
  uiScale: () => number;
  readonly viewer: Viewer | null;
}

export class AskDock {
  private readonly host: AskDockHost;

  constructor(host: AskDockHost) {
    this.host = host;
  }

  /** 展开提问时写进 `--queue-w` 的宽度（答完还回去；用户中途拖过就不还了）。 */
  private askWidth: string | null = null;

  private askWidthBefore: string | null = null;

  /**
   * D189: on a wide screen the question is answered in the 「需要你」 column, so the composer only
   * keeps the textarea. Narrow screens and a collapsed right column fall back to the panel the
   * composer has always drawn (PLAN-ask.md).
   */
  askDock(): boolean {
    return this.askWanted() && (!this.host.collapsed.queue || this.stageRightOpen());
  }

  /** 台前调度下右侧栏展开时，右栏在 UI 上是可见的（data-stage-right），但 app.collapsed.queue 仍为真。 */
  private stageRightOpen(): boolean {
    const ds = document.documentElement.dataset;
    return ds.stage === "on" && ds.stageRight === "open";
  }

  /**
   * 预览浮窗铺在右缘，会把「需要你」栏整栏盖住。题目还住在那一栏时，浮窗往左让出它：
   * 否则问卷里点了「在预览里打开」，下一题立刻被压在预览底下，又回到「没法边看边答」。
   * 全屏预览不让（那是用户自己要的一整屏，CSS 里 `.full` 优先）；题答完就回到右缘。
   */
  syncViewerBesideAsk(): void {
    const v = this.host.viewer;
    if (!v) return;
    const pane = this.host.els.queuePane;
    const beside = this.askDock() && Boolean(pane?.offsetWidth);
    v.root.classList.toggle("beside-ask", beside);
    if (!beside) return;
    // getBoundingClientRect 是视觉 px，写进 #app 里的 style 要换算成布局 px（D123）。
    const right = Math.max(0, (window.innerWidth - pane.getBoundingClientRect().left) / this.host.uiScale());
    v.root.style.setProperty("--ask-right", `${Math.round(right)}px`);
  }

  private askWanted(): boolean {
    return Boolean(this.host.asks.length && this.host.currentId && !this.host.compact() && !this.host.askDockMuted);
  }

  /** 340 是「能读」的下限，420 是再加宽也没用处的点：1280 布局宽下落在 384。 */
  private askWidthPx(): number {
    return Math.round(Math.min(420, Math.max(340, (window.innerWidth / this.host.uiScale()) * 0.3)));
  }

  /**
   * Keep the right column in the shape the answer needs: open it when the question lands (only if
   * we opened it, so the user's own 收起 is respected), widen it to a readable width, and put both
   * back once the last question is answered. A width the user drags mid-answer wins over ours.
   */
  syncAskDock(): void {
    const main = this.host.els.main;
    const open = this.askWanted() && this.host.collapsed.queue && !this.host.askAutoOpened && !this.stageRightOpen();
    // 这一趟刚把它打开的话，宽度要在同一趟写进去：否则它先按 CSS 默认的 300px 露一下，
    // 要等下一次渲染才跳到 384。
    const want = this.askDock() || open;
    const current = main.style.getPropertyValue("--queue-w").trim();
    const target = `${this.askWidthPx()}px`;
    // 从没写过宽度时只加宽：用户自己拖到 600px 的栏，不该因为来了一道题被压回 384。
    const wider = !current || (parseFloat(current) || 0) < parseFloat(target);
    const ours = this.askWidth !== null && current === this.askWidth;
    const widen = want && (ours || (this.askWidth === null && wider)) && target !== this.askWidth;
    const restore = !want && this.askWidth !== null;
    const done = !this.host.asks.length && (this.host.askDockMuted || this.host.askAutoOpened);
    if (!open && !widen && !restore && !done) return;
    // 列宽一变，转录就按新宽度重排；`overflow-anchor: none`（D188）之下浏览器不会自己补，
    // 所以先把顶端那条消息钉住，改完再补回来（跟流时交给 ResizeObserver 重新贴底）。
    const unpin = this.host.chat.pinTop();
    if (open) {
      this.host.collapsed.queue = false;
      this.host.askAutoOpened = true;
      this.host.renderPanes();
      this.host.renderTop();
    }
    if (widen) {
      if (this.askWidth === null) this.askWidthBefore = current || null;
      main.style.setProperty("--queue-w", target);
      this.askWidth = target;
    }
    if (restore) {
      // Only undo our own width: a drag during the answer already wrote the user's number.
      if (main.style.getPropertyValue("--queue-w") === this.askWidth) {
        if (this.askWidthBefore) main.style.setProperty("--queue-w", this.askWidthBefore);
        else main.style.removeProperty("--queue-w");
      }
      this.askWidth = null;
      this.askWidthBefore = null;
    }
    if (done) {
      this.host.askDockMuted = false;
      if (this.host.askAutoOpened) {
        this.host.askAutoOpened = false;
        this.host.collapsed.queue = true;
        this.host.renderPanes();
        this.host.renderTop();
      }
    }
    unpin();
  }

  /**
   * 卡片上的文字：反引号包住的片段走 `<code>`（不再露出反引号），字面 `\n` 折成真换行。
   * 题干和选项说明都是模型给的自由文本，纯文本渲染会把这两种痕迹原样摊给用户（D408）。
   * 会话里那张「需要你回答」卡（`askCard`）与题目 tab 走同一个入口，否则同一段文字两处长得不一样。
   */
  private askText(tag: keyof HTMLElementTagNameMap, cls: string, text: string): HTMLElement {
    const node = el(tag, cls);
    this.appendAskText(node, text);
    return node;
  }

  private appendAskText(node: HTMLElement, text: string): void {
    for (const p of cardPieces(text)) {
      node.append(p.kind === "code" ? el("code", "", p.text) : document.createTextNode(p.text));
    }
  }

  /**
   * 一块面板两个家（D189 / D190）：宽屏答在「需要你」右栏，会话保持原高度；窄屏与收起的右栏
   * 得到输入框上方的面板，收起时只剩一行（`askStrip`）。两种位置都能直接打字作答。用户去别的
   * 会话转一圈回来，桥会重发待答的题目；到货时右栏自己打开一次，除此之外不弹任何东西。
   */
  renderAsks(): void {
    const host = this.host.els.composerHost;
    host.querySelector(".ask-slot, .ask-strip")?.remove();
    // 槽一删，寄居在里面的 ⚡ 按钮也跟着没了（后面的分支还可能提前 return），先把它捞出来。
    this.host.fails.placeFailCta();
    this.syncAskDock();
    this.syncViewerBesideAsk();
    this.host.fillHintStatus();
    if (this.host.textarea) this.host.textarea.placeholder = this.host.composerPlaceholder();
    // Q-010b: 残影只画给「问卷死在那个会话里」的那个会话 —— 整页一份的话，切到别的会话它还在，
    // 点「放进输入框」就把上一个会话的答案倒进这个会话的草稿里。
    const lost = lostAskHere(this.host.frameView());
    if (lost) {
      const box = this.askLostBlock(lost);
      const row = host.querySelector(".row");
      if (row) host.insertBefore(box, row);
      else host.append(box);
    }
    const ask = this.host.asks[0];
    if (!ask || !this.host.currentId) return;
    if (this.askDock()) {
      // The panel lives in the right column now; the composer keeps the textarea (typing still answers).
      this.host.renderQueue();
      return;
    }
    const slot = this.host.askFolded ? this.askStrip(ask) : this.askPanel(ask, "composer");
    const row = host.querySelector(".row");
    if (row) host.insertBefore(slot, row);
    else host.append(slot);
    this.host.fails.placeFailCta();
  }

  /**
   * One panel, two homes: above the composer (narrow / collapsed column) or inside 「需要你」.
   * The head only carries 收起 above the composer — folding it in the column would leave nothing
   * to answer with.
   */
  askPanel(ask: AskRequest, place: "composer" | "queue"): HTMLElement {
    const st = this.askState(ask);
    const total = ask.questions.length;
    const q = ask.questions[st.active];
    const slot = el("div", "ask-slot");
    const head = el("div", "ask-head");
    const more =
      place === "composer" && this.host.asks.length > 1
        ? tr("（还有 {p1} 份）", { p1: this.host.asks.length - 1 })
        : "";
    head.append(
      el(
        "span",
        "t",
        tr("{p1}{p2}", { p1: total > 1 ? tr("需要你回答 · {p1} 题", { p1: total }) : tr("需要你回答"), p2: more }),
      ),
    );
    if (place === "composer") {
      const fold = el("button", "btn ghost", tr("收起"));
      fold.onclick = () => {
        this.host.askFolded = true;
        this.host.askAutoFolded = false;
        this.renderAsks();
      };
      head.append(fold);
    }
    head.append(this.askCancelBtn(ask));
    slot.append(head);

    if (total > 1) {
      const tabs = el("div", "ask-tabs");
      ask.questions.forEach((x, i) => {
        const tab = this.askText(
          "button",
          "ask-tab",
          `${x.label ?? `Q${i + 1}`}${st.drafts.has(x.id) ? " ✓" : ""}`,
        ) as HTMLButtonElement;
        if (i === st.active) tab.classList.add("on");
        if (st.drafts.has(x.id)) tab.classList.add("done");
        tab.onclick = () => {
          st.active = i;
          this.renderAsks();
        };
        tabs.append(tab);
      });
      slot.append(tabs);
    }
    slot.append(this.askText("div", "ask-prompt", q.prompt));
    const chosen = st.drafts.get(q.id);
    if (q.options.length) {
      const list = el("div", "ask-opts");
      q.options.forEach((opt, i) => {
        const btn = el("button", "ask-opt");
        const on = q.multiSelect
          ? Boolean(chosen?.picks?.includes(i + 1))
          : Boolean(chosen && !chosen.wasCustom && chosen.value === opt.value);
        if (on) btn.classList.add("on");
        btn.append(this.askText("div", "l", `${q.multiSelect ? (on ? "☑ " : "☐ ") : ""}${opt.label}`));
        if (opt.description) btn.append(this.askText("div", "d", opt.description));
        btn.onclick = () => {
          // 「在预览里打开」当场打开：多题问卷要全答完模型才拿得到答案，不能让用户没看就答下一题（ask-preview.ts）。
          const target = q.multiSelect ? null : previewTargetOf(q.prompt, opt);
          if (target) void this.host.openPreview(target, ask.sessionId);
          if (q.multiSelect) this.togglePick(ask, q, i + 1);
          else this.pickAnswer(ask, { id: q.id, value: opt.value, label: opt.label, index: i + 1 });
        };
        list.append(btn);
      });
      slot.append(list);
    }
    if (q.multiSelect) slot.append(el("div", "ask-note", tr("可以多选；也可以在输入框里另外写几句。")));
    if (chosen?.wasCustom) slot.append(this.askText("div", "ask-draft", tr("已填：{p1}", { p1: chosen.label })));
    if (chosen?.text) slot.append(this.askText("div", "ask-draft", tr("另写：{p1}", { p1: chosen.text })));
    if (q.allowOther === false) slot.append(el("div", "ask-note", tr("这题只能从选项里选。")));
    if (total > 1 || q.multiSelect) {
      const missing = ask.questions.filter((x) => !st.drafts.has(x.id)).length;
      const submit = el(
        "button",
        "btn primary",
        missing
          ? total > 1
            ? tr("还差 {p1} 题", { p1: missing })
            : tr("先选一项或写几句")
          : total > 1
            ? tr("提交全部回答")
            : tr("提交"),
      );
      submit.disabled = missing > 0;
      submit.onclick = () => {
        const answers = ask.questions.map((x) => st.drafts.get(x.id)).filter(Boolean) as AskAnswer[];
        if (answers.length === total) this.answerAsk(ask, answers);
      };
      const foot = el("div", "ask-foot");
      foot.append(submit);
      slot.append(foot);
    }
    return slot;
  }

  /**
   * D190: 折叠态就是一行 —— 题干 +「回答」+「取消提问」，34px。点「回答」展开；手动收起的也落在这里。
   * 收起不动草稿：`askDrafts` 与输入框都还在，展开回来原样。
   */
  private askStrip(ask: AskRequest): HTMLElement {
    const q = ask.questions[this.askState(ask).active];
    const more = this.host.asks.length > 1 ? tr("（还有 {p1} 份）", { p1: this.host.asks.length - 1 }) : "";
    const strip = el("div", "ask-strip");
    strip.append(el("span", "k", tr("提问")));
    // 收起只剩一行：折行交给 `cardPieces` 分段做（代码片段里的 `\n` 不折），再取真实的第一行。
    const oneLine = cardPieces(q.prompt)
      .map((p) => p.text)
      .join("")
      .split("\n")[0];
    strip.append(el("span", "q", `${oneLine}${more}`));
    strip.append(el("span", "grow"));
    const open = el("button", "btn primary", tr("回答"));
    open.onclick = () => {
      this.host.askFolded = false;
      this.host.askAutoFolded = false;
      this.renderAsks();
    };
    const cancel = this.askCancelBtn(ask);
    strip.append(open, cancel);
    return strip;
  }

  private askCancelBtn(ask: AskRequest): HTMLElement {
    const cancel = el("button", "btn ghost danger-text", tr("取消提问"));
    cancel.title = tr("告诉模型你不回答这次提问");
    cancel.onclick = () => this.answerAsk(ask, null);
    return cancel;
  }

  /**
   * D190: 题目住在输入区上方时，往上一滚就收成一行 —— 读历史的人先要回那两百多像素。
   * 只收自动的：用户自己按过「收起」，就不再抢（`askAutoFolded`）。
   */
  foldAskForReading(): void {
    if (this.askDock() || !this.host.asks.length || this.host.askFolded) return;
    this.host.askFolded = true;
    this.host.askAutoFolded = true;
    this.renderAsks();
  }

  /** 回到底部（而且是往下滚回来的）：自动收起的纸条展开回完整面板。 */
  unfoldAskAtBottom(): void {
    if (this.askDock() || !this.host.asks.length || !this.host.askFolded || !this.host.askAutoFolded) return;
    this.host.askFolded = false;
    this.host.askAutoFolded = false;
    this.renderAsks();
  }

  private askLostBlock(lost: NonNullable<FrameView["askLost"]>): HTMLElement {
    const box = el("div", "ask-slot ask-lost");
    box.append(el("div", "ask-lost-head", tr("问卷没答完就关闭了：{p1}", { p1: lost.reason })));
    box.append(el("div", "ask-lost-sub", tr("你已填的 {p1} 题还留着，可以接着用。", { p1: lost.lines.length })));
    const actions = el("div", "ask-lost-actions");
    const put = el("button", "btn", tr("把已填答案放进输入框"));
    put.onclick = () => {
      this.putInComposer(lost.lines.join("\n\n"));
      this.host.askLost = null;
      this.renderAsks();
    };
    const dismiss = el("button", "tool-btn", tr("忽略"));
    dismiss.onclick = () => {
      this.host.askLost = null;
      this.renderAsks();
    };
    actions.append(put, dismiss);
    box.append(actions);
    return box;
  }

  putInComposer(text: string): void {
    const cur = this.host.composerText;
    const next = cur.trim() ? `${cur}${cur.endsWith("\n") ? "" : "\n\n"}${text}` : text;
    this.host.composerText = next;
    this.host.noteDraft();
    const field = this.host.textarea;
    if (field) {
      field.value = next;
      field.focus();
      field.setSelectionRange(next.length, next.length);
    }
    this.host.fitComposer();
  }

  /** Drafts outlive the panel: a reload or a re-appearing ask gets the same answers back. */
  saveAskDrafts(): void {
    try {
      const keep: unknown[] = [];
      for (const [id, st] of [...this.host.askDrafts].slice(-30)) {
        if (!st.drafts.size) continue;
        // 图片是 base64，不进 localStorage（会撑爆配额）：刷新后附图丢了，文字与选项还在。
        keep.push({
          id,
          active: st.active,
          answers: [...st.drafts.values()].map((a) => ({ ...a, images: undefined })),
        });
      }
      if (keep.length) localStorage.setItem("pi.askDrafts", JSON.stringify(keep));
      else localStorage.removeItem("pi.askDrafts");
    } catch {
      /* quota / private mode */
    }
  }

  loadAskDrafts(): void {
    try {
      const raw = JSON.parse(localStorage.getItem("pi.askDrafts") ?? "[]") as unknown;
      if (!Array.isArray(raw)) return;
      for (const row of raw) {
        const r = row as { id?: unknown; active?: unknown; answers?: unknown };
        if (typeof r?.id !== "string" || !Array.isArray(r.answers)) continue;
        const drafts = new Map<string, AskDraft>();
        for (const a of r.answers as AskAnswer[]) if (a && typeof a.id === "string") drafts.set(a.id, a);
        if (drafts.size) this.host.askDrafts.set(r.id, { active: Number(r.active) || 0, drafts });
      }
    } catch {
      /* corrupt storage must not break the panel */
    }
  }

  private askState(ask: AskRequest): { active: number; drafts: Map<string, AskDraft> } {
    let st = this.host.askDrafts.get(ask.id);
    if (!st) {
      st = { active: 0, drafts: new Map() };
      this.host.askDrafts.set(ask.id, st);
    }
    return st;
  }

  /** One question answers at once; several collect drafts and wait for 提交. */
  private pickAnswer(ask: AskRequest, answer: AskDraft): void {
    if (ask.questions.length === 1) {
      this.answerAsk(ask, [answer]);
      return;
    }
    const st = this.askState(ask);
    st.drafts.set(answer.id, answer);
    const next = ask.questions.findIndex((x, i) => i > st.active && !st.drafts.has(x.id));
    if (next >= 0) st.active = next;
    else {
      const left = ask.questions.findIndex((x) => !st.drafts.has(x.id));
      if (left >= 0) st.active = left;
    }
    this.saveAskDrafts();
    this.renderAsks();
  }

  /** Multi-select: a click toggles one option; nothing is sent until 提交. */
  private togglePick(ask: AskRequest, q: AskQuestion, n: number): void {
    const st = this.askState(ask);
    const prev = st.drafts.get(q.id);
    const picks = new Set(prev?.picks ?? []);
    if (picks.has(n)) picks.delete(n);
    else picks.add(n);
    this.setMultiDraft(
      ask,
      q,
      [...picks].sort((a, b) => a - b),
      prev?.text ?? "",
      prev?.images ?? [],
    );
    this.saveAskDrafts();
    this.renderAsks();
  }

  private setMultiDraft(
    ask: AskRequest,
    q: AskQuestion,
    picks: number[],
    text: string,
    images: PendingImage[] = [],
  ): void {
    const st = this.askState(ask);
    if (!picks.length && !text && !images.length) {
      st.drafts.delete(q.id);
      return;
    }
    const label = [
      ...picks.map((n) => q.options[n - 1]?.label ?? String(n)),
      ...(text ? [text] : []),
      ...(images.length ? [tr("附图 {p1} 张", { p1: images.length })] : []),
    ].join(tr("、"));
    st.drafts.set(q.id, {
      id: q.id,
      value: label,
      label,
      picks,
      ...(text ? { text } : {}),
      ...(images.length ? { images } : {}),
    });
  }

  /**
   * 问卷开着时，输入框里的文字、粘贴块（已并进 `text`）、图片一律先答这一题，不漏进排队。图片随答案送达：
   * 桥落盘后把路径写进答案文字。附件是调用方的数组，这里原地清空（`splice`）并让宿主重画附件条。
   */
  answerFromComposer(text: string, images: PendingImage[] = [], pastes: unknown[] = []): boolean {
    const ask = this.host.asks[0];
    if (!ask) return false;
    const q = ask.questions[this.askState(ask).active];
    if (!q || q.allowOther === false) return false;
    if (!text && !images.length) return false;
    const taken = images.splice(0);
    pastes.length = 0;
    this.host.refreshAttachments();
    this.host.composerText = "";
    this.host.noteDraft();
    if (this.host.textarea) {
      this.host.textarea.value = "";
      this.host.fitComposer();
    }
    this.host.askFolded = false;
    if (q.multiSelect) {
      this.draftTypedAnswer(ask, q, text, taken);
      return true;
    }
    const label = text || tr("附图 {p1} 张", { p1: taken.length });
    this.pickAnswer(ask, {
      id: q.id,
      value: text,
      label,
      wasCustom: true,
      ...(taken.length ? { images: taken } : {}),
    });
    return true;
  }

  /** 多选题：打的字与附图并进草稿，题仍等「提交」。 */
  private draftTypedAnswer(ask: AskRequest, q: AskQuestion, text: string, images: PendingImage[]): void {
    const prev = this.askState(ask).drafts.get(q.id);
    const words = text ? text : (prev?.text ?? "");
    this.setMultiDraft(ask, q, prev?.picks ?? [], words, [...(prev?.images ?? []), ...images]);
    this.saveAskDrafts();
    this.renderAsks();
  }

  focusAsk(): void {
    if (!this.host.asks.length) return;
    if (this.askDock()) {
      this.host.askFolded = false;
      this.renderAsks();
      this.host.els.queueInner.querySelector(".ask-slot")?.scrollIntoView({ block: "nearest" });
      this.host.textarea?.focus();
      return;
    }
    this.host.go("chat");
    this.host.askFolded = false;
    this.renderAsks();
    this.host.els.composerHost.querySelector(".ask-slot")?.scrollIntoView({ block: "nearest" });
    this.host.textarea?.focus();
  }

  askCard(ask: AskRequest): HTMLElement {
    const card = el("div", "approval");
    /* D389：提醒中心点一条要滚到这张卡，靠这个 id 找它。 */
    card.dataset.reminderId = ask.id;
    const t = el(
      "div",
      "t",
      ask.questions.length > 1 ? tr("需要你回答 · {p1} 题", { p1: ask.questions.length }) : tr("需要你回答"),
    );
    // Q-033: 提问不设上限；发问方若给了时长，只在 tooltip 里交代一句。
    if (ask.timeoutMs)
      t.title = tr("发问方要求 {p1} 秒内作答，已忽略（提问不设上限）", { p1: Math.round(ask.timeoutMs / 1000) });
    card.append(t);
    // 会话里这张卡（D408）：标题 + 题干与面板同源渲染，否则同一段 `\n`/反引号在历史里又露一遍。
    const body = el("div", "m");
    ask.questions.forEach((q, i) => {
      if (i) body.append(document.createTextNode("\n"));
      if (ask.questions.length > 1) this.appendAskText(body, tr("{p1}：", { p1: q.label ?? `Q${i + 1}` }));
      this.appendAskText(body, q.prompt);
    });
    card.append(body);
    const actions = el("div", "actions");
    const go = el("button", "btn primary", tr("去回答"));
    go.onclick = () => this.focusAsk();
    const cancel = el("button", "btn danger", tr("取消这次提问"));
    cancel.onclick = () => this.answerAsk(ask, null);
    actions.append(cancel, go);
    card.append(actions);
    return card;
  }

  /** `null` answers = the user cancelled the whole questionnaire. */
  private answerAsk(ask: AskRequest, answers: AskAnswer[] | null): void {
    // Our own submit is not a loss: remember it so ask.remove does not report it as one.
    this.host.lastAnsweredAsk = ask.id;
    if (answers) this.host.askDrafts.delete(ask.id);
    this.saveAskDrafts();
    const payload = answers
      ? { type: "answer", sessionId: ask.sessionId, askId: ask.id, answers }
      : { type: "answer", sessionId: ask.sessionId, askId: ask.id, answers: [], cancelled: true };
    // 回答会直接续跑同一轮：先把当前步同步给桥，扩展下一轮才读得到。
    this.host.syncWorkflowHint();
    this.host.act(() => this.host.send(payload));
    // Optimistic: `ask.remove` from the bridge has the final say for every other tab.
    this.host.asks = this.host.asks.filter((a) => a.id !== ask.id);
    this.renderAsks();
    this.host.renderQueue();
    this.host.renderTabs();
  }
}
