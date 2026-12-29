/**
 * 会话里工具条目的运行记账：什么时候真正开跑、结束时记成什么。
 *
 * pi 的 `tool_execution_start` 发在审批（`tool_call` 钩子）**之前**，所以开跑时刻要在审批卡弹出时撤掉、
 * 放行后重记（#1183：命令进度条不能把等审批算进用时）。`startedAt` 缺省 = 还没在跑。
 */
import { TOOL_RESULT_KEEP } from "./frames.ts";
import type { Item, ToolItem } from "./items.ts";
import { rpcContentText } from "./tool-output.ts";

export type ToolClockPhase = "hold" | "resume";

/** pi 的 `tool_execution_end` 里这里用到的字段。 */
export interface ToolEndEvent {
  toolCallId?: unknown;
  isError?: unknown;
  result?: unknown;
  durationMs?: number;
}

export class ToolClock {
  /** 开始了、还没发过运行中输出的调用：审批卡弹出时它们都还没跑起来。 */
  private readonly silent = new Set<string>();
  /** 因审批撤了开跑时刻的调用。 */
  private readonly held = new Set<string>();
  private readonly items: () => Item[];
  private readonly announce: (phase: ToolClockPhase, item: ToolItem) => void;
  private readonly now: () => number;

  constructor(
    items: () => Item[],
    announce: (phase: ToolClockPhase, item: ToolItem) => void,
    now: () => number = Date.now,
  ) {
    this.items = items;
    this.announce = announce;
    this.now = now;
  }

  start(toolCallId: string): void {
    this.silent.add(toolCallId);
    this.stamp(toolCallId, this.now());
  }

  /** 发过运行中输出（bash 一开跑就发一条空的）：已经过了审批。 */
  executing(toolCallId: string): void {
    this.silent.delete(toolCallId);
  }

  end(toolCallId: string): void {
    this.silent.delete(toolCallId);
    this.held.delete(toolCallId);
  }

  hold(): void {
    for (const toolCallId of this.silent) {
      const item = this.stamp(toolCallId, undefined);
      if (!item) continue;
      this.held.add(toolCallId);
      this.announce("hold", item);
    }
  }

  resume(): void {
    for (const toolCallId of this.held) {
      const item = this.stamp(toolCallId, this.now());
      if (item) this.announce("resume", item);
    }
    this.held.clear();
  }

  private stamp(toolCallId: string, startedAt: number | undefined): ToolItem | null {
    const items = this.items();
    const at = items.findIndex((it) => it.kind === "tool" && it.toolCallId === toolCallId);
    if (at < 0) return null;
    const next: ToolItem = { ...(items[at] as ToolItem), startedAt };
    items[at] = next;
    return next;
  }
}

const resultHead = (result: unknown): string => rpcContentText(result).slice(0, TOOL_RESULT_KEEP);

/** `tool_execution_end` 之后的工具条目。 */
export function finishedToolItem(prev: ToolItem, ev: ToolEndEvent): ToolItem {
  return {
    ...prev,
    status: ev.isError ? "error" : "ok",
    isError: Boolean(ev.isError),
    result: resultHead(ev.result),
    durationMs: ev.durationMs,
  };
}

/** `tool` 结束帧：结果与条目同一个截断口径。 */
export function toolEndFrame(sessionId: string, ev: ToolEndEvent) {
  return {
    type: "tool",
    phase: "end",
    sessionId,
    toolCallId: ev.toolCallId,
    isError: Boolean(ev.isError),
    result: resultHead(ev.result),
    durationMs: ev.durationMs,
  };
}
