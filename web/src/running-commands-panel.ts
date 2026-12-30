/**
 * 命令进度条（#1183）：输入框上方那块面板。画哪些行全由 `running-commands.ts` 判定，
 * 这里只喂帧、画节点、把停止 / 查看转回给 App。
 */
import { createEl as el } from "./chat.ts";
import { CMD_PROGRESS_EVENT } from "./chat-settings-rows.ts";
import { tr } from "./i18n/index.ts";
import { icon } from "./icons.ts";
import type { MsgRouter } from "./msg-router.ts";
import { readPrefs } from "./prefs.ts";
import { CommandRow } from "./running-commands-row.ts";
import {
  RunningCommands,
  type RunningCommandRow,
  type RunningCommandsView,
  type RunningTermFrame,
  type RunningToolFrame,
} from "./running-commands.ts";
import type { Item } from "./types.ts";
import "./running-commands-panel.css";

/** 停止按钮点一次后多久自动还原。 */
const CONFIRM_MS = 3_000;
/** 对话区至少留这么高（布局 px），面板再装不下就自己滚。 */
const CHAT_KEEP_PX = 96;
/** 面板再挤也露出这么高（约一行）。 */
const PANEL_MIN_PX = 40;

/** 本模块旁听的帧里它自己要看的字段；`tool` / `term.*` 再按模型的帧类型收窄。 */
interface WatchedFrame {
  type: string;
  id?: string;
  sessionId?: string;
  items?: unknown;
  item?: { kind?: string };
  phase?: string;
  /** `session` 帧的快照状态 / `session.state` 帧的会话。 */
  state?: { running?: boolean };
  session?: { id?: string; running?: boolean };
}

export interface RunningCommandsHost {
  /** 输入框区域；页面还没建好时是 `undefined`。 */
  composer(): HTMLElement | undefined;
  currentId(): string | null;
  /** 公网页面的写操作先过一道口令。 */
  act(run: () => void): void;
  send(msg: { type: string; id?: string; sessionId?: string }): void;
  /** 打开终端并切到这个标签。 */
  showTerm(id: string): void;
}

/**
 * 在帧路由上登记。要排在终端面板之前：`term.*` 由它认领，排后面就看不到了。
 * 除了只给进度条的 `tool` hold / resume 帧，本模块只旁听、不认领。
 */
export function mountRunningCommands(router: MsgRouter, host: RunningCommandsHost): void {
  const panel = new RunningCommandsPanel(router, host);
  router.add((msg) => panel.note(msg as WatchedFrame));
  // 终端面板关掉一个标签时桥不广播任何帧（term-dock.ts 发这个事件）。
  window.addEventListener(CMD_PROGRESS_EVENT, () => panel.refresh());
  window.addEventListener("pi-term-closed", (ev) => {
    panel.note({ type: "term.gone", id: (ev as CustomEvent<{ id: string }>).detail.id });
  });
}

class RunningCommandsPanel {
  private readonly model = new RunningCommands();
  private readonly router: MsgRouter;
  private readonly host: RunningCommandsHost;
  private readonly root = el("div", "cmdbar");
  private readonly list = el("div", "cmdbar-list");
  private readonly more = el("div", "cmdbar-more");
  private readonly chip = el("button", "cmdbar-chip");
  private readonly rows = new Map<string, CommandRow>();
  private readonly expanded = new Set<string>();
  private armed: string | null = null;
  private armTimer: ReturnType<typeof setTimeout> | undefined;
  private ticker: ReturnType<typeof setInterval> | undefined;
  private frame = 0;
  private scrollTop = 0;
  private watched: HTMLElement | null = null;
  /** 输入区整块重画会把面板一起清掉：盯着它的子节点，重画后挂回去。 */
  private readonly observer = new MutationObserver(() => this.schedule());
  /** 对话区或输入区变高变矮（缩放、窄屏、长草稿）时重算面板上限。 */
  private readonly resized = new ResizeObserver(() => this.schedule());

  constructor(router: MsgRouter, host: RunningCommandsHost) {
    this.router = router;
    this.host = host;
    this.root.setAttribute("role", "region");
    this.chip.type = "button";
    this.chip.onclick = () => {
      const id = this.host.currentId();
      if (id) this.model.toggleBackground(id);
      this.paint();
    };
    this.root.onscroll = () => {
      this.scrollTop = this.root.scrollTop;
    };
    this.root.append(this.list, this.more, this.chip);
  }

  /** 喂一帧；返回是否认领。 */
  note(msg: WatchedFrame): boolean {
    if (this.feed(msg, Date.now())) this.schedule();
    return msg.type === "tool" && (msg.phase === "hold" || msg.phase === "resume");
  }

  /** 返回这帧与命令有没有关系。 */
  private feed(msg: WatchedFrame, now: number): boolean {
    const { type, sessionId = "" } = msg;
    if (type === "tool") this.model.tool(msg as RunningToolFrame, now);
    else if (type.startsWith("term.")) this.model.term(msg as RunningTermFrame, now);
    else if (type === "session.state") this.noteRunning(msg.session?.id, msg.session?.running, now);
    // 只有这两种帧带着会话的真实记录；切会话途中页面上还是上一个会话的。
    else if ((type === "session" || type === "items") && sessionId && Array.isArray(msg.items)) {
      this.noteRunning(sessionId, msg.state?.running, now);
      this.model.load(sessionId, msg.items as Item[], now);
    } else if (type === "item.add" && msg.item?.kind === "user") this.model.userSent(sessionId);
    else return false;
    return true;
  }

