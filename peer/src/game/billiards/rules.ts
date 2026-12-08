/**
 * 中八规则（#941）：开球、定组、犯规、8 号与指袋。纯函数，不碰物理、不碰时钟。
 *
 * 口径取 `.scratch/billiards/SPEC.md` §3 + §11 的默认值；带「可改」的几条取默认：
 * 开球进 8 按 CBSA（开球方胜、白球同落对手胜）、开球犯规后对手接受台面（自由球）、
 * 同杆进两组按第一颗进袋定组、三犯不实现。目标球出台按 §3.3 判犯规、按 §11 重摆。
 *
 * 这里只回答「这一杆算不算犯规、下一杆谁打、有没有清台」，球怎么动是 `table.ts` 的事。
 */

export type BilliardsGroup = "solid" | "stripe";
export type BilliardsSeat = 0 | 1;

/** 犯规清单（§3.3）。`break-*` 是开球的特例，其余每杆通用。 */
export type BilliardsFoul =
  | "cue-potted"
  | "cue-off-table"
  | "no-contact"
  | "wrong-ball"
  | "no-cushion"
  | "object-off-table"
  | "break-first"
  | "break-cushion";

/** 一局结束的原因（§3.2 / §3.4）。 */
export const BILLIARDS_END_REASONS = [
  "eight-break",
  "eight-break-cue",
  "eight-called",
  "eight-early",
  "eight-no-call",
  "eight-wrong-pocket",
  "eight-cue-same",
  "eight-with-foul",
  "eight-off-table",
] as const;

export type BilliardsEndReason = (typeof BILLIARDS_END_REASONS)[number];

export interface BilliardsPot {
  number: number;
  /** `BILLIARDS_POCKETS` 的下标。 */
  pocket: number;
}

/** 一杆停下来时的全部事实（由 `BilliardsTable` 收集）。 */
export interface BilliardsShotFacts {
  shooter: BilliardsSeat;
  breakShot: boolean;
  /** 台面上两组都还没定（开球后到第一次合法定组之前）。 */
  openTable: boolean;
  /** 击球方本杆开始前定的组，开放台面是 null。 */
  group: BilliardsGroup | null;
  /** 自己的组已经清完，只剩 8 号。 */
  onEight: boolean;
  calledPocket: number | null;
  potted: BilliardsPot[];
  cuePotted: boolean;
  cueOffTable: boolean;
  /** 出台的目标球号（8 号出台直接判负）。 */
  offTable: number[];
  /** 白球第一颗碰到的球号；一颗都没碰到是 null。 */
  firstHit: number | null;
  /** 白球碰球之后有没有任何球碰库。 */
  cushionAfterContact: boolean;
  /** 这一杆碰过库的目标球号（开球数它）。 */
  cushionBalls: number[];
}

export type BilliardsVerdict =
  | { kind: "rack"; winner: BilliardsSeat; reason: BilliardsEndReason }
  | {
      kind: "shot";
      foul: BilliardsFoul | null;
      /** 下一杆谁来打。 */
      next: BilliardsSeat;
      /** 开放台面这一杆定下的组（归击球方）。 */
      assign: BilliardsGroup | null;
      /** 犯规：对手拿到自由球。 */
      ballInHand: boolean;
      /** 合法进球，继续由同一人打。 */
      continue: boolean;
    };

const other = (seat: BilliardsSeat): BilliardsSeat => (seat === 0 ? 1 : 0);

/** 1–7 全色，9–15 花色，8 与白球不属于任何组。 */
export function groupOf(number: number): BilliardsGroup | null {
  if (number >= 1 && number <= 7) return "solid";
  if (number >= 9 && number <= 15) return "stripe";
  return null;
}

export function otherGroup(group: BilliardsGroup): BilliardsGroup {
  return group === "solid" ? "stripe" : "solid";
}

export function groupNumbers(group: BilliardsGroup): number[] {
  const start = group === "solid" ? 1 : 9;
  return Array.from({ length: 7 }, (_, i) => start + i);
}

/** 这一杆该先碰哪些球：自己组 / 清组后的 8 号 / 开放台面的所有非 8 号球。 */
export function legalFirstHits(group: BilliardsGroup | null, onEight: boolean): number[] {
  if (onEight) return [8];
  if (group) return groupNumbers(group);
  return [1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 12, 13, 14, 15];
}

export function judgeShot(facts: BilliardsShotFacts): BilliardsVerdict {
  const opponent = other(facts.shooter);
  const eight = facts.potted.find((p) => p.number === 8);
  if (eight || facts.offTable.includes(8)) return eightVerdict(facts, opponent, eight);
  return shotVerdict(facts, opponent);
}

function eightVerdict(
  facts: BilliardsShotFacts,
  opponent: BilliardsSeat,
  eight: BilliardsPot | undefined,
): BilliardsVerdict {
  const shooter = facts.shooter;
  if (facts.offTable.includes(8)) return { kind: "rack", winner: opponent, reason: "eight-off-table" };
  const cueLost = facts.cuePotted || facts.cueOffTable;
  if (facts.breakShot) {
    return cueLost
      ? { kind: "rack", winner: opponent, reason: "eight-break-cue" }
      : { kind: "rack", winner: shooter, reason: "eight-break" };
  }
  if (cueLost) return { kind: "rack", winner: opponent, reason: "eight-cue-same" };
  if (foulOf(facts)) return { kind: "rack", winner: opponent, reason: "eight-with-foul" };
  if (!facts.onEight) return { kind: "rack", winner: opponent, reason: "eight-early" };
  if (facts.calledPocket === null) return { kind: "rack", winner: opponent, reason: "eight-no-call" };
  if (eight?.pocket !== facts.calledPocket) {
    return { kind: "rack", winner: opponent, reason: "eight-wrong-pocket" };
  }
  return { kind: "rack", winner: shooter, reason: "eight-called" };
}

function shotVerdict(facts: BilliardsShotFacts, opponent: BilliardsSeat): BilliardsVerdict {
  const foul = foulOf(facts);
  if (foul) {
    return { kind: "shot", foul, next: opponent, assign: null, ballInHand: true, continue: false };
  }
  // 开球进的球不定组：定组只发生在开球之后、开放台面的第一次合法进球。
  const assign = facts.openTable && !facts.breakShot ? (groupOf(facts.potted[0]?.number ?? 0) ?? null) : null;
  const group = facts.group ?? assign;
  const continueShooting = facts.potted.some((p) => (group ? groupOf(p.number) === group : p.number !== 8));
  return {
    kind: "shot",
    foul: null,
    next: continueShooting ? facts.shooter : opponent,
    assign,
    ballInHand: false,
    continue: continueShooting,
  };
}

function foulOf(facts: BilliardsShotFacts): BilliardsFoul | null {
  if (facts.cuePotted) return "cue-potted";
  if (facts.cueOffTable) return "cue-off-table";
  if (facts.firstHit === null) return "no-contact";
  if (facts.breakShot) return breakFoul(facts);
  if (!legalFirstHits(facts.group, facts.onEight).includes(facts.firstHit)) return "wrong-ball";
  if (facts.offTable.length) return "object-off-table";
  if (!facts.potted.length && !facts.cushionAfterContact) return "no-cushion";
  return null;
}

function breakFoul(facts: BilliardsShotFacts): BilliardsFoul | null {
  if (facts.firstHit !== 1) return "break-first";
  if (facts.potted.length) return null;
  const cushions = new Set(facts.cushionBalls.filter((n) => n !== 0));
  return cushions.size >= 4 ? null : "break-cushion";
}
