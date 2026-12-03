/**
 * 自动评审的「轮次与槽位」：轮数怎么夹、第 n 轮归哪一家。
 *
 * 从 `reviewauto.ts` 拆出来的（D518 时那个文件在体积棘轮上，新能力只能先进独立模块）。
 * 这里全是纯函数：不读盘、不认识 AutomaticReview 的状态，单测直接喂数字。
 */

export const MIN_ROUNDS = 2;
export const MAX_ROUNDS_CAP = 30;
export const DEFAULT_MAX_ROUNDS = 10;

export function clampRounds(n: unknown): number {
  const v = Math.floor(Number(n) || 0);
  if (!Number.isFinite(v) || v < MIN_ROUNDS) return DEFAULT_MAX_ROUNDS;
  return Math.min(MAX_ROUNDS_CAP, v);
}

/**
 * 运行中改轮数：不能低于**已经开始的轮次**（那等于改历史），也不能低于双签的 2 轮。
 * 与新起一条时的 `clampRounds` 分开：那边 `1` 要退回默认 10，这边 `1` 是「这一轮结束就停」。
 */
export function clampRoundsForEdit(n: unknown, cur: unknown): number {
  const floor = Math.max(MIN_ROUNDS, Math.floor(Number(cur) || 0));
  const v = Math.floor(Number(n) || 0);
  if (!Number.isFinite(v) || v <= 0) return floor;
  return Math.min(MAX_ROUNDS_CAP, Math.max(floor, v));
}

/** 第 n 轮用哪个槽：A 先，之后交替（D462 第 1 条）。 */
export function slotOf(n: number): "A" | "B" {
  return n % 2 === 1 ? "A" : "B";
}
