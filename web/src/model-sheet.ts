/**
 * 模型与思考弹层（`.st-console` 外壳）：左栏「当前使用 / 全部模型 / 本会话」，右栏一页内容；草稿 + 确认。
 *
 * 从 app.ts 拆出（docs/PLAN-app-split.md 第 1 阶段）。只搬代码不改逻辑：对 App 的依赖都在 `ModelSheetHost` 里；
 * 数据项是 getter（会话的 `session` 与 `modelsError` 也可写），这样搬过来的方法体里的类型收窄照旧成立。
 */
import { createEl as el } from "./chat.ts";
import {
  groupByProvider,
  groupModels,
  isModelGroupOpen,
  mergedRecentModels,
  rememberRecentModel,
  rememberReviewModel,
  setModelGroupOpen,
} from "./modelgroups.ts";
import type { ModelInfo, SessionState } from "./types.ts";
import type { CtxPolicy } from "./context.ts";
import { tr } from "./i18n/index.ts";
import { attachWindowGeom } from "./dialoggeom.ts";
import type { SheetHost } from "./sheet-host.ts";

/**
 * 面板等目录的时间窗（D150）：过了 REASK 就当「刚问的那次没结果」，自己再问一遍。
 * 这个数对着 bridge 那趟完整清单的预算（`bridge/src/pi.ts` 的 `fetchModels` 默认 45 s）写，改那边记得改这边。
 */
const MODEL_REASK_MS = 15_000;

/** 「挑模型」模式：不切会话，确认时把选中的模型交给 `onPick`（代码评审面板用）。 */
export type ModelPick = {
  start: string;
  provider?: string;
  level?: string;
  onPick: (model: ModelInfo, level: string) => void;
  /**
   * 这一扇没选就走了（取消 / 关闭 / Esc / 被下一扇顶掉 / 没有会话开不了）。
   * 跨帧那条路（#866）靠它回 `learning:model-cancelled`：不回的话子页面的 chip 会一直等。
   * 「重开」（目录晚到、接管完成）不算取消 —— 那还是同一单。
   */
  onCancel?: () => void;
};

export interface ModelSheetHost {
  sheet: SheetHost;
  send(msg: unknown): void;
  /** 写操作先过 step-up（公网页面），过了才执行 `run`。 */
  act(run: () => void): void;
  readonly currentId: string | null;
  /** 当前会话；确认切模型后弹层就地改写它，chip 不等桥回包就更新。 */
  session: SessionState | null;
  readonly models: ModelInfo[];
  /** 模型目录读取失败的原因；「点这里重试」先清空它。 */
  modelsError: string;
  /** 上次向桥要目录的时间（ms）。 */
  readonly modelsAsked: number;
  readonly policy: CtxPolicy | null;
  readonly usage: { contextTokens: number | null; contextWindow: number | null };
  requestModels(force?: boolean): void;
  fillModelChip(): void;
  renderTop(): void;
  claimButton(): HTMLButtonElement;
  /** 「本会话」那页底下的会话信息块（用量、费用、导出…）；折叠状态读 `ModelSheet.sessionInfoOpen`。 */
  sessionInfoBox(): HTMLElement;
  stSection(label: string, meta?: string | HTMLElement): HTMLElement;
  stCards(items: { label: string; value: string; sub: string; cls?: string }[]): HTMLElement;
}

/** "Deepseek-V4.1-Flash · x0.11 · 1M" -> "Deepseek-V4.1-Flash": the chip has no room for pricing. */
export function shortModelName(name: string): string {
  return name.split(" · ")[0] ?? name;
}

