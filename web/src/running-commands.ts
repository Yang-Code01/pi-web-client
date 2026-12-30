/** 「运行中命令模型」（#1183）：命令进度条画什么、不画什么，全在这里判定；DOM 只负责画。 */
import { TOOL_RESULT_KEEP } from "./frames.ts";
import { isLongTask } from "./running-command-kind.ts";
import { hasPercent, outputTail, percentOf } from "./running-command-output.ts";
import type { Item, ToolItem } from "./types.ts";

/** 跑满这么久才出现一行：几秒内结束的命令不闪一下。 */
const SHOW_AFTER_MS = 3_000;
/** 「完成 · 用时」停留多久。 */
const DONE_LINGER_MS = 3_000;
const MAX_ROWS = 3;
/** 在后台待过这么久就折成计数（dev server、watch 这类不会结束的）。 */
const FOLD_AFTER_MS = 10 * 60_000;
const COMMAND_TOOLS = new Set(["bash", "powershell", "term_run"]);
/** 每条命令只留这么多原始输出（字符），够画末尾几行。 */
const OUTPUT_KEEP = 16_000;
/** 会话的 `tool` 帧里模型用到的字段。 */
export interface RunningToolFrame {
  type?: string;
  phase: string;
  sessionId: string;
  toolCallId: string;
  name?: string;
  args?: unknown;
  partial?: unknown;
  isError?: boolean;
  result?: unknown;
  durationMs?: number;
}

/** 桥在工具条目上记的开跑时刻（`bridge/src/tool-clock.ts`）。 */
type TimedToolItem = ToolItem & { startedAt?: number };

/** `term.opened` / `list` / `replay` / `data` / `exit` / `gone` 帧里模型用到的字段。 */
export interface RunningTermFrame {
  type: string;
  id?: string;
  ai?: boolean;
  owner?: string;
  command?: string;
  running?: boolean;
  exitCode?: number | null;
  startedAt?: number;
  endedAt?: number | null;
  data?: string;
  code?: number;
  items?: readonly RunningTermFrame[];
}

export interface RunningCommandRow {
  /** 工具调用 id 或终端标签 id。 */
  id: string;
  command: string;
  status: "running" | "done" | "failed";
  background: boolean;
  elapsedMs: number;
  latestLine: string;
  /** 末尾最多 10 行。 */
  tail: string[];
  percent: number | null;
  /** 非 null = 有网页终端标签，可以「在终端里看」。 */
  termId: string | null;
  /** "terminal" = 只停这条终端命令；"turn" = 只能中断整轮回复。 */
  stop: "terminal" | "turn" | null;
  dismissable: boolean;
}

export interface RunningCommandsView {
  rows: RunningCommandRow[];
  /** 放不下的、还在跑的行数（「还有 N 个在运行」）。 */
  overflow: number;
  /** 转到后台超过 10 分钟的命令：`folded` 时不在 `rows` 里，画成「后台运行中 N」。 */
  background: { count: number; folded: boolean };
  /** 为真时界面要每秒重取一次：有东西在跑，或完成行等着消失。 */
  needsTick: boolean;
}

/** 一条命令的运行记录；工具调用与终端标签共用。 */
interface Run {
  sessionId: string;
  command: string;
  startedAt: number;
  endedAt: number | null;
  failed: boolean;
  output: string;
  background: boolean;
  /** 见过百分比就一直算进度类：之后的行没带百分比也不撤。 */
  sawPercent?: boolean;
}

/** 还没有终端标签的命令工具调用。 */
interface Call extends Run {
  tool: string;
}

/** 一个 AI 终端标签。 */
interface Tab extends Run {
  /** 还在等它结果的 `term_run` 调用。 */
  callId: string | null;
  /** 从什么时候起没人等它（折叠计时的起点）；默认是命令开始。 */
  backgroundSince: number;
}

function commandOf(args: unknown): string {
  const command = (args as { command?: unknown } | null | undefined)?.command;
  return typeof command === "string" ? command : "";
}

/** 输出写进来时就记：等到画的时候，带百分比的那行可能已经被盖过去了。 */
function notePercent(run: Run, text: string): void {
  run.sawPercent = run.sawPercent === true || hasPercent(text);
}

const newRun = (sessionId: string, command: string, startedAt: number): Run => ({
  sessionId,
  command,
  startedAt,
  endedAt: null,
  failed: false,
  output: "",
  background: false,
});

const statusOf = (run: Run): RunningCommandRow["status"] =>
  run.endedAt == null ? "running" : run.failed ? "failed" : "done";

const elapsedOf = (run: Run, now: number): number => Math.max((run.endedAt ?? now) - run.startedAt, 0);

/** 这条记录现在该不该占一行。 */
const isShown = (run: Run, now: number): boolean =>
  elapsedOf(run, now) >= SHOW_AFTER_MS && (run.endedAt == null || run.failed || now - run.endedAt < DONE_LINGER_MS);

