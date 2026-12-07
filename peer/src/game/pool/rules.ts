import { CUE_ID, type PoolBall, type PoolEvent } from "./physics.ts";
import type { PoolSeat } from "./pool-types.ts";

/**
 * 中八规则判定：纯函数，不碰牌桌、不碰时钟。
 *
 * 唯一入口是 {@link judgeShot}：这一杆的物理结果（事件 + 出杆前的球位 + 已有花色）进，
 * 判定出。牌桌状态机只负责把结果落到快照上，所以判定表每一行都能单测。
 */

export const EIGHT_ID = 8;

export type PoolGroup = "solid" | "stripe";

/** 犯规的三种（规格 §3.3）。 */
export type PoolFoul = "scratch" | "noHit" | "wrongBall";

/** 胜负原因里由这一杆直接决定的那四种；`forfeit` / `offline` 由牌桌自己给。 */
export type PoolShotReason = "black8" | "foul8" | "early8" | "scratch8";

/** 1–7 全色、9–15 花色；母球与黑八不属于任何花色。 */
export function groupOf(id: number): PoolGroup | null {
  if (id >= 1 && id <= 7) return "solid";
  if (id >= 9 && id <= 15) return "stripe";
  return null;
}

/** 这一色还有几颗在台面上（落袋的不算）。 */
export function remainingOf(balls: readonly PoolBall[], group: PoolGroup): number {
  let n = 0;
  for (const b of balls) {
    if (!b.pocketed && groupOf(b.id) === group) n += 1;
  }
  return n;
}

export interface JudgeInput {
  /** 出杆的是哪一座。 */
  seat: PoolSeat;
  /** 是不是开球那一杆（开球不判犯规）。 */
  isBreak: boolean;
  /** 两座的花色都还没定下来。 */
  groupsOpen: boolean;
  /** 两座各自的花色，`null` = 还没定。 */
  groups: readonly [PoolGroup | null, PoolGroup | null];
  /** 出杆之前的球位：「清没清完」以它为准。 */
  ballsBefore: readonly PoolBall[];
  /** 这一杆的物理事件（顺序即发生顺序）。 */
  events: readonly PoolEvent[];
}

export interface JudgeResult {
  /** 犯规；开球那一杆恒为 `null`。 */
  foul: PoolFoul | null;
  /** 接下来谁打：`rerack` = 重摆重开，`over` = 这一杆定了胜负。 */
  next: "same" | "other" | "over" | "rerack";
  /** 对手是不是得自由球。 */
  freeBall: boolean;
  /** 赢了的那座；没定胜负时为 `null`。 */
  winner: PoolSeat | null;
  /** 胜负原因；没定胜负时为 `null`。 */
  reason: PoolShotReason | null;
  /** 这一杆给定下来的击球方花色；没定 / 重摆时为 `null`。 */
  group: PoolGroup | null;
  /** 这一杆落袋的球，按落袋先后。 */
  potted: number[];
  /** 这一杆跳出台面的球，按出界先后。 */
  off: number[];
  /** 母球第一下碰到的球号；空杆为 `null`。 */
  firstHit: number | null;
}

function firstHitOf(events: readonly PoolEvent[]): number | null {
  for (const e of events) {
    if (e.type !== "hit") continue;
    if (e.a === CUE_ID) return e.b;
    if (e.b === CUE_ID) return e.a;
  }
  return null;
}

function idsOf(events: readonly PoolEvent[], type: "pocket" | "off"): number[] {
  const out: number[] = [];
  for (const e of events) if (e.type === type) out.push(e.ball);
  return out;
}

/**
 * 这一下碰到的是不是「该碰的球」。
 *
 * 花色没定时：黑八以外的球都行。花色定下后：自己的球；清完自己的球之后只剩黑八。
 */
function isLegalTarget(id: number, group: PoolGroup | null, cleared: boolean): boolean {
  if (group === null) return id !== EIGHT_ID;
  if (cleared) return id === EIGHT_ID;
  return groupOf(id) === group;
}

function decideFoul(input: JudgeInput, firstHit: number | null, cueDown: boolean, cleared: boolean): PoolFoul | null {
  if (input.isBreak) return null; // 开球不判犯规
  if (cueDown) return "scratch";
  if (firstHit === null) return "noHit";
  const group = input.groups[input.seat];
  if (!isLegalTarget(firstHit, group, cleared)) return "wrongBall";
  return null;
}

/** 黑八进袋时定胜负；没进黑八返回 `null`。 */
function decideEight(
  seat: PoolSeat,
  foul: PoolFoul | null,
  cueDown: boolean,
  cleared: boolean,
): Pick<JudgeResult, "next" | "winner" | "reason"> | null {
  if (foul === "scratch" || cueDown) return { next: "over", winner: other(seat), reason: "scratch8" };
  if (foul !== null) return { next: "over", winner: other(seat), reason: "foul8" };
  if (cleared) return { next: "over", winner: seat, reason: "black8" };
  return { next: "over", winner: other(seat), reason: "early8" };
}

function other(seat: PoolSeat): PoolSeat {
  return seat === 0 ? 1 : 0;
}

/** 花色没定时，这一杆进球给定花色：取先进袋的那颗（黑八与母球不算）。 */
function decideGroup(potted: readonly number[]): PoolGroup | null {
  for (const id of potted) {
    const g = groupOf(id);
    if (g !== null) return g;
  }
  return null;
}

function ownPotted(potted: readonly number[], group: PoolGroup | null): boolean {
  if (group === null) return false;
  return potted.some((id) => groupOf(id) === group);
}

/** 判定这一杆：不改传入的球位与事件。 */
export function judgeShot(input: JudgeInput): JudgeResult {
  const { seat, isBreak, ballsBefore, events } = input;
  const myGroup = input.groups[seat];
  const cleared = myGroup !== null && remainingOf(ballsBefore, myGroup) === 0;

  const firstHit = firstHitOf(events);
  const potted = idsOf(events, "pocket");
  const off = idsOf(events, "off");
  const cueDown = potted.includes(CUE_ID) || off.includes(CUE_ID);
  const eightDown = potted.includes(EIGHT_ID);

  const foul = decideFoul(input, firstHit, cueDown, cleared);
  const base: JudgeResult = {
    foul,
    next: "other",
    freeBall: foul !== null,
    winner: null,
    reason: null,
    group: null,
    potted,
    off,
    firstHit,
  };

  // 开球把黑八打进：重摆重开，不计胜负，也不定花色。
  if (isBreak && eightDown) return { ...base, next: "rerack", freeBall: false };

  if (eightDown) return { ...base, ...decideEight(seat, foul, cueDown, cleared)! };

  // 花色没定：这一杆进了球就定花色（犯规的杆不定）。
  const group = myGroup ?? (foul === null ? decideGroup(potted) : null);
  const keep = foul === null && (group !== null ? ownPotted(potted, group) : false);
  return { ...base, group, next: keep ? "same" : "other" };
}
