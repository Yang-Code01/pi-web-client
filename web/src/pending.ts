/**
 * 列表里那两个「待处理」数字（待回答 / 待确认）怎么维护、画之前以谁为准（D156）。
 *
 * 桥只在计数变化时发 `approval.add|remove`、`ask.add|remove`，不补一条新的 `session.state`
 * （见 `bridge/src/sessions.ts` 的 ask / approval 段落），所以列表里那两个数字全靠前端跟着
 * 事件自己加减。规则只有三条，写在这里而不是散在 `app.ts` 的分支里：
 *
 * 1. **按类型分开**：提问只加 `asks`，批准只加 `approvals` —— 早先一律塞进 `approvals`，
 *    于是答完的提问在卡上顶着「待确认」。
 * 2. **add / remove 对称**：当前会话也照加照减。本地队列（`this.asks` / `this.approvals`）
 *    是当前会话的另一份账，`approval.remove` 曾经只给「不在看的会话」减数，切过去再答就永远
 *    清不掉。
 * 3. **画当前会话时以本地队列为准**：本地队列在订阅快照和作答时会重置，比列表里那份累加值新。
 *    快照还没回来的那一小段（刚 `openSession`、队列已被清空）例外，见 `App.pendingFresh`。
 *    列表那份留给组头角标、钉条和别的会话来事时的卡片；删除护栏只读 `locked`
 *    （`App.deleteBlocked()`，与桥端 `sessions.ts` 的 `trash()` 一致，D198 起运行中不再拦）。
 */
import type { SessionState } from "./types.ts";

export type PendingKind = "approvals" | "asks";

/** 当前会话自己的两份队列长度（`App.approvals` / `App.asks`）。 */
export interface PendingCounts {
  approvals: number;
  asks: number;
}

function findSession(sessions: SessionState[], id: string): SessionState | undefined {
  return sessions.find((s) => s.id === id);
}

/** 一条事件落地：`sessionId` 那行的对应计数 `+delta`。找不到会话就什么都不做，结果夹在 ≥0。 */
export function applyPending(sessions: SessionState[], sessionId: string, kind: PendingKind, delta: number): void {
  const s = findSession(sessions, sessionId);
  if (!s) return;
  s[kind] = Math.max(0, (s[kind] ?? 0) + delta);
}

/** 订阅快照到了：列表里那条直接换成快照里的队列长度 —— 快照是权威值，累加值只是它的影子。 */
export function syncPending(sessions: SessionState[], sessionId: string, counts: PendingCounts): void {
  const s = findSession(sessions, sessionId);
  if (!s) return;
  s.approvals = counts.approvals;
  s.asks = counts.asks;
}

/**
 * 画徽标用的那份会话：当前会话换成本地队列的长度，别的会话原样返回（可以直接读那份累加值）。
 * 返回的可能是同一个对象，调用方不许就地改。
 */
export function badgeSession(s: SessionState, currentId: string | null, local: PendingCounts): SessionState {
  if (!currentId || s.id !== currentId) return s;
  return { ...s, approvals: local.approvals, asks: local.asks };
}

/** 当前会话自己的两份队列长度（`App.approvals` / `App.asks` → `PendingCounts`）。 */
export function localPending(approvals: readonly unknown[], asks: readonly unknown[]): PendingCounts {
  return { approvals: approvals.length, asks: asks.length };
}

/** 件数规范化：非数字当 0、负数夹 0、截断小数（标题数字与 App Badge 共用）。 */
export function pendingNumber(value: number | string | null | undefined): number {
  return Math.max(0, Math.trunc(Number(value) || 0));
}

/** 画一颗会话 / 合计前取那份计数：`fresh` 时当前会话换成本地队列，否则读列表累加值（D156）。 */
export function shownPending(
  s: SessionState,
  currentId: string | null,
  local: PendingCounts,
  fresh: boolean,
): SessionState {
  return fresh ? badgeSession(s, currentId, local) : s;
}

/**
 * 全部会话的「待答件数」：待回答问卷 + 待确认审批，每份问卷 / 每张审批卡各算 1 件（多题不拆）。
 *
 * 与顶栏提醒中心的角标**不是同一个数**：这里不含非阻塞通知、也不排除被「静音」的会话。
 * 当前会话在 `fresh`（订阅快照已到）时换成本地队列，和左栏徽标同一份来源；快照没到之前退回
 * 列表里的累加值（与 `badgeOf` 的 `pendingFresh` 同一套规则）。
 */
export function pendingTotal(
  sessions: SessionState[],
  currentId: string | null,
  local: PendingCounts,
  fresh: boolean,
): number {
  let total = 0;
  for (const s of sessions) {
    const shown = shownPending(s, currentId, local, fresh);
    total += pendingNumber(shown.asks) + pendingNumber(shown.approvals);
  }
  return total;
}
