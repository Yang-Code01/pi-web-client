/**
 * 斗地主牌桌的**形状**（D502）：座位、事件、快照、动作。只有类型与几个常量，没有逻辑 ——
 * `table.ts` 顶到了 `max-lines` 800 的线（D498），这些形状留在里面等于让每一处小改动
 * 都挤同一个文件。
 *
 * 页面侧另有一份镜像（`web/src/peer/game-types.ts`）：那里只描述「画牌桌要哪些字段」。
 */

import type { Combo } from "./rules.ts";

export type Seat = 0 | 1 | 2;
export const SEATS: readonly Seat[] = [0, 1, 2];
export type Phase = "room" | "bidding" | "playing" | "ended";

/** 这么久没有请求就当掉线：进托管、结算后释放座位。 */
export const OFFLINE_MS = 45_000;
/** 连续这么多次超时就一直托管到本局结束。 */
export const MAX_TIMEOUTS = 3;
/** 桌号 4 位数字、桌令牌 16 位十六进制（D502）。 */
export const TABLE_ID_RE = /^\d{4}$/;
export const TOKEN_RE = /^[0-9a-f]{16}$/;

export interface SeatState {
  nodeId: string;
  nickname: string;
  /**
   * 这一座自己的口令：join 时发一次，之后 state / act 都要带上。
   * 桌令牌是所有受邀者共用的，nodeId 又在快照里公开 —— 只靠它们等于谁都能替别人看牌、出牌。
   */
  key: string;
  ready: boolean;
  /** 托管：连续超时 3 次或 45 秒没请求。 */
  auto: boolean;
  timeouts: number;
  lastSeen: number;
  joinedAt: number;
  /** 本桌累计得分（页面展示用；权威成绩在各自的 peer 上）。 */
  score: number;
}

export interface SeatView {
  seat: Seat;
  nodeId: string;
  nickname: string;
  ready: boolean;
  auto: boolean;
  online: boolean;
  cardCount: number;
  score: number;
  isHost: boolean;
  /** 明牌（或一局打完）时这几张对所有人可见；否则 null，页面只看 cardCount。 */
  hand: number[] | null;
  /** 这一局已经选过「加倍」/「明牌」（页面画按钮与牌背用）。 */
  doubled: boolean;
  revealed: boolean;
}

export type TableEvent =
  | { type: "emote"; from: Seat; to: Seat; id: string; at: number }
  | { type: "quick"; from: Seat; id: string; at: number }
  | { type: "join"; seat: Seat; nickname: string; at: number }
  | { type: "leave"; seat: Seat; at: number }
  | { type: "deal"; roundId: string; at: number }
  | { type: "landlord"; seat: Seat; grabs: number; at: number }
  | { type: "bomb"; seat: Seat; at: number; rocket?: boolean }
  /** 叫 / 抢：页面靠它在座位上盖一个「叫地主」「不叫」的印章。 */
  | { type: "call"; seat: Seat; stage: "call" | "rob"; yes: boolean; at: number }
  /** 加倍 / 不加倍：同样只给页面画印章和放音效用。 */
  | { type: "double"; seat: Seat; yes: boolean; at: number }
  | { type: "reveal"; seat: Seat; at: number }
  /** 谁出了哪手牌：三家各自的出牌区按它画。 */
  | { type: "play"; seat: Seat; cards: number[]; at: number }
  | { type: "pass"; seat: Seat; at: number };

export interface RoundResult {
  roundId: string;
  landlord: Seat;
  landlordWin: boolean;
  /** 公共倍数（不含个人加倍）：结算面板上展示别人的那一栏用。 */
  multiplier: number;
  /** 按座位：这个人自己这一局的倍数 = 公共倍数 × 他自己的加倍。 */
  multipliers: number[];
  /** 按座位排：地主赢从每家拿一份、农民赢从地主拿一份；两对的份可不同（农民单人加倍）。 */
  deltas: number[];
  spring: boolean;
  antiSpring: boolean;
  at: number;
}

export interface LastPlay {
  seat: Seat;
  cards: number[];
  combo: Combo;
}

export interface TableSnapshot {
  tableId: string;
  rev: number;
  roundId: string;
  phase: Phase;
  host: string;
  seat: Seat | null;
  hand: number[];
  seats: SeatView[];
  turn: Seat | null;
  deadlineAt: number;
  landlord: Seat | null;
  bottom: number[] | null;
  grabs: number;
  multiplier: number;
  /**
   * 叫牌阶段细分：null = 不在叫牌；call = 叫地主；rob = 抢地主；double = 叫完了、
   * 正在加倍（页面靠它决定按钮是哪一个；加倍阶段地主已定、底牌已亮）。
   */
  bidStage: "call" | "rob" | "double" | null;
  /** 已经选过「加倍」的人数（每选一次 ×2）。 */
  doubles: number;
  /** 明牌次数（每明一次 ×2）。 */
  reveals: number;
  /** 这一局已经打出去的牌（记牌器的权威来源：页面不自己推）。 */
  played: number[];
  /** 这一墩里各家各出过哪手（墩重置就清空）：页面按它画三个出牌区。 */
  trick: LastPlay[];
  lastPlay: LastPlay | null;
  passCount: number;
  result: RoundResult | null;
  events: TableEvent[];
  now: number;
}

export type TableAction =
  | { kind: "ready"; on: boolean }
  | { kind: "call"; yes: boolean }
  | { kind: "rob"; yes: boolean }
  /** 加倍：叫完地主后每家选一次，选了 ×2。 */
  | { kind: "double"; yes: boolean }
  /** 明牌：把自己的牌亮出来，代价是 ×2。 */
  | { kind: "reveal" }
  | { kind: "play"; cards: number[] }
  | { kind: "pass" }
  | { kind: "emote"; to: Seat; id: string }
  | { kind: "quick"; id: string }
  | { kind: "leave" }
  | { kind: "close" };
