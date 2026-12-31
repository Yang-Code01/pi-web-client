/**
 * 模型与思考弹层（`.st-console` 外壳）：左栏「当前使用 / 全部模型 / 本会话」，右栏一页内容；草稿 + 确认。
 *
 * 「全部模型」页采用变体 C（供应商侧轨 + 单区聚焦，见 `model-sheet-all.ts` 与 Issue #1096）。
 */
import { createEl as el } from "./chat.ts";
import {
  groupByProvider,
  groupModels,
  mergedRecentModels,
  rememberRecentModel,
  rememberReviewModel,
} from "./modelgroups.ts";
import { ProviderRefreshController, renderAllModelsSplit } from "./model-sheet-all.ts";
import type { ModelInfo, SessionState } from "./types.ts";
import type { CtxPolicy } from "./context.ts";
import { tr } from "./i18n/index.ts";
import { attachWindowGeom } from "./dialoggeom.ts";
import type { SheetHost } from "./sheet-host.ts";

/** 面板等目录的时间窗（D150）：过了 REASK 就当「刚问的那次没结果」，自己再问一遍。 */
const MODEL_REASK_MS = 15_000;

/** 「挑模型」模式：不切会话，确认时把选中的模型交给 `onPick`（代码评审 / 学习台用）。 */
export type ModelPick = {
  start: string;
  provider?: string;
  level?: string;
  onPick: (model: ModelInfo, level: string) => void;
  onCancel?: () => void;
};

export interface ModelSheetHost {
  sheet: SheetHost;
  send(msg: unknown): void;
  /** 写操作先过 step-up（公网页面），过了才执行 `run`。 */
  act(run: () => void): void;
  toast?(text: string, bad?: boolean): void;
  readonly currentId: string | null;
  session: SessionState | null;
  readonly models: ModelInfo[];
  modelsError: string;
  readonly modelsAsked: number;
  readonly policy: CtxPolicy | null;
  readonly usage: { contextTokens: number | null; contextWindow: number | null };
  requestModels(force?: boolean): void;
  fillModelChip(): void;
  renderTop(): void;
  claimButton(): HTMLButtonElement;
  sessionInfoBox(): HTMLElement;
  stSection(label: string, meta?: string | HTMLElement): HTMLElement;
  stCards(items: { label: string; value: string; sub: string; cls?: string }[]): HTMLElement;
}

type ModelTab = "now" | "all" | "session";

/** "Deepseek-V4.1-Flash · x0.11 · 1M" -> "Deepseek-V4.1-Flash": the chip has no room for pricing. */
export function shortModelName(name: string): string {
  return name.split(" · ")[0] ?? name;
}

/** 模型的身份是 `provider/id`，任一边 provider 为空时向后兼容按 id 认。 */
export function sameModel(a: { provider?: string; id?: string }, b: { provider?: string; id?: string }): boolean {
  if (!a.id || !b.id) return false;
  if (a.id !== b.id) return false;
  return !a.provider || !b.provider || a.provider === b.provider;
}

/** wb2api 的目录把倍率塞在模型名里：`Kimi-K3 · x1.62 · 1M`。 */
export function modelMultiplier(name: string): string {
  return (
    name
      .split(" · ")
      .find((part) => /^x[-\d.]+$/i.test(part.trim()))
      ?.trim() ?? ""
  );
}

/** 192000 -> "192K", 1000000 -> "1M". */
export function compactSize(n?: number): string {
  if (n == null || Number.isNaN(n)) return "";
  if (n === 0) return "0";
  if (n >= 1_000_000) return `${Math.round(n / 100_000) / 10}M`;
  return `${Math.round(n / 1000)}K`;
}

export class ModelSheet {
  /** The model sheet's 会话 section: folded unless asked for (/session). */
  sessionInfoOpen = false;
  private modelPick: ModelPick | null = null;
  private pickSettled = false;
  private pickToken = 0;
  private readonly refreshCtrl = new ProviderRefreshController();
  private activePaint: (() => void) | null = null;
  /** 子层模式挂上去的遮罩：父面板被拆时它跟着走，isLive() 靠它判断窗是不是已经死了。 */
  private subBack: HTMLElement | null = null;
  private viewTab: ModelTab = "now";
  private viewQuery = "";
  private viewProvider = "";
  private viewDraft: { model?: string; provider: string; level: string; dirty: boolean } | null = null;
  private viewScroll = 0;

