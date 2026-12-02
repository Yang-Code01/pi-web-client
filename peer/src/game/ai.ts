import { CHAIN_MAX_RANK, RANK_JOKER_BIG, RANK_JOKER_SMALL, rankOf, sortCards } from "./cards.ts";
import { beats, parseCombo, type Combo } from "./rules.ts";

/**
 * 托管与「提示」共用的一套候选牌。
 *
 * 只干一件事：给定手牌与上家，列出**能压得住的**候选（按从小到大），没有就空数组。
 * 这里不做任何策略取舍 —— 托管要「最小的那一手」，提示要「列几手让人挑」，两边都选 `findMoves`。
 */
interface MoveCtx {
  groups: Map<number, number[]>;
  prev: Combo;
  push(cards: number[]): void;
}

/** 同点数、张数够、点数更大：单张 / 对 / 三张 / 炸弹都是这一条。 */
function higherRank(ctx: MoveCtx, size: number): void {
  for (const [rank, cards] of ctx.groups) {
    if (rank > ctx.prev.rank && cards.length >= size) ctx.push(cards.slice(0, size));
  }
}

/** 三带一 / 三带二。 */
function tripleWithWings(ctx: MoveCtx, wingSize: number): void {
  for (const [rank, cards] of ctx.groups) {
    if (rank <= ctx.prev.rank || cards.length < 3) continue;
    const wing = pick(ctx.groups, [rank], 1, wingSize);
    if (wing) ctx.push([...cards.slice(0, 3), ...wing]);
  }
}

/** 顺子 / 连对 / 飞机机身：每档 `perRank` 张的连号。 */
function chain(ctx: MoveCtx, perRank: number): void {
  const len = ctx.prev.size / perRank;
  for (let start = 3; start + len - 1 <= CHAIN_MAX_RANK; start++) {
    const run = runOf(ctx.groups, start, len, perRank);
    if (run) ctx.push(run);
  }
}

/** 飞机带翅膀：机身 k 个连三；带单时 total = 4k，带对时 total = 5k。 */
function planeWithWings(ctx: MoveCtx, wings: number): void {
  const k = ctx.prev.size / (3 + wings);
  for (let start = 3; start + k - 1 <= CHAIN_MAX_RANK; start++) {
    const body = runOf(ctx.groups, start, k, 3);
    if (!body) continue;
    const kick = pick(ctx.groups, runRanks(start, k), k, wings);
    if (kick) ctx.push([...body, ...kick]);
  }
}

/** 四带二 / 四带两对。 */
function fourWithWings(ctx: MoveCtx, wings: number): void {
  for (const [rank, cards] of ctx.groups) {
    if (cards.length < 4) continue;
    const kick = pick(ctx.groups, [rank], 2, wings);
    if (kick) ctx.push([...cards, ...kick]);
  }
}

/** 按上家的牌型分派；王炸不在这张表里（没有能压它的普通牌）。 */
const BY_KIND: Record<Exclude<Combo["kind"], "rocket">, (ctx: MoveCtx) => void> = {
  single: (c) => higherRank(c, 1),
  pair: (c) => higherRank(c, 2),
  triple: (c) => higherRank(c, 3),
  bomb: (c) => higherRank(c, 4),
  "triple-one": (c) => tripleWithWings(c, 1),
  "triple-pair": (c) => tripleWithWings(c, 2),
  straight: (c) => chain(c, 1),
  "pair-chain": (c) => chain(c, 2),
  plane: (c) => chain(c, 3),
  "plane-one": (c) => planeWithWings(c, 1),
  "plane-pair": (c) => planeWithWings(c, 2),
  "four-two": (c) => fourWithWings(c, 1),
  "four-two-pair": (c) => fourWithWings(c, 2),
};

/** 炸弹与王炸能压一切（除了更大的王炸）。放最后，保证「普通牌优先」。 */
function addBombsAndRocket(ctx: MoveCtx): void {
  for (const [, cards] of ctx.groups) {
    if (cards.length !== 4) continue;
    const bomb = parseCombo(cards);
    if (bomb?.kind === "bomb" && bomb.rank > (ctx.prev.kind === "bomb" ? ctx.prev.rank : 0)) ctx.push(cards);
  }
  const smallJoker = ctx.groups.get(RANK_JOKER_SMALL)?.[0];
  const bigJoker = ctx.groups.get(RANK_JOKER_BIG)?.[0];
  if (smallJoker !== undefined && bigJoker !== undefined) ctx.push([smallJoker, bigJoker]);
}

/** 王炸 > 炸弹 > 其余；同类按点数。 */
function weight(combo: Combo): number {
  return combo.kind === "rocket" ? 3 : combo.kind === "bomb" ? 2 : 1;
}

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

  if (prev.kind !== "rocket") {
    const ctx: MoveCtx = { groups, prev, push };
    BY_KIND[prev.kind](ctx);
    addBombsAndRocket(ctx);
  }

  return out.sort((a, b) => {
    const ca = parseCombo(a);
    const cb = parseCombo(b);
    if (!ca || !cb) return 0;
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
/**
 * 挑带牌：`count` 组、每组 `size` 张，不能从 `exclude` 这些点数的机身里拿。
 * 先挑正好只有 `size` 张的低点数（不拆对子/三张/炸弹）；不够再往上借。
 * 带单（`size` 1）时同一个点数可以借多张 —— `333444+55` 这种两单同点是合法牌型，
 * 只按「每个点数一张」挑就永远生成不出来（托管能压的牌变成不出）。
 */
function pick(groups: Map<number, number[]>, exclude: readonly number[], count: number, size: number): number[] | null {
  const need = count * size;
  const ranks = [...groups.entries()]
    .filter(([rank, cards]) => !exclude.includes(rank) && cards.length >= size)
    .sort((a, b) => a[1].length - b[1].length || a[0] - b[0]);
  const out: number[] = [];
  /** 从一个点数里借最多 `n` 张（跳过已经挑过的）。 */
  const take = (cards: number[], n: number) => {
    for (const c of cards) {
      if (out.length >= need || n <= 0) break;
      if (out.includes(c)) continue;
      out.push(c);
      n--;
    }
  };
  for (const [, cards] of ranks) take(cards, size);
  // 还差着就往同一个点数里再借：只有带单允许，同点的两对会被认成四张（不合法）。
  if (size === 1) for (const [, cards] of ranks) take(cards, need);
  return out.length === need ? sortCards(out) : null;
}
