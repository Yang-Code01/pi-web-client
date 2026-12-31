import { req } from "./api.ts";
import { type CtxLine, type CtxPolicy } from "./context.ts";
import { ContextPanel, type ContextPanelData } from "./context-panel.ts";
import { ContextInsightsView } from "./context-insights.ts";
import { HINT_ICON } from "./display-sheet.ts";
import { tr } from "./i18n/index.ts";
import { createEl as el } from "./chat.ts";
import { attachWindowGeom } from "./dialoggeom.ts";
import { compactSize } from "./model-sheet.ts";
import { type SurfaceKind, type SurfaceOpts } from "./modal.ts";
import { type SessionState } from "./types.ts";
import { type SheetKind, type SubSheetKind } from "./sheet-host.ts";
import { type IconName } from "./icons.ts";
import { openSessionStatsSheet } from "./session-stats-sheet.ts";

/**
 * 上下文：顶栏的上下文按钮、「上下文」弹窗与洞察弹窗、立即压缩，以及两张子弹窗——
 * 上下文策略（阈值 / 来源 / 百分比行）与交接进度。`context.policy` / `handoff.state` 回包还在 App（牵着模型芯片与归档后切换），
 * 只调这里的 `paint*IfOpen`。子弹窗的栈（openSubSheet / closeSubSheet / mountSubSheet）是公共设施，留在 App。
 *
 * 从 app.ts 拆出（docs/PLAN-app-split.md 第 3 阶段）。只搬代码不改逻辑：对 App 的依赖都在 `ContextHost` 里。
 */

/** #484：子弹窗保存前的本地校验（和桥同一条规则，省一次往返）。 */
/**
 * 本地先拦一次明显的错（省一次往返）。**桥才是权威**：它按解析后的两条线校验
 * （会话覆盖可能与项目的另一条线撞车），所以这里只判「都显式填了」的情形。
 */
export function validatePolicyDraft(compact: number | null, handoff: number | null, handoffOn: boolean): string | null {
  for (const [value, which] of [
    [compact, "compact"],
    [handoffOn ? handoff : null, "handoff"],
  ] as const) {
    if (value == null) continue;
    if (!Number.isFinite(value) || value < 5 || value > 90) {
      return which === "handoff" ? tr("自动交接阈值要在 5% 到 90% 之间") : tr("自动压缩阈值要在 5% 到 90% 之间");
    }
  }
  if (compact != null && handoffOn && handoff != null && Math.abs(compact - handoff) < 5) {
    return Math.abs(compact - handoff) === 0
      ? tr("两条阈值不能相同：同一时间只能执行其中一个")
      : tr("两条阈值至少要差 5 个百分点");
  }
  return null;
}

export interface ContextHost {
  /** 在 App 上：frames.ts 的 applyFrame 把 App 当 FrameView 直接写它（ctxlog 帧）。 */
  readonly ctxLogs: Map<string, CtxLine[]>;
  send(msg: unknown): void;
  closeSheet: () => void;
  readonly currentId: string | null;
  flashToast: (text: string, bad: boolean, ms: number, token?: string, onUndo?: () => void) => void;
  openFromList: (id: string) => void;
  openSubSheet: (kind: "policy" | "handoff", title: string, build: (body: HTMLElement) => void) => void;
  overlay: (node: HTMLElement, kind?: SurfaceKind, opts?: SurfaceOpts) => void;
  readonly policy: CtxPolicy | null;
  readonly session: SessionState | null;
  setSheet: (back: HTMLElement) => void;
  sheetKind: SheetKind | null;
  sheetReturn: { kind: SheetKind; run: () => void } | null;
  readonly stats: {
    tokens: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; total?: number } | null;
    cost: number | null;
  };
  readonly subSheetKind: SubSheetKind | null;
  subSheetPaint: (() => void) | null;
  readonly usage: { contextTokens: number | null; contextWindow: number | null };
  wideBtn: (iconName: IconName, label: string, extra?: string) => HTMLButtonElement;
  newSessionWith: (text: string, name?: string) => void;
}

export class ContextSheet {
  private readonly host: ContextHost;
  /** D556：正在取 ctxlog 明细的会话（面板反复打开时不重复取）。 */
  private readonly ctxLogBusy = new Set<string>();
  /** D556：取过明细的会话当时有几行 —— 缓存变空说明重连 / 重同步的 meta 帧清过，面板开着就补取。 */
  private readonly ctxLogSeen = new Map<string, number>();

  constructor(host: ContextHost) {
    this.host = host;
  }

