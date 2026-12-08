import { BILLIARDS_END_REASONS, type BilliardsEndReason } from "./billiards/rules.ts";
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

export interface DoudizhuResultPayload {
  /** 旧版本发出来的成绩没有这个字段：缺省按斗地主算。 */
  kind?: "doudizhu";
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

/** 中八的结束原因：规则判的九种，加上「有人主动离开」。 */
export type BilliardsResultReason = BilliardsEndReason | "left" | "abandon";

/**
 * 中八成绩（#946）。**故意没有 `delta`**：旧客户端只认带 delta 的斗地主成绩，
 * 看到这一条就整帧忽略、照常显示正文 —— 这就是「旧客户端只显示文字，不崩」的实现方式。
 */
export interface BilliardsResultPayload {
  kind: "billiards";
  /** 房主那台的 nodeId；成绩去重键的第一段。 */
  host: string;
  tableId: string;
  roundId: string;
  /** 赢家的座位号（0 是房主）。 */
  winner: number;
  /** 收件人自己的座位：成绩条靠它说「你赢了 / 你输给」。 */
  seat: number;
  /** 两个座位的名字，下标就是座位号。 */
  seatNames: [string, string];
  /** 整场比分（抢 2 的局分），下标就是座位号。 */
  score: [number, number];
  reason: BilliardsResultReason;
  at?: number;
  /** 人机桌：对手是电脑，没有自己的机器可以投递。 */
  ai?: boolean;
}

export type GameResultPayload = DoudizhuResultPayload | BilliardsResultPayload;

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
): Omit<DoudizhuResultPayload, "kind" | "at" | "multiplier" | "landlordWin" | "seat" | "landlord"> | null {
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
function optionalOf(
  it: Record<string, unknown>,
): Omit<DoudizhuResultPayload, "host" | "tableId" | "roundId" | "delta"> {
  const out: Omit<DoudizhuResultPayload, "host" | "tableId" | "roundId" | "delta"> = {};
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
  if (it.kind === "billiards") return billiardsOf(it);
  // 不认识的 kind 整帧丢掉：将来新游戏也不会被当成「一局 0 分斗地主」写进成绩册。
  if (it.kind !== undefined && it.kind !== "doudizhu") return null;
  const required = requiredOf(it);
  if (!required) return null;
  return { ...required, ...optionalOf(it) };
}

const NAMES_MAX = 40;

/** 两个座位的名字：缺一个就整帧丢掉（画卡片时不知道「你赢了谁」）。 */
function seatNamesOf(raw: unknown): [string, string] | null {
  if (!Array.isArray(raw) || raw.length !== 2) return null;
  const names = raw.map((name) => (typeof name === "string" ? name.trim().slice(0, NAMES_MAX) : null));
  if (names[0] === null || names[1] === null) return null;
  return [names[0], names[1]];
}

function scoreOf(raw: unknown): [number, number] | null {
  if (!Array.isArray(raw) || raw.length !== 2) return null;
  const a = raw[0] as unknown;
  const b = raw[1] as unknown;
  const ok = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 99;
  return ok(a) && ok(b) ? [a, b] : null;
}

/** 桌号 / 对局号 / 房主：三样都得先过关，后面才谈比分。 */
function codeOf(it: Record<string, unknown>): { host: string; tableId: string; roundId: string } | null {
  const tableId = typeof it.tableId === "string" ? it.tableId : "";
  const roundId = typeof it.roundId === "string" ? it.roundId : "";
  const host = typeof it.host === "string" ? it.host : "";
  if (!TABLE_ID_RE.test(tableId) || !roundId || roundId.length > 64 || !NODE_RE.test(host)) return null;
  return { host, tableId, roundId };
}

/** 赢家座位 + 收件人座位：两个都只能是 0 / 1。 */
function seatingOf(it: Record<string, unknown>): { winner: number; seat: number } | null {
  const winner = it.winner;
  const seat = it.seat;
  if ((winner !== 0 && winner !== 1) || (seat !== 0 && seat !== 1)) return null;
  return { winner, seat };
}

const BILLIARDS_REASONS: readonly string[] = ["left", "abandon", ...BILLIARDS_END_REASONS];

function reasonOf(raw: unknown): BilliardsResultReason | null {
  if (typeof raw !== "string" || !BILLIARDS_REASONS.includes(raw)) return null;
  return raw as BilliardsResultReason;
}

/** 可选字段（时间 / 人机）：值不对就是「没有」，不影响整帧。 */
function billiardsOptional(it: Record<string, unknown>): Pick<BilliardsResultPayload, "at" | "ai"> {
  const out: Pick<BilliardsResultPayload, "at" | "ai"> = {};
  if (typeof it.at === "number" && Number.isFinite(it.at)) out.at = it.at;
  if (it.ai === true) out.ai = true;
  return out;
}

function billiardsOf(it: Record<string, unknown>): BilliardsResultPayload | null {
  const code = codeOf(it);
  const seating = seatingOf(it);
  if (!code || !seating) return null;
  const seatNames = seatNamesOf(it.seatNames);
  const score = scoreOf(it.score);
  const reason = reasonOf(it.reason);
  if (!seatNames || !score || !reason) return null;
  return { kind: "billiards", ...code, ...seating, seatNames, score, reason, ...billiardsOptional(it) };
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
 * 成绩条上那句给旧版本 / 聊天记录看的正文。比分按「我 : 对方」排，
 * 所以收件人是谁（`seat`）也进这一句 —— 同一场对局发给两个座位的话不一样。
 * 中途离开 / 关桌的场没有打完的比分（快照里是当时那局），只说原因，不报分。
 */
export function billiardsResultText(
  result: Pick<BilliardsResultPayload, "seat" | "winner" | "seatNames" | "score" | "reason">,
): string {
  const mine = result.seat === 0 ? 0 : 1;
  const other = result.seatNames[mine === 0 ? 1 : 0] || "对方";
  const [my, their] = mine === 0 ? result.score : [result.score[1], result.score[0]];
  const win = result.winner === result.seat;
  const tail =
    result.reason === "left"
      ? "对手离开"
      : result.reason === "abandon"
        ? result.seat === 0
          ? "你离开了"
          : "对手离开"
        : `${my}:${their}`;
  return `中八成绩：${win ? `你赢了 ${other}` : `你输给 ${other}`}（${tail}）`;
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
