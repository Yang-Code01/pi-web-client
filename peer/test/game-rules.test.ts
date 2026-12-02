import assert from "node:assert/strict";
import { test } from "node:test";
import { cardOf } from "../src/game/cards.ts";
import { beats, canPlay, comboText, parseCombo } from "../src/game/rules.ts";
import type { Combo } from "../src/game/rules.ts";

// 造牌：按点数给，同一个点数重复几次就自动取第 0/1/2/3 张，保证手上不会出现同一张牌两次。
function make(...ranks: number[]): number[] {
  const used = new Map<number, number>();
  return ranks.map((rank) => {
    const copy = used.get(rank) ?? 0;
    used.set(rank, copy + 1);
    return cardOf(rank, copy);
  });
}

function kind(cards: number[]): string {
  return parseCombo(cards)?.kind ?? "拒绝";
}

function must(cards: number[]): Combo {
  const combo = parseCombo(cards);
  assert.ok(combo, `这手牌应该认得出：${cards.join(",")}`);
  return combo;
}

test("单 / 对 / 三 / 三带一 / 三带二：张数与带牌都不设限", () => {
  assert.equal(kind(make(3)), "single");
  assert.equal(kind(make(15)), "single"); // 2 可以单出
  assert.equal(kind(make(17)), "single"); // 大王可以单出
  assert.equal(kind(make(15, 15)), "pair");
  assert.equal(kind(make(3, 3, 3)), "triple");
  assert.equal(kind(make(3, 3, 3, 17)), "triple-one"); // 能带王
  assert.equal(kind(make(3, 3, 3, 15, 15)), "triple-pair"); // 能带一对 2
});

test("顺子：≥5 张、连号、不含 2 与王", () => {
  assert.equal(kind(make(3, 4, 5, 6, 7)), "straight");
  assert.equal(kind(make(10, 11, 12, 13, 14)), "straight"); // 10-A
  assert.equal(kind(make(3, 4, 5, 6, 7, 8)), "straight");
  assert.equal(must(make(3, 4, 5, 6, 7)).rank, 7, "顺子比的是最大的那一张");
  assert.equal(must(make(3, 4, 5, 6, 7)).chain, 5);

  assert.equal(kind(make(3, 4, 5, 6)), "拒绝", "4 张连号不是顺子");
  assert.equal(kind(make(3, 4, 5, 7, 8)), "拒绝", "不连号");
  assert.equal(kind(make(11, 12, 13, 14, 15)), "拒绝", "2 不进顺子");
  assert.equal(kind(make(12, 13, 14, 16, 17)), "拒绝", "王不进顺子");
});

test("连对：≥3 对、连号、不含 2 与王", () => {
  assert.equal(kind(make(3, 3, 4, 4, 5, 5)), "pair-chain");
  assert.equal(kind(make(3, 3, 4, 4, 5, 5, 6, 6)), "pair-chain");
  assert.equal(must(make(3, 3, 4, 4, 5, 5)).rank, 5);
  assert.equal(must(make(3, 3, 4, 4, 5, 5)).chain, 3);

  assert.equal(kind(make(3, 3, 4, 4)), "拒绝", "两对不够");
  assert.equal(kind(make(3, 3, 4, 4, 6, 6)), "拒绝", "不连号");
  assert.equal(kind(make(13, 13, 14, 14, 15, 15)), "拒绝", "2 不进连对");
});

test("飞机：≥2 组连三，不带 / 带等量单 / 带等量对", () => {
  assert.equal(kind(make(3, 3, 3, 4, 4, 4)), "plane");
  assert.equal(kind(make(3, 3, 3, 4, 4, 4, 5, 5, 5)), "plane");
  assert.equal(must(make(3, 3, 3, 4, 4, 4)).chain, 2);

  assert.equal(kind(make(3, 3, 3, 4, 4, 4, 7, 8)), "plane-one");
  assert.equal(kind(make(3, 3, 3, 4, 4, 4, 15, 15)), "plane-one", "带单可以带一对 2（拆成两张单）");
  assert.equal(kind(make(3, 3, 3, 4, 4, 4, 16, 17)), "plane-one", "带单可以带王");
  assert.equal(kind(make(3, 3, 3, 4, 4, 4, 5, 5, 5, 7, 8, 9)), "plane-one", "3 组飞机带 3 张单");

  assert.equal(kind(make(3, 3, 3, 4, 4, 4, 7, 7, 8, 8)), "plane-pair");
  assert.equal(kind(make(3, 3, 3, 4, 4, 4, 5, 5, 5, 7, 7, 8, 8, 9, 9)), "plane-pair");

  assert.equal(kind(make(3, 3, 3, 5, 5, 5)), "拒绝", "两组三张不连号");
  assert.equal(kind(make(3, 3, 3, 4, 4, 4, 7)), "拒绝", "翅膀数量不对");
  assert.equal(kind(make(3, 3, 3, 4, 4, 4, 7, 8, 9)), "拒绝", "两组飞机只能带 2 张，不是 3 张");
  assert.equal(kind(make(3, 3, 3, 4, 4, 4, 13, 13, 12, 12)), "plane-pair", "带对可以是 2 与 K");
  assert.equal(kind(make(3, 3, 3, 4, 4, 4, 7, 8, 9, 10)), "拒绝", "带对必须真是对子");
});