/**
 * 模型的身份是 `provider/id`，不是 id。两个 provider 可以卖同一个 id —— 本机 `wb2api`（远端网关）
 * 与 `wb2_mac`（本机网关）就各有一份 `cn:glm-5.4`。只按 id `find()` 会稳定命中目录里的第一个，
 * 于是「挑的是本机那份」在确认时被换成另一个来源：评审就这么被派到掉线的网关上（D454）。
 *
 * 任一边 provider 为空时按「同一个」算 —— 这是**向后兼容**（老桥的 `SessionState` 没有 provider、
 * 老记录只存了 id），不是「通配任意来源」：空串只是「这边不知道」，而不是「哪边都行」。
 *
 * 它只回答「目录里这一行可能就是那个模型吗」（解决 id→行）；**不回答**「两个选择是不是同一个」——
 * 后者（换没换、该发 setModel 吗）必须严格比 provider+id，见 `openModelSheet()` 里的
 * `isDraft` / `isStart` / `moved()`。两边 provider 都知道时这里也是严格比：``a.provider === b.provider``。
 */
export function sameModel(a: { provider?: string; id?: string }, b: { provider?: string; id?: string }): boolean {
  if (!a.id || !b.id) return false;
  if (a.id !== b.id) return false;
  // 有一边不知道 provider（老桥 / 老记录）时按「同一个」算：没有更细的信息，别把用户挡在外面。
  return !a.provider || !b.provider || a.provider === b.provider;
}

/**
 * wb2api 的目录把倍率塞在模型名里：`Kimi-K3 · x1.62 · 1M`。倍率是计费口径，不是名字的一部分，
 * 弹窗和 chip 要分开摆，所以单独取出来；没有倍率段的目录（自定义 provider）返回空串。
 */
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
  // 0 与 undefined 不一样：会话刚开、还没跑过一轮时上下文就是 0，chip 上要显示「0/1M」而不是「/1M」。
  if (n == null || Number.isNaN(n)) return "";
  if (n === 0) return "0";
  if (n >= 1_000_000) return `${Math.round(n / 100_000) / 10}M`;
  return `${Math.round(n / 1000)}K`;
}

export class ModelSheet {
  /** The model sheet's 会话 section: folded unless asked for (/session). */
  sessionInfoOpen = false;
  /**
   * 「挑模型」那条路的回调（代码评审面板的 chip 用它）：模型目录晚到会重开这一屏，
   * 重开时没有新的回调，要把这份接着用，否则一开就是一屏空态。
   */
  private modelPick: ModelPick | null = null;
  /** 这一单已经有了答复（选好了，或者已经报过取消）：关窗时别再报一次。 */
  private pickSettled = false;
  /** 每一次 `open()` 换一个：重开会把上一扇关掉，靠它把「关窗」与「换一扇重开」分开。 */
  private pickToken = 0;

  private readonly host: ModelSheetHost;

  constructor(host: ModelSheetHost) {
    this.host = host;
  }

