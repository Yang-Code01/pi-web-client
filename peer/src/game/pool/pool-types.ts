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

/** 局内快捷短语的白名单（#952）：只这四句，不提供输入框。 */
export const PHRASES = ["好球", "侥幸", "手下留情", "快点呀"] as const;
export type PoolPhrase = (typeof PHRASES)[number];

/**
 * waiting = 还没坐满两座；ready = 坐满了两座但还没都点「准备」（#951）；
 * aiming = 可以摆白球 / 出杆；paused = 有人掉线超过 `OFFLINE_MS`；
 * over = 这一局打完了（等「再来一局」，#952）；closed = 房主走了，桌散了（不结算）。
 */
export type PoolPhase = "waiting" | "ready" | "aiming" | "paused" | "over" | "closed";

/** 1–7 全色、9–15 花色。 */
export type PoolGroup = "solid" | "stripe";
/** 犯规只有三种（规格 §3.3），代价统一是对手得自由球。 */
export type PoolFoul = "scratch" | "noHit" | "wrongBall";
/** 这一杆直接定下的胜负原因。 */
export type PoolShotReason = "black8" | "foul8" | "early8" | "scratch8";
/** 一局为什么结束；后两种由牌桌自己给（认输 / 断线），不由某一杆决定。 */
export type PoolRoundReason = PoolShotReason | "forfeit" | "offline";

export interface RoundResult {
  winner: PoolSeat;
  reason: PoolRoundReason;
}

/** 牌桌把 `judgeShot` 的判定结果连同「这是第几杆、谁打的」一起记下来。 */
export interface ShotVerdict {
  seq: number;
  by: PoolSeat;
  foul: PoolFoul | null;
  next: "same" | "other" | "over" | "rerack";
  winner: PoolSeat | null;
  reason: PoolShotReason | null;
  group: PoolGroup | null;
  potted: number[];
  off: number[];
  firstHit: number | null;
}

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
  /** 联机时双方各点一次「准备」才开打（#951）；本机练习只有一座，不走这一步。 */
  ready: boolean;
}

export interface SeatView {
  seat: PoolSeat;
  nodeId: string;
  nickname: string;
  online: boolean;
  isHost: boolean;
  /** 这一座的花色；还没定下来时为 null。 */
  group: PoolGroup | null;
  /** 自己花色还剩几颗在台上；花色没定时按上限 7 报。 */
  remaining: number;
  /** 这一座点了「准备」没有（#951）。 */
  ready: boolean;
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
  /** 两座的花色都还没定。 */
  groupsOpen: boolean;
  /** 两座各自的花色。 */
  groups: [PoolGroup | null, PoolGroup | null];
  /** 轮到的一方是不是得先摆自由球。 */
  freeBall: boolean;
  /** 本场比分 [0 号位, 1 号位]。 */
  score: [number, number];
  /** 这一局的结果；没打完为 null。 */
  result: RoundResult | null;
  /** 这一局谁开球（第一局房主；之后逐局轮换，#952）。 */
  breaker: PoolSeat;
  /** 这一局已经进袋的球，按进袋先后。 */
  potted: number[];
  /** 最近一杆的判定；还没人出杆为 null。 */
  last: ShotVerdict | null;
  /** 第几局（从 0 起）：先手逐局轮换，比分跨局累计（#952）。 */
  round: number;
  /** 「再来一局」是谁发起的（需要对方也点一次才开）；没人发起为 null。 */
  rematch: PoolSeat | null;
  /** 最近一句局内短语；没人说过为 null。 */
  said: SaidPhrase | null;
  now: number;
}

/** 局内短语（#952）：谁说的、哪一句、什么时候。 */
export interface SaidPhrase {
  seat: PoolSeat;
  text: PoolPhrase;
  at: number;
}

export type PoolAction =
  | { kind: "ready" }
  | { kind: "place"; x: number; y: number }
  | { kind: "shoot"; dirX: number; dirY: number; power: number; tipX: number; tipY: number }
  /** 认输（#952）：判本局负。 */
  | { kind: "forfeit" }
  /** 「再来一局」（#952）：需对方也点一次才开。 */
  | { kind: "rematch" }
  /** 局内短语（#952）：只能发白名单里的。 */
  | { kind: "say"; text: string }
  /** 离开这一桌；房主离开 = 桌散（closed），客人离开 = 打到一半判负 / 没开打则空出座位。 */
  | { kind: "leave" };

/** 不比版本号就能做的房间态动作（#952）。 */
export const ROOM_FREE_KINDS: readonly PoolAction["kind"][] = ["ready", "leave", "forfeit", "rematch", "say"];

/** 每个动作都带版本号与本座口令；`rev` 缺省只给不需要版本的动作用（本票还没有这种动作）。 */
export interface PoolActionEnvelope {
  rev?: number;
  key?: string;
}