/** 点停止能停什么：有终端标签的只停那一条，工具调用只能中断整轮。 */
function stopOf(run: Run, termId: string | null): RunningCommandRow["stop"] {
  if (run.endedAt != null) return null;
  return termId ? "terminal" : "turn";
}

function rowOf(id: string, run: Run, termId: string | null, now: number): RunningCommandRow {
  const status = statusOf(run);
  const running = status === "running";
  const tail = outputTail(run.output);
  const latestLine = tail.at(-1) ?? "";
  return {
    id,
    command: run.command,
    status,
    background: run.background,
    elapsedMs: elapsedOf(run, now),
    latestLine,
    tail,
    percent: percentOf(latestLine),
    termId,
    stop: stopOf(run, termId),
    dismissable: status === "failed" || (running && run.background && termId != null),
  };
}

const isSameCommand = (call: Call, tab: Tab): boolean =>
  call.tool === "term_run" && call.sessionId === tab.sessionId && call.command === tab.command;

/** 超过行数上限时谁先占位：AI 在等结果的 → 失败的 → 后台的。 */
const rankOf = (row: RunningCommandRow): number => (row.status === "failed" ? 1 : row.background ? 2 : 0);

const isStaleBackground = (tab: Tab, now: number): boolean =>
  tab.background && tab.endedAt == null && now - tab.backgroundSince > FOLD_AFTER_MS;

/** 结束了但「完成」还没到消失时间的，或还在跑的。 */
const isChanging = (run: Run, now: number): boolean =>
  run.endedAt == null || (!run.failed && now - run.endedAt < DONE_LINGER_MS);

export class RunningCommands {
  private readonly keep: (command: string) => boolean;

  /** `keep`：哪些命令不看输出就占行。 */
  constructor(keep: (command: string) => boolean = isLongTask) {
    this.keep = keep;
  }

  /** 只画后台仍在跑的（替用户启动的项目、服务）、下载 / 安装类，和打印过百分比的。 */
  private inScope(run: Run): boolean {
    return (run.background && run.endedAt == null) || run.sawPercent === true || this.keep(run.command);
  }

  private readonly calls = new Map<string, Call>();
  private readonly tabs = new Map<string, Tab>();
  /** × 掉的行：终端列表再报一次也不回来。 */
  private readonly dismissed = new Set<string>();
  /** 展开了「后台运行中 N」的会话。 */
  private readonly unfolded = new Set<string>();
  /** 桥报过的会话运行状态；没报过的不在表里。 */
  private readonly sessions = new Map<string, boolean>();

  /**
   * 会话的运行状态（`session` / `session.state` 帧）。停了（含 pi 进程退出）就收掉 AI 在等的行，
   * 已经开出终端标签的命令还在跑，转成后台行。
   */
  sessionRunning(sessionId: string, running: boolean, now: number): void {
    this.sessions.set(sessionId, running);
    if (running) return;
    for (const callId of this.waitingCallIds(sessionId)) this.drop(callId, now);
  }

  /**
   * 用会话记录对齐（刷新页面、切会话、重连后）：还在跑的命令补回来，离开期间结束的收尾。
   * `items` 是这个会话的当前记录。
   */
  load(sessionId: string, items: readonly Item[], now: number): void {
    const tools = new Map<string, ToolItem>();
    for (const item of items) if (item.kind === "tool") tools.set(item.toolCallId, item);
    for (const callId of this.waitingCallIds(sessionId)) this.settle(sessionId, callId, tools.get(callId), now);
    if (this.sessions.get(sessionId) === false) return;
    const waiting = new Set(this.waitingCallIds(sessionId));
    for (const item of tools.values()) {
      if (item.status !== "running" || waiting.has(item.toolCallId)) continue;
      this.restore(sessionId, item);
    }
  }

  /** AI 还在等结果的调用：没有标签的，和认领了标签的。 */
  private waitingCallIds(sessionId: string): string[] {
    const pending = [...this.calls].filter(([, call]) => call.sessionId === sessionId && call.endedAt == null);
    const bound = [...this.tabs.values()].filter((tab) => tab.sessionId === sessionId);
    return [...pending.map(([id]) => id), ...bound.flatMap((tab) => tab.callId ?? [])];
  }

  private settle(sessionId: string, toolCallId: string, item: ToolItem | undefined, now: number): void {
    if (item?.status === "running") return;
    if (item?.status === "ok" || item?.status === "error") {
      const { result, durationMs } = item;
      const isError = item.status === "error";
      this.endCall({ phase: "end", sessionId, toolCallId, isError, result, durationMs }, now);
      return;
    }
    // 记录里没有结局。会话还在跑（换脑后从文件重建的记录是 unknown）就不动。
    if (this.sessions.get(sessionId) === true) return;
    // 否则不猜成败，只撤掉「AI 在等」。
    this.drop(toolCallId, now);
  }