  /** #484：交接进行到哪一步（interrupting/writing/forking/starting），子弹窗据此显示状态。 */
  handoffPhase: string | null = null;

  /** #384：Context 面板实例；关闭 sheet 时一起丢掉，展开状态不跨会话。 */
  contextPanel: ContextPanel | null = null;

  /** 设置 → 工具 → 上下文洞察（跨会话）。 */
  contextInsights: ContextInsightsView | null = null;

  /** #384：下沿「上下文」按钮，`paintComposerChrome()` 只改 `hidden`。 */
  contextBtn: HTMLButtonElement | null = null;

  // ---------------------------------------------------------------- #384 Context 面板

  /** 下沿的「上下文」按钮：和技能同排，点开 Context 面板（D 样张，issue #384）。 */
  contextButton(): HTMLButtonElement {
    const btn = this.host.wideBtn(HINT_ICON.context, tr("上下文"));
    btn.dataset.act = "context";
    btn.title = tr("上下文：组成、Token、耗时、趋势与浏览器");
    btn.onclick = () => this.openContextSheet();
    this.contextBtn = btn;
    return btn;
  }

  /** 设置 → 工具 → 上下文洞察：跨会话总览，点会话卡片直接跳过去。 */
  openContextInsightSheet(): void {
    this.host.closeSheet();
    this.host.sheetKind = "context-insights";
    const back = el("div", "sheet-back");
    const sheet = el("div", "sheet settings-sheet context-insight-sheet");
    const head = el("div", "sheet-head");
    head.append(el("div", "sheet-title", tr("上下文洞察")));
    const close = el("button", "btn ghost", tr("关闭"));
    close.onclick = () => this.host.closeSheet();
    head.append(close);
    const body = el("div", "settings-body");
    const host = el("div", "ci-host");
    body.append(host);
    sheet.append(head, body);
    back.append(sheet);
    attachWindowGeom("insight", {
      back,
      panel: sheet,
      min: [560, 420],
    });
    this.host.overlay(back, "window", { enter: "drawer" });
    this.host.setSheet(back);
    const view = new ContextInsightsView(host, {
      currentId: this.host.currentId,
      openSession: (id) => {
        // 从设置 → 工具进来时挂着 sheetReturn：不摘掉的话 closeSheet 的微任务会把设置面板重新打开，
        // 盖住刚切过去的会话，看起来就是「点了没反应」。跳会话是离开设置，不是关子面板回去。
        this.host.sheetReturn = null;
        this.host.closeSheet();
        // 走列表那条路：窄屏要切到对话页，hash 也要跟上（只调 openSession 两样都不做）。
        this.host.openFromList(id);
      },
    });
    this.contextInsights = view;
    void view.load();
  }

  /** 面板（sheet，同技能商店形态）：KPI + 组成 / 事件 / 趋势 / 文件 / 命令 / provider 计量。 */
  private openContextSheet(): void {
    this.host.closeSheet();
    this.host.sheetKind = "context";
    const back = el("div", "sheet-back");
    const sheet = el("div", "sheet settings-sheet context-sheet");
    const head = el("div", "sheet-head");
    // #484：头栏右侧三个入口 —— 阈值设置 / 立即压缩 / 交接。
    const actions = el("div", "sheet-actions");
    const policyBtn = el("button", "btn ghost", tr("自动压缩")) as HTMLButtonElement;
    policyBtn.dataset.act = "context-policy";
    policyBtn.title = tr("按窗口百分比设置自动压缩 / 自动交接的阈值");
    policyBtn.onclick = () => this.openPolicySheet();
    const compactBtn = el("button", "btn ghost", tr("压缩")) as HTMLButtonElement;
    compactBtn.dataset.act = "context-compact";
    compactBtn.title = tr("立刻压缩当前会话的上下文");
    compactBtn.onclick = () => this.compactNow();
    const statsBtn = el("button", "btn ghost", tr("会话时间统计"));
    statsBtn.dataset.act = "context-stats";
    statsBtn.title = tr("逐条工具调用与模型请求的耗时榜，可交给 agent 优化分析");
    statsBtn.onclick = () => openSessionStatsSheet(this.host);
    const handoffBtn = el("button", "btn ghost", tr("交接")) as HTMLButtonElement;
    handoffBtn.dataset.act = "context-handoff";
    handoffBtn.title = tr("把现场写成交接文档，在新会话里继续");
    handoffBtn.onclick = () => this.openHandoffSheet();
    const close = el("button", "btn ghost", tr("关闭"));
    close.onclick = () => this.host.closeSheet();
    actions.append(policyBtn, compactBtn, statsBtn, handoffBtn, close);
    head.append(el("div", "sheet-title", tr("上下文")), actions);
    const body = el("div", "settings-body");
    const host = el("div", "ctx-host");
    body.append(host);
    sheet.append(head, body);
    back.append(sheet);
    attachWindowGeom("context", {
      back,
      panel: sheet,
      min: [560, 420],
    });
    this.host.overlay(back, "window", { enter: "drawer" });
    this.host.setSheet(back);
    this.contextPanel = new ContextPanel(host);
    this.contextPanel.update(this.contextPanelData());
    // D556：切会话时桥只报「有」，明细在这里取一次（面板是用户主动打开的，等它一下可以接受）。
    const sid = this.host.currentId;
    if (sid) void this.loadContextLog(sid);
    // 打开就问一次：stats 只在 pi 跑着时刷新，冷会话也得看得到当前生效的线。
    if (this.host.currentId) this.host.send({ type: "context.policy.get", sessionId: this.host.currentId });
  }

