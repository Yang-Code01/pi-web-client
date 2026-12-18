/**
 * 会话时间统计的协议类型：桥端（`bridge/src/session-stats.ts`）算出来、页面（`web/src/session-stats.ts`）
 * 按同一组字段画。两边必须共用这一份 —— 各写一份时 `truncated` / `waitMs` 已经漂过一次。
 * 只放纯类型，不 import 任何 Node 模块（页面会经 SHARED_BRIDGE 读它）。
 */

export interface SessionStatCall {
  id: string;
  /** 同工具 + 同参数的稳定键，前端据此标「重复」。 */
  key: string;
  name: string;
  program?: string;
  label: string;
  durationMs: number | null;
  status: "ok" | "error" | "running" | "unknown";
  ts: number | null;
  turn: number;
  error?: string;
}

export interface SessionStatModel {
  id: string;
  model: string;
  /** 生成耗时（ctxlog usage.durationMs）；旧会话缺字段为 null。 */
  durationMs: number | null;
  /** 首字等待（ctxlog usage.waitMs）；转录回退或旧会话为 null。 */
  waitMs: number | null;
  /** 请求开始时间（毫秒）。 */
  ts: number | null;
  turn: number;
  outputTokens: number | null;
}

export interface SessionStatsPayload {
  sessionId: string;
  file: string | null;
  running: boolean;
  truncated: boolean;
  now: number;
  /** 每个用户轮次的起始时间（毫秒）；下标 = 轮次 - 1。 */
  turnStarts: (number | null)[];
  calls: SessionStatCall[];
  models: SessionStatModel[];
}