  /** AI 不再等这个调用了：标签转后台，没有标签的行撤掉。 */
  private drop(toolCallId: string, now: number): void {
    this.releaseTab(toolCallId, now);
    this.calls.delete(toolCallId);
  }

  /** 没有 `startedAt` 的条目还没开跑（或在等审批），等桥的帧。 */
  private restore(sessionId: string, item: TimedToolItem): void {
    const { toolCallId, name, args, startedAt } = item;
    if (startedAt == null) return;
    this.startCall({ phase: "start", sessionId, toolCallId, name, args }, startedAt);
    const call = this.calls.get(toolCallId);
    if (!call) return;
    // 终端列表可能先到：认领最新的那个同命令标签。
    const tab = [...this.tabs.values()].filter((t) => t.callId == null && isSameCommand(call, t)).at(-1);
    if (tab) this.bind(toolCallId, call, tab);
  }

  /** 「后台运行中 N」点一下展开 / 收起。 */
  toggleBackground(sessionId: string): void {
    if (!this.unfolded.delete(sessionId)) this.unfolded.add(sessionId);
  }

  tool(frame: RunningToolFrame, now: number): void {
    if (frame.phase === "start") this.startCall(frame, now);
    // 弹了审批卡：这条还没开跑，整行撤掉；放行后按放行时刻重开。
    else if (frame.phase === "hold") this.calls.delete(frame.toolCallId);
    else if (frame.phase === "resume") this.resumeCall(frame, now);
    else if (frame.phase === "update") this.updateCall(frame);
    else if (frame.phase === "end") this.endCall(frame, now);
  }

  private startCall(frame: RunningToolFrame, now: number): void {
    const tool = String(frame.name);
    // 会话记录可能先于开始帧到达（`load`）：已经在跟的调用不重开一行。
    if (!COMMAND_TOOLS.has(tool) || this.isTracked(frame.toolCallId)) return;
    const background = tool === "term_run" && (frame.args as { wait?: unknown } | null | undefined)?.wait === false;
    const run = newRun(frame.sessionId, commandOf(frame.args), now);
    this.calls.set(frame.toolCallId, { ...run, tool, background });
  }

  /** 会话停下时桥撤审批卡也会发放行帧，那一条不会再跑了。 */
  private resumeCall(frame: RunningToolFrame, now: number): void {
    if (this.sessions.get(frame.sessionId) !== false) this.startCall(frame, now);
  }

  private isTracked(callId: string): boolean {
    return this.calls.has(callId) || [...this.tabs.values()].some((tab) => tab.callId === callId);
  }

  private updateCall(frame: RunningToolFrame): void {
    const call = this.calls.get(frame.toolCallId);
    if (!call || typeof frame.partial !== "string") return;
    notePercent(call, frame.partial);
    call.output = frame.partial.slice(-OUTPUT_KEEP);
  }

  private endCall(frame: RunningToolFrame, now: number): void {
    this.releaseTab(frame.toolCallId, now);
    const call = this.calls.get(frame.toolCallId);
    if (!call) return;
    call.endedAt = frame.durationMs ? call.startedAt + frame.durationMs : now;
    call.failed = frame.isError === true;
    const result = typeof frame.result === "string" ? frame.result : "";
    notePercent(call, result);
    // 结果开头被留下、尾部被截掉时，最后一次运行中输出才是最新的。
    if (result && !(result.length >= TOOL_RESULT_KEEP && call.output)) call.output = result.slice(-OUTPUT_KEEP);
    // term_run 没见到标签又没报错：多半根本没起来，不能说它「完成」。
    const unknownOutcome = call.tool === "term_run" && !call.failed;
    if (unknownOutcome || elapsedOf(call, now) < SHOW_AFTER_MS) this.calls.delete(frame.toolCallId);
  }

  /** AI 不再等了、命令还在跑（超时 / 中断 / wait:false）：标签转成后台行。 */
  private releaseTab(callId: string, now: number): void {
    for (const tab of this.tabs.values()) {
      if (tab.callId !== callId) continue;
      tab.callId = null;
      if (tab.endedAt != null || tab.background) continue;
      tab.background = true;
      tab.backgroundSince = now;
    }
  }

  term(frame: RunningTermFrame, now: number): void {
    const id = frame.id ?? "";
    // 实时开标签按页面时间起算：桥与页面的时钟不一定对得上。
    if (frame.type === "term.opened") this.seeTab({ ...frame, startedAt: now }, now);
    else if (frame.type === "term.replay") this.seeTab(frame, now);
    else if (frame.type === "term.list") this.seeTabList(frame.items ?? [], now);
    else if (frame.type === "term.gone") this.tabs.delete(id);
    else {
      const tab = this.tabs.get(id);
      if (!tab) return;
      if (frame.type === "term.data") {
        tab.output = (tab.output + (frame.data ?? "")).slice(-OUTPUT_KEEP);
        // 扫整段缓冲：百分比可能被切在两帧之间。
        notePercent(tab, tab.output);
      } else if (frame.type === "term.exit") this.exitTab(tab, frame.code, now);
    }
  }

