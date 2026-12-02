/**
 * 斗地主的牌型与比大小（D489）。纯函数，不认识牌桌、不认识网络 —— 状态机（table.ts）与
 * 贪心 AI（ai.ts）都只在它上面搭。
 *
 * 牌型就这些：单 / 对 / 三 / 三带一 / 三带二 / 顺子（≥5 张）/ 连对（≥3 对）/
 * 飞机（≥2 组连三，可带等量单或对）/ 四带二（单或对）/ 炸弹 / 王炸。
 * 领出不能「不出」；压牌要么同型同张数更大，要么炸弹 / 王炸 —— 判断全在 `beats()`。
 */

import { CHAIN_MAX_RANK, DECK_SIZE, cardsLabel, rankOf } from "./cards.ts";

export type ComboKind =
  | "single"
  | "pair"
  | "triple"
  | "triple-one"
  | "triple-pair"
  | "straight"
  | "pair-chain"
  | "plane"
  | "plane-one"
  | "plane-pair"
  | "four-two"
  | "four-two-pair"
  | "bomb"
  | "rocket";

export interface Combo {
  kind: ComboKind;
  /** 主牌点数：单/对/三/炸弹取那一张，顺子与连对与飞机取**最高**的那一组。比大小只看它。 */
  rank: number;
  /** 张数。同型之间还要张数相同才能比（顺子长度不同、四带二与四带两对都不互压）。 */
  size: number;
  /** 连的组数：顺子 = 张数，连对 = 对数，飞机 = 三张组数；其余牌型恒为 1。 */
  chain: number;
}

const KIND_LABEL: Record<ComboKind, string> = {
  single: "单张",
  pair: "对子",
  triple: "三张",
  "triple-one": "三带一",
  "triple-pair": "三带二",
  straight: "顺子",
  "pair-chain": "连对",
  plane: "飞机",
  "plane-one": "飞机带单",
  "plane-pair": "飞机带对",
  "four-two": "四带二",
  "four-two-pair": "四带两对",
  bomb: "炸弹",
  rocket: "王炸",
};

export function comboName(kind: ComboKind): string {
  return KIND_LABEL[kind];
}

function combo(kind: ComboKind, rank: number, size: number, chain = 1): Combo {
  return { kind, rank, size, chain };
}

/** [点数, 张数]，按点数升序。 */
type Tally = [number, number][];

