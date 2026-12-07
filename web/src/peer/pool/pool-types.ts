/**
 * 中八快照在页面侧的镜像（#949 §6.3）。**故意不 import `peer/src/game/pool/pool-types.ts`** ——
 * 与斗地主的 `game-types.ts` 同一个理由：页面只需要「能读懂 JSON」的形状，跨包 import 会把
 * 服务端的模块图拖进浏览器包。改服务端形状时这里要跟着改，`web/tests/pool-view-unit.mjs` 会核对。
 */

import type { PoolBall } from "../../../../peer/src/game/pool/physics.ts";

export type PoolSeat = 0 | 1;
/** `ready` = 两座坐满、还没都点准备（#951）；`closed` = 房主走了，桌散了。 */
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
  /** 这一座点了「准备」没有（#951；开打后不再有意义）。 */
  ready: boolean;
}

/** 一杆的参数 + 这一杆开始时的球位；页面拿它在本地重算动画。 */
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

/**
 * 局内快捷短语（#952）：只有这四个，不做输入框。
 * 写成 `readonly string[]` 而不是 `as const`：`i18n-check.mjs` 靠「模块级 const 数组」认出标签表，
 * `as const` 会让它认不出来、把这四句当成漏翻的中文。
 */
export const PHRASES: readonly string[] = ["好球", "侥幸", "手下留情", "快点呀"];

/** 有人发了一句快捷短语。 */
export interface SaidPhrase {
  seat: PoolSeat;
  text: string;
  at: number;
}

export interface PoolSnapshot {
  tableId: string;
  host: string;
  rev: number;
  phase: PoolPhase;
  seats: SeatView[];
  turn: PoolSeat;
  balls: PoolBall[];
  rackSeed: number;
  shot: ShotRecord | null;
  deadline: number | null;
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
  /** 第几局（从 0 起；每再来一局加 1）。 */
  round: number;
  /** 已经发起「再来一局」的那一座；还没人发起为 null。 */
  rematch: PoolSeat | null;
  /** 最近一句快捷短语；没人发过为 null。 */
  said: SaidPhrase | null;
  now: number;
}

/** 本机自己的中八战绩（#952）：只记自己这一份。 */
export interface PoolScoreBook {
  nodeId: string;
  wins: number;
  losses: number;
  recent: {
    host: string;
    tableId: string;
    roundId: string;
    opponent: string;
    opponentName: string;
    won: boolean;
    reason: PoolRoundReason;
    at: number;
  }[];
  updatedAt: number;
}

/** 本机页面当前这一桌：`current` 是落盘的入座信息，`state` 是权威快照。 */
export interface PoolStateView {
  current: { tableId: string; token: string; host: string; role: "host" | "guest"; key?: string };
  state: PoolSnapshot;
}

/** 页面发出去的动作（键名与 `PoolAction` 一致）。 */
export type PoolAction =
  | { kind: "place"; x: number; y: number }
  | { kind: "shoot"; dirX: number; dirY: number; power: number; tipX: number; tipY: number }
  | { kind: "ready" }
  | { kind: "leave" }
  | { kind: "forfeit" }
  | { kind: "rematch" }
  | { kind: "say"; text: string };

/** 快照是否长得像中八的快照（HTTP 层拿到的东西不可信，先验形状再画）。 */
export function isPoolSnapshot(v: unknown): v is PoolSnapshot {
  if (typeof v !== "object" || v === null) return false;
  const s = v as Record<string, unknown>;
  return (
    typeof s.tableId === "string" &&
    typeof s.rev === "number" &&
    typeof s.phase === "string" &&
    Array.isArray(s.seats) &&
    Array.isArray(s.balls)
  );
}

/** 本机 HTTP 面回的状态是否完整（`current` + `state` 都在，且快照形状对）。 */
export function isPoolStateView(v: unknown): v is PoolStateView {
  if (typeof v !== "object" || v === null) return false;
  const o = v as Record<string, unknown>;
  if (typeof o.current !== "object" || o.current === null) return false;
  const c = o.current as Record<string, unknown>;
  return typeof c.tableId === "string" && typeof c.token === "string" && isPoolSnapshot(o.state);
}

/** 战绩本形状对不对（`/scores` 回的东西同样不可信）。 */
export function isPoolScoreBook(v: unknown): v is PoolScoreBook {
  if (typeof v !== "object" || v === null) return false;
  const b = v as Record<string, unknown>;
  return typeof b.nodeId === "string" && typeof b.wins === "number" && typeof b.losses === "number";
}
