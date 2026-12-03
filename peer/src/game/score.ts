/**
 * 结算与倍数（D509）：固定底分 1，公共倍数 = 抢地主 × 明牌 × 炸弹 × 王炸 × 春天。
 *
 * 「加倍」不是公共倍数：官方经典规则写明「农民单人加倍倍数只对自己生效，不会影响另一个
 * 农民」（PlayModeRuleCfg3D 的“欢乐经典”结算段）。所以地主与每个农民**各算一对**，一对
 * 的份 = 公共倍数 × 地主加倍 × 这个农民加倍。三人的分仍然永远守恒。
 */

/** 固定底分（不做欢乐豆）：量级只能靠倍数 —— 抢地主 / 加倍 / 明牌 / 炸弹 / 王炸 / 春天。 */
export const BASE_SCORE = 1;

export interface RoundScore {
  /** 地主这一局赢没赢。 */
  landlordWin: boolean;
  /** 抢地主次数（每人最多抢一次，总共 0..3）：每抢一次 ×2。 */
  grabs: number;
  /** 地主自己选了加倍：只放大地主与他这两对上的份。 */
  landlordDouble?: boolean;
  /** 两个农民各自选没选加倍（顺序与 Settlement.farmers 一致），互不影响。 */
  farmerDoubles?: [boolean, boolean];
  /** 明牌次数（0..3）：每明一次全场 ×2（D506）。 */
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
  if ((score.reveals ?? 0) < 0) throw new Error("明牌次数不能是负数");
  const grabFactor = 2 ** score.grabs;
  const revealFactor = 2 ** (score.reveals ?? 0);
  const bombFactor = 2 ** score.bombs;
  const rocketFactor = score.rocket ? 2 : 1;
  const springFactor = score.spring || score.antiSpring ? 2 : 1;
  return BASE_SCORE * grabFactor * revealFactor * bombFactor * rocketFactor * springFactor;
}

export interface Settlement {
  /** 这一局的公共倍数（含底分，不含任何人的个人加倍）。 */
  multiplier: number;
  /** 地主与两个农民各成一对，两对各自的份（已含双方的个人加倍）。 */
  units: [number, number];
  landlord: number;
  farmers: [number, number];
  /** 每个人自己这一局的实收/实付倍数：地主 = 公共 × 地主加倍；农民 = 公共 × 地主加倍 × 本人加倍。 */
  multipliers: { landlord: number; farmers: [number, number] };
}

/**
 * 结算：地主赢从每个农民各拿一份、输给每个农民各一份；农民赢则反过来。
 * 两对的份可以不同（农民只在本人加倍时放大自己那一对），但两对之和就是地主的收支，
 * 所以三人的分永远守恒。
 * 返回值是**这一局的分**，累计（本桌总分、`game/scores.json`）由调用方加。
 */
export function settle(score: RoundScore): Settlement {
  const base = multiplier(score);
  const landlordFactor = score.landlordDouble ? 2 : 1;
  const farmerDoubles = score.farmerDoubles ?? [false, false];
  const units: [number, number] = [
    base * landlordFactor * (farmerDoubles[0] ? 2 : 1),
    base * landlordFactor * (farmerDoubles[1] ? 2 : 1),
  ];
  const sign = score.landlordWin ? 1 : -1;
  return {
    multiplier: base,
    units,
    landlord: sign * (units[0] + units[1]),
    farmers: [-sign * units[0], -sign * units[1]],
    multipliers: { landlord: base * landlordFactor, farmers: units },
  };
}
