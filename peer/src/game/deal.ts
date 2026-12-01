/**
 * 发牌（D489）：一副 54 张洗开，三家各 17 张、留 3 张底牌。
 *
 * 随机源是注入的 —— 生产用 `Math.random`，probe 与单测用 `seededRng(seed)` 复现同一局。
 * 这里只管牌怎么分下去，不管谁是地主（底牌归谁由 table.ts 在叫抢结束后决定）。
 */

import { makeDeck, sortCards } from "./cards.ts";

export interface Deal {
  /** 三个座位各自的手牌，点数升序。 */
  hands: [number[], number[], number[]];
  /** 底牌 3 张，点数升序。 */
  bottom: number[];
}

/**
 * mulberry32：32 位状态的小 PRNG，够用的地方就够用。
 * 存在的意义是让 probe / 单测钉住「同一个 seed = 同一局」，而不是要多好的随机质量。
 */
export function seededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fisher–Yates。原地洗并返回同一份数组（调用方都是拿刚造好的新牌，不需要拷贝语义）。 */
export function shuffle(deck: number[], rng: () => number): number[] {
  for (let i = deck.length - 1; i > 0; i--) {
    // rng 理论上给 [0,1)；真给个 1 也别越界，夹一下比抛异常合适（发牌不该因为随机源手抖就失败）。
    const j = Math.min(i, Math.floor(rng() * (i + 1)));
    const tmp = deck[i]!;
    deck[i] = deck[j]!;
    deck[j] = tmp;
  }
  return deck;
}

/**
 * 发牌：前 17 / 中 17 / 后 17 给三个座位，最后 3 张是底牌。
 * 手牌与底牌都排好序再交出去 —— 界面直接画，托管 AI 直接读。
 */
export function deal(rng: () => number = Math.random): Deal {
  const deck = shuffle(makeDeck(), rng);
  const hands: [number[], number[], number[]] = [
    sortCards(deck.slice(0, 17)),
    sortCards(deck.slice(17, 34)),
    sortCards(deck.slice(34, 51)),
  ];
  return { hands, bottom: sortCards(deck.slice(51, 54)) };
}
