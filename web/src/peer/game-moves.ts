import { canPlay } from "../../../peer/src/game/rules.ts";
import { faceOf } from "./game-cards.ts";

/**
 * 领出时的「提示」候选（D509）：把手里能出的牌型列一遍，连点提示就一份一份轮着换。
 *
 * 跟牌时的候选来自 `peer/src/game/ai.ts` 的 `findMoves`（托管用的是同一份）；
 * 领出时它用不上（它要一个「上家」）。两边都只生成**候选**，合不合法仍由 `canPlay()`
 * 那一份规则说了算 —— 这里不重复任何「比大小」的判断。
 */

/** 顺子 / 连对 / 飞机只用到 A：2 与大小王不进这些牌型（与 peer 的 CHAIN_MAX_RANK 同义）。 */
const CHAIN_TOP = 11;

/** 牌面签名的规范形：排序后拼成一行。用于「这一手变没变」的比对与候选去重。 */
export function signature(cards: readonly number[]): string {
  return [...cards].sort((a, b) => a - b).join(",");
}

/** 手牌按点数分组：0..12 是 3..2，13 是王（两张王同档，见 `faceOf`）。 */
type Groups = Map<number, number[]>;

function groupByRank(hand: readonly number[]): Groups {
  const groups: Groups = new Map();
  for (const card of hand) {
    const rank = faceOf(card).rank;
    const list = groups.get(rank);
    if (list) list.push(card);
    else groups.set(rank, [card]);
  }
  return groups;
}

const sizeOf = (g: Groups, rank: number): number => g.get(rank)?.length ?? 0;
const takeOf = (g: Groups, rank: number, n: number): number[] => (g.get(rank) ?? []).slice(0, n);

/** 单张 / 对子 / 三张：每个点数各一份。 */
function sameRankMoves(g: Groups, ranks: readonly number[]): number[][] {
  const out: number[][] = [];
  for (const rank of ranks) {
    for (const n of [1, 2, 3]) if (sizeOf(g, rank) >= n) out.push(takeOf(g, rank, n));
  }
  return out;
}

/** 三带一 / 三带二：每个三张 × 每一种带牌。 */
function tripleWingMoves(g: Groups, ranks: readonly number[]): number[][] {
  const out: number[][] = [];
  for (const rank of ranks) {
    if (sizeOf(g, rank) < 3) continue;
    const three = takeOf(g, rank, 3);
    for (const kick of ranks) {
      if (kick === rank) continue;
      out.push([...three, ...takeOf(g, kick, 1)]);
      if (sizeOf(g, kick) >= 2) out.push([...three, ...takeOf(g, kick, 2)]);
    }
  }
  return out;
}

/** 顺子（每档 1 张、≥5 张）/ 连对（每档 2 张、≥3 对）/ 飞机（每档 3 张、≥2 组）共用一套「连续段」扫描。 */
function chainMoves(g: Groups, ranks: readonly number[], perRank: number, minLen: number): number[][] {
  const out: number[][] = [];
  for (let i = 0; i < ranks.length; i++) {
    for (let len = minLen; i + len <= ranks.length; len++) {
      const seq = ranks.slice(i, i + len);
      // 断了就 break：再长的段也还是断的。
      if (seq[len - 1] - seq[0] !== len - 1) break;
      if (seq.some((rank) => sizeOf(g, rank) < perRank)) break;
      out.push(seq.flatMap((rank) => takeOf(g, rank, perRank)));
    }
  }
  return out;
}

/** 炸弹与王炸：放最后，真要拆的时候才轮到它们。 */
function bombMoves(g: Groups, ranks: readonly number[]): number[][] {
  const out: number[][] = [];
  for (const rank of ranks) if (sizeOf(g, rank) === 4) out.push(takeOf(g, rank, 4));
  const jokers = g.get(13) ?? [];
  if (jokers.length === 2) out.push(jokers);
  return out;
}

export function leadMoves(hand: readonly number[]): number[][] {
  const g = groupByRank(hand);
  const allRanks = [...g.keys()].sort((a, b) => a - b);
  const chainRanks = allRanks.filter((rank) => rank <= CHAIN_TOP);
  const candidates = [
    ...sameRankMoves(g, allRanks),
    ...tripleWingMoves(g, allRanks),
    ...chainMoves(g, chainRanks, 1, 5),
    ...chainMoves(g, chainRanks, 2, 3),
    ...chainMoves(g, chainRanks, 3, 2),
    ...bombMoves(g, allRanks),
  ];
  // 同一手牌可能被两条路都列出来：按签名去重（保序）。
  const seen = new Set<string>();
  return candidates.filter((cards) => {
    if (!cards.length || !canPlay(cards, null)) return false;
    const key = signature(cards);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
