import type { Combo } from "../../../peer/src/game/rules.ts";

/**
 * 牌桌快照的镜像类型（服务端在 `peer/src/game/table.ts`）。
 *
 * 不直接 import 那边的文件：`table.ts` 会顺着引到牌堆/发牌/托管那一串实现，
 * 而这一页只要形状。两边的字段必须一一对应 —— 改服务端快照时**同时**改这里。
 */

export type SeatNo = 0 | 1 | 2;

export interface SeatView {
  seat: SeatNo;
  nodeId: string;
  nickname: string;
  ready: boolean;
  auto: boolean;
  online: boolean;
  cardCount: number;
  score: number;
  isHost: boolean;
  /** 明牌 / 结算摊牌时才有：这家的手牌。 */
  hand: number[] | null;
  doubled: boolean;
  revealed: boolean;
}

export interface LastPlay {
  seat: SeatNo;
  cards: number[];
  combo: Combo;
}

export type TableEvent =
  | { type: "emote"; from: SeatNo; to: SeatNo; id: string; at: number }
  | { type: "quick"; from: SeatNo; id: string; at: number }
  | { type: "join"; seat: SeatNo; nickname: string; at: number }
  | { type: "leave"; seat: SeatNo; at: number }
  | { type: "deal"; roundId: string; at: number }
  | { type: "landlord"; seat: SeatNo; grabs: number; at: number }
  | { type: "bomb"; seat: SeatNo; at: number; rocket?: boolean }
  | { type: "call"; seat: SeatNo; stage: "call" | "rob"; yes: boolean; at: number }
  | { type: "double"; seat: SeatNo; yes: boolean; at: number }
  | { type: "reveal"; seat: SeatNo; at: number }
  | { type: "play"; seat: SeatNo; cards: number[]; at: number }
  | { type: "pass"; seat: SeatNo; at: number };

export interface RoundResult {
  roundId: string;
  landlord: SeatNo;
  landlordWin: boolean;
  multiplier: number;
  /** 按座位：每个人自己这一局的倍数（公共倍数 × 他自己的加倍）。 */
  multipliers: number[];
  deltas: number[];
  spring: boolean;
  antiSpring: boolean;
  at: number;
}

export interface TableSnapshot {
  tableId: string;
  rev: number;
  roundId: string;
  phase: "room" | "bidding" | "playing" | "ended";
  host: string;
  seat: SeatNo | null;
  hand: number[];
  seats: SeatView[];
  turn: SeatNo | null;
  deadlineAt: number;
  landlord: SeatNo | null;
  bottom: number[] | null;
  grabs: number;
  multiplier: number;
  bidStage: "call" | "rob" | "double" | null;
  doubles: number;
  reveals: number;
  played: number[];
  trick: LastPlay[];
  lastPlay: LastPlay | null;
  passCount: number;
  result: RoundResult | null;
  events: TableEvent[];
  now: number;
}