  private readonly host: ModelSheetHost;

  constructor(host: ModelSheetHost) {
    this.host = host;
  }

  /** 认领 `models.refresh.result` 帧，就地重绘不重建整个弹窗（D316）。 */
  handleMsg(msg: unknown): boolean {
    // 目录到货时若窗正以子层开着（那会儿 sheet 种类不是 "model"，app 的 switch 也不会重画它），
    // 就地重画。同一帧的 switch 先把目录写进 host.models，所以等它写完再画。
    if ((msg as { type?: unknown } | null)?.type === "catalog" && this.isLive() && this.host.sheet.kind() !== "model") {
      queueMicrotask(() => this.activePaint?.());
    }
    return this.refreshCtrl.handleMsg(msg, this.host, () => {
      if (this.host.sheet.kind() === "model" || this.isLive()) this.activePaint?.();
    });
  }

  /**
   * 窗还活着没有：面板模式看 paint 钩子；子层模式还要求遮罩仍在文档里且没在退场
   * （retireOverlay 在 mac 主题下要 210ms 才移除节点，那段窗口里重画会打在 inert 的退场遮罩上）。
   */
  isLive(): boolean {
    if (this.activePaint === null) return false;
    if (this.subBack === null) return true;
    return this.subBack.isConnected && !this.subBack.classList.contains("mac-leaving");
  }

