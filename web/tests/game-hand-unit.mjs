/**
 * 手牌展示顺序的单测（`node --experimental-strip-types --test web/tests/game-hand-unit.mjs`）。
 *
 * 2026-12-03 的手感单：「排序很垃圾」。这里把口径钉死 —— **点数降序**（大王 / 小王 → 2 → 3），
 * 同点数按牌 id（♠ ♥ ♣ ♦）。服务端下发的是升序（给托管 AI 用），页面这一侧自己翻过来，
 * 两边别混着用：规则不该被展示顺序影响。
 */
import assert from "node:assert/strict";
import test from "node:test";

import { cardOf, rankOf } from "../../peer/src/game/cards.ts";
import { handOrder } from "../src/peer/game-hand.ts";

const BIG = 53;
const SMALL = 52;

test("点数降序：王 → 2 → A → 3", () => {
  const cards = [cardOf(3), cardOf(15), cardOf(14), SMALL, BIG];
  assert.deepEqual(handOrder(cards), [BIG, SMALL, cardOf(15), cardOf(14), cardOf(3)]);
});

test("同点数按牌 id：♠ ♥ ♣ ♦", () => {
  const same = [cardOf(6, 3), cardOf(6, 0), cardOf(6, 2), cardOf(6, 1)];
  assert.deepEqual(handOrder(same), [cardOf(6, 0), cardOf(6, 1), cardOf(6, 2), cardOf(6, 3)]);
});

test("345667 这种牌排出来是 7 6 6 5 4 3：同点数相邻，顺子照样连得起来", () => {
  const cards = [cardOf(3), cardOf(4), cardOf(5), cardOf(6), cardOf(6, 1), cardOf(7)];
  const got = handOrder(cards).map((c) => rankOf(c));
  assert.deepEqual(got, [7, 6, 6, 5, 4, 3]);
});

test("不改原数组（快照里的 hand 还要给别处用）", () => {
  const cards = [cardOf(4), cardOf(9)];
  const copy = [...cards];
  handOrder(cards);
  assert.deepEqual(cards, copy);
});

test("整副牌排完是严格降序", () => {
  const deck = [...Array(54).keys()];
  const ranks = handOrder(deck).map((c) => rankOf(c));
  for (let i = 1; i < ranks.length; i++) assert.ok(ranks[i - 1] >= ranks[i], `第 ${i} 张没降序`);
  assert.equal(ranks[0], 17);
  assert.equal(ranks[ranks.length - 1], 3);
});
