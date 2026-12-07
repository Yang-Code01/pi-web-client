import test from "node:test";
import assert from "node:assert/strict";

const { outgoingExtras, incomingExtras } = await import("../src/message-extras.ts");

const POOL = { tableId: "1234", token: "0123456789abcdef", host: "n-host-01", hostName: "甲" };
const POOL_RESULT = { host: "n-host-01", tableId: "1234", roundId: "r-1", won: true, reason: "black8" };

test("发出去：中八邀请卡与成绩条形状对就原样带上，不认识它们的人看不到任何差别", () => {
  const out = outgoingExtras({ pool: POOL, poolResult: POOL_RESULT });
  assert.deepEqual(out, { pool: POOL, poolResult: POOL_RESULT });
});

test("发出去：中八邀请卡 / 成绩条形状不对就地报错，不能静默退化成一句正文", () => {
  assert.throws(() => outgoingExtras({ pool: { ...POOL, tableId: "12" } }), /中八邀请卡格式不对/);
  assert.throws(() => outgoingExtras({ poolResult: { ...POOL_RESULT, won: 1 } }), /中八成绩格式不对/);
});

test("发出去：斗地主的 game / gameResult 与中八的 pool / poolResult 并列，互不干扰", () => {
  const game = { tableId: "1234", token: "0123456789abcdef", host: "n-host-01" };
  const gameResult = { host: "n-host-01", tableId: "1234", roundId: "r-1", delta: 3 };
  const out = outgoingExtras({ game, gameResult, pool: POOL });
  assert.deepEqual(out, { game, gameResult, pool: POOL });
  assert.throws(() => outgoingExtras({ game, pool: { ...POOL, token: "x" } }), /中八邀请卡格式不对/);
});

test("收进来：坏形状的中八字段降级成普通文本并记一条日志，别的字段照收", () => {
  const logs: string[] = [];
  const out = incomingExtras(
    { pool: { tableId: "12" }, game: { tableId: "1234", token: "0123456789abcdef", host: "n-host-01" } },
    (m) => logs.push(m),
  );
  assert.equal(out.pool, undefined);
  assert.equal(out.game?.tableId, "1234");
  assert.equal(logs.length, 1);
  assert.match(logs[0] ?? "", /中八邀请/);
});

test("收进来：旧版本发来的消息没有 pool / poolResult，形状完全不变", () => {
  const out = incomingExtras({ text: "你好" }, () => assert.fail("不该记日志"));
  assert.deepEqual(out, {});
});

test("收进来：中八成绩条交给挂钩子，斗地主成绩条也交给同一个挂钩子", () => {
  const seen: [unknown, string][] = [];
  const out = incomingExtras(
    { poolResult: POOL_RESULT },
    () => {},
    (payload, from) => seen.push([payload, from]),
    "n-host-01",
  );
  assert.deepEqual(seen, [[POOL_RESULT, "n-host-01"]]);
  assert.deepEqual(out.poolResult, POOL_RESULT);
});