  /** 立即压缩：运行中的话先停这一轮（pi 跑着的时候压缩没有意义）。 */
  private compactNow(): void {
    const sessionId = this.host.currentId;
    if (!sessionId) return;
    if (this.host.session?.running) {
      const ok = window.confirm(tr("这一轮还在跑。压缩会先中断它（已经写下的文件会保留）。继续吗？"));
      if (!ok) return;
      this.host.send({ type: "abort", sessionId });
    }
    this.host.send({ type: "compact", sessionId });
    this.host.flashToast(tr("正在压缩…"), false, 3000);
  }

  paintPolicySheetIfOpen(): void {
    if (this.host.subSheetKind !== "policy") return;
    this.host.subSheetPaint?.();
  }

  paintHandoffSheetIfOpen(): void {
    if (this.host.subSheetKind !== "handoff") return;
    this.host.subSheetPaint?.();
  }

  /** 百分比输入 + 来源提示 + 「恢复跟随」。返回当前值（空 = 跟随）。 */
  private policyPercentRow(
    parent: HTMLElement,
    label: string,
    value: number | null,
    source: string,
    effective: string,
    onInput: (value: number | null) => void,
    role: string,
  ): HTMLElement {
    const row = el("div", "sub-row");
    row.dataset.role = role;
    row.append(el("div", "sub-label", label));
    const input = el("input", "sub-input") as HTMLInputElement;
    input.dataset.role = role;
    input.type = "number";
    input.min = "5";
    input.max = "90";
    input.placeholder = value == null ? tr("跟随中：{p1}", { p1: source }) : String(value);
    if (value != null) input.value = String(value);
    input.oninput = () => onInput(input.value.trim() === "" ? null : Number(input.value));
    const reset = el("button", "btn ghost sub-mini", tr("恢复跟随")) as HTMLButtonElement;
    reset.disabled = value == null;
    reset.onclick = () => {
      input.value = "";
      onInput(null);
      reset.disabled = true;
    };
    const right = el("div", "sub-right");
    right.append(input, el("span", "sub-unit", "%"), reset);
    row.append(right);
    row.append(el("div", "sub-hint", tr("跟随中：{p1} · 生效：{p2}", { p1: source, p2: effective })));
    parent.append(row);
    return row;
  }

  private sourceLabel(from: string | undefined): string {
    if (from === "session") return tr("当前会话");
    if (from === "project") return tr("项目");
    if (from === "global") return tr("全局");
    return tr("默认值");
  }

  private policyLineText(line: { percent: number; line: number } | null, fallback: string): string {
    if (!line) return fallback;
    return tr("{p1}% ≈ {p2}", { p1: String(Math.round(line.percent)), p2: compactSize(line.line) });
  }

