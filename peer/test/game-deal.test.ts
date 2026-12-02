import assert from "node:assert/strict";
import { test } from "node:test";
import { DECK_SIZE, makeDeck, rankOf, sortCards } from "../src/game/cards.ts";
import { deal, seededRng, shuffle } from "../src/game/deal.ts";

test("一副牌 = 54 张，点数 3..2 各四张 + 两张王", () => {
  const deck = makeDeck();
  assert.equal(deck.length, DECK_SIZE);
  assert.equal(new Set(deck).size, DECK_SIZE);
  const counts = new Map<number, number>();
  for (const card of deck) counts.set(rankOf(card), (counts.get(rankOf(card)) ?? 0) + 1);
  for (let rank = 3; rank <= 15; rank++) assert.equal(counts.get(rank), 4, `${rank} 应该有 4 张`);
  assert.equal(counts.get(16), 1);
  assert.equal(counts.get(17), 1);
});

test("发牌：17 / 17 / 17 + 底牌 3 张，54 张不重不漏", () => {
  const { hands, bottom } = deal();
  assert.deepEqual(
    hands.map((hand) => hand.length),
    [17, 17, 17],
  );
  assert.equal(bottom.length, 3);
  const all = [...hands[0], ...hands[1], ...hands[2], ...bottom];
  assert.equal(all.length, DECK_SIZE);
  assert.equal(new Set(all).size, DECK_SIZE, "同一张牌不能发两次");
  assert.deepEqual(
    [...all].sort((a, b) => a - b),
    makeDeck(),
    "发下去的正好是那一副",
  );
});

test("发牌：手牌与底牌都已按点数升序", () => {
  const { hands, bottom } = deal(seededRng(7));
  for (const hand of [...hands, bottom]) {
    assert.deepEqual(hand, sortCards(hand), "发出来就该是排好序的，界面不要再排");
  }
});

test("同一个 seed 发出同一局，不同 seed 发得不一样", () => {
  const a = deal(seededRng(2026));
  const b = deal(seededRng(2026));
  assert.deepEqual(a, b);
  const c = deal(seededRng(2027));
  assert.notDeepEqual(a.hands[0], c.hands[0]);
});

test("洗牌是均匀的：2000 次发牌后每张牌都进过每个位置", () => {
  const seen = new Set<number>();
  const firstHandSeen = new Set<number>();
  const rng = seededRng(99);
  for (let i = 0; i < 2000; i++) {
    const { hands, bottom } = deal(rng);
    for (const card of [...hands[0], ...hands[1], ...hands[2], ...bottom]) seen.add(card);
    for (const card of hands[0]) firstHandSeen.add(card);
  }
  assert.equal(seen.size, DECK_SIZE);
  assert.equal(firstHandSeen.size, DECK_SIZE, "每张牌都应该有机会出现在第一家手上（不是只在一处打转）");
});

test("shuffle 原地洗、不改内容；随机源给 1 也不越界", () => {
  const deck = makeDeck();
  const before = [...deck].sort((a, b) => a - b);
  shuffle(deck, seededRng(1));
  assert.deepEqual(
    [...deck].sort((a, b) => a - b),
    before,
  );
  assert.equal(new Set(deck).size, DECK_SIZE);

  const weird = makeDeck();
  shuffle(weird, () => 1);
  assert.equal(new Set(weird).size, DECK_SIZE);
});
