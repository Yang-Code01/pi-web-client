import test from "node:test";
import assert from "node:assert/strict";

const { normalizePoolInvite, normalizePoolResult, poolInviteText, poolResultText } =
  await import("../src/game/pool/card.ts");

/** 一张形状合法的邀请卡：桌号 4 位数字、桌令牌 16 位十六进制、房主 nodeId 6–80 位。 */
const INVITE = { tableId: "1234", token: "0123456789abcdef", host: "n-host-01", hostName: "甲" };

test("邀请卡：合法形状原样收下，hostName 去首尾空白", () => {
  assert.deepEqual(normalizePoolInvite({ ...INVITE, hostName: "  甲  " }), INVITE);
});

test("邀请卡：桌号 / 桌令牌 / 房主 nodeId 任一项不合规就整帧丢掉", () => {
  const bad: unknown[] = [
    { ...INVITE, tableId: "123" },
    { ...INVITE, tableId: "12a4" },
    { ...INVITE, token: "0123456789ABCDEF" },
    { ...INVITE, token: "0123456789abcde" },
    { ...INVITE, host: "n" },
    { ...INVITE, host: "有中文" },
    { ...INVITE, tableId: 1234 },
    { ...INVITE, host: null },
    null,
    "1234",
    42,
  ];
  for (const raw of bad) assert.equal(normalizePoolInvite(raw), null, JSON.stringify(raw));
});

test("邀请卡：hostName 可选；空串 / 非字符串等于没写，超长截到 40 字", () => {
  assert.deepEqual(normalizePoolInvite({ tableId: "1234", token: "0123456789abcdef", host: "n-host-01" }), {
    tableId: "1234",
    token: "0123456789abcdef",
    host: "n-host-01",
  });
  assert.equal(normalizePoolInvite({ ...INVITE, hostName: "   " })?.hostName, undefined);
  assert.equal(normalizePoolInvite({ ...INVITE, hostName: 7 })?.hostName, undefined);
  assert.equal(normalizePoolInvite({ ...INVITE, hostName: "x".repeat(60) })?.hostName?.length, 40);
});

test("成绩条：必填四项（host / tableId / roundId / won / reason）任一项不对就整帧丢掉", () => {
  const ok = { host: "n-host-01", tableId: "1234", roundId: "r-1", won: true, reason: "black8" };
  assert.deepEqual(normalizePoolResult(ok), ok);
  const bad: unknown[] = [
    { ...ok, host: "n" },
    { ...ok, tableId: "12" },
    { ...ok, roundId: "" },
    { ...ok, won: 1 },
    { ...ok, won: "true" },
    { ...ok, reason: "" },
    { ...ok, reason: 8 },
    { ...ok, reason: "chaogang" },
    null,
    "r-1",
  ];
  for (const raw of bad) assert.equal(normalizePoolResult(raw), null, JSON.stringify(raw));
});

test("成绩条：reason 只认规格 §6.3 那六种，别的说法一律丢掉", () => {
  const reasons = ["black8", "foul8", "early8", "scratch8", "forfeit", "offline"] as const;
  for (const reason of reasons) {
    const out = normalizePoolResult({ host: "n-host-01", tableId: "1234", roundId: "r-1", won: false, reason });
    assert.equal(out?.reason, reason);
  }
});

test("成绩条：at 可选，只认真数字（Number(null) 是 0，脏帧不能当成「刚发生」）", () => {
  const base = { host: "n-host-01", tableId: "1234", roundId: "r-1", won: true, reason: "black8" };
  assert.equal(normalizePoolResult(base)?.at, undefined);
  assert.equal(normalizePoolResult({ ...base, at: 1_700_000_000_000 })?.at, 1_700_000_000_000);
  assert.equal(normalizePoolResult({ ...base, at: null })?.at, undefined);
  assert.equal(normalizePoolResult({ ...base, at: "1700000000000" })?.at, undefined);
  assert.equal(normalizePoolResult({ ...base, at: Number.NaN })?.at, undefined);
});

test("正文：邀请卡与成绩条给旧版本看的那句文字", () => {
  assert.equal(poolInviteText("甲"), "甲 邀请你来打中八");
  assert.equal(poolInviteText(""), "有人 邀请你来打中八");
  assert.equal(poolResultText(true, "black8"), "中八成绩：赢了（清完自己的球后打进黑八）");
  assert.equal(poolResultText(false, "early8"), "中八成绩：输了（自己的球还没清完就打进了黑八）");
});