  /** 阈值子弹窗：只改会话级；项目 / 全局去设置台（`web.*` 键）。 */
  private openPolicySheet(): void {
    this.host.openSubSheet("policy", tr("自动压缩与交接"), (body) => {
      const paint = (): void => {
        const policy = this.host.policy;
        const scroll = body.scrollTop;
        body.textContent = "";
        const window = policy?.window ?? this.host.usage.contextWindow;
        body.append(
          el(
            "div",
            "sub-note",
            window
              ? tr("当前模型窗口 {p1}：两条线都按它的百分比算，且不会越过 pi 自己的压缩线。", {
                  p1: compactSize(window),
                })
              : tr("还没拿到窗口大小：发一条消息或在有 pi 在跑的会话里打开。"),
          ),
        );

        const draft = {
          compact: policy?.policy.compactFrom === "session" ? policy.policy.compactPercent : null,
          handoffOn: policy?.policy.handoffFrom === "session" ? !!policy.policy.handoffOn : (null as boolean | null),
          handoff: policy?.policy.handoffFrom === "session" ? policy.policy.handoffPercent : null,
        };
        const error = el("div", "sub-error");

        this.policyPercentRow(
          body,
          tr("自动压缩"),
          draft.compact,
          this.sourceLabel(policy?.policy.compactFrom),
          this.policyLineText(policy?.compact ?? null, tr("未开启")),
          (value) => {
            draft.compact = value;
          },
          "compact-percent",
        );

        // 自动交接：跟随 / 开 / 关 + 百分比（三者一起算会话级覆盖）。
        const hRow = el("div", "sub-row");
        hRow.append(el("div", "sub-label", tr("自动交接")));
        const mode = el("select", "sub-select") as HTMLSelectElement;
        mode.dataset.act = "handoff-mode";
        for (const value of ["follow", "on", "off"] as const) {
          const opt = el(
            "option",
            "",
            value === "follow"
              ? tr("跟随（{p1}）", { p1: this.sourceLabel(policy?.policy.handoffFrom) })
              : value === "on"
                ? tr("开")
                : tr("关"),
          ) as HTMLOptionElement;
          opt.value = value;
          mode.append(opt);
        }
        mode.value = draft.handoffOn == null ? "follow" : draft.handoffOn ? "on" : "off";
        mode.onchange = () => {
          draft.handoffOn = mode.value === "follow" ? null : mode.value === "on";
        };
        hRow.append(mode);
        hRow.append(
          el(
            "div",
            "sub-hint",
            tr("生效：{p1}", {
              p1: this.policyLineText(policy?.handoff ?? null, tr("未武装（到不了这条线就不会交接）")),
            }),
          ),
        );
        body.append(hRow);

        this.policyPercentRow(
          body,
          tr("自动交接阈值"),
          draft.handoff,
          this.sourceLabel(policy?.policy.handoffFrom),
          this.policyLineText(policy?.handoff ?? null, tr("未武装")),
          (value) => {
            draft.handoff = value;
          },
          "handoff-percent",
        );

        const foot = el("div", "sub-foot");
        const save = el("button", "btn primary", tr("保存")) as HTMLButtonElement;
        save.dataset.act = "policy-save";
        save.onclick = () => {
          const patch: Record<string, number | boolean | null> = { autoCompactPercent: draft.compact };
          patch.autoHandoffPercent = draft.handoff;
          if (draft.handoffOn !== null) patch.autoHandoffEnabled = draft.handoffOn;
          const local = validatePolicyDraft(draft.compact, draft.handoff, draft.handoffOn ?? false);
          if (local) {
            error.textContent = local;
            return;
          }
          error.textContent = "";
          if (!this.host.currentId) return;
          this.host.send({ type: "context.policy.set", sessionId: this.host.currentId, patch });
          this.host.flashToast(tr("已保存会话级阈值"), false, 3000);
        };
        foot.append(error, save);
        body.append(foot);
        body.append(
          el(
            "div",
            "sub-note sub-note-dim",
            tr(
              "项目 / 全局的默认值在「设置 → 消息与压缩」里改（web.autoCompactPercent 等）；这里只覆盖当前会话，清空即恢复跟随。",
            ),
          ),
        );
        body.scrollTop = scroll;
      };
      this.host.subSheetPaint = paint;
      paint();
    });
  }