  /** 终端列表是全量：列表里没有的标签已经不在了。 */
  private seeTabList(items: readonly RunningTermFrame[], now: number): void {
    const listed = new Set(items.map((item) => item.id));
    for (const id of this.tabs.keys()) if (!listed.has(id)) this.tabs.delete(id);
    for (const item of items) this.seeTab(item, now);
  }

  private seeTab(frame: RunningTermFrame, now: number): void {
    const id = frame.id ?? "";
    if (frame.ai !== true || this.dismissed.has(id)) return;
    let tab = this.tabs.get(id);
    if (!tab) {
      // 第一次见到时就已经退了的旧标签不补画。
      if (frame.running === false) return;
      const run = newRun(frame.owner ?? "", frame.command ?? "", frame.startedAt ?? now);
      tab = { ...run, background: true, callId: null, backgroundSince: run.startedAt };
      this.tabs.set(id, tab);
      this.bindTab(tab);
    }
    // 回放带的是整段缓冲，替换而不是追加。
    if (typeof frame.data === "string") {
      notePercent(tab, frame.data);
      tab.output = frame.data.slice(-OUTPUT_KEEP);
    }
    if (frame.running === false) {
      // 用时拿桥自己的起止差：`tab.startedAt` 可能是页面时钟。
      const ran = frame.endedAt != null && frame.startedAt != null ? frame.endedAt - frame.startedAt : null;
      this.exitTab(tab, frame.exitCode, ran == null ? now : tab.startedAt + ran);
    }
  }

  /** 新开的标签找在等它的 `term_run`：同一会话、同一命令里最早的那个。 */
  private bindTab(tab: Tab): void {
    for (const [callId, call] of this.calls) {
      if (call.endedAt != null || !isSameCommand(call, tab)) continue;
      this.bind(callId, call, tab);
      return;
    }
  }

  /** 前台 `term_run` 的工具调用与它开的标签是同一条命令：认领后调用记录撤掉，只留标签。 */
  private bind(callId: string, call: Call, tab: Tab): void {
    tab.callId = callId;
    tab.background = call.background;
    if (call.sawPercent) tab.sawPercent = true;
    this.calls.delete(callId);
  }

  private exitTab(tab: Tab, code: number | null | undefined, endedAt: number): void {
    if (tab.endedAt != null) return;
    tab.endedAt = endedAt;
    tab.failed = code !== 0;
  }

  /** 这一行现在点停止会停什么；界面据此决定发哪条消息。 */
  stopKind(rowId: string): RunningCommandRow["stop"] {
    const tab = this.tabs.get(rowId);
    const run = tab ?? this.calls.get(rowId);
    return run ? stopOf(run, tab ? rowId : null) : null;
  }

  /** × 按钮：关掉失败的行，或收起一条后台命令（命令照跑）。 */
  dismiss(rowId: string): void {
    this.dismissed.add(rowId);
    this.calls.delete(rowId);
    this.tabs.delete(rowId);
  }

  /** 用户发了下一条消息：这个会话里失败的行清掉。 */
  userSent(sessionId: string): void {
    for (const [id, run] of this.runsOf(sessionId)) if (run.failed) this.dismiss(id);
  }

  private runsOf(sessionId: string): [string, Run][] {
    return [...this.calls, ...this.tabs].filter(([, run]) => run.sessionId === sessionId);
  }

  view(sessionId: string, now: number): RunningCommandsView {
    const mine = this.runsOf(sessionId);
    const shown = mine
      .filter(([, run]) => isShown(run, now) && this.inScope(run))
      .map(([id, run]) => {
        const tab = this.tabs.get(id);
        const stale = tab != null && isStaleBackground(tab, now);
        return { row: rowOf(id, run, tab ? id : null, now), startedAt: run.startedAt, stale };
      })
      .sort((a, b) => rankOf(a.row) - rankOf(b.row) || a.startedAt - b.startedAt);
    const folded = !this.unfolded.has(sessionId);
    const rows = shown.filter((entry) => !(folded && entry.stale)).map((entry) => entry.row);
    return {
      rows: rows.slice(0, MAX_ROWS),
      overflow: rows.slice(MAX_ROWS).filter((row) => row.status === "running").length,
      background: { count: shown.filter((entry) => entry.stale).length, folded },
      needsTick: mine.some(([, run]) => isChanging(run, now)),
    };
  }
}