test("四带二 / 四带两对 / 炸弹 / 王炸", () => {
  assert.equal(kind(make(3, 3, 3, 3)), "bomb");
  assert.equal(kind(make(3, 3, 3, 3, 7, 8)), "four-two");
  assert.equal(kind(make(3, 3, 3, 3, 7, 7)), "four-two", "带两张一样的也算四带二（两张单）");
  assert.equal(kind(make(3, 3, 3, 3, 7, 7, 8, 8)), "four-two-pair");
  assert.equal(kind(make(16, 17)), "rocket");
  assert.equal(must(make(16, 17)).rank, 17);

  assert.equal(kind(make(3, 3, 3, 3, 7)), "拒绝", "四带一不存在");
  assert.equal(kind(make(3, 3, 3, 3, 7, 8, 9)), "拒绝", "四带三不存在");
  assert.equal(kind(make(3, 3, 3, 3, 7, 8, 9, 10)), "拒绝", "四带两对必须是两对");
  assert.equal(kind(make(16, 16)), "拒绝", "小王只有一张");
});

test("认不出就返回 null：空手、重复牌、越界、四张不同", () => {
  assert.equal(parseCombo([]), null);
  assert.equal(parseCombo([12, 12]), null, "同一张牌不能出现两次");
  assert.equal(parseCombo([-1]), null);
  assert.equal(parseCombo([54]), null);
  assert.equal(parseCombo([3.5]), null);
  assert.equal(kind(make(3, 4, 5, 6)), "拒绝");
  assert.equal(kind(make(7, 7, 7, 7, 8)), "拒绝");
  assert.equal(kind(make(7, 7, 7, 3, 3, 3)), "拒绝", "不连号的两组三张不是任何牌型");
});

test("比大小：同型同张数比点数，王炸 > 炸弹 > 普通牌型", () => {
  const single7 = must(make(7));
  const pair7 = must(make(7, 7));

  assert.equal(beats(must(make(8)), single7), true);
  assert.equal(beats(single7, must(make(8))), false);
  assert.equal(beats(single7, single7), false, "一样大压不住");
  assert.equal(beats(pair7, single7), false, "不同型不互压");
  assert.equal(beats(must(make(8, 8)), pair7), true);

  assert.equal(beats(must(make(3, 3, 3, 3)), must(make(15))), true, "炸弹压单张");
  assert.equal(beats(must(make(3, 3, 3, 3)), must(make(15, 15, 15, 15))), false);
  assert.equal(beats(must(make(4, 4, 4, 4)), must(make(3, 3, 3, 3))), true, "炸弹之间比点数");
  assert.equal(beats(must(make(16, 17)), must(make(15, 15, 15, 15))), true, "王炸压炸弹");
  assert.equal(beats(must(make(16, 17)), must(make(16, 17))), false, "王炸不能压王炸");
  assert.equal(beats(must(make(3, 3, 3, 3)), must(make(3, 3, 3, 3))), false);
});

test("比大小：顺子/连对/飞机要张数相同才比", () => {
  assert.equal(beats(must(make(4, 5, 6, 7, 8)), must(make(3, 4, 5, 6, 7))), true);
  assert.equal(beats(must(make(4, 5, 6, 7, 8, 9)), must(make(3, 4, 5, 6, 7))), false, "6 张顺子压不了 5 张顺子");
  assert.equal(beats(must(make(4, 4, 5, 5, 6, 6)), must(make(3, 3, 4, 4, 5, 5))), true);
  assert.equal(
    beats(must(make(5, 5, 5, 6, 6, 6, 9, 9)), must(make(3, 3, 3, 4, 4, 4, 7, 8))),
    true,
    "飞机带单比主体点数",
  );
  assert.equal(
    beats(must(make(3, 3, 3, 4, 4, 4, 9, 9)), must(make(3, 3, 3, 4, 4, 4, 7, 8))),
    false,
    "一样的飞机压不住",
  );
});

test("比大小有传递性：单张 5 < 6 < 7，三带一 < 炸弹 < 王炸", () => {
  const s5 = must(make(5));
  const s6 = must(make(6));
  const s7 = must(make(7));
  assert.equal(beats(s6, s5), true);
  assert.equal(beats(s7, s6), true);
  assert.equal(beats(s7, s5), true);

  const t1 = must(make(9, 9, 9, 3));
  const bomb = must(make(4, 4, 4, 4));
  const rocket = must(make(16, 17));
  assert.equal(beats(bomb, t1), true);
  assert.equal(beats(rocket, bomb), true);
  assert.equal(beats(rocket, t1), true);
});

test("canPlay：领出什么都行，压牌要压得住", () => {
  assert.ok(canPlay(make(3, 4, 5, 6, 7), null), "领出顺子");
  assert.ok(canPlay(make(3), null), "领出单张");
  assert.equal(canPlay(make(3, 4, 5, 6), null), null, "不合法牌型领出也不行");
  assert.ok(canPlay(make(9), must(make(8))));
  assert.equal(canPlay(make(7), must(make(8))), null);
  assert.equal(canPlay(make(3, 3, 3, 3), must(make(15, 15, 15, 15))), null, "小炸弹压不了大炸弹");
});

test("comboText：出错时那句话能看懂", () => {
  assert.match(comboText(must(make(3, 4, 5, 6, 7))), /顺子.*5.*5/);
  assert.match(comboText(must(make(3, 3, 3, 4, 4, 4, 7, 8))), /飞机带单/);
});
