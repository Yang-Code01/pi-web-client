/**
 * 中八在本机 HTTP 面上的一个「回合」：把一次出杆的动画放到浏览器里按真实时间播一遍。
 *
 * 权威（peer 进程）出杆那一刻已经用 `simulateShot` 把这一杆算到底了；页面拿到 `ShotRecord`
 * （开始球位 + 参数）后用**同一份物理代码**重算一遍并录帧，按 `DT × stride` 的真实间隔播放，
 * 所以两端球位逐位一致，动画也只是「把权威已经算好的过程放出来」，不是第二套物理。
 *
 * 播完对齐权威快照：拿 `snap.balls` 覆盖最后一帧（偏差超过 0.5mm 记一条警告），
 * 之后页面继续按 500ms 轮询，心跳不因动画而停。
 */

import { PHYS, simulateShot } from "../../../../peer/src/game/pool/physics.ts";
import type { PoolBall, PoolEvent, ShotFrame } from "../../../../peer/src/game/pool/physics.ts";
import type { PoolSnapshot, ShotRecord } from "./pool-types.ts";

/** 录帧步长：`DT = 1/600`，10 步一帧 = 60fps。 */
export const FRAME_STRIDE = 10;
/** 一次出杆最多录多少帧（`MAX_STEPS` 12000 步 ÷ 10）。 */
export const MAX_FRAMES = Math.ceil(PHYS.MAX_STEPS / FRAME_STRIDE);
/** 一帧的时长（毫秒）。 */
export const FRAME_MS = PHYS.DT * FRAME_STRIDE * 1000;
/** 播完对齐时允许的偏差（毫米）；超过就说明两端物理不一样了，值得记一条。 */
export const DRIFT_TOLERANCE_MM = 0.5;

export interface Playback {
  /** 整段动画的帧（第一帧 = 出杆后第 10 步）。 */
  frames: ShotFrame[];
  events: PoolEvent[];
  steps: number;
  /** 最后一帧的球位（已对齐权威快照）。 */
  final: PoolBall[];
  /** 本地重算与权威快照的最大偏差（毫米）。 */
  driftMm: number;
}

/**
 * 把这一杆算一遍并录帧。`balls0` 是权威记下的开始球位（带完整速度字段），用 `simulateShot`
 * 重算即可得到与权威逐位相同的终态。
 */
export function replayShot(shot: ShotRecord): Playback {
  const out = simulateShot(
    shot.balls0,
    {
      dirX: shot.dirX,
      dirY: shot.dirY,
      power: shot.power,
      tipX: shot.tipX,
      tipY: shot.tipY,
    },
    { frameStride: FRAME_STRIDE },
  );
  return {
    frames: out.frames,
    events: out.events,
    steps: out.steps,
    final: out.balls,
    driftMm: 0,
  };
}

/**
 * 播完对齐权威快照：返回对齐后的球位与偏差（毫米）。
 * 落袋状态不参与比较（动画里已经落袋的球，权威快照里也可能标成落袋）。
 */
export function alignToAuthority(
  local: readonly PoolBall[],
  authoritative: readonly PoolBall[],
): {
  balls: PoolBall[];
  driftMm: number;
} {
  const byId = new Map(authoritative.map((b) => [b.id, b]));
  let drift = 0;
  const balls = local.map((b) => {
    const truth = byId.get(b.id);
    if (!truth) return { ...b };
    if (!truth.pocketed && !b.pocketed) {
      drift = Math.max(drift, Math.hypot(truth.x - b.x, truth.y - b.y));
    }
    return { ...truth };
  });
  return { balls, driftMm: drift };
}

/**
 * 按帧里记的 `step` 找到「这一帧之前已经发生的事件」，用于播放时补音效。
 * 事件按 `step` 升序，二分找右边界。
 */
export function eventsBefore(events: readonly PoolEvent[], step: number): PoolEvent[] {
  let lo = 0;
  let hi = events.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (events[mid].step <= step) lo = mid + 1;
    else hi = mid;
  }
  return events.slice(0, lo);
}

/** 这一帧对应的动画进度（0–1），给力度条 / 进度提示用。 */
export function progressOf(frameIndex: number, total: number): number {
  if (total <= 1) return 1;
  return Math.min(1, Math.max(0, frameIndex / (total - 1)));
}

/** 一杆的动画一共要播多久（毫秒）。 */
export function durationMs(playback: Playback): number {
  return playback.frames.length * FRAME_MS;
}

/** 这一杆的 `rev` 幂等键：同一个 `seq` 只播一次（重连 / 重复轮询都不重播）。 */
export function playbackKey(snap: PoolSnapshot): string | null {
  return snap.shot ? `${snap.tableId}:${snap.shot.seq}` : null;
}
