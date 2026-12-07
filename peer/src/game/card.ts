import { TABLE_ID_RE, TOKEN_RE } from "./table.ts";

/**
 * 邀请卡与成绩条挂在**普通文字消息**上（D510）：旧版本不认识这两个字段，就照常显示 `text`。
 * 形状校验放在这里，`/send` 与 `/peer/inbox` 两边共用 —— 发出去的和收到的必须是同一套标准。
 */

export type GameKind = "doudizhu" | "billiards";

export interface GameInvite {
  tableId: string;
  token: string;
  /** 房主的 nodeId：加入时要靠它找到那台机器。 */
  host: string;
  hostName?: string;
  /** 缺省是斗地主：T1 之前发出去的邀请卡没有这个字段，不能因此变无效。 */
  kind?: GameKind;
}

export interface GameResultPayload {
  /** 房主那台的 nodeId：桌号只有 4 位，不同房主的桌会撞号，成绩去重要连它一起看。必填。 */
  host: string;
  tableId: string;
  roundId: string;
  delta: number;
  at?: number;
  multiplier?: number;
  landlordWin?: boolean;
  seat?: number;
  /** 这一局自己是不是地主（成绩列表里标「地主 / 农民」用）。 */
  landlord?: boolean;
}

const NODE_RE = /^[0-9a-zA-Z_-]{6,80}$/;

export function normalizeInvite(raw: unknown): GameInvite | null {
  if (!raw || typeof raw !== "object") return null;
  const it = raw as Record<string, unknown>;
  const tableId = typeof it.tableId === "string" ? it.tableId : "";
  const token = typeof it.token === "string" ? it.token : "";
  const host = typeof it.host === "string" ? it.host : "";
  if (!TABLE_ID_RE.test(tableId) || !TOKEN_RE.test(token) || !NODE_RE.test(host)) return null;
  const kind = it.kind === undefined ? "doudizhu" : it.kind;
  if (kind !== "doudizhu" && kind !== "billiards") return null;
  const hostName = typeof it.hostName === "string" && it.hostName.trim() ? it.hostName.trim().slice(0, 40) : undefined;
  return { tableId, token, host, kind, ...(hostName ? { hostName } : {}) };
}

/** 必填三项（host / tableId / roundId / delta）：任何一项不对就整帧丢掉。 */
function requiredOf(
  it: Record<string, unknown>,
): Omit<GameResultPayload, "at" | "multiplier" | "landlordWin" | "seat" | "landlord"> | null {
  const tableId = typeof it.tableId === "string" ? it.tableId : "";
  const roundId = typeof it.roundId === "string" ? it.roundId : "";
  const host = typeof it.host === "string" ? it.host : "";
  // delta 只认真的数字：`Number(null)` / `Number("")` 都是 0，脏帧会被当成「0 分」占掉去重键。
  if (typeof it.delta !== "number" || !Number.isInteger(it.delta) || Math.abs(it.delta) > 100_000) return null;
  // 成绩必须带房主：去重键靠它，缺了就会和别的房主同号对局撞在一起。
  if (!TABLE_ID_RE.test(tableId) || !roundId || !NODE_RE.test(host)) return null;
  return { host, tableId, roundId, delta: it.delta };
}

/**
 * 可选字段：只认真类型。`Number(null)` / `Number("")` 都是 0，脏字段会被当成
 * 合法的时间 / 倍数 / 座位写进成绩。
 */
function optionalOf(it: Record<string, unknown>): Omit<GameResultPayload, "host" | "tableId" | "roundId" | "delta"> {
  const out: Omit<GameResultPayload, "host" | "tableId" | "roundId" | "delta"> = {};
  if (typeof it.at === "number" && Number.isFinite(it.at)) out.at = it.at;
  if (typeof it.multiplier === "number" && Number.isFinite(it.multiplier)) out.multiplier = it.multiplier;
  if (typeof it.landlordWin === "boolean") out.landlordWin = it.landlordWin;
  if (typeof it.seat === "number" && Number.isInteger(it.seat)) out.seat = it.seat;
  if (typeof it.landlord === "boolean") out.landlord = it.landlord;
  return out;
}

export function normalizeResult(raw: unknown): GameResultPayload | null {
  if (!raw || typeof raw !== "object") return null;
  const it = raw as Record<string, unknown>;
  const required = requiredOf(it);
  if (!required) return null;
  return { ...required, ...optionalOf(it) };
}

/** 邀请卡上那句给旧版本看的正文。 */
export function inviteText(hostName: string, kind: GameKind = "doudizhu"): string {
  return `${hostName || "有人"} 邀请你来打${kind === "billiards" ? "中八" : "斗地主"}`;
}

export function resultText(delta: number, multiplier: number): string {
  const sign = delta > 0 ? "+" : "";
  return `斗地主成绩：${sign}${delta}（${multiplier} 倍）`;
}

/**
 * 帧字段收成字符串：`String({})` 会变成 "[object Object]"，所以只认字符串 / 数字。
 * 局域网端点拿到的 body 是 `unknown`，统一从这里过一道。
 */
export function asText(v: unknown): string {
  return typeof v === "string" ? v : typeof v === "number" ? String(v) : "";
}

/** 帧收成对象：不是对象就当空对象（缺字段的请求走各自的校验报错）。 */
export function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
}
