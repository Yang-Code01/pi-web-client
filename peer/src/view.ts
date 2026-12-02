import { foldEntries, type History, type ViewEntry } from "./history.ts";
import { isGroupId } from "./groups.ts";
import { covered, type Reads } from "./reads.ts";
import type { Outbox } from "./outbox.ts";

/** `viewMessages` 要读的那几样：会话历史、补投队列、已读水位、我是谁。 */
export interface ViewContext {
  nodeId: string;
  history: History;
  outbox: Outbox | null;
  reads: Reads;
}

/**
 * 页面要的那一份：receipt / recall / edit 已折叠进它们指向的消息（P2 / 编辑）。
 *
 * 从 `Messages` 里搬出来的（D498 行数棘轮）：它只读历史 / 补投队列 / 已读水位，跟收发协议
 * 没有关系，留在那个类里只会挡住编辑协议要写的位置。
 */
export function viewMessages(ctx: ViewContext, peerId: string, limit: number): ViewEntry[] {
  const queued = ctx.outbox?.pendingFor(peerId) ?? [];
  const pending = new Set(queued.map((item) => item.msgId ?? item.id));
  const why = new Map(queued.map((item) => [item.msgId ?? item.id, { tries: item.tries, error: item.lastError }]));
  // 固定的消息可能很早：多折叠一段，把窗口外被固定的也带上（页面顶上那条要用）。
  const folded = foldEntries(ctx.history.read(peerId, Math.max(limit, 2000)), ctx.nodeId, pending, why);
  settleGroupSends(peerId, folded);
  attachReaders(folded, ctx, peerId);
  const tail = folded.slice(-limit);
  const shown = new Set(tail.map((view) => view.id));
  const pinnedEarlier = folded
    .filter((view) => view.pinned && !shown.has(view.id))
    .map((view) => ({ ...view, outside: true }));
  return [...pinnedEarlier, ...tail];
}

/** 群：有一个人收到就算送到了（离线的人还在排队，但不该让气泡一直转圈）。 */
function settleGroupSends(peerId: string, folded: ViewEntry[]): void {
  if (!isGroupId(peerId)) return;
  for (const view of folded) {
    if (view.state !== "sending" || view.ack?.status !== "delivered") continue;
    view.state = "delivered";
    delete view.tries;
    delete view.sendError;
  }
}

/** 已读：我发的消息上挂「谁读到了」（别人通过 `read` 回执告诉我的水位）。 */
function attachReaders(folded: ViewEntry[], ctx: ViewContext, peerId: string): void {
  const marks = Object.entries(ctx.reads.of(peerId));
  if (!marks.length) return;
  for (const view of folded) {
    if (view.from.nodeId !== ctx.nodeId || view.recalled) continue;
    if (view.kind !== "text" && view.kind !== "file" && view.kind !== "note") continue;
    const who = marks.filter(([, mark]) => covered(view, mark)).map(([nodeId]) => nodeId);
    if (who.length) view.readBy = who;
  }
}
