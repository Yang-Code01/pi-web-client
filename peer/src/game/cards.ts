/**
 * 一副 54 张牌的表示（D488 / D489）。
 *
 * 牌就是 0..53 的整数 id：0-51 是 3..2 的四门花色（`(rank-3)*4 + 花色`），
 * 52 是小王、53 是大王。**规则只认点数**，花色不参与任何判断 —— 这里不导出花色表，
 * 免得以后有人拿花色写规则（斗地主里花色没有任何语义，唯一的差别是「同一张牌」）。
 *
 * 点数用 3..15 表示 3..2，16 = 小王，17 = 大王，所以比大小就是比数值。
 */

export const DECK_SIZE = 54;

/** 小王、大王。它们是单独的点数，不进顺子 / 连对 / 飞机（`STRAIGHT_MAX_RANK`）。 */
export const RANK_JOKER_SMALL = 16;
export const RANK_JOKER_BIG = 17;

/** 最大普通点数：2。 */
export const MAX_RANK = 15;

/** 顺子 / 连对 / 飞机能用到的最大点数：A。2 与王不进这些牌型（D489）。 */
export const CHAIN_MAX_RANK = 14;

/** 张点数：0..53 → 3..17。越界的 id 直接抛，宁可炸在状态机入口，也别往下算出一个假牌型。 */
export function rankOf(card: number): number {
  if (!Number.isInteger(card) || card < 0 || card >= DECK_SIZE) {
    throw new RangeError(`不是一张牌：${card}`);
  }
  if (card === 52) return RANK_JOKER_SMALL;
  if (card === 53) return RANK_JOKER_BIG;
  return 3 + Math.floor(card / 4);
}

/** 反过来：点数 + 第几张（0..3）→ 牌 id。发牌、测试造牌都走它，免得两边各写一套算式。 */
export function cardOf(rank: number, copy = 0): number {
  if (rank === RANK_JOKER_SMALL) return 52;
  if (rank === RANK_JOKER_BIG) return 53;
  if (!Number.isInteger(rank) || rank < 3 || rank > MAX_RANK) throw new RangeError(`不是点数：${rank}`);
  if (!Number.isInteger(copy) || copy < 0 || copy > 3) throw new RangeError(`同位牌只有 4 张：${copy}`);
  return (rank - 3) * 4 + copy;
}

/** 一副完整的牌，点数从 3 排到大王。洗牌是 deal.ts 的事，这里不给顺序任何含义。 */
export function makeDeck(): number[] {
  return Array.from({ length: DECK_SIZE }, (_, i) => i);
}

/** 点数升序，同点数按 id：手牌、候选牌、state 下发都按这个顺序，前端不用再排一次。 */
export function sortCards(cards: readonly number[]): number[] {
  return [...cards].sort((a, b) => rankOf(a) - rankOf(b) || a - b);
}

const LABELS = ["3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A", "2", "小王", "大王"];

/** 点数的显示名（3..17）。报错信息、probe 日志、前端候选牌都用同一份，别各写一遍。 */
export function rankLabel(rank: number): string {
  return LABELS[rank - 3] ?? String(rank);
}

/** 一串牌的显示名，例如 `3 3 4 5 王`。只用于日志与断言信息。 */
export function cardsLabel(cards: readonly number[]): string {
  return cards.map((card) => rankLabel(rankOf(card))).join(" ");
}