  /**
   * 模型与思考弹层：草稿 + 确认；重开（目录到货 / 接管完成）保留当前页、搜索词、选中供应商与草稿。
   * `subLayer`：不以面板开，而是作为子层压在调用方面板（设置页）上 —— 底下面板不拆不重搭，
   * Esc / 关闭只收子层（设置 → 默认模型用；主页面 chip / 评审 / 学习台照旧走面板模式）。
   */
  open(expandSession = false, pickOpt?: ModelPick, subLayer = false): void {
    const reopening = this.host.sheet.kind() === "model";
    const reopeningPick = reopening && !!this.modelPick;
    if (!this.host.currentId && !pickOpt && !reopeningPick) return;
    if (pickOpt) {
      this.modelPick = pickOpt;
      this.pickSettled = false;
    } else if (!reopening) this.modelPick = null;
    const pick = pickOpt ?? this.modelPick ?? undefined;
    const token = ++this.pickToken;
    this.sessionInfoOpen = expandSession || (reopening && this.sessionInfoOpen);
    if (!subLayer) this.host.sheet.begin("model");
    // 关窗的方式：子层模式只收子层（底下面板原样留着），面板模式关面板本身。
    const dismiss = (): void => {
      if (subLayer) {
        this.closePick(token);
        this.host.sheet.closeSubLayer();
      } else this.host.sheet.close();
    };

    const startModel = pick ? pick.start : this.host.session?.model;
    const startLevel = pick ? (pick.level ?? "") : (this.host.session?.thinkingLevel ?? "");
    const startProvider =
      (pick ? pick.provider : this.host.session?.provider) ||
      this.host.models.find((m) => m.id === startModel)?.provider ||
      "";
    const startRow =
      this.host.models.find((m) => sameModel(m, { provider: startProvider, id: startModel })) ??
      this.host.models.find((m) => m.id === startModel);
    const startId = startRow?.id ?? startModel;
    const startProviderId = startRow?.provider ?? startProvider;

    const keepDraft = reopening && !!this.viewDraft?.dirty;
    let draftModel = keepDraft ? this.viewDraft!.model : startModel;
    let draftProvider = keepDraft ? this.viewDraft!.provider : startProviderId;
    let draftLevel = keepDraft ? this.viewDraft!.level : startLevel;
    let tab: ModelTab = reopening ? this.viewTab : pick ? "all" : expandSession ? "session" : "now";
    let query = reopening ? this.viewQuery : "";
    let activeProvider =
      reopening && this.viewProvider && this.host.models.some((m) => m.provider === this.viewProvider)
        ? this.viewProvider
        : startProviderId;

    const syncViewState = (isDirty = false): void => {
      this.viewTab = tab;
      this.viewQuery = query;
      this.viewProvider = activeProvider;
      this.viewDraft = { model: draftModel, provider: draftProvider, level: draftLevel, dirty: isDirty };
    };

    const back = el("div", "st-back");
    const sheet = el("section", "st-console settings-sheet model-sheet");
    sheet.setAttribute("role", "dialog");
    sheet.setAttribute("aria-modal", "true");
    sheet.setAttribute("aria-label", tr("模型与思考"));

    const head = el("header", "st-head");
    const headMain = el("div", "st-head__main");
    const title = el("h2", "st-title");
    const sub = el("div", "st-sub");
    const badges = el("div", "st-badges");
    headMain.append(el("div", "st-eyebrow", tr("模型与思考")), title, sub, badges);
    const actions = el("div", "st-head__actions");
    const close = el("button", "btn ghost", tr("关闭")) as HTMLButtonElement;
    close.type = "button";
    close.onclick = dismiss;
    actions.append(close);
    head.append(headMain, actions);

    const main = el("div", "st-main");
    const nav = el("nav", "st-nav");
    nav.setAttribute("aria-label", tr("模型与思考"));
    const pane = el("div", "st-pane");
    const searchBar = el("div", "pm-search");
    const searchInput = document.createElement("input");
    searchInput.type = "search";
    searchInput.className = "pm-search__input";
    searchInput.placeholder = tr("搜索模型名或 id");
    searchInput.setAttribute("aria-label", tr("搜索模型名或 id"));
    searchInput.value = query;
    searchInput.oninput = () => {
      query = searchInput.value;
      paint();
    };
    searchBar.append(searchInput);
    const bodyWrap = el("div", "pm-body");
    const lvBar = el("div", "pm-lvbar");
    pane.append(searchBar, bodyWrap, lvBar);
    main.append(nav, pane);

    const foot = el("footer", "st-foot");
    const footHint = el("span", "st-foot__hint");
    const footRight = el("span", "pm-foot-right");
    const cancel = el("button", "btn", tr("取消")) as HTMLButtonElement;
    cancel.type = "button";
    cancel.onclick = dismiss;
    const confirm = el("button", "btn primary", pick ? tr("用这个模型") : tr("确认")) as HTMLButtonElement;
    confirm.type = "button";
    const footActions = el("span", "pm-foot-actions");
    footActions.hidden = true;
    footActions.append(cancel, confirm);
    footRight.append(el("span", "st-foot__meta", "pi"), footActions);
    foot.append(footHint, footRight);
    sheet.append(head, main, foot);

    const isDraft = (m: ModelInfo): boolean => m.id === draftModel && m.provider === draftProvider;
    const isStart = (m: ModelInfo): boolean => m.id === startId && m.provider === startProviderId;
    const draftInfo = (): ModelInfo | undefined => this.host.models.find(isDraft);
    const draftLevels = (): string[] => draftInfo()?.levels ?? [];
    const moved = (): boolean => draftModel !== startId || draftProvider !== startProviderId;
    // 子层模式（设置→默认模型）只改模型：档位条藏着，也不让档位进 dirty/changes，
    // 否则选行时的档位回退会被计进「未保存」提示却在确认时丢掉。
    const dirty = (): boolean => moved() || (!subLayer && draftLevel !== startLevel);
    const changes = (): string[] => {
      const out: string[] = [];
      if (moved()) out.push(tr("模型 → {p1}", { p1: shortModelName(draftInfo()?.name ?? draftModel ?? "") }));
      if (!subLayer && draftLevel !== startLevel) out.push(tr("思考 → {p1}", { p1: draftLevel }));
      return out;
    };

    const commit = (): void => {
      if (pick) {
        const chosen = this.host.models.find(isDraft);
        if (chosen) {
          rememberReviewModel(chosen.provider, chosen.id);
          this.pickSettled = true;
          pick.onPick(chosen, draftLevel);
        }
        dismiss();
        return;
      }
      const sessionId = this.host.currentId;
      if (this.host.session && !this.host.session.owned) return;
      const model = this.host.models.find(isDraft);
      const modelChanged = moved() && !!model;
      const levelChanged = draftLevel !== startLevel && !!draftLevel;
      if (!sessionId || (!modelChanged && !levelChanged)) {
        dismiss();
        return;
      }
      const level = draftLevel;
      this.host.act(() => {
        if (modelChanged && model) {
          const prev = this.host.models.find(isStart);
          if (prev) rememberRecentModel(prev.provider, prev.id);
          rememberRecentModel(model.provider, model.id);
          this.host.send({
            type: "setModel",
            sessionId,
            provider: model.provider,
            modelId: model.id,
            level: level || undefined,
          });
        } else if (levelChanged) this.host.send({ type: "setThinking", sessionId, level });
        if (this.host.session && this.host.session.id === sessionId && (modelChanged || levelChanged)) {
          this.host.session = {
            ...this.host.session,
            ...(modelChanged && model ? { model: model.id, modelName: model.name, provider: model.provider } : {}),
            thinkingLevel: level || this.host.session.thinkingLevel,
          };
        }
        this.host.fillModelChip();
        this.host.renderTop();
      });
      dismiss();
    };
    confirm.onclick = () => commit();
    sheet.addEventListener("keydown", (ev) => {
      if (!(ev.metaKey || ev.ctrlKey) || ev.key !== "Enter") return;
      ev.preventDefault();
      commit();
    });

    const modelRow = (m: ModelInfo, opts: { provider?: boolean } = {}): HTMLElement => {
      const on = isDraft(m);
      const current = isStart(m);
      const row = el("button", `settings-row pm-row${on ? " on" : ""}`) as HTMLButtonElement;
      row.type = "button";
      row.dataset.id = m.id;
      row.dataset.provider = m.provider;
      const label = el("span", "settings-label");
      const nameEl = el("span", "settings-name", shortModelName(m.name));
      const who = on ? (current ? tr("使用中") : tr("待切换")) : current ? tr("使用中") : "";
      if (who) {
        const tag = el("span", "pm-who", who);
        if (on && !current) tag.classList.add("draft");
        nameEl.append(tag);
      }
      label.append(nameEl, el("code", "settings-key", m.id));
      row.append(
        label,
        el(
          "span",
          "settings-hint",
          [
            opts.provider ? m.provider : "",
            modelMultiplier(m.name),
            m.levels?.length ? m.levels.join(tr(" · ")) : tr("固定档位"),
          ]
            .filter(Boolean)
            .join(" · "),
        ),
        el("span", "pm-win", m.contextWindow ? compactSize(m.contextWindow) : "–"),
      );
      row.onclick = () => {
        draftModel = m.id;
        draftProvider = m.provider;
        const levels = draftLevels();
        if (levels.length && !levels.includes(draftLevel))
          draftLevel = levels.includes(startLevel) ? startLevel : (levels[levels.length - 1] ?? "");
        paint();
      };
      row.ondblclick = () => {
        if (dirty()) commit();
      };
      return row;
    };

    const emptyState = (text: string, retry = false): HTMLElement => {
      const d = el("div", "pm-empty", text);
      if (retry) {
        d.style.cursor = "pointer";
        d.onclick = () => {
          this.host.modelsError = "";
          this.host.requestModels(true);
          if (this.host.sheet.kind() === "model") this.open();
        };
      }
      return d;
    };

    const panel = (rows: HTMLElement[], empty: HTMLElement | string): HTMLElement => {
      const box = el("div", "settings-panel");
      box.append(...(rows.length ? rows : [typeof empty === "string" ? el("div", "pm-empty", empty) : empty]));
      return box;
    };

    const levelSeg = (m: ModelInfo | undefined): HTMLElement => {
      const seg = el("div", "st-seg");
      seg.setAttribute("role", "group");
      const levels = m?.levels ?? [];
      if (!levels.length) return el("span", "settings-hint", tr("该模型固定档位"));
      for (const level of levels) {
        const b = el("button", `st-seg__btn${level === draftLevel ? " on" : ""}`) as HTMLButtonElement;
        b.type = "button";
        b.textContent = level;
        b.onclick = () => {
          draftLevel = level;
          paint();
        };
        seg.append(b);
      }
      return seg;
    };

    const kvRow = (name: string, key: string, value: string): HTMLElement => {
      const row = el("div", "settings-row no-hint");
      const label = el("span", "settings-label");
      label.append(el("span", "settings-name", name), el("code", "settings-key", key));
      row.append(label, el("span", "pm-kv", value));
      return row;
    };

    const used = (): { used: number | null; win: number | null } => ({
      used: this.host.usage.contextTokens,
      win: this.host.usage.contextWindow ?? draftInfo()?.contextWindow ?? null,
    });

    const multi = (): boolean => new Set(this.host.models.map((x) => x.provider)).size > 1;
    const flatRow = (x: ModelInfo): HTMLElement => modelRow(x, { provider: multi() });
    const currentModel = (): ModelInfo | null => this.host.models.find(isStart) ?? null;
    const matches = (x: ModelInfo, q: string): boolean => !q || `${x.name} ${x.id}`.toLowerCase().includes(q);
    const readonlyNotice = (): HTMLElement | null => {
      if (pick || !this.host.session || this.host.session.owned) return null;
      const notice = el(
        "div",
        "takeover warn",
        tr("这个会话现在没有写入权，切不了模型。接管之后就正常了——终端里如果有 pi 在写同一个文件，先退出那边。"),
      );
      notice.append(this.host.claimButton());
      return notice;
    };

    const levelSection = (): void => {
      const m = draftInfo();
      lvBar.hidden = tab === "session" || !m || subLayer;
      if (!m) {
        lvBar.replaceChildren();
        return;
      }
      const who = el("span", "pm-lvbar__model", shortModelName(m.name));
      const switched = moved();
      if (switched) who.classList.add("draft");
      const fell = switched && !!startLevel && !!m.levels?.length && !m.levels.includes(startLevel);
      who.title = [
        m.levels?.length ? m.levels.join(" / ") : tr("该模型固定档位"),
        fell ? tr("换模型时若当前档位不支持，会落到该模型的最高档") : "",
      ]
        .filter(Boolean)
        .join(" · ");
      const seg = levelSeg(m);
      seg.classList.add("pm-lvbar__seg");
      lvBar.replaceChildren(el("span", "pm-lvbar__label", tr("思考档位")), who, seg);
    };

    const nowPane = (): HTMLElement[] => {
      const m = draftInfo();
      const { used: u, win } = used();
      const pct = u != null && win ? Math.round((u / win) * 100) : null;
      const out: HTMLElement[] = [
        this.host.stCards([
          {
            label: tr("上下文"),
            value: `${u != null ? compactSize(u) : "–"} / ${win ? compactSize(win) : "–"}`,
            sub:
              pct != null
                ? tr("已用 {p1}%", { p1: String(pct) })
                : win
                  ? tr("压缩后要等下一轮才有数")
                  : tr("会话还没报出模型"),
          },
          {
            label: tr("思考档位"),
            value: m?.levels?.length ? draftLevel : "—",
            sub: m?.levels?.length ? tr("{p1} 档可选", { p1: String(m.levels.length) }) : tr("固定档位"),
          },
          {
            label: tr("窗口"),
            value: m?.contextWindow ? compactSize(m.contextWindow) : "–",
            sub: [m ? modelMultiplier(m.name) : "", m?.provider].filter(Boolean).join(" · ") || "—",
          },
        ]),
      ];
      const notice = readonlyNotice();
      if (notice) out.push(notice);
      if (!this.host.models.length) {
        out.push(
          emptyState(
            this.host.modelsError
              ? tr("模型列表没读出来：{p1}。点这里重试。", { p1: this.host.modelsError })
              : tr("正在读取模型列表…"),
            true,
          ),
        );
        return out;
      }
      const { pinned, recent } = groupModels(
        this.host.models,
        { id: startId, provider: startProviderId },
        { mergedRecent: !!pick },
      );
      if (dirty() && m && moved())
        out.push(this.host.stSection(tr("待切换"), tr("确认后生效")), panel([flatRow(m)], ""));
      const current = pinned ? [flatRow(pinned)] : [];
      out.push(this.host.stSection(tr("当前使用"), tr("1 个")), panel(current, tr("会话还没报出模型")));
      const rest = recent.filter((x) => !isStart(x) && !isDraft(x));
      if (rest.length)
        out.push(
          this.host.stSection(tr("最近使用"), tr("{p1} 个", { p1: String(rest.length) })),
          panel(rest.map(flatRow), ""),
        );
      return out;
    };

    const sessionPane = (): HTMLElement[] => {
      const m = this.host.models.find(isStart);
      const { used: u, win } = used();
      const compact = this.host.policy?.compact;
      const handoff = this.host.policy?.handoff;
      const rows = [
        kvRow(tr("模型"), "model", startModel ?? "–"),
        kvRow(tr("来源"), "provider", m?.provider || startProviderId || "–"),
        kvRow(tr("上下文窗口"), "contextWindow", win ? `${compactSize(win)} tokens` : "–"),
        kvRow(
          tr("已用上下文"),
          "used",
          u != null ? `${compactSize(u)}${win ? ` · ${Math.round((u / win) * 100)}%` : ""}` : "–",
        ),
        kvRow(
          tr("思考档位"),
          "thinking",
          startLevel ? `${startLevel}${m?.levels?.length ? ` · ${m.levels.join(" / ")}` : ""}` : "–",
        ),
        kvRow(
          tr("自动压缩"),
          "compaction",
          compact
            ? tr("{p1}% ≈ {p2}", { p1: String(Math.round(compact.percent)), p2: compactSize(compact.line) })
            : tr("还没拿到窗口大小；到上下文面板里设置。"),
        ),
      ];
      if (handoff)
        rows.push(
          kvRow(
            tr("自动交接"),
            "handoff",
            tr("{p1}% ≈ {p2}", { p1: String(Math.round(handoff.percent)), p2: compactSize(handoff.line) }),
          ),
        );
      if (this.host.session?.cwd) rows.push(kvRow(tr("工作目录"), "cwd", this.host.session.cwd));
      return [this.host.stSection(tr("本会话"), tr("只读")), panel(rows, ""), this.host.sessionInfoBox()];
    };

    const paintAll = (): void => {
      const q = query.trim().toLowerCase();
      if (!this.host.models.length) {
        bodyWrap.className = "pm-body";
        bodyWrap.replaceChildren(
          emptyState(
            this.host.modelsError
              ? tr("模型列表没读出来：{p1}。点这里重试。", { p1: this.host.modelsError })
              : tr("正在读取模型列表…"),
            true,
          ),
        );
        return;
      }
      const prevScroll = bodyWrap.querySelector(".pm-dbody")?.scrollTop ?? this.viewScroll;
      const allGroups = groupByProvider(this.host.models);
      const filteredGroups = groupByProvider(this.host.models.filter((m) => matches(m, q)));
      const recent = pick ? mergedRecentModels(this.host.models, currentModel()).filter((x) => matches(x, q)) : [];
      const recentBlock = recent.length
        ? [
            this.host.stSection(tr("最近使用"), tr("{p1} 个", { p1: String(recent.length) })),
            panel(recent.map(flatRow), ""),
          ]
        : null;
      const rendered = renderAllModelsSplit({
        allGroups,
        filteredGroups,
        query,
        activeProvider,
        refreshCtrl: this.refreshCtrl,
        onSelectProvider: (p) => {
          if (p === activeProvider) return;
          activeProvider = p;
          this.viewScroll = 0;
          paint();
          const scroller = bodyWrap.querySelector(".pm-dbody");
          if (scroller) scroller.scrollTop = 0;
        },
        onRefresh: (p) => this.refreshCtrl.request(p, this.host, () => paint()),
        modelRow,
        notice: readonlyNotice(),
        recentBlock,
      });
      activeProvider = rendered.activeProvider;
      bodyWrap.className = "pm-body pm-body--split";
      bodyWrap.replaceChildren(rendered.node);
      const scroller = bodyWrap.querySelector<HTMLElement>(".pm-dbody");
      if (scroller) {
        scroller.scrollTop = prevScroll;
        scroller.onscroll = () => {
          this.viewScroll = scroller.scrollTop;
        };
      }
    };

    const paint = (): void => {
      syncViewState(dirty());
      const m = draftInfo();
      title.textContent = shortModelName(m?.name ?? this.host.session?.modelName ?? draftModel ?? "") || tr("模型");
      sub.textContent = [
        m?.provider,
        m ? modelMultiplier(m.name) : "",
        m?.id,
        m?.contextWindow ? tr("窗口 {p1}", { p1: compactSize(m.contextWindow) }) : "",
      ]
        .filter(Boolean)
        .join(" · ");
      badges.replaceChildren(el("span", "st-badge", tr("{p1} 个模型", { p1: String(this.host.models.length) })));
      if (dirty()) badges.append(el("span", "st-badge warn", tr("未保存")));

      nav.replaceChildren();
      nav.append(el("div", "st-nav__group", tr("切换")));
      const navItem = (id: ModelTab, label: string, count: string): void => {
        const on = tab === id;
        const b = el("button", `st-nav__item${on ? " on" : ""}`) as HTMLButtonElement;
        b.type = "button";
        if (on) b.setAttribute("aria-current", "page");
        b.append(el("span", "st-nav__label", label), el("span", "st-nav__count", count));
        b.onclick = () => {
          if (tab === id) return;
          tab = id;
          this.viewScroll = 0;
          paint();
          bodyWrap.scrollTop = 0;
        };
        nav.append(b);
      };
      navItem("now", tr("当前使用"), "1");
      navItem("all", tr("全部模型"), String(this.host.models.length));
      if (!pick || this.host.currentId) {
        nav.append(el("div", "st-nav__group", tr("信息")));
        navItem("session", tr("本会话"), tr("只读"));
      }

      const ch = changes();
      const owned = pick ? true : !this.host.session || this.host.session.owned;
      footActions.hidden = !ch.length || !owned;
      footHint.textContent = pick
        ? ch.length
          ? tr("未保存：{p1}", { p1: ch.join(tr("，")) })
          : tr("点一行挑一个模型")
        : !owned
          ? tr("这个会话没有写入权，先接管会话再切模型")
          : ch.length
            ? tr("未保存：{p1}", { p1: ch.join(tr("，")) })
            : tr("点一行选模型，点档位换思考；改了才出现取消 / 确认");
      footHint.title = footHint.textContent;

      searchBar.hidden = tab !== "all";
      levelSection();
      if (tab === "all") {
        paintAll();
      } else {
        const top = bodyWrap.scrollTop;
        bodyWrap.className = "pm-body";
        bodyWrap.replaceChildren(...(tab === "now" ? nowPane() : sessionPane()));
        bodyWrap.scrollTop = top;
      }
      syncViewState(dirty());
    };

    const savedScroll = reopening ? this.viewScroll : 0;
    this.viewScroll = savedScroll;
    this.activePaint = paint;
    if (this.host.models.length === 0 && Date.now() - this.host.modelsAsked > MODEL_REASK_MS) this.host.requestModels();
    paint();
    back.append(sheet);
    // 子层模式的遮罩要压在父面板（z 60）之上，跟 .sheet-sub-back 同一档。
    if (subLayer) back.classList.add("st-back-sub");
    attachWindowGeom("model", { back, panel: sheet, min: [560, 420] });
    this.subBack = subLayer ? back : null;
    if (subLayer) {
      // 子层不走 mount()：遮罩自己挂（overlay），mountSubLayer 只登记 Esc 与父面板联动。
      this.host.sheet.overlay(back);
      this.host.sheet.mountSubLayer(back);
    } else this.host.sheet.mount(back, () => this.closePick(token));
    this.restoreScroll(bodyWrap, savedScroll);
  }

  private restoreScroll(bodyWrap: HTMLElement, top: number): void {
    if (top <= 0) return;
    const mounted = bodyWrap.querySelector<HTMLElement>(".pm-dbody");
    (mounted ?? bodyWrap).scrollTop = top;
  }

  private closePick(token: number): void {
    if (token !== this.pickToken) return;
    this.activePaint = null;
    const pick = this.modelPick;
    if (!pick || this.pickSettled) return;
    this.pickSettled = true;
    pick.onCancel?.();
  }
}