  private noteRunning(sessionId: string | undefined, running: boolean | undefined, now: number): void {
    if (sessionId && typeof running === "boolean") this.model.sessionRunning(sessionId, running, now);
  }

  refresh(): void {
    this.schedule();
  }

  /** 终端输出一秒能来几十帧：一个画面帧里只画一次；等帧之后 App 也已经换好了当前会话。 */
  private schedule(): void {
    this.frame ||= requestAnimationFrame(() => {
      this.frame = 0;
      this.paint();
    });
  }

  private paint(): void {
    // 关掉时模型照样喂帧，打开就能看到正在跑的。
    const sessionId = readPrefs().cmdProgress ? this.host.currentId() : null;
    const view = sessionId ? this.model.view(sessionId, Date.now()) : null;
    this.tick(view?.needsTick === true);
    const shown = view != null && view.rows.length + view.overflow + view.background.count > 0;
    this.attach(shown);
    if (!shown) return;
    this.paintView(view);
    this.fit();
  }

  /** 面板只拿对话区剩下的高度：不把输入框和底栏挤出屏幕。 */
  private fit(): void {
    const composer = this.watched;
    if (!composer?.parentElement || !this.root.isConnected) return;
    const others = composer.offsetHeight - this.root.offsetHeight;
    const room = composer.parentElement.clientHeight - others - CHAT_KEEP_PX;
    this.root.style.setProperty("--cmdbar-room", `${Math.max(room, PANEL_MIN_PX)}px`);
  }

  private tick(needed: boolean): void {
    if (needed) this.ticker ??= setInterval(() => this.paint(), 1000);
    else if (this.ticker !== undefined) {
      clearInterval(this.ticker);
      this.ticker = undefined;
    }
  }

  private attach(shown: boolean): void {
    const composer = this.host.composer();
    if (!composer) return;
    if (this.watched !== composer) {
      this.watched = composer;
      this.observer.observe(composer, { childList: true });
      this.resized.observe(composer);
      if (composer.parentElement) this.resized.observe(composer.parentElement);
    }
    // 没有打开会话时输入区里没有 `.row`。
    const anchor = composer.querySelector(":scope > .row");
    if (!shown || !anchor) {
      this.root.remove();
    } else if (this.root.parentElement !== composer) {
      composer.insertBefore(this.root, anchor);
      this.root.scrollTop = this.scrollTop;
    }
  }

  private paintView(view: RunningCommandsView): void {
    this.root.setAttribute("aria-label", tr("运行中的命令"));
    this.paintRows(view.rows);
    this.more.hidden = view.overflow === 0;
    this.more.textContent = tr("还有 {p1} 个在运行", { p1: view.overflow });
    const { count, folded } = view.background;
    this.chip.hidden = count === 0;
    this.chip.setAttribute("aria-expanded", String(!folded));
    this.chip.replaceChildren(el("span", "", tr("后台运行中 {p1}", { p1: count })), icon("chevron", { size: 14 }));
  }

  private paintRows(rows: readonly RunningCommandRow[]): void {
    const wanted = new Set(rows.map((row) => row.id));
    for (const [id, node] of this.rows) {
      if (wanted.has(id)) continue;
      node.root.remove();
      this.rows.delete(id);
    }
    rows.forEach((row, at) => {
      const node = this.rows.get(row.id) ?? this.createRow(row.id);
      if (this.list.children[at] !== node.root) this.list.insertBefore(node.root, this.list.children[at] ?? null);
      node.paint(row, { expanded: this.expanded.has(row.id), armed: this.armed === row.id });
    });
  }

  private createRow(id: string): CommandRow {
    const node = new CommandRow({
      toggle: () => {
        if (!this.expanded.delete(id)) this.expanded.add(id);
        this.paint();
      },
      stop: () => this.pressStop(id),
      dismiss: () => {
        this.model.dismiss(id);
        this.paint();
      },
      viewTerm: () => this.host.showTerm(id),
    });
    this.rows.set(id, node);
    return node;
  }

  /** 第一下换成确认字样，`CONFIRM_MS` 内再点一下才动手。 */
  private pressStop(id: string): void {
    const confirmed = this.armed === id;
    clearTimeout(this.armTimer);
    this.armed = confirmed ? null : id;
    if (confirmed) this.stopCommand(id);
    else
      this.armTimer = setTimeout(() => {
        this.armed = null;
        this.paint();
      }, CONFIRM_MS);
    this.paint();
  }

  private stopCommand(id: string): void {
    const sessionId = this.host.currentId();
    if (!sessionId) return;
    const stop = this.model.stopKind(id);
    if (stop === "terminal") {
      this.host.send({ type: "term.close", id });
      // 桥关标签不回帧：自己补一帧，终端面板和进度条一起撤掉它。
      this.router.dispatch({ type: "term.gone", id });
    } else if (stop === "turn") {
      this.host.act(() => this.host.send({ type: "abort", sessionId }));
    }
  }
}
