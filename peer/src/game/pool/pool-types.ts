/**
 * 中八牌桌的**形状**（#949 §6.3）：快照、动作、记录与几个常量。只有类型，没有逻辑 ——
 * 快照是纯数据（能 JSON 往返），页面只读它。
 */

import type { PoolBall } from "./physics.ts";

/** 每杆的思考时间：轮到谁谁计时，滚动期间不计时。 */
export const SHOT_MS = 120_000;
/** 连续这么久没有任何请求（state 轮询即心跳）就当这一座掉线。 */
export const OFFLINE_MS = 60_000;
/** 桌号 4 位数字、桌令牌 16 位十六进制（与斗地主同约定，D510）。 */
export const TABLE_ID_RE = /^\d{4}$/;
export const TOKEN_RE = /^[0-9a-f]{16}$/;

export type PoolSeat = 0 | 1;
export const SEATS: readonly PoolSeat[] = [0, 1];

/**
 * waiting = 还没坐满两座；aiming = 可以摆白球 / 出杆；paused = 有人掉线超过 `OFFLINE_MS`。
 * 规则判定（换手 / 胜负 / 结算）不在本票里。
 */
export type PoolPhase = "waiting" | "aiming" | "paused";

export interface SeatState {
  nodeId: string;
  nickname: string;
  /**
   * 这一座自己的口令：join 时发一次，之后每个动作都要带上。
   * 桌令牌是所有受邀者共用的，nodeId 又在快照里公开 —— 只靠它们等于谁都能替别人出杆。
   */
  key: string;
  lastSeen: number;
  joinedAt: number;
}

export interface SeatView {
  seat: PoolSeat;
  nodeId: string;
  nickname: string;
  online: boolean;
  isHost: boolean;
}

/** 一杆的参数 + 这一杆开始时的球位：对方拿它用同一份物理代码重算动画。 */
export interface ShotRecord {
  seq: number;
  by: PoolSeat;
  balls0: PoolBall[];
  dirX: number;
  dirY: number;
  power: number;
  tipX: number;
  tipY: number;
}

export interface PoolSnapshot {
  tableId: string;
  host: string;
  rev: number;
  phase: PoolPhase;
  seats: SeatView[];
  turn: PoolSeat;
  /** 16 颗球停稳后的球位（速度全为 0）。 */
  balls: PoolBall[];
  rackSeed: number;
  /** 最近一杆；`since >= shot.seq` 的快照不带，避免重复播放。 */
  shot: ShotRecord | null;
  /** 本杆的截止时刻；不在计时（没坐满 / 暂停）时为 null。 */
  deadline: number | null;
  /** 掉线导致暂停时记下是谁。 */
  pausedFor: string | null;
  now: number;
}

export type PoolAction =
  | { kind: "place"; x: number; y: number }
  | { kind: "shoot"; dirX: number; dirY: number; power: number; tipX: number; tipY: number };

/** 每个动作都带版本号与本座口令；`rev` 缺省只给不需要版本的动作用（本票还没有这种动作）。 */
export interface PoolActionEnvelope {
  rev?: number;
  key?: string;
}