  /** 交接子弹窗：说明 + 手动交接 + 自动交接设置。 */
  private openHandoffSheet(): void {
    this.host.openSubSheet("handoff", tr("交接"), (body) => {
      const paint = (): void => {
        const policy = this.host.policy;
        const scroll = body.scrollTop;
        body.textContent = "";
        body.append(
          el(
            "div",
            "sub-note",
            tr(
              "交接 = 把这一摊现场写成交接文档，再开一个同目录的新会话读它继续。旧会话会停下并归档，翻回去只是读历史。",
            ),
          ),
          el(
            "div",
            "sub-note sub-note-dim",
            tr(
              "手动交接：停当前任务 → 生成交接文档 → 新会话读文档继续。自动交接：上下文到阈值时自动做同一件事（可以连着交接多轮）。",
            ),
          ),
        );

        const busy = this.handoffPhase !== null;
        if (busy) {
          const step: Record<string, string> = {
            interrupting: tr("正在中断当前任务…"),
            writing: tr("正在生成交接文档…"),
            forking: tr("正在建新会话…"),
            starting: tr("正在把交接文档交给新会话…"),
          };
          body.append(el("div", "sub-note sub-status", step[this.handoffPhase ?? ""] ?? tr("交接进行中…")));
        }
        const manual = el(
          "button",
          "btn primary sub-wide",
          busy ? tr("交接进行中…") : tr("手动交接"),
        ) as HTMLButtonElement;
        manual.disabled = busy;
        manual.dataset.act = "handoff-now";
        let armed = false;
        manual.onclick = () => {
          if (!this.host.currentId || this.handoffPhase) return;
          if (!armed) {
            armed = true;
            manual.textContent = tr("确认交接（会停止当前任务）");
            window.setTimeout(() => {
              armed = false;
              if (manual.isConnected) manual.textContent = tr("手动交接");
            }, 5000);
            return;
          }
          this.host.send({ type: "handoff.start", sessionId: this.host.currentId });
          this.host.flashToast(tr("交接已开始：正在中断并生成交接文档…"), false, 4000);
        };
        body.append(manual);

        const hRow = el("div", "sub-row");
        hRow.append(el("div", "sub-label", tr("自动交接")));
        const on = policy?.handoff != null;
        hRow.append(
          el(
            "div",
            "sub-value",
            on ? tr("已开启：{p1}", { p1: this.policyLineText(policy!.handoff, "") }) : tr("未开启"),
          ),
        );
        body.append(hRow);
        body.append(
          el(
            "div",
            "sub-hint",
            tr(
              "自动交接和自动压缩的阈值不能是同一个值，也不会同时触发：交接在达到阈值时立即中断当前轮，压缩则等这一轮结束。",
            ),
          ),
        );
        const config = el("button", "btn ghost", tr("设置阈值…"));
        config.onclick = () => this.openPolicySheet();
        const foot = el("div", "sub-foot");
        foot.append(config);
        body.append(foot);
        body.scrollTop = scroll;
      };
      this.host.subSheetPaint = paint;
      paint();
    });
  }

  /**
   * D556：面板打开时补 ctxlog 明细。桥端读文件 + 解析（长会话 150MB）要一两秒，面板先画
   * 「还没有数据」，回来后自己重画 —— 不阻塞开关面板，也不再挂在切会话那一下。
   */
  private async loadContextLog(id: string): Promise<void> {
    if (this.ctxLogBusy.has(id)) return;
    this.ctxLogBusy.add(id);
    try {
      const data = await req<{ lines: CtxLine[] }>(`/api/context/log?id=${encodeURIComponent(id)}`);
      this.mergeContextLog(id, data.lines);
      this.ctxLogSeen.set(id, this.host.ctxLogs.get(id)?.length ?? 0);
      this.paintContextIfOpen();
    } catch {
      /* 桥打不开 / 会话没了：面板就是空态，不打断操作 */
    } finally {
      this.ctxLogBusy.delete(id);
    }
  }

  /**
   * 取回来的明细接在已有缓存前面，不直接覆盖：读文件 + 传 150MB 要一两秒，这期间 `agent_end`
   * 的增量帧可能已经追加过行，而桥端基线已越过那几行、不会再推 —— 覆盖就把它们丢了。
   */
  private mergeContextLog(id: string, lines: CtxLine[]): void {
    const last = lines.at(-1)?.seq;
    const tail =
      typeof last === "number"
        ? (this.host.ctxLogs.get(id) ?? []).filter((l) => typeof l.seq === "number" && l.seq > last)
        : [];
    this.host.ctxLogs.set(id, tail.length ? [...lines, ...tail] : lines);
  }

  /** ctxlog / stats 到了就重画（面板开着才画）。 */
  paintContextIfOpen(): void {
    if (this.host.sheetKind !== "context") return;
    const id = this.host.currentId;
    // D556：重连 / 重同步会重发 meta 帧把缓存清空（full + 空行），开着的面板不能停在一屏空白。
    if (id && (this.host.ctxLogs.get(id)?.length ?? 0) === 0 && (this.ctxLogSeen.get(id) ?? 0) > 0)
      void this.loadContextLog(id);
    this.contextPanel?.update(this.contextPanelData());
  }

  /** 面板需要的全部数据：ctxlog + 当前会话的 provider 计量 + 预算。 */
  private contextPanelData(): ContextPanelData {
    const lines = this.host.currentId ? (this.host.ctxLogs.get(this.host.currentId) ?? []) : [];
    return {
      lines,
      contextWindow: this.host.usage.contextWindow,
      measured: this.host.usage.contextTokens,
      policy: this.host.policy,
      model: this.host.session?.model ?? "",
      tokens: this.host.stats.tokens,
      cost: this.host.stats.cost,
      owned: !!this.host.session?.owned,
    };
  }
}
