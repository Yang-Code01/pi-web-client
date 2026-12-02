/**
 * 右栏「浏览器」页签：把这一轮里的浏览器操作（工具调用 / 认得出的 shell 命令）画成一张张卡，
 * 顶上一张汇总卡，齿轮里调阈值与工具名单（存 localStorage 的 `pi.browserOps.*`）。
 * 判定逻辑在 `browser-ops.ts`，这里只管画与交互。
 *
 * 从 app.ts 拆出（docs/PLAN-app-split.md 第 3 阶段）。只搬代码不改逻辑：对 App 的依赖都在 `BrowserPanelHost` 里。
 */
import {
  BROWSER_OPS_DEFAULTS,
  BROWSER_TOOL_PATTERNS,
  type BrowserOpCard,
  type BrowserOpsSummary,
  type BrowserOpStep,
  type BrowserOpsThresholds,
  browserOpsView,
  foldedSteps,
} from "./browser-ops.ts";
import { type ExecChildState } from "./exec-view.ts";
import { tr } from "./i18n/index.ts";
import { type BgRunView, type Item, type SessionState } from "./types.ts";
import { ChatView, createEl as el } from "./chat.ts";
import { icon } from "./icons.ts";

/** 折叠行里的网址省掉协议名：一串「打开 …」本来就挤，`https://` 每段占 8 个字什么也没说。 */
/** 路径只留文件名（Windows 与 POSIX 分隔符都认）。 */
function baseNameOf(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

function shortUrl(target: string): string {
  return target.replace(/^https?:\/\//i, "");
}

/** 浏览器面板的阈值与工具名单：面板齿轮里改，存 localStorage（`pi.browserOps.*`）。 */
interface BrowserCfg {
  thresholds: Partial<BrowserOpsThresholds>;
  /** null = 用默认名单。 */
  tools: string[] | null;
  /** shell 命令关键词：命令里出现就算浏览器操作（认不出的自家执行器用），默认空。 */
  commands: string[];
}

const BROWSER_THRESHOLD_KEYS = ["slowMs", "stuckMs", "silentMs", "loopCount"] as const;

function readBrowserCfg(): BrowserCfg {
  const cfg: BrowserCfg = { thresholds: {}, tools: null, commands: [] };
  try {
    const raw = JSON.parse(localStorage.getItem("pi.browserOps.thresholds") ?? "null") as Record<
      string,
      unknown
    > | null;
    for (const key of BROWSER_THRESHOLD_KEYS) {
      const value = Number(raw?.[key]);
      if (Number.isFinite(value) && value > 0) cfg.thresholds[key] = value;
    }
  } catch {
    cfg.thresholds = {};
  }
  try {
    const raw = JSON.parse(localStorage.getItem("pi.browserOps.tools") ?? "null") as unknown;
    if (Array.isArray(raw)) {
      const list = raw
        .filter((name): name is string => typeof name === "string" && name.trim() !== "")
        .map((name) => name.trim());
      if (list.length) cfg.tools = list;
    }
  } catch {
    cfg.tools = null;
  }
  try {
    const raw = JSON.parse(localStorage.getItem("pi.browserOps.commands") ?? "null") as unknown;
    if (Array.isArray(raw))
      cfg.commands = raw
        .filter((word): word is string => typeof word === "string" && word.trim() !== "")
        .map((word) => word.trim());
  } catch {
    cfg.commands = [];
  }
  return cfg;
}

function writeBrowserCfg(cfg: BrowserCfg): void {
  try {
    if (Object.keys(cfg.thresholds).length)
      localStorage.setItem("pi.browserOps.thresholds", JSON.stringify(cfg.thresholds));
    else localStorage.removeItem("pi.browserOps.thresholds");
    if (cfg.tools?.length) localStorage.setItem("pi.browserOps.tools", JSON.stringify(cfg.tools));
    else localStorage.removeItem("pi.browserOps.tools");
    if (cfg.commands.length) localStorage.setItem("pi.browserOps.commands", JSON.stringify(cfg.commands));
    else localStorage.removeItem("pi.browserOps.commands");
  } catch {
    /* 存不了就用默认值 */
  }
}

export interface BrowserPanelHost {
  send(msg: unknown): void;
  act: (run: () => void) => void;
  readonly chat: ChatView;
  readonly currentId: string | null;
  readonly els: Record<string, HTMLElement>;
  readonly execChildStates: Map<string, ExecChildState>;
  execDuration: (ms: number | null) => string;
  readonly execRuns: BgRunView[];
  readonly queueTab: "needs" | "exec" | "browser" | "review" | "workflow";
  renderQueue: () => void;
  readonly session: SessionState | null;
}

export class BrowserPanel {
  private readonly host: BrowserPanelHost;

  constructor(host: BrowserPanelHost) {
    this.host = host;
  }

  /** 浏览器面板：用户手动折叠/展开过的卡（toolCallId → 是否展开）；没记录的按状态给默认。 */
  private browserFold = new Map<string, boolean>();

  private browserIntentOpen = new Set<string>();

  private browserOutOpen = new Set<string>();

  /** 每次调用最后一次有新输出的时刻（toolCallId → 毫秒），「无声」只看这个。 */
  private browserOutputAt = new Map<string, number>();

  private browserOutputSeen = new Map<string, string>();

  /** 上一次画出来的状态签名：只有它变了才整块重画，否则 1 秒的闹钟只改耗时。 */
  private browserSig = "";

  /** 「只看主会话」：过滤掉子代理的卡（默认关，只在这次页面里记着）。 */
  private browserMainOnly = false;

  /** 齿轮面板是否展开（阈值与工具名单）。 */
  private browserCfgOpen = false;

  /** 阈值与工具名单：从 localStorage 读，改完回写；坏数据回默认。 */
  private browserCfg: BrowserCfg = readBrowserCfg();

  // ---------------------------------------------------------------- 浏览器面板 (#503)
  /** 执行页上「这是浏览器操作」那颗按钮：把命令关键词记进名单并回写（已有的不重复加）。 */
  addCommand(keyword: string): void {
    if (!this.browserCfg.commands.some((word) => word.toLowerCase() === keyword))
      this.browserCfg.commands = [...this.browserCfg.commands, keyword];
    writeBrowserCfg(this.browserCfg);
  }

  /**
   * 浏览器工具一跑起来就是十几步，右栏只看到一行「mcp__browser_use 48.0 秒」，看不出它在点哪个按钮。
   * 这块面板把那次调用的代码拆成能读的子步骤，加上黄 / 红两级「疑似卡住」、「无声」和「打转」。
   * 数据只来自会话 items（回放），不新开通道、不落盘截图。
   */
  model(): BrowserOpsSummary {
    const items = this.host.chat.loadedItems();
    const known = new Set(items.filter((item) => item.kind === "tool").map((item) => item.toolCallId));
    for (const key of [...this.browserOutputAt.keys()]) if (!known.has(key)) this.browserOutputAt.delete(key);
    for (const key of [...this.browserOutputSeen.keys()]) if (!known.has(key)) this.browserOutputSeen.delete(key);
    const childRuns = this.browserMainOnly
      ? []
      : this.host.execRuns
          .map((run) => ({
            name: run.agent || tr("子代理"),
            items: this.host.execChildStates.get(run.id)?.items ?? [],
          }))
          .filter((run) => run.items.length > 0);
    return browserOpsView({
      items,
      childRuns,
      tools: this.browserCfg.tools ?? BROWSER_TOOL_PATTERNS,
      commands: this.browserCfg.commands,
      thresholds: this.browserCfg.thresholds,
      outputAt: Object.fromEntries(this.browserOutputAt),
      now: Date.now(),
    });
  }

  /**
   * 有没有浏览器调用正在跑：第三颗 tab 上的小圆点用。没有在跑的工具就不解析；有的话和面板走同一套识别，
   * 否则 bash 跑脚本、agent_browser 这些面板认得出、小圆点却不亮（D329）。
   */
  running(): boolean {
    if (!this.host.chat.loadedItems().some((item) => item.kind === "tool" && item.status === "running")) return false;
    return this.model().cards.some(
      (card) => card.state === "running" || card.state === "slow" || card.state === "stuck",
    );
  }

  /** 记下每次调用「最后一次有新输出」的时刻；没输出过的不记，免得把「开始到现在」当成「多久没输出」。 */
  private trackBrowserOutput(items: Item[]): void {
    const now = Date.now();
    for (const item of items) {
      if (item.kind !== "tool") continue;
      const seen = `${item.partialResult ?? ""}\u0000${item.result ?? ""}`;
      if (this.browserOutputSeen.get(item.toolCallId) === seen) continue;
      this.browserOutputSeen.set(item.toolCallId, seen);
      if ((item.partialResult ?? "").trim() || (item.result ?? "").trim())
        this.browserOutputAt.set(item.toolCallId, now);
    }
  }

  render(): HTMLElement {
    this.trackBrowserOutput(this.host.chat.loadedItems());
    const model = this.model();
    this.browserSig = this.browserSignature(model);
    const panel = el("div", "browser-panel");
    panel.append(this.browserSumCard(model));
    if (this.browserCfgOpen) panel.append(this.browserCfgEditor());
    if (!model.cards.length) {
      panel.append(el("div", "exec-empty", tr("这一轮没有浏览器操作")));
      panel.append(
        el(
          "div",
          "hint",
          tr(
            "认得出的有：浏览器工具（MCP、agent_browser），以及运行时真的拉起或连上了浏览器的命令。还漏了的话：脚本里打印「::browser 步骤」行，或在「执行」页那一步右边点那颗浏览器图标。",
          ),
        ),
      );
      return panel;
    }
    const list = el("div", "browser-list");
    for (const card of model.cards) list.append(this.browserCardNode(card));
    panel.append(list);
    return panel;
  }

  private browserSignature(model: BrowserOpsSummary): string {
    return `${this.browserSigOf(model)}|${this.browserMainOnly ? 1 : 0}|${this.browserCfgOpen ? 1 : 0}`;
  }

  private browserSigOf(model: BrowserOpsSummary): string {
    return model.cards
      .map((card) => `${card.toolCallId}:${card.state}:${card.silent ? 1 : 0}:${card.looping ? 1 : 0}`)
      .join("|");
  }

  private browserSumCard(model: BrowserOpsSummary): HTMLElement {
    const sum = el("div", "browser-sum");
    const text = el("div", "browser-sum-text");
    const sep = () => el("span", "browser-sep", " · ");
    text.append(el("b", "", tr("共 {p1} 次", { p1: String(model.total) })));
    const spent = this.host.execDuration(model.totalMs);
    if (spent) text.append(sep(), el("span", "", spent));
    // 只有一次调用时「最慢」与总数是同一个数；跑着的那一次同时又是最慢的时候，「当前」已经
    // 是同一个数了。两种情况都别再重复一遍——挤掉的是真正在变的那几个字。
    const slowestIsCurrent = model.current !== null && model.slowestMs === model.current.ms;
    if (model.slowestMs !== null && model.total > 1 && !slowestIsCurrent) {
      text.append(sep(), el("span", "", tr("最慢 {p1}", { p1: this.host.execDuration(model.slowestMs) })));
    }
    const live = el(
      "span",
      "browser-live",
      model.current ? tr("当前 {p1}", { p1: this.host.execDuration(model.current.ms) }) : "",
    );
    live.dataset.bnow = "";
    live.hidden = !model.current;
    const liveSep = sep();
    liveSep.dataset.bnowsep = "";
    liveSep.hidden = !model.current;
    text.append(liveSep, live);
    const allFolded = model.cards.length > 0 && model.cards.every((card) => !this.browserExpanded(card));
    const fold = el("button", "browser-fold", allFolded ? tr("全部展开") : tr("全部折叠")) as HTMLButtonElement;
    fold.type = "button";
    fold.onclick = () => {
      for (const card of model.cards) this.browserFold.set(card.toolCallId, allFolded);
      this.host.renderQueue();
    };
    sum.append(text, ...this.browserSumTools(model));
    return sum;
  }

  /** 汇总行右侧那几颗：只看主会话 / 全部折叠 / 齿轮。窄栏里要自己换行，别把汇总文字挤没。 */
  private browserSumTools(model: BrowserOpsSummary): HTMLElement[] {
    const only = el("label", "browser-only") as HTMLLabelElement;
    only.title = tr("只看主会话：过滤掉子代理里跑的浏览器调用");
    const box = el("input", "") as HTMLInputElement;
    box.type = "checkbox";
    box.checked = this.browserMainOnly;
    box.onchange = () => {
      this.browserMainOnly = box.checked;
      this.host.renderQueue();
    };
    only.append(box, el("span", "", tr("只看主会话")));
    const allFolded = model.cards.length > 0 && model.cards.every((card) => !this.browserExpanded(card));
    const fold = el("button", "browser-fold", allFolded ? tr("全部展开") : tr("全部折叠")) as HTMLButtonElement;
    fold.type = "button";
    fold.onclick = () => {
      for (const card of model.cards) this.browserFold.set(card.toolCallId, allFolded);
      this.host.renderQueue();
    };
    const gear = el("button", "browser-gear") as HTMLButtonElement;
    gear.append(icon("gear", { size: 13 }));
    gear.type = "button";
    gear.title = tr("阈值与工具名单");
    gear.setAttribute("aria-expanded", String(this.browserCfgOpen));
    gear.onclick = () => {
      this.browserCfgOpen = !this.browserCfgOpen;
      this.host.renderQueue();
    };
    return [only, fold, gear];
  }

  /** 齿轮面板：四个阈值 + 一行工具名单，改完存 localStorage。 */
  private browserCfgEditor(): HTMLElement {
    const cfg = this.browserCfg;
    const box = el("div", "browser-cfg");
    const nums = el("div", "browser-cfg-row");
    const fields: { key: keyof BrowserOpsThresholds; label: string; value: number }[] = [
      { key: "slowMs", label: tr("变黄（秒）"), value: (cfg.thresholds.slowMs ?? BROWSER_OPS_DEFAULTS.slowMs) / 1000 },
      {
        key: "stuckMs",
        label: tr("变红（秒）"),
        value: (cfg.thresholds.stuckMs ?? BROWSER_OPS_DEFAULTS.stuckMs) / 1000,
      },
      {
        key: "silentMs",
        label: tr("无声（秒）"),
        value: (cfg.thresholds.silentMs ?? BROWSER_OPS_DEFAULTS.silentMs) / 1000,
      },
      { key: "loopCount", label: tr("打转（次）"), value: cfg.thresholds.loopCount ?? BROWSER_OPS_DEFAULTS.loopCount },
    ];
    const inputs = new Map<keyof BrowserOpsThresholds, HTMLInputElement>();
    for (const field of fields) {
      const wrap = el("label", "browser-cfg-field");
      const input = el("input", "") as HTMLInputElement;
      input.type = "number";
      input.min = "1";
      input.value = String(Math.round(field.value));
      input.dataset.bcfg = field.key;
      inputs.set(field.key, input);
      wrap.append(el("span", "", field.label), input);
      nums.append(wrap);
    }
    const tools = el("input", "browser-cfg-tools") as HTMLInputElement;
    tools.type = "text";
    tools.dataset.bcfg = "tools";
    tools.value = (cfg.tools ?? BROWSER_TOOL_PATTERNS).join(", ");
    tools.title = tr("逗号分隔，按子串认（例：browser_use, playwright, cdp）");
    const commands = el("input", "browser-cfg-tools browser-cfg-commands") as HTMLInputElement;
    commands.type = "text";
    commands.dataset.bcfg = "commands";
    commands.value = cfg.commands.join(", ");
    commands.placeholder = tr("命令关键词（例：e2e.sh）");
    commands.title = tr("shell 命令里出现其中一个就算浏览器操作：给认不出的自家执行器用，逗号分隔");
    const actions = el("div", "browser-cfg-row");
    const save = el("button", "browser-cfg-save", tr("保存")) as HTMLButtonElement;
    save.type = "button";
    save.onclick = () => {
      for (const [key, input] of inputs) {
        const value = Number(input.value);
        if (!Number.isFinite(value) || value <= 0) continue;
        cfg.thresholds[key] = key === "loopCount" ? Math.max(1, Math.round(value)) : Math.round(value * 1000);
      }
      const list = tools.value
        .split(/[,，\n]/)
        .map((name) => name.trim())
        .filter(Boolean);
      cfg.tools = list.length ? list : null;
      cfg.commands = commands.value
        .split(/[,，\n]/)
        .map((word) => word.trim())
        .filter(Boolean);
      writeBrowserCfg(cfg);
      this.browserCfgOpen = false;
      this.host.renderQueue();
    };
    const reset = el("button", "browser-cfg-reset", tr("恢复默认")) as HTMLButtonElement;
    reset.type = "button";
    reset.onclick = () => {
      this.browserCfg = { thresholds: {}, tools: null, commands: [] };
      writeBrowserCfg(this.browserCfg);
      this.host.renderQueue();
    };
    actions.append(save, reset);
    box.append(nums, tools, commands, actions);
    return box;
  }

  /** 默认只展开「正在跑」与「卡住」的卡：一次会话里几十张全展开就没人看得完。 */
  private browserExpanded(card: BrowserOpCard): boolean {
    const saved = this.browserFold.get(card.toolCallId);
    if (saved !== undefined) return saved;
    return card.state === "running" || card.state === "slow" || card.state === "stuck";
  }

  /** 折叠后只留人话：坐标、JS 代码、函数名一律不进来（那些只在展开态）。 */
  private browserFoldedText(card: BrowserOpCard): string {
    // 一串「对页面做了什么」（打开哪页 → 点了什么 → 输入了什么），不是「最后干完那一下」：
    // 脚本几乎都是读页面收尾，只报最后一步会让几张卡挤成同一行。模型层负责挑与合并。
    const steps = foldedSteps(card.steps);
    // 脚本卡把文件名带上：一栏十个 `bash` 分不清谁是谁。
    const who = card.script ? `${card.script} · ` : "";
    if (steps.length) return who + steps.map((step) => this.browserStepText(step, true)).join(" → ");
    const first = card.intent
      .split("\n")
      .map((line) => line.trim())
      .find(Boolean);
    return first ? first.slice(0, 80) : tr("浏览器调用");
  }

  private browserCardNode(card: BrowserOpCard): HTMLElement {
    const expanded = this.browserExpanded(card);
    const node = el("div", `browser-card ${card.state}`);
    node.dataset.bcall = card.toolCallId;
    node.dataset.bstate = card.state;
    if (card.silent) node.dataset.silent = "1";
    if (card.looping) node.dataset.looping = "1";
    if (card.subagent) node.dataset.subagent = card.subagent;

    const head = el("div", "browser-head");
    const chev = el("button", `browser-chev${expanded ? " open" : ""}`) as HTMLButtonElement;
    chev.type = "button";
    chev.setAttribute("aria-expanded", String(expanded));
    chev.setAttribute("aria-label", expanded ? tr("收起这次调用") : tr("展开这次调用"));
    chev.onclick = (event) => {
      event.stopPropagation();
      this.browserFold.set(card.toolCallId, !expanded);
      this.host.renderQueue();
    };
    const titleText = this.browserFoldedText(card);
    const title = el("div", "browser-title", titleText);
    // 折叠行只有一行的宽度，长链被省略号截掉；悬停看全链。
    if (titleText) title.title = titleText;
    const duration = el("span", "browser-dur", this.host.execDuration(card.durationMs ?? 0) || "–");
    duration.dataset.bdur = "";
    head.append(chev, title, duration);
    if (card.silent && card.silentFor !== null) {
      head.append(el("span", "browser-idle", tr("最后输出 {p1}前", { p1: this.host.execDuration(card.silentFor) })));
    }
    const badge = this.browserBadge(card);
    if (badge) head.append(badge);
    if ((card.state === "slow" || card.state === "stuck") && this.host.session?.running) {
      const stop = el("button", "browser-stop", tr("中断本轮")) as HTMLButtonElement;
      stop.type = "button";
      stop.title = tr("会停掉整轮：这一轮里模型的所有工具调用都会中断");
      stop.setAttribute("aria-label", tr("中断本轮（会停掉整轮，不能只杀这一步）"));
      stop.onclick = (event) => {
        event.stopPropagation();
        if (!window.confirm(tr("中断会停掉整轮：这一轮里模型的所有工具调用都会结束，不能只杀这一步。继续吗？"))) return;
        this.host.act(() => this.host.send({ type: "abort", sessionId: this.host.currentId }));
      };
      head.append(stop);
    }
    head.onclick = () => {
      this.browserFold.set(card.toolCallId, !expanded);
      this.host.renderQueue();
    };
    node.append(head);
    if (!expanded) return node;

    const body = el("div", "browser-body");
    if (card.intent) {
      const open = this.browserIntentOpen.has(card.toolCallId);
      const intent = el("div", `browser-intent${open ? " open" : ""}`, card.intent);
      intent.title = tr("点一下展开 / 收起模型当时的原话");
      intent.onclick = () => {
        if (open) this.browserIntentOpen.delete(card.toolCallId);
        else this.browserIntentOpen.add(card.toolCallId);
        this.host.renderQueue();
      };
      body.append(intent);
    }
    const meta = el("div", "browser-meta");
    meta.append(el("span", "", card.script ? `${card.tool} · ${card.script}` : card.tool));
    if (card.subagent) meta.append(el("span", "", tr("子代理 {p1}", { p1: card.subagent })));
    meta.append(el("span", "", card.headed === null ? tr("有头无头未知") : card.headed ? tr("有头视图") : tr("无头")));
    if (card.stepSource === "output") meta.append(el("span", "browser-src", tr("步骤来自运行输出")));
    else if (card.stepSource === "script") meta.append(el("span", "browser-src", tr("步骤是从脚本源码推测的")));
    body.append(meta);
    if (card.steps.length) {
      const steps = el("ol", "browser-steps");
      for (const step of card.steps) {
        const tone = step.kind === "check" ? (step.ok ? "pass" : "fail") : step.kind === "act" ? "act" : "";
        const li = el("li", tone, this.browserStepText(step));
        if (step.kind === "check" && step.name) li.title = step.name;
        steps.append(li);
      }
      body.append(steps);
    } else {
      body.append(el("div", "browser-empty", tr("这次调用没有可拆的操作")));
    }
    if (card.output.trim()) body.append(this.browserOutput(card));
    node.append(body);
    return node;
  }

  private browserBadge(card: BrowserOpCard): HTMLElement | null {
    if (card.state === "stuck") return el("span", "browser-badge stuck", tr("疑似卡住"));
    if (card.state === "slow")
      return el("span", "browser-badge slow", card.silent ? tr("疑似卡住 · 无声") : tr("疑似卡住"));
    if (card.looping) return el("span", "browser-badge looping", tr("打转"));
    if (card.silent) return el("span", "browser-badge silent", tr("无声"));
    if (card.state === "failed") return el("span", "browser-badge failed", tr("失败"));
    return null;
  }

  /** 子步骤只说人话：类型 + 目标，中文在渲染层出，模型层不带文案。`coarse` = 折叠态，去掉代码与坐标。 */
  private browserStepText(step: BrowserOpStep, coarse = false): string {
    const raw = step.target ?? "";
    // 折叠行里不露点哪个坐标、哪段 JS；但 `print` 是脚本自己的旁白（「3) 点击百度一下…」），
    // 恰恰是全卡最像人话的一行，不能遮。
    const target =
      coarse && (step.kind === "js" || step.kind === "click" || step.kind === "cdp" || step.kind === "raw") ? "" : raw;
    let text: string;
    switch (step.kind) {
      case "nav":
        text = target ? tr("打开 {p1}", { p1: shortUrl(target) }) : tr("打开页面");
        break;
      case "wait": {
        const ms = /^(\d+)ms$/.exec(target);
        if (ms) text = tr("等待 {p1} 秒", { p1: (Number(ms[1]) / 1000).toFixed(1) });
        else if (step.name && !coarse) text = tr("等待元素 {p1}", { p1: step.name });
        else text = target ? tr("等待 {p1}", { p1: target }) : tr("等待页面");
        break;
      }
      case "js":
        text = target ? tr("执行 JS · {p1}", { p1: target }) : tr("执行 JS");
        break;
      case "click":
        text = target ? tr("点击 {p1}", { p1: target }) : tr("点击");
        break;
      case "cdp":
        text = target ? tr("发 CDP · {p1}", { p1: target }) : tr("发 CDP");
        break;
      case "read":
        text = tr("读取页面信息");
        break;
      case "print":
        text = target ? tr("输出 · {p1}", { p1: target }) : tr("输出");
        break;
      case "tab":
        text = target ? tr("切换标签 · {p1}", { p1: target }) : tr("切换标签");
        break;
      case "input":
        // 脚本里的输入能带上选择器（`输入 · 今天的天气 · #kw`），但折叠行只留值。
        if (!target) {
          text = tr("输入");
          break;
        }
        text = coarse ? tr("输入 {p1}", { p1: target }) : tr("输入 · {p1}", { p1: target });
        if (step.name && !coarse) text += ` · ${step.name}`;
        break;
      case "launch":
        text =
          target === "headless" ? tr("启动无头浏览器") : target === "headed" ? tr("启动有头浏览器") : tr("启动浏览器");
        break;
      case "shot":
        text = tr("截图");
        break;
      case "run":
        text = target ? tr("运行 {p1}", { p1: target }) : tr("运行命令");
        break;
      case "scroll":
        text = target ? tr("滚动 · {p1}", { p1: target }) : tr("滚动");
        break;
      case "call":
        text = step.name ? tr("调用 {p1}", { p1: step.name }) : tr("未知操作");
        break;
      case "act":
        // 执行器自己说的话（「手順1：…を押す」）原样显示，不加前缀：它就是人话。
        text = target || tr("动作");
        break;
      case "check":
        // 展开时 ✓/✗ 由样式画在行首（li.pass / li.fail），文字里只在折叠行带。
        text = coarse ? `${step.ok ? "✓" : "✗"} ${target}` : target;
        if (!step.ok && step.name && !coarse) text += ` · ${step.name}`;
        break;
      case "value":
        text = tr("读到 · {p1}", { p1: target });
        break;
      case "file":
        text = /\.(?:mp4|webm)$/i.test(target)
          ? tr("录像 {p1}", { p1: baseNameOf(target) })
          : tr("存下 {p1}", { p1: baseNameOf(target) });
        break;
      default:
        text = target ? tr("原样执行 · {p1}", { p1: target }) : tr("原样执行");
    }
    return step.repeat && step.repeat > 1 ? `${text} ×${step.repeat}` : text;
  }

  private browserOutput(card: BrowserOpCard): HTMLElement {
    const open = this.browserOutOpen.has(card.toolCallId);
    const box = el("div", `browser-out${open ? " open" : ""}`);
    const toggle = el("button", "browser-out-toggle", open ? tr("收起输出") : tr("展开输出")) as HTMLButtonElement;
    toggle.type = "button";
    toggle.onclick = (event) => {
      event.stopPropagation();
      if (open) this.browserOutOpen.delete(card.toolCallId);
      else this.browserOutOpen.add(card.toolCallId);
      this.host.renderQueue();
    };
    box.append(toggle, el("pre", "browser-out-body", card.output.trim()));
    return box;
  }

  /** 1 秒的闹钟：状态没变就只刷耗时，变了才整块重画（免得每秒把折叠 / 滚动位置打回原样）。 */
  refreshClock(): void {
    if (this.host.queueTab !== "browser" || !this.host.els.queueInner) return;
    this.trackBrowserOutput(this.host.chat.loadedItems());
    const model = this.model();
    if (this.browserSignature(model) !== this.browserSig) {
      this.host.renderQueue();
      return;
    }
    for (const card of model.cards) {
      const node = this.host.els.queueInner.querySelector<HTMLElement>(`[data-bcall="${CSS.escape(card.toolCallId)}"]`);
      const duration = node?.querySelector<HTMLElement>("[data-bdur]");
      if (duration) duration.textContent = this.host.execDuration(card.durationMs ?? 0) || "–";
    }
    const now = this.host.els.queueInner.querySelector<HTMLElement>("[data-bnow]");
    if (now) {
      now.textContent = model.current ? tr("当前 {p1}", { p1: this.host.execDuration(model.current.ms) }) : "";
      now.hidden = !model.current;
    }
    const nowSep = this.host.els.queueInner.querySelector<HTMLElement>("[data-bnowsep]");
    if (nowSep) nowSep.hidden = !model.current;
  }
}