  /**
   * 模型与思考：外壳同设置控制台（.st-console），左栏「当前使用 / 全部模型 / 本会话」，右栏一页内容。
   * 仍然是草稿 + 确认 —— 点一行只是把 draft 挪过去，chip 与真实会话都不动，直到点「确认」。
   */
  open(expandSession = false, pickOpt?: ModelPick): void {
    // Re-renders (catalog arrived, takeover finished) keep what the user unfolded; a fresh open folds.
    const reopening = this.host.sheet.kind() === "model";
    // 没有会话时只有**「挑模型」**这一扇开得起来：它压根不碰会话（起点由调用方给、确认时也不发
    // `setModel`），学习台这种没开会话也在用的页面全靠这条路。普通模式切的是「当前会话的模型」，
    // 没会话就没得切 —— 得当场把话回过去，不能让顶栏那颗按钮点了没反应。
    // 重开（目录到货 / 接管完成）带的是上一单的 `modelPick`，那条路不算「这一次要挑」。
    const reopeningPick = reopening && !!this.modelPick;
    if (!this.host.currentId && !pickOpt && !reopeningPick) return;
    // 目录晚到 / 接管完成都会**不带参数重开**这一屏（2083 / 2298 / 5870 那几处）。重开时没有新的
    // 「挑模型」回调，原来那份得接着用 —— 丢了它，面板那颗 chip 打开的会变成「当前使用」那栏的空态。
    if (pickOpt) {
      this.modelPick = pickOpt;
      this.pickSettled = false;
    } else if (!reopening) this.modelPick = null;
    const pick = pickOpt ?? this.modelPick ?? undefined;
    // 重开要把上一扇关掉：换令牌，老那扇的 onClose 就认不出自己、也不会误报「取消」。
    const token = ++this.pickToken;
    this.sessionInfoOpen = expandSession || (reopening && this.sessionInfoOpen);
    this.host.sheet.begin("model");

    // Everything below is a draft until 确认: browsing models must not switch the live session.
    // `pick` 模式下草稿的起点是**别处记着的那个模型**（代码评审面板挑评审用的模型），
    // 确认时也不发 `setModel` —— 这个面板没有会话可切。
    const startModel = pick ? pick.start : this.host.session?.model;
    const startLevel = pick ? (pick.level ?? "") : (this.host.session?.thinkingLevel ?? "");
    // 当前模型属于哪个来源：它的组默认展开，否则新开场就只看得见一组折叠标题。
    // 会话自己报着 provider 时**以它为准**：目录里可能有另一个 provider 卖同一个 id，
    // 按 id 找回来的那个会指错来源（本机 wb2api / wb2_mac 都卖 cn:glm-5.4，D454）。
    const startProvider =
      (pick ? pick.provider : this.host.session?.provider) ||
      this.host.models.find((m) => m.id === startModel)?.provider ||
      "";
    // 起点的「身份」：会话报了 provider 就是它；没报（老桥 / 从没报过）就取目录里同 id 的那一行 ——
    // 与「使用中」高亮、`draftInfo()` 共用同一份判据。不先把这一步做出来的话：`draftProvider` 会从
    // 空串起步，「点同名同 id 的另一个来源」就被 `sameModel` 的向后兼容当成没动过，弹层不显示
    // 「待切换」、确认直接关窗（D454 评审意见 4）。
    //
    // 最后那一段回退是**必须**的：会话报的 provider 可能已经不在目录里（改过名、下架、老 pi 的写法），
    // 这时还拿它去严格比，`isStart` 会一行都匹配不上 —— 没有「使用中」、`draftInfo()` 是 undefined、
    // 连切档位都没得切（D454 二轮评审意见 1）。退回按 id 认，与改动前同档。
    const startRow =
      this.host.models.find((m) => sameModel(m, { provider: startProvider, id: startModel })) ??
      this.host.models.find((m) => m.id === startModel);
    const startId = startRow?.id ?? startModel;
    const startProviderId = startRow?.provider ?? startProvider;
    // 默认展开是「第一眼」的事，不是「锁死」：用户把这一组折上后，下次 paint 不能再把它擑开。
    // 挑模型那条路没有「当前模型那一组」可言：全部展开，否则开场就是一排折叠标题。
    const forceOpen = new Set<string>(
      pick ? this.host.models.map((m) => m.provider) : startProviderId ? [startProviderId] : [],
    );
    let draftModel = startModel;
    /** 草稿的来源：与 `draftModel` 一起才是「挑的是哪一个模型」，点行时两份一起改。 */
    let draftProvider = startProviderId;
    let draftLevel = startLevel;
    type ModelTab = "now" | "all" | "session";
    // 挑模型那条路没有「当前使用」可言（面板还没选过），直接落在「全部模型」上，
    // 否则打开是一屏空态，得自己再点一次左栏。
    let tab: ModelTab = pick ? "all" : expandSession ? "session" : "now";
    let query = "";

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
    close.onclick = () => this.host.sheet.close();
    actions.append(close);
    head.append(headMain, actions);

    const main = el("div", "st-main");
    const nav = el("nav", "st-nav");
    nav.setAttribute("aria-label", tr("模型与思考"));
    const pane = el("div", "st-pane");
    // 搜索框常驻在滚动区外面：跟 body 一起重建的话，每敲一个字输入框就换一个节点，中文输入法的候选词会断。
    const searchBar = el("div", "pm-search");
    const searchInput = document.createElement("input");
    searchInput.type = "search";
    searchInput.className = "pm-search__input";
    searchInput.placeholder = tr("搜索模型名或 id");
    searchInput.setAttribute("aria-label", tr("搜索模型名或 id"));
    searchInput.oninput = () => {
      query = searchInput.value;
      paint();
    };
    searchBar.append(searchInput);
    // 滚动区与常驻的档位条分开：模型很多时，选完模型不用滚回顶部才能换档位。
    const bodyWrap = el("div", "pm-body");
    const lvBar = el("div", "pm-lvbar");
    pane.append(searchBar, bodyWrap, lvBar);
    main.append(nav, pane);

    const foot = el("footer", "st-foot");
    const footHint = el("span", "st-foot__hint");
    const footRight = el("span", "pm-foot-right");
    const cancel = el("button", "btn", tr("取消")) as HTMLButtonElement;
    cancel.type = "button";
    cancel.onclick = () => this.host.sheet.close();
    const confirm = el("button", "btn primary", pick ? tr("用这个模型") : tr("确认")) as HTMLButtonElement;
    confirm.type = "button";
    const footActions = el("span", "pm-foot-actions");
    footActions.hidden = true;
    footActions.append(cancel, confirm);
    footRight.append(el("span", "st-foot__meta", "pi"), footActions);
    foot.append(footHint, footRight);

    sheet.append(head, main, foot);

    // 底栏的「确认」不是唯一一条路：⌘/Ctrl+Enter 也算，跟双击行一个意思。
    sheet.addEventListener("keydown", (ev) => {
      if (!(ev.metaKey || ev.ctrlKey) || ev.key !== "Enter") return;
      ev.preventDefault();
      commit();
    });

    // 草稿/起点都用**严格**的 `provider + id` 比：`sameModel()` 在 provider 未知时按「同一个」算，
    // 那是给「从目录里找会话那一行」用的；拿它判断「有没有换」会把换来源吞掉（D454 评审意见 4）。
    const isDraft = (m: ModelInfo): boolean => m.id === draftModel && m.provider === draftProvider;
    const isStart = (m: ModelInfo): boolean => m.id === startId && m.provider === startProviderId;
    const draftInfo = (): ModelInfo | undefined => this.host.models.find(isDraft);
    const draftLevels = (): string[] => draftInfo()?.levels ?? [];
    /** 换了模型（含只换了来源）或换了档位：两个 provider 卖同一个 id 时，「换来源」也是一次真切换。 */
    const moved = (): boolean => draftModel !== startId || draftProvider !== startProviderId;
    const dirty = (): boolean => moved() || draftLevel !== startLevel;
    const changes = (): string[] => {
      const out: string[] = [];
      if (moved()) out.push(tr("模型 → {p1}", { p1: shortModelName(draftInfo()?.name ?? draftModel ?? "") }));
      if (draftLevel !== startLevel) out.push(tr("思考 → {p1}", { p1: draftLevel }));
      return out;
    };

    const commit = (): void => {
      if (pick) {
        const chosen = this.host.models.find(isDraft);
        if (chosen) {
          // D423：评审挑的模型进评审侧那份「最近使用」（确认即记）；对话那份不受影响。
          rememberReviewModel(chosen.provider, chosen.id);
          // 答复交出去了：紧跟着的关窗那一下不该再报一次「取消」。
          this.pickSettled = true;
          pick.onPick(chosen, draftLevel);
        }
        this.host.sheet.close();
        return;
      }
      const sessionId = this.host.currentId;
      // 没接管＝没写入权：行双击也会走到这里，别把 setModel 发给桥让它默默丢掉。
      if (this.host.session && !this.host.session.owned) return;
      const model = this.host.models.find(isDraft);
      const modelChanged = moved() && !!model;
      const levelChanged = draftLevel !== startLevel && !!draftLevel;
      if (!sessionId || (!modelChanged && !levelChanged)) {
        this.host.sheet.close();
        return;
      }
      const level = draftLevel;
      this.host.act(() => {
        // The level rides along with the model switch so the bridge applies it after pi's clamp.
        if (modelChanged && model) {
          // 换走的和换上的都记进「最近使用」：下次打开时，刚离开的那个就在顶上。
          // 目录里没有这一行（会话的模型不在目录里）就别记：记进去也读不出来，白占一个名次。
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
      this.host.sheet.close();
    };
    confirm.onclick = () => commit();

    /** 一行模型：名字 + 「使用中 / 待切换」+ id，右侧窗口大小。 */
    const modelRow = (m: ModelInfo, opts: { provider?: boolean } = {}): HTMLElement => {
      const on = isDraft(m);
      const current = isStart(m);
      const row = el("button", `settings-row pm-row${on ? " on" : ""}`) as HTMLButtonElement;
      row.type = "button";
      row.dataset.id = m.id;
      row.dataset.provider = m.provider;
      const label = el("span", "settings-label");
      const nameEl = el("span", "settings-name", shortModelName(m.name));
      let who = "";
      if (on) who = current ? tr("使用中") : tr("待切换");
      else if (current) who = tr("使用中");
      if (who) {
        const tag = el("span", "pm-who", who);
        if (on && !current) tag.classList.add("draft");
        nameEl.append(tag);
      }
      label.append(nameEl, el("code", "settings-key", m.id));
      row.append(label);
      row.append(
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
      );
      row.append(el("span", "pm-win", m.contextWindow ? compactSize(m.contextWindow) : "–"));
      row.onclick = () => {
        draftModel = m.id;
        draftProvider = m.provider;
        const levels = draftLevels();
        // 当前档位在这张模型上没有时落到它的最高档（弹窗里那句话就是这么写的）：
        // 落到最低档（off）等于默默把思考关掉，用户根本看不出发生了什么。
        if (levels.length && !levels.includes(draftLevel))
          draftLevel = levels.includes(startLevel) ? startLevel : (levels[levels.length - 1] ?? "");
        paint();
      };
      row.ondblclick = () => {
        if (dirty()) commit();
      };
      return row;
    };

    /** 空态：模型目录没到时点一下重试，跟设置页的空态一样是「点这里」。 */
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
      if (rows.length) box.append(...rows);
      else box.append(typeof empty === "string" ? el("div", "pm-empty", empty) : empty);
      return box;
    };

    /** 段控：思考档位。点一下就换 draft，不碰真实会话。 */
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
      const row = el("div", "settings-row");
      const label = el("span", "settings-label");
      label.append(el("span", "settings-name", name), el("code", "settings-key", key));
      row.append(label, el("span", "pm-kv", value));
      return row;
    };

    const policyRows = (): HTMLElement[] => {
      const rows: HTMLElement[] = [];
      const compact = this.host.policy?.compact;
      const handoff = this.host.policy?.handoff;
      rows.push(
        kvRow(
          tr("自动压缩"),
          "compaction",
          compact
            ? tr("{p1}% ≈ {p2}", { p1: String(Math.round(compact.percent)), p2: compactSize(compact.line) })
            : tr("还没拿到窗口大小；到上下文面板里设置。"),
        ),
      );
      if (handoff)
        rows.push(
          kvRow(
            tr("自动交接"),
            "handoff",
            tr("{p1}% ≈ {p2}", { p1: String(Math.round(handoff.percent)), p2: compactSize(handoff.line) }),
          ),
        );
      return rows;
    };

    const used = (): { used: number | null; win: number | null } => ({
      used: this.host.usage.contextTokens,
      win: this.host.usage.contextWindow ?? draftInfo()?.contextWindow ?? null,
    });

    const levelSection = (): void => {
      const m = draftInfo();
      lvBar.hidden = tab === "session" || !m;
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

    // 两个页共用的一份：来源是否不止一个（平铺的行要标来源）、在用的模型（顺手当 exclude）、
    // 搜索匹配规则（列表与「最近使用」共用，改规则只改这里）。
    const multi = new Set(this.host.models.map((x) => x.provider)).size > 1;
    const flatRow = (x: ModelInfo): HTMLElement => modelRow(x, { provider: multi });
    const currentModel = this.host.models.find(isStart) ?? null;
    const matches = (x: ModelInfo, q: string): boolean => !q || `${x.name} ${x.id}`.toLowerCase().includes(q);

    const nowPane = (): HTMLElement[] => {
      const out: HTMLElement[] = [];
      const m = draftInfo();
      const { used: u, win } = used();
      const pct = u != null && win ? Math.round((u / win) * 100) : null;
      const cards = this.host.stCards([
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
      ]);
      out.push(cards);
      if (!pick && this.host.session && !this.host.session.owned) {
        const notice = el(
          "div",
          "takeover warn",
          tr("这个会话现在没有写入权，切不了模型。接管之后就正常了——终端里如果有 pi 在写同一个文件，先退出那边。"),
        );
        notice.append(this.host.claimButton());
        out.push(notice);
      }

      if (this.host.models.length === 0) {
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
      // 只换档位时草稿就是当前模型：再插一块「待切换」＝同一行画两遍。
      if (dirty() && m && moved())
        out.push(this.host.stSection(tr("待切换"), tr("确认后生效")), panel([flatRow(m)], ""));
      const current = [pinned ? flatRow(pinned) : null].filter((x): x is HTMLElement => !!x);
      out.push(this.host.stSection(tr("当前使用"), tr("1 个")), panel(current, tr("会话还没报出模型")));
      const rest = recent.filter((x) => !isStart(x) && !isDraft(x));
      if (rest.length)
        out.push(
          this.host.stSection(tr("最近使用"), tr("{p1} 个", { p1: String(rest.length) })),
          panel(rest.map(flatRow), ""),
        );
      return out;
    };

    const allPane = (): HTMLElement[] => {
      const q = query.trim().toLowerCase();
      // 不按「草稿排第一」重排：点一行就把它提到最上面，看起来像「选择后自动跳到第一个」，鼠标底下的行都换了位。
      const list = this.host.models.filter((m) => matches(m, q));
      if (this.host.models.length === 0) {
        return [
          emptyState(
            this.host.modelsError
              ? tr("模型列表没读出来：{p1}。点这里重试。", { p1: this.host.modelsError })
              : tr("正在读取模型列表…"),
            true,
          ),
        ];
      }
      const out: HTMLElement[] = [];
      if (!pick && this.host.session && !this.host.session.owned) {
        const notice = el(
          "div",
          "takeover warn",
          tr("这个会话现在没有写入权，切不了模型。接管之后就正常了——终端里如果有 pi 在写同一个文件，先退出那边。"),
        );
        notice.append(this.host.claimButton());
        out.push(notice);
      }
      // D423：评审挑模型时开场就落在这一页，「最近使用」得在这里看得到。
      // 对话侧不插这一段：D409 定过它归「当前使用」页，不重复入口。
      if (pick) {
        // 与「当前使用」页同口径：在用的那条已经画在最上面，最近里不再重复（点它也是原地不动）。
        const recent = mergedRecentModels(this.host.models, currentModel).filter((x) => matches(x, q));
        if (recent.length) {
          out.push(
            this.host.stSection(tr("最近使用"), tr("{p1} 个", { p1: String(recent.length) })),
            panel(recent.map(flatRow), ""),
          );
        }
      }
      // 来源多了就得能分开看：按目录顺序一个来源一组，组头可折（状态记在 pi.modelGroups.open，跟目录选择器同一份）。
      const groups = groupByProvider(list);
      if (!groups.length) {
        out.push(panel([], tr("没有匹配的模型")));
        return out;
      }
      // 只有一个来源时不加组头（当前真机就是这个案子），搜索时才重新拿出来报命中数。
      const showHead = groups.length > 1 || !!q;
      for (const { provider, models } of groups) {
        const total = this.host.models.filter((m) => m.provider === provider).length;
        // 搜索时全部展开：否则搜出来的东西藏在折了几周的组里，等于没搜。
        const open = !!q || forceOpen.has(provider) || isModelGroupOpen(provider);
        if (showHead) {
          const head = el("button", `pm-group${open ? "" : " folded"}`) as HTMLButtonElement;
          head.type = "button";
          head.dataset.provider = provider;
          head.setAttribute("aria-expanded", String(open));
          head.append(
            el("span", "pm-group__chev", "▾"),
            el("span", "pm-group__label", provider),
            el(
              "span",
              "pm-group__meta",
              q
                ? tr("{p1} / {p2} 个", { p1: String(models.length), p2: String(total) })
                : tr("{p1} 个", { p1: String(total) }),
            ),
          );
          head.onclick = () => {
            forceOpen.delete(provider);
            setModelGroupOpen(provider, !open);
            paint();
          };
          out.push(head);
        }
        if (open || !showHead)
          out.push(
            panel(
              models.map((m) => modelRow(m)),
              "",
            ),
          );
      }
      return out;
    };

    const sessionPane = (): HTMLElement[] => {
      const m = this.host.models.find(isStart);
      const { used: u, win } = used();
      const rows = [
        kvRow(tr("模型"), "model", startModel ?? "–"),
        // 空串不是来源：老桥 / 目录里没有这一行时显示「–」，别留一格空白（D454 评审意见 5）。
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
        ...policyRows(),
      ];
      if (this.host.session?.cwd) rows.push(kvRow(tr("工作目录"), "cwd", this.host.session.cwd));
      const out: HTMLElement[] = [this.host.stSection(tr("本会话"), tr("只读")), panel(rows, "")];
      out.push(this.host.sessionInfoBox());
      return out;
    };

    const paint = (): void => {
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
      const navGroup = (label: string): void => {
        nav.append(el("div", "st-nav__group", label));
      };
      const navItem = (id: ModelTab, label: string, count: string): void => {
        const on = tab === id;
        const b = el("button", `st-nav__item${on ? " on" : ""}`) as HTMLButtonElement;
        b.type = "button";
        if (on) b.setAttribute("aria-current", "page");
        b.append(el("span", "st-nav__label", label), el("span", "st-nav__count", count));
        b.onclick = () => {
          if (tab === id) return;
          tab = id;
          paint();
          bodyWrap.scrollTop = 0;
        };
        nav.append(b);
      };
      navGroup(tr("切换"));
      navItem("now", tr("当前使用"), "1");
      navItem("all", tr("全部模型"), String(this.host.models.length));
      // 「本会话」说的是当前那个会话（模型 / 来源 / 上下文用量）。挑模型这一扇可以在没有会话的页面上
      // 打开（学习台的顶栏那颗 chip），那时这一页全是「–」与一排按不动的按钮 —— 干脆不给。
      if (!pick || this.host.currentId) {
        navGroup(tr("信息"));
        navItem("session", tr("本会话"), tr("只读"));
      }

      const ch = changes();
      // 没接管就没有写入权：草稿可以随便看，但别把「确认」摆在那儿让人白点（桥会直接丢掉）。
      // pick 模式不发 setModel：没有写入权也照样能挑（评审用的模型与这个会话无关）。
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

      let body: HTMLElement[];
      if (tab === "now") body = nowPane();
      else if (tab === "all") body = allPane();
      else body = sessionPane();
      // 搜索框只属于「全部模型」：它常驻在滚动区外边，所以只切可见性，不重建节点。
      searchBar.hidden = tab !== "all";
      levelSection();
      const top = bodyWrap.scrollTop;
      bodyWrap.replaceChildren(...body);
      bodyWrap.scrollTop = top;
    };

    // 面板可能开得比目录早（bridge 只在连接时推一次，D150）：过期了再问一次，别让这一格一直挂着「稍等」。
    if (this.host.models.length === 0 && Date.now() - this.host.modelsAsked > MODEL_REASK_MS) this.host.requestModels();
    paint();
    back.append(sheet);
    attachWindowGeom("model", {
      back,
      panel: sheet,
      min: [560, 420],
    });
    this.host.sheet.mount(back, () => this.closePick(token));
  }

  /**
   * 这一扇被关掉了：要是它还欠着一次「挑模型」的答复，就当用户取消了。
   *
   * 四条路都从这里过 —— 底栏「取消」、标题栏「关闭」、Esc 栈、被下一扇面板顶掉。只有「重开」不算，
   * 它换过令牌；已经答复过的也不算，`pickSettled` 挡着。
   */
  private closePick(token: number): void {
    if (token !== this.pickToken) return;
    const pick = this.modelPick;
    if (!pick || this.pickSettled) return;
    this.pickSettled = true;
    pick.onCancel?.();
  }
}
