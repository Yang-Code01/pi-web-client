/**
 * 中八的邀请 / 成绩扩展字段：挂在普通消息的 `game` / `gameResult` 上，
 * 旧客户端读不懂就退回普通文字（与斗地主的约定一致，只是多一个 kind 类型标记）。
 */
import type { BilliardsSeat, BilliardsWinReason } from "./table.ts";

export const BILLIARDS_KIND = "billiards" as const;
const TABLE_ID_RE = /^\d{4}$/;
const TOKEN_RE = /^[0-9a-f]{16}$/;
const NODE_RE = /^[0-9a-zA-Z_-]{6,80}$/;

export interface BilliardsInvite {
  kind: typeof BILLIARDS_KIND;
  tableId: string;
  token: string;
  host: string;
  hostName?: string;
}

export interface BilliardsResultPayload {
  kind: typeof BILLIARDS_KIND;
  host: string;
  tableId: string;
  roundId: string;
  /** 0 = 房主，1 = 客人。 */
  winnerSeat: BilliardsSeat;
  winnerName?: string;
  loserName?: string;
  reason?: BilliardsWinReason | "disconnect" | null;
  score?: [number, number];
  at?: number;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function textOf(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function optionalText(v: unknown, max: number): string | undefined {
  const s = textOf(v);
  return s ? s.slice(0, max) : undefined;
}

export function isBilliardsInvite(raw: unknown): raw is BilliardsInvite {
  return isRecord(raw) && raw.kind === BILLIARDS_KIND;
}

export function isBilliardsResult(raw: unknown): raw is BilliardsResultPayload {
  return isRecord(raw) && raw.kind === BILLIARDS_KIND;
}

export function normalizeBilliardsInvite(raw: unknown): BilliardsInvite {
  if (!isRecord(raw)) throw new Error("邀请卡格式不对");
  const tableId = textOf(raw.tableId);
  const token = textOf(raw.token);
  const host = textOf(raw.host);
  if (!TABLE_ID_RE.test(tableId) || !TOKEN_RE.test(token) || !NODE_RE.test(host)) {
    throw new Error("邀请卡格式不对");
  }
  const hostName = optionalText(raw.hostName, 40);
  return { kind: BILLIARDS_KIND, tableId, token, host, ...(hostName ? { hostName } : {}) };
}

const RESULT_REASONS = new Set(["black8", "resign", "timeout", "disconnect"]);

function parseResultReason(raw: unknown): BilliardsResultPayload["reason"] {
  if (raw === null) return null;
  return typeof raw === "string" && RESULT_REASONS.has(raw) ? (raw as BilliardsResultPayload["reason"]) : undefined;
}

function parseResultScore(raw: unknown): [number, number] | undefined {
  if (!Array.isArray(raw) || raw.length !== 2) return undefined;
  const [a, b] = raw.map(Number);
  if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < 0) return undefined;
  return [a, b];
}

export function normalizeBilliardsResult(raw: unknown): BilliardsResultPayload {
  if (!isRecord(raw)) throw new Error("成绩格式不对");
  const host = textOf(raw.host);
  const tableId = textOf(raw.tableId);
  const roundId = textOf(raw.roundId).slice(0, 80);
  const winnerSeat = raw.winnerSeat === 0 || raw.winnerSeat === 1 ? raw.winnerSeat : null;
  if (!NODE_RE.test(host) || !TABLE_ID_RE.test(tableId) || !roundId || winnerSeat === null) {
    throw new Error("成绩格式不对");
  }
  const winnerName = optionalText(raw.winnerName, 40);
  const loserName = optionalText(raw.loserName, 40);
  const reason = parseResultReason(raw.reason);
  const score = parseResultScore(raw.score);
  const at = Number.isFinite(Number(raw.at)) ? Number(raw.at) : undefined;
  return {
    kind: BILLIARDS_KIND,
    host,
    tableId,
    roundId,
    winnerSeat,
    ...(winnerName ? { winnerName } : {}),
    ...(loserName ? { loserName } : {}),
    ...(reason !== undefined ? { reason } : {}),
    ...(score ? { score } : {}),
    ...(at !== undefined ? { at } : {}),
  };
}

export function billiardsInviteText(hostName?: string): string {
  return `${hostName ?? "有人"} 邀请你来打中八 3D`;
}

export function billiardsResultText(payload: BilliardsResultPayload, forSeat: BilliardsSeat = 0): string {
  const won = payload.winnerSeat === forSeat;
  const score = payload.score ? ` ${payload.score[0]}:${payload.score[1]}` : "";
  const reason =
    payload.reason === "black8"
      ? "黑八"
      : payload.reason === "resign"
        ? "认输"
        : payload.reason === "timeout" || payload.reason === "disconnect"
          ? "超时"
          : "";
  const tail = reason ? `（${reason}）` : "";
  return `中八 3D 成绩：${won ? "胜" : "负"}${score}${tail}`;
}