function tally(cards: readonly number[]): Tally {
  const counts = new Map<number, number>();
  for (const card of cards) {
    const rank = rankOf(card);
    counts.set(rank, (counts.get(rank) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => a[0] - b[0]);
}

function consecutive(ranks: readonly number[]): boolean {
  for (let i = 1; i < ranks.length; i++) {
    if (ranks[i] !== ranks[i - 1] + 1) return false;
  }
  return true;
}

/**
 * 认一手牌。认不出就是 `null`（不是抛异常）：玩家点错、AI 托管的候选、网络上来的脏 act
 * 都走这里，用 `null` 一条路统一处理。
 *
 * 段位划分严格按 D489：顺子 / 连对 / 飞机里的牌**不能含 2 与王**；三带一 / 三带二 / 四带二
 * 的带牌不设限（可以带 2、可以带王）。
 */
/** 一张牌合法吗：0..53 的整数。 */
function isCard(card: unknown): card is number {
  return typeof card === "number" && Number.isInteger(card) && card >= 0 && card < DECK_SIZE;
}

/** 王炸：两张王。 */
function rocketCombo(groups: Tally, n: number): Combo | null {
  const ranks = groups.map(([rank]) => rank);
  if (n === 2 && ranks.length === 2 && ranks[0] === 16 && ranks[1] === 17) return combo("rocket", 17, 2);
  return null;
}

/** 单张 / 对 / 三 / 炸弹：全是一个点数。 */
function sameRankCombo(groups: Tally, n: number): Combo | null {
  if (groups.length !== 1) return null;
  const rank = groups[0][0];
  if (n === 1) return combo("single", rank, 1);
  if (n === 2) return combo("pair", rank, 2);
  if (n === 3) return combo("triple", rank, 3);
  if (n === 4) return combo("bomb", rank, 4);
  return null;
}

/** 三带一 / 三带二：一个 3 加一个 1 / 一个 2。 */
function tripleWingCombo(groups: Tally, n: number): Combo | null {
  if (groups.length !== 2) return null;
  const three = groups.find(([, count]) => count === 3);
  if (!three) return null;
  if (n === 4 && groups.some(([, count]) => count === 1)) return combo("triple-one", three[0], 4);
  if (n === 5 && groups.some(([, count]) => count === 2)) return combo("triple-pair", three[0], 5);
  return null;
}

/** 顺子（每样一张）/ 连对（每样两张）：连号、最高不超过 A。 */
function chainCombo(groups: Tally, n: number): Combo | null {
  const ranks = groups.map(([rank]) => rank);
  const top = ranks[ranks.length - 1];
  if (top > CHAIN_MAX_RANK || !consecutive(ranks)) return null;
  if (n >= 5 && groups.every(([, count]) => count === 1)) return combo("straight", top, n, n);
  if (n >= 6 && ranks.length >= 3 && groups.every(([, count]) => count === 2)) {
    return combo("pair-chain", top, n, ranks.length);
  }
  return null;
}

/** 四带二（6 张）/ 四带两对（8 张）：主体一个 4，带牌不设限（两对必须是两个对子）。 */
function fourWingCombo(groups: Tally, cards: readonly number[]): Combo | null {
  const n = cards.length;
  const four = groups.find(([, count]) => count === 4);
  if (!four || (n !== 6 && n !== 8)) return null;
  const wings = cards.filter((card) => rankOf(card) !== four[0]);
  if (n === 6) return wings.length === 2 ? combo("four-two", four[0], 6) : null;
  const wingGroups = tally(wings);
  const twoPairs = wings.length === 4 && wingGroups.length === 2 && wingGroups.every(([, count]) => count === 2);
  return twoPairs ? combo("four-two-pair", four[0], 8) : null;
}

/**
 * 认一手牌。认不出就是 `null`（不是抛异常）：玩家点错、AI 托管的候选、网络上来的脏 act
 * 都走这里，用 `null` 一条路统一处理。
 *
 * 段位划分严格按 D489：顺子 / 连对 / 飞机里的牌**不能含 2 与王**；三带一 / 三带二 / 四带二
 * 的带牌不设限（可以带 2、可以带王）。
 */
export function parseCombo(cards: readonly number[]): Combo | null {
  if (!Array.isArray(cards) || cards.length === 0) return null;
  // Array.isArray 会把 readonly number[] 收窄成 any[]，这里另起一个名字拿回正经类型。
  const list: readonly number[] = cards;
  if (!list.every(isCard)) return null;
  if (new Set(list).size !== list.length) return null; // 同一张牌出现两次：手上不可能有，直接不认

  const groups = tally(list);
  const n = list.length;
  const tripleRanks = groups
    .filter(([, count]) => count === 3)
    .map(([rank]) => rank)
    .filter((rank) => rank <= CHAIN_MAX_RANK);
  return (
    rocketCombo(groups, n) ??
    sameRankCombo(groups, n) ??
    tripleWingCombo(groups, n) ??
    chainCombo(groups, n) ??
    findPlane(tripleRanks, list, n) ??
    fourWingCombo(groups, list)
  );
}

/**
 * 在一串「三张」的点数里找飞机。同一串里最长的那一段优先（4 组连三就是 4 组飞机，
 * 不是「3 组飞机 + 3 张翅膀」）；张数对不上的解释一律不认。
 */
/** 飞机的三种翅膀：不带（3k）、带 k 张单（4k）、带 k 对（5k）。 */
function planeShape(top: number, k: number, size: number, wings: number[]): Combo | null {
  // 带单的 k 张不设限 —— 可以带 2、可以带王、两对拆成两张单也行；带对必须真是 k 个对子。
  if (size === k * 3 && wings.length === 0) return combo("plane", top, size, k);
  if (size === k * 4 && wings.length === k) return combo("plane-one", top, size, k);
  if (size !== k * 5 || wings.length !== k * 2) return null;
  const wingGroups = tally(wings);
  if (wingGroups.length !== k || !wingGroups.every(([, count]) => count === 2)) return null;
  return combo("plane-pair", top, size, k);
}

/** 把点数串切成「连续段」。 */
function runsOf(ranks: readonly number[]): number[][] {
  const runs: number[][] = [];
  let run: number[] = [];
  for (const rank of ranks) {
    if (run.length === 0 || rank === run[run.length - 1] + 1) run.push(rank);
    else {
      runs.push(run);
      run = [rank];
    }
  }
  if (run.length > 0) runs.push(run);
  return runs;
}

/**
 * 在一串「三张」的点数里找飞机。同一串里最长的那一段优先（4 组连三就是 4 组飞机，
 * 不是「3 组飞机 + 3 张翅膀」）；张数对不上的解释一律不认。
 */
function findPlane(tripleRanks: readonly number[], cards: readonly number[], size: number): Combo | null {
  for (const ranks of runsOf(tripleRanks)) {
    for (let k = ranks.length; k >= 2; k--) {
      for (let start = 0; start + k <= ranks.length; start++) {
        const body = new Set(ranks.slice(start, start + k));
        const wings = cards.filter((card) => !body.has(rankOf(card)));
        const shape = planeShape(ranks[start + k - 1], k, size, wings);
        if (shape) return shape;
      }
    }
  }
  return null;
}

/**
 * `next` 能不能压 `prev`。`prev === null` 表示领出（任何合法牌型都行，由 `parseCombo` 管）。
 *
 * 规则：王炸压一切；炸弹压一切非炸弹（炸弹之间比点数）；其余必须**同型、同张数**、点数更大。
 */
export function beats(next: Combo, prev: Combo): boolean {
  if (next.kind === "rocket") return prev.kind !== "rocket";
  if (prev.kind === "rocket") return false;
  if (next.kind === "bomb") return prev.kind === "bomb" ? next.rank > prev.rank : true;
  if (prev.kind === "bomb") return false;
  if (next.kind !== prev.kind) return false;
  if (next.size !== prev.size) return false;
  return next.rank > prev.rank;
}

/** 状态机与 AI 用的合并判断：认得出、且（领出或压得住）。 */
export function canPlay(cards: readonly number[], prev: Combo | null): Combo | null {
  const next = parseCombo(cards);
  if (!next) return null;
  if (!prev) return next;
  return beats(next, prev) ? next : null;
}

/** 出错时给人的一句话，例如 `飞机带单 3 张`。 */
export function comboText(combo: Combo): string {
  const name = comboName(combo.kind);
  if (combo.chain > 1) return `${name}（${combo.size} 张，${combo.chain} 组）`;
  return `${name}（${combo.size} 张）`;
}

/** 断言信息里带牌面，probe 偶发失败时能一眼看出是哪手牌被判错了。 */
export function describeCards(cards: readonly number[]): string {
  return `${cardsLabel(cards)} => ${parseCombo(cards)?.kind ?? "不合法的牌型"}`;
}
