import { rankOf, sortCards } from "./cards.ts";
import { beats, parseCombo, type Combo } from "./rules.ts";

/**
 * 托管与「提示」共用的一套候选牌。
 *
 * 只干一件事：给定手牌与上家，列出**能压得住的**候选（按从小到大），没有就空数组。
 * 这里不做任何策略取舍 —— 托管要「最小的那一手」，提示要「列几手让人挑」，两边都选 `findMoves`。
 */
export function findMoves(hand: readonly number[], prev: Combo | null): number[][] {
  if (!prev) return [];
  const groups = byRank(hand);
  const out: number[][] = [];
  const seen = new Set<string>();
  const push = (cards: number[]): void => {
    if (!cards.length) return;
    const combo = parseCombo(cards);
    if (!combo || !beats(combo, prev)) return;
    const key = sortCards(cards).join(",");
    if (seen.has(key)) return;
    seen.add(key);
    out.push(sortCards(cards));
  };

  switch (prev.kind) {
    case "single":
      for (const [rank, cards] of groups) if (rank > prev.rank) push([cards[0]]);
      break;
    case "pair":
      for (const [rank, cards] of groups) if (rank > prev.rank && cards.length >= 2) push(cards.slice(0, 2));
      break;
    case "triple":
      for (const [rank, cards] of groups) if (rank > prev.rank && cards.length >= 3) push(cards.slice(0, 3));
      break;
    case "triple-one":
      for (const [rank, cards] of groups) {
        if (rank <= prev.rank || cards.length < 3) continue;
        const wing = pick(groups, [rank], 1, 1);
        if (wing) push([...cards.slice(0, 3), ...wing]);
      }
      break;
    case "triple-pair":
      for (const [rank, cards] of groups) {
        if (rank <= prev.rank || cards.length < 3) continue;
        const wing = pick(groups, [rank], 1, 2);
        if (wing) push([...cards.slice(0, 3), ...wing]);
      }
      break;
    case "straight": {
      const len = prev.size;
      for (let start = 3; start + len - 1 <= 14; start++) {
        const run = runOf(groups, start, len, 1);
        if (run) push(run);
      }
      break;
    }
    case "pair-chain": {
      const pairs = prev.size / 2;
      for (let start = 3; start + pairs - 1 <= 14; start++) {
        const run = runOf(groups, start, pairs, 2);
        if (run) push(run);
      }
      break;
    }
    case "plane": {
      const triples = prev.size / 3;
      for (let start = 3; start + triples - 1 <= 14; start++) {
        const run = runOf(groups, start, triples, 3);
        if (run) push(run);
      }
      break;
    }
    case "plane-one":
    case "plane-pair": {
      // 机身 k 个连三；带单时 total = 4k，带对时 total = 5k。
      const wings = prev.kind === "plane-one" ? 1 : 2;
      const k = prev.size / (3 + wings);
      for (let start = 3; start + k - 1 <= 14; start++) {
        const body = runOf(groups, start, k, 3);
        if (!body) continue;
        const kick = pick(groups, runRanks(start, k), k, wings);
        if (kick) push([...body, ...kick]);
      }
      break;
    }
    case "four-two":
    case "four-two-pair": {
      const wings = prev.kind === "four-two" ? 1 : 2;
      for (const [rank, cards] of groups) {
        if (cards.length < 4) continue;
        const kick = pick(groups, [rank], 2, wings);
        if (kick) push([...cards, ...kick]);
      }
      break;
    }
    case "bomb":
      for (const [rank, cards] of groups) if (cards.length === 4 && rank > prev.rank) push(cards);
      break;
    case "rocket":
      break;
  }

  // 炸弹与王炸能压一切（除了更大的王炸）。放最后，保证「普通牌优先」。
  if (prev.kind !== "rocket") {
    for (const [rank, cards] of groups) {
      if (cards.length !== 4) continue;
      const bomb = parseCombo(cards);
      if (bomb && bomb.kind === "bomb" && bomb.rank > (prev.kind === "bomb" ? prev.rank : 0)) push(cards);
    }
    if (groups.has(16) && groups.has(17)) push([groups.get(16)![0], groups.get(17)![0]]);
  }

  return out.sort((a, b) => {
    const ca = parseCombo(a)!;
    const cb = parseCombo(b)!;
    // 王炸 > 炸弹 > 其余；同类按点数。
    const weight = (c: Combo): number => (c.kind === "rocket" ? 3 : c.kind === "bomb" ? 2 : 1);
    return weight(ca) - weight(cb) || ca.rank - cb.rank;
  });
}

/** 托管 / 超时：能压就压最小的一手，压不住就 null（不出）。 */
export function suggestMove(hand: readonly number[], prev: Combo | null): number[] | null {
  if (!prev) return hand.length ? [sortCards(hand)[0]] : null;
  return findMoves(hand, prev)[0] ?? null;
}

function byRank(hand: readonly number[]): Map<number, number[]> {
  const groups = new Map<number, number[]>();
  for (const card of [...hand].sort((a, b) => a - b)) {
    const rank = rankOf(card);
    const list = groups.get(rank);
    if (list) list.push(card);
    else groups.set(rank, [card]);
  }
  return groups;
}

function runRanks(start: number, len: number): number[] {
  return Array.from({ length: len }, (_, i) => start + i);
}

/** 连续 `len` 个点数、每个至少 `size` 张，取每个点数的前 `size` 张。 */
function runOf(groups: Map<number, number[]>, start: number, len: number, size: number): number[] | null {
  const cards: number[] = [];
  for (const rank of runRanks(start, len)) {
    const list = groups.get(rank);
    if (!list || list.length < size) return null;
    cards.push(...list.slice(0, size));
  }
  return sortCards(cards);
}

/**
 * 挑带牌：`count` 组、每组 `size` 张，不能从 `exclude` 这些点数的机身里拿。
 * 先挑正好只有 `size` 张的低点数（不拆对子/三张/炸弹），不够再往上借。
 */
function pick(groups: Map<number, number[]>, exclude: readonly number[], count: number, size: number): number[] | null {
  const avail = [...groups.entries()].filter(([rank, cards]) => !exclude.includes(rank) && cards.length >= size);
  const exact = avail.filter(([, cards]) => cards.length === size).sort((a, b) => a[0] - b[0]);
  const loose = avail.filter(([, cards]) => cards.length > size).sort((a, b) => a[0] - b[0]);
  const out: number[] = [];
  for (const [, cards] of [...exact, ...loose]) {
    if (out.length >= count * size) break;
    out.push(...cards.slice(0, size));
  }
  return out.length === count * size ? sortCards(out) : null;
}
