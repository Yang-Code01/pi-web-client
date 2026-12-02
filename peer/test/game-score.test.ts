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

test("明牌 ×2，可叠加；不加倍不影响公共倍数", () => {
  assert.equal(multiplier({ ...plain, reveals: 1 }), 2);
  assert.equal(multiplier({ ...plain, reveals: 2 }), 4);
  assert.equal(multiplier({ ...plain, grabs: 1, reveals: 1, bombs: 1 }), 8);
  assert.equal(multiplier({ ...plain }), 1, "字段缺省不影响旧调用方");
  assert.throws(() => multiplier({ ...plain, reveals: -1 }));
});

test("地主赢：每家一份；农民赢反过来，三人分守恒", () => {
  const landlordWin = settle({ ...plain, grabs: 1 });
  assert.deepEqual(landlordWin, {
    multiplier: 2,
    units: [2, 2],
    landlord: 4,
    farmers: [-2, -2],
    multipliers: { landlord: 2, farmers: [2, 2] },
  });
  assert.equal(landlordWin.landlord + landlordWin.farmers[0] + landlordWin.farmers[1], 0);

  const farmerWin = settle({ ...plain, landlordWin: false, bombs: 1 });
  assert.deepEqual(farmerWin, {
    multiplier: 2,
    units: [2, 2],
    landlord: -4,
    farmers: [2, 2],
    multipliers: { landlord: 2, farmers: [2, 2] },
  });
  assert.equal(farmerWin.landlord + farmerWin.farmers[0] + farmerWin.farmers[1], 0);
});

test("农民单人加倍只放大自己那一对，不影响另一个农民", () => {
  const one = settle({ ...plain, grabs: 1, farmerDoubles: [true, false] });
  assert.deepEqual(one.units, [4, 2]);
  assert.deepEqual(one.farmers, [-4, -2]);
  assert.deepEqual(one.multipliers, { landlord: 2, farmers: [4, 2] }, "地主实收也按那对的分算");
  assert.equal(one.landlord, 6, "地主从加倍那家收 4、从另一家收 2");
  assert.equal(one.landlord + one.farmers[0] + one.farmers[1], 0);

  const both = settle({ ...plain, grabs: 1, farmerDoubles: [true, true] });
  assert.deepEqual(both.farmers, [-4, -4]);
  assert.equal(both.landlord, 8);
});

test("地主加倍把自己两对都放大，再叠农民自己的加倍", () => {
  const s = settle({ ...plain, grabs: 1, landlordDouble: true, farmerDoubles: [true, false] });
  assert.equal(s.multiplier, 2, "公共倍数不含任何人的加倍");
  assert.deepEqual(s.units, [8, 4]);
  assert.deepEqual(s.farmers, [-8, -4]);
  assert.deepEqual(s.multipliers, { landlord: 4, farmers: [8, 4] }, "农民自己的倍数也要算上地主加倍");
  assert.equal(s.landlord, 12);
  assert.equal(s.landlord + s.farmers[0] + s.farmers[1], 0);
});

test("春天与反春不可能同时成立；负数输入是调用方 bug", () => {
  assert.throws(() => multiplier({ ...plain, spring: true, antiSpring: true }));
  assert.throws(() => multiplier({ ...plain, grabs: -1 }));
  assert.throws(() => multiplier({ ...plain, bombs: -2 }));
});
