import test from "node:test";
import assert from "node:assert/strict";

const { billiardsResultText, inviteText, normalizeInvite, normalizeResult, resultText } =
  await import("../src/game/card.ts");

const BILLIARDS = {
  kind: "billiards",
  host: "node-host",
  tableId: "1234",
  roundId: "a1b2c3d4e5f6",
  winner: 0,
  seat: 1,
  seatNames: ["甲", "乙"],
  score: [2, 1],
  reason: "eight-called",
};

test("斗地主成绩：形状与文案不动（旧帧没有 kind，缺省按斗地主算）", () => {
  const rec = normalizeResult({ host: "node-host", tableId: "1234", roundId: "r1", delta: 12, multiplier: 3 });
  assert.deepEqual(rec, { host: "node-host", tableId: "1234", roundId: "r1", delta: 12, multiplier: 3 });
  assert.equal(resultText(12, 3), "斗地主成绩：+12（3 倍）");
  assert.equal(resultText(-4, 1), "斗地主成绩：-4（1 倍）");
  const tagged = normalizeResult({ kind: "doudizhu", host: "node-host", tableId: "1234", roundId: "r1", delta: -4 });
  assert.deepEqual(tagged, { host: "node-host", tableId: "1234", roundId: "r1", delta: -4 });
});

test("认不出的 kind 整帧丢掉：不会被当成「一局 0 分斗地主」", () => {
  assert.equal(normalizeResult({ kind: "mahjong", host: "node-host", tableId: "1234", roundId: "r1", delta: 1 }), null);
  // 斗地主成绩缺 delta 仍然无效（旧行为）。
  assert.equal(normalizeResult({ host: "node-host", tableId: "1234", roundId: "r1" }), null);
});

test("中八成绩：解析出座位名 / 比分 / 原因，且没有 delta", () => {
  const rec = normalizeResult(BILLIARDS);
  assert.ok(rec);
  assert.equal(rec.kind, "billiards");
  if (rec.kind !== "billiards") return;
  assert.equal(rec.winner, 0);
  assert.equal(rec.seat, 1);
  assert.deepEqual(rec.seatNames, ["甲", "乙"]);
  assert.deepEqual(rec.score, [2, 1]);
  assert.equal(rec.reason, "eight-called");
  assert.equal("delta" in rec, false, "带 delta 就会被旧客户端当成斗地主成绩，必须没有");
  assert.equal(normalizeResult({ ...BILLIARDS, reason: "left" })?.reason, "left");
  assert.equal(normalizeResult({ ...BILLIARDS, reason: "abandon" })?.reason, "abandon");
});

test("中八成绩：脏字段整帧丢掉（缺座位名 / 比分非整数 / 不认识的结束原因）", () => {
  assert.equal(normalizeResult({ ...BILLIARDS, seatNames: ["甲"] }), null);
  assert.equal(normalizeResult({ ...BILLIARDS, seatNames: ["甲", 2] }), null);
  assert.equal(normalizeResult({ ...BILLIARDS, score: [2, 1.5] }), null);
  assert.equal(normalizeResult({ ...BILLIARDS, score: [-1, 0] }), null);
  assert.equal(normalizeResult({ ...BILLIARDS, reason: "eight-bogus" }), null);
  assert.equal(normalizeResult({ ...BILLIARDS, winner: 2 }), null);
  assert.equal(normalizeResult({ ...BILLIARDS, seat: -1 }), null);
});

test("中八成绩条正文：报分 / 不报分两种说法，按收件人座位排比分", () => {
  assert.equal(billiardsResultText({ ...BILLIARDS, seat: 0, winner: 0, score: [2, 1] }), "中八成绩：你赢了 乙（2:1）");
  assert.equal(billiardsResultText({ ...BILLIARDS, seat: 1, winner: 0, score: [2, 1] }), "中八成绩：你输给 甲（1:2）");
  // 中途离开 / 关桌：比分停在当时那局，只说原因。
  assert.equal(
    billiardsResultText({ ...BILLIARDS, seat: 1, winner: 0, score: [0, 0], reason: "left" }),
    "中八成绩：你输给 甲（对手离开）",
  );
  assert.equal(
    billiardsResultText({ ...BILLIARDS, seat: 0, winner: 1, score: [0, 1], reason: "abandon" }),
    "中八成绩：你输给 乙（你离开了）",
  );
  assert.equal(
    billiardsResultText({ ...BILLIARDS, seat: 1, winner: 1, score: [0, 1], reason: "abandon" }),
    "中八成绩：你赢了 甲（对手离开）",
  );
  // 名字缺了也拼得出来（服务端按座位留空）。
  assert.equal(
    billiardsResultText({ seat: 1, winner: 0, seatNames: ["", ""], score: [2, 0], reason: "eight-early" }),
    "中八成绩：你输给 对方（0:2）",
  );
});

test("邀请卡：kind 缺省是斗地主，中八邀请的正文与卡片都带中八", () => {
  const ddz = normalizeInvite({ tableId: "1234", token: "0123456789abcdef", host: "node-host" });
  assert.equal(ddz?.kind, "doudizhu");
  assert.equal(inviteText("甲"), "甲 邀请你来打斗地主");
  const billiards = normalizeInvite({
    tableId: "1234",
    token: "0123456789abcdef",
    host: "node-host",
    kind: "billiards",
  });
  assert.equal(billiards?.kind, "billiards");
  assert.equal(inviteText("甲", "billiards"), "甲 邀请你来打中八");
  assert.equal(
    normalizeInvite({ tableId: "1234", token: "0123456789abcdef", host: "node-host", kind: "mahjong" }),
    null,
  );
});
