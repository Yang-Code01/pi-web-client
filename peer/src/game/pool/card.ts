/**
 * 中八的邀请卡与成绩条（#951）：挂在**普通文字消息**上，旧版本不认识这两个字段就照常显示 `text`。
 * 形状校验放在这里，发出去的和收到的必须是同一套标准。
 */

import { TABLE_ID_RE, TOKEN_RE, type PoolRoundReason } from "./pool-types.ts";

export interface PoolInvite {
  tableId: string;
  token: string;
  /** 房主的 nodeId：加入时要靠它找到那台机器。 */
  host: string;
  hostName?: string;
}

export interface PoolResultPayload {
  /** 房主那台的 nodeId：桌号只有 4 位，不同房主的桌会撞号，成绩去重要连它一起看。 */
  host: string;
  tableId: string;
  roundId: string;
  /** 收方这一局赢没赢。 */
  won: boolean;
  reason: PoolRoundReason;
  at?: number;
}

const NODE_RE = /^[0-9a-zA-Z_-]{6,80}$/;
const REASONS: readonly PoolRoundReason[] = ["black8", "foul8", "early8", "scratch8", "forfeit", "offline"];

/** 旧版本只看得到正文，所以每种原因都得带一句人话。 */
const REASON_TEXT: Record<PoolRoundReason, string> = {
  black8: "清完自己的球后打进黑八",
  foul8: "犯规的那一杆打进黑八",
  early8: "自己的球还没清完就打进了黑八",
  scratch8: "黑八和母球同一杆落袋",
  forfeit: "对手认输",
  offline: "对手掉线超时",
};

export function normalizePoolInvite(raw: unknown): PoolInvite | null {
  if (!raw || typeof raw !== "object") return null;
  const it = raw as Record<string, unknown>;
  const tableId = typeof it.tableId === "string" ? it.tableId : "";
  const token = typeof it.token === "string" ? it.token : "";
  const host = typeof it.host === "string" ? it.host : "";
  if (!TABLE_ID_RE.test(tableId) || !TOKEN_RE.test(token) || !NODE_RE.test(host)) return null;
  const hostName = typeof it.hostName === "string" && it.hostName.trim() ? it.hostName.trim().slice(0, 40) : undefined;
  return { tableId, token, host, ...(hostName ? { hostName } : {}) };
}

export function normalizePoolResult(raw: unknown): PoolResultPayload | null {
  if (!raw || typeof raw !== "object") return null;
  const it = raw as Record<string, unknown>;
  const tableId = typeof it.tableId === "string" ? it.tableId : "";
  const roundId = typeof it.roundId === "string" ? it.roundId : "";
  const host = typeof it.host === "string" ? it.host : "";
  const reason = typeof it.reason === "string" ? it.reason : "";
  // `won` 只认真的布尔：`Boolean("false")` / `Boolean(0)` 都会把脏帧变成「赢了」。
  if (!TABLE_ID_RE.test(tableId) || !roundId || !NODE_RE.test(host)) return null;
  if (typeof it.won !== "boolean") return null;
  if (!REASONS.includes(reason as PoolRoundReason)) return null;
  // `Number(null)` / `Number("")` 都是 0，脏字段会被当成合法的时间写进成绩。
  const at = typeof it.at === "number" && Number.isFinite(it.at) ? it.at : undefined;
  return {
    host,
    tableId,
    roundId,
    won: it.won,
    reason: reason as PoolRoundReason,
    ...(at === undefined ? {} : { at }),
  };
}

/** 邀请卡上那句给旧版本看的正文。 */
export function poolInviteText(hostName: string): string {
  return `${hostName || "有人"} 邀请你来打中八`;
}

export function poolResultText(won: boolean, reason: PoolRoundReason): string {
  return `中八成绩：${won ? "赢了" : "输了"}（${REASON_TEXT[reason]}）`;
}
