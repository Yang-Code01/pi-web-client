import assert from "node:assert/strict";
import { test } from "node:test";
import { BASE_SCORE, multiplier, settle } from "../src/game/score.ts";
import type { RoundScore } from "../src/game/score.ts";

const plain: RoundScore = {
  landlordWin: true,
  grabs: 0,
  bombs: 0,
  rocket: false,
  spring: false,
  antiSpring: false,
};

test("什么都没发生就是底分 1", () => {
  assert.equal(BASE_SCORE, 1);
  assert.equal(multiplier(plain), 1);
});

test("倍数按抢地主 / 加倍 / 明牌 / 炸弹 / 王炸 / 春天叠乘", () => {
  assert.equal(multiplier({ ...plain, grabs: 1 }), 2);
  assert.equal(multiplier({ ...plain, grabs: 3 }), 8);
  assert.equal(multiplier({ ...plain, grabs: 1, bombs: 1 }), 4);
  assert.equal(multiplier({ ...plain, bombs: 2 }), 4);
  assert.equal(multiplier({ ...plain, rocket: true }), 2);
  assert.equal(multiplier({ ...plain, spring: true }), 2);
  assert.equal(multiplier({ ...plain, antiSpring: true }), 2);
  assert.equal(multiplier({ ...plain, grabs: 2, bombs: 1, rocket: true, spring: true }), 32);
});

test("加倍与明牌各 ×2，可叠加；没传就当 0", () => {
  assert.equal(multiplier({ ...plain, doubles: 1 }), 2);
  assert.equal(multiplier({ ...plain, doubles: 3 }), 8);
  assert.equal(multiplier({ ...plain, reveals: 1 }), 2);
  assert.equal(multiplier({ ...plain, doubles: 2, reveals: 1 }), 8);
  assert.equal(multiplier({ ...plain, grabs: 1, doubles: 1, reveals: 1, bombs: 1 }), 16);
  assert.equal(multiplier({ ...plain }), 1, "字段缺省不影响旧调用方");
  assert.throws(() => multiplier({ ...plain, doubles: -1 }));
  assert.throws(() => multiplier({ ...plain, reveals: -1 }));
});

test("地主赢拿两份、两农民各输一份；农民赢反过来，三人分守恒", () => {
  const landlordWin = settle({ ...plain, grabs: 1 });
  assert.deepEqual(landlordWin, { multiplier: 2, unit: 2, landlord: 4, farmers: [-2, -2] });
  assert.equal(landlordWin.landlord + landlordWin.farmers[0] + landlordWin.farmers[1], 0);

  const farmerWin = settle({ ...plain, landlordWin: false, bombs: 1 });
  assert.deepEqual(farmerWin, { multiplier: 2, unit: 2, landlord: -4, farmers: [2, 2] });
  assert.equal(farmerWin.landlord + farmerWin.farmers[0] + farmerWin.farmers[1], 0);
});

test("春天与反春不可能同时成立；负数输入是调用方 bug", () => {
  assert.throws(() => multiplier({ ...plain, spring: true, antiSpring: true }));
  assert.throws(() => multiplier({ ...plain, grabs: -1 }));
  assert.throws(() => multiplier({ ...plain, bombs: -2 }));
});
