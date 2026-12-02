/**
 * 结算与倍数（D489）：固定底分 1，倍数 = 抢地主次数 × 炸弹数 × 王炸 × 春天 / 反春。
 *
 * 「倍数」与「分数」分开算：倍数只跟这一局发生了什么有关，分怎么分（地主拿两份、两个农民
 * 各输一份）是 `settle()` 的事。三人的分永远守恒 —— 这条在单测里钉住，它是唯一能一眼看出
 * 「算错了」的性质。
 */

/** 固定底分（不做欢乐豆）：量级只能靠倍数 —— 抢地主 / 加倍 / 明牌 / 炸弹 / 王炸 / 春天。 */
export const BASE_SCORE = 1;

export interface RoundScore {
  /** 地主这一局赢没赢。 */
  landlordWin: boolean;
  /** 抢地主次数（每人最多抢一次，总共 0..3）：每抢一次 ×2。 */
  grabs: number;
  /** 选了「加倍」的人数（0..3）：每选一次 ×2（D501）。 */
  doubles?: number;
  /** 明牌次数（0..3）：每明一次 ×2（D501）。 */
  reveals?: number;
  /** 打出的炸弹个数（含四带二里那个 4？不算 —— 只有真的按炸弹打出去才 ×2）。 */
  bombs: number;
  /** 打出过王炸。 */
  rocket: boolean;
  /** 春天：地主出完时两个农民一张没出。 */
  spring: boolean;
  /** 反春：农民赢，且地主全场只出过一手。 */
  antiSpring: boolean;
}

/**
 * 这一局的倍数。
 *
 * 春天与反春互斥（一个要求地主赢、一个要求地主输），两个都为 true 是调用方的 bug，
 * 直接抛 —— 悄悄按 ×4 算会让一局的分翻倍且没人看得见。
 */
export function multiplier(score: RoundScore): number {
  if (score.spring && score.antiSpring) throw new Error("春天与反春不可能同时成立");
  if (score.grabs < 0 || score.bombs < 0) throw new Error("抢地主次数与炸弹数不能是负数");
  if ((score.doubles ?? 0) < 0 || (score.reveals ?? 0) < 0) throw new Error("加倍与明牌次数不能是负数");
  const grabFactor = 2 ** score.grabs;
  const doubleFactor = 2 ** (score.doubles ?? 0);
  const revealFactor = 2 ** (score.reveals ?? 0);
  const bombFactor = 2 ** score.bombs;
  const rocketFactor = score.rocket ? 2 : 1;
  const springFactor = score.spring || score.antiSpring ? 2 : 1;
  return BASE_SCORE * grabFactor * doubleFactor * revealFactor * bombFactor * rocketFactor * springFactor;
}

export interface Settlement {
  /** 这一局的倍数（含底分）。 */
  multiplier: number;
  /** 一「份」= 倍数。地主赢两份、两个农民各输一份；农民赢则反过来。 */
  unit: number;
  landlord: number;
  farmers: [number, number];
}

/**
 * 结算：地主赢拿两份、两个农民各输一份；农民赢则地主输两份、两个农民各拿一份。
 * 返回值是**这一局的分**，累计（本桌总分、`game/scores.json`）由调用方加。
 */
export function settle(score: RoundScore): Settlement {
  const unit = multiplier(score);
  const landlord = score.landlordWin ? unit * 2 : -unit * 2;
  const farmer = score.landlordWin ? -unit : unit;
  return { multiplier: unit, unit, landlord, farmers: [farmer, farmer] };
}
