/**
 * 中八提示条文案（#950）：每一种判定结局对上一句话。
 *
 * 期望值都是规格 §3.3 判定表里的原话，逐字写在下面 —— 不从实现里反推。
 */

import assert from "node:assert/strict";
import test from "node:test";

import { foulText, groupText, reasonText, shotNotice } from "../src/peer/pool/pool-hud.ts";

/** 判定结果的骨架：只填与本条测试有关的字段。 */
const V = (o) => ({
  seq: 1,
  by: 0,
  foul: null,
  next: "other",
  winner: null,
  reason: null,
  group: null,
  potted: [],
  off: [],
  firstHit: null,
  ...o,
});

test("三种犯规各一句话", () => {
  assert.equal(foulText("scratch"), "犯规：母球落袋或出台");
  assert.equal(foulText("noHit"), "犯规：母球没碰到任何球");
  assert.equal(foulText("wrongBall"), "犯规：第一下碰到了不该碰的球");
});

test("一局结束的六种原因", () => {
  assert.equal(reasonText("black8"), "清完自己的球后打进黑八");
  assert.equal(reasonText("foul8"), "犯规的那一杆打进黑八");
  assert.equal(reasonText("early8"), "自己的球还没清完就打进了黑八");
  assert.equal(reasonText("scratch8"), "黑八和母球同一杆落袋");
  assert.equal(reasonText("forfeit"), "对手认输");
  assert.equal(reasonText("offline"), "对手掉线超时");
});

test("花色标签", () => {
  assert.equal(groupText("solid"), "全色");
  assert.equal(groupText("stripe"), "花色");
  assert.equal(groupText(null), "未定");
});

test("开球进黑八：重摆重开，不带谁赢", () => {
  const n = shotNotice(V({ next: "rerack" }), "甲");
  assert.equal(n.tone, "info");
  assert.equal(n.text, "开球打进黑八，重摆重开");
});

test("清组后进黑八：击球方赢", () => {
  const n = shotNotice(V({ next: "over", winner: 0, reason: "black8" }), "甲");
  assert.equal(n.tone, "good");
  assert.equal(n.text, "甲：清完自己的球后打进黑八");
});

test("黑八输的三种：都带击球方名字，都算坏消息", () => {
  for (const reason of ["foul8", "early8", "scratch8"]) {
    const n = shotNotice(V({ next: "over", winner: 1, reason }), "甲");
    assert.equal(n.tone, "bad", reason);
    assert.ok(n.text.startsWith("甲："), `${reason} → ${n.text}`);
  }
  assert.equal(shotNotice(V({ next: "over", winner: 1, reason: "foul8" }), "甲").text, "甲：犯规的那一杆打进黑八");
  assert.equal(
    shotNotice(V({ next: "over", winner: 1, reason: "early8" }), "甲").text,
    "甲：自己的球还没清完就打进了黑八",
  );
  assert.equal(shotNotice(V({ next: "over", winner: 1, reason: "scratch8" }), "甲").text, "甲：黑八和母球同一杆落袋");
});

test("犯规：对手得自由球", () => {
  const n = shotNotice(V({ foul: "scratch" }), "甲");
  assert.equal(n.tone, "bad");
  assert.equal(n.text, "甲：犯规：母球落袋或出台，对手得自由球");
});

test("第一颗进球定花色：继续打", () => {
  assert.equal(shotNotice(V({ group: "solid", next: "same" }), "甲").text, "甲：定了全色，继续打");
  assert.equal(shotNotice(V({ group: "stripe", next: "same" }), "甲").text, "甲：定了花色，继续打");
  assert.equal(shotNotice(V({ group: "solid", next: "same" }), "甲").tone, "good");
});

test("进了自己的球继续打 / 没进换手", () => {
  const keep = shotNotice(V({ next: "same" }), "甲");
  assert.equal(keep.tone, "good");
  assert.equal(keep.text, "甲：进了自己的球，继续打");

  const pass = shotNotice(V({ next: "other" }), "甲");
  assert.equal(pass.tone, "info");
  assert.equal(pass.text, "甲：这一杆没进球，换手");
});

test("犯规优先于进球：犯规那一杆进了球也报犯规", () => {
  const n = shotNotice(V({ foul: "noHit", next: "other", group: "solid" }), "甲");
  assert.equal(n.tone, "bad");
  assert.ok(n.text.includes("犯规"), n.text);
});

test("昵称里的花括号不会当占位符再展开", () => {
  // `interpolate` 只替换一遍、且只认 params 里的名字，所以昵称里的 `{p1}` 不会被二次展开。
  const n = shotNotice(V({ next: "other" }), "{p1}");
  assert.equal(n.text, "{p1}：这一杆没进球，换手");
});
