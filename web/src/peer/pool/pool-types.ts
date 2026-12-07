/**
 * 中八快照在页面侧的镜像（#949 §6.3）。**故意不 import `peer/src/game/pool/pool-types.ts`** ——
 * 与斗地主的 `game-types.ts` 同一个理由：页面只需要「能读懂 JSON」的形状，跨包 import 会把
 * 服务端的模块图拖进浏览器包。改服务端形状时这里要跟着改，`web/tests/pool-view-unit.mjs` 会核对。
 */

import type { PoolBall } from "../../../../peer/src/game/pool/physics.ts";

export type PoolSeat = 0 | 1;
export type PoolPhase = "waiting" | "aiming" | "paused";

export interface SeatView {
  seat: PoolSeat;
  nodeId: string;
  nickname: string;
  online: boolean;
  isHost: boolean;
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
  now: number;
}

/** 本机页面当前这一桌：`current` 是落盘的入座信息，`state` 是权威快照。 */
export interface PoolStateView {
  current: { tableId: string; token: string; host: string; role: "host" | "guest"; key?: string };
  state: PoolSnapshot;
}

/** 页面发出去的动作（键名与 `PoolAction` 一致）。 */
export type PoolAction =
  | { kind: "place"; x: number; y: number }
  | { kind: "shoot"; dirX: number; dirY: number; power: number; tipX: number; tipY: number };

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
