/**
 * 会话卡「待确认」清不掉的那条账（D156）：`applyPending` / `badgeSession` 的纯函数层。
 *
 * Run: node --experimental-strip-types web/tests/pending-unit.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  applyPending,
  badgeSession,
  localPending,
  pendingNumber,
  pendingTotal,
  shownPending,
  syncPending,
} from "../src/pending.ts";

const s = (id, over = {}) => ({
  id,
  name: id,
  cwd: "f:/x",
  file: null,
  owned: false,
  running: false,
  done: false,
  updatedAt: 0,
  approvals: 0,
  asks: 0,
  ...over,
});

test("提问只加在 asks 上，答完能减回去（别把 ask 记成 approvals）", () => {
  const list = [s("a")];
  applyPending(list, "a", "asks", 1);
  assert.deepEqual([list[0].asks, list[0].approvals], [1, 0]);
  applyPending(list, "a", "asks", -1);
  assert.deepEqual([list[0].asks, list[0].approvals], [0, 0]);
});

test("当前会话也照加照减：切过去再答不会留下一个减不掉的批准", () => {
  const list = [s("a")];
  applyPending(list, "a", "approvals", 1);
  assert.equal(list[0].approvals, 1);
  applyPending(list, "a", "approvals", -1);
  assert.equal(list[0].approvals, 0);
});

test("缺字段按 0 算（磁盘会话老数据没有 asks），计数不会变 NaN 或负数", () => {
  const list = [{ id: "a", approvals: 0 }];
  applyPending(list, "a", "asks", 1);
  assert.equal(list[0].asks, 1);
  applyPending(list, "a", "approvals", -3);
  assert.equal(list[0].approvals, 0);
});

test("不认识的会话：什么都不动，也不报错", () => {
  const list = [s("a")];
  applyPending(list, "gone", "asks", 1);
  assert.deepEqual(list, [s("a")]);
});

test("订阅快照到了：列表里那条换成快照的长度（累加值只是影子）", () => {
  const list = [s("a", { approvals: 3, asks: 9 }), s("b", { approvals: 1 })];
  syncPending(list, "a", { approvals: 0, asks: 0 });
  assert.deepEqual([list[0].approvals, list[0].asks], [0, 0]);
  assert.equal(list[1].approvals, 1, "别的会话不动");
  syncPending(list, "gone", { approvals: 5, asks: 5 });
  assert.equal(list.length, 2);
});

test("画当前会话用本地队列，别的会话读列表里的累加值", () => {
  const row = s("a", { approvals: 1, asks: 0 });
  assert.deepEqual(pick(badgeSession(row, "a", { approvals: 0, asks: 2 })), { approvals: 0, asks: 2 });
  assert.deepEqual(pick(badgeSession(row, "b", { approvals: 0, asks: 2 })), { approvals: 1, asks: 0 });
  assert.deepEqual(pick(badgeSession(row, null, { approvals: 7, asks: 7 })), { approvals: 1, asks: 0 });
  assert.equal(row.approvals, 1, "原对象不许被就地改");
});

function pick(v) {
  return { approvals: v.approvals, asks: v.asks };
}

test("localPending 把本地两份队列折成计数（供 badgeSession / pendingTotal 用）", () => {
  assert.deepEqual(localPending([1, 2], ["a"]), { approvals: 2, asks: 1 });
  assert.deepEqual(localPending([], []), { approvals: 0, asks: 0 });
});

test("pendingNumber 规范化：非数字 / 负数当 0，小数截断", () => {
  assert.equal(pendingNumber(3), 3);
  assert.equal(pendingNumber(-2), 0);
  assert.equal(pendingNumber(2.9), 2);
  assert.equal(pendingNumber("4"), 4);
  assert.equal(pendingNumber("abc"), 0);
  assert.equal(pendingNumber(Number.NaN), 0);
});

test("shownPending：fresh 时当前会话用本地队列，非 fresh 原样返回", () => {
  const row = s("a", { approvals: 1, asks: 0 });
  assert.deepEqual(pick(shownPending(row, "a", { approvals: 0, asks: 2 }, true)), { approvals: 0, asks: 2 });
  assert.equal(shownPending(row, "a", { approvals: 0, asks: 2 }, false), row);
  assert.equal(shownPending(row, null, { approvals: 7, asks: 7 }, true), row);
});

test("pendingTotal：全部会话的待回答问卷 + 待确认审批，每份 / 每张各 1 件", () => {
  const list = [
    s("a", { asks: 1, approvals: 2 }),
    s("b", { asks: 3, approvals: 1 }),
    { id: "c" }, // 缺字段按 0
    s("d", { asks: -1, approvals: -2 }), // 负数夹掉
  ];
  assert.equal(pendingTotal(list, "b", { approvals: 0, asks: 0 }, false), 7);
});

test("pendingTotal：当前会话在快照已到（fresh）时用本地队列，未到退回列表计数", () => {
  const list = [s("a", { asks: 1, approvals: 2 }), s("b", { asks: 3, approvals: 1 })];
  assert.equal(pendingTotal(list, "b", { approvals: 0, asks: 2 }, true), 5); // a=3 + b 本地=2
  assert.equal(pendingTotal(list, "b", { approvals: 0, asks: 2 }, false), 7); // a=3 + b 列表=4
  assert.equal(pendingTotal(list, null, { approvals: 9, asks: 9 }, true), 7, "没有当前会话时本地队列不算");
});

test("pendingTotal：不改动会话对象，空列表是 0", () => {
  const list = [s("a", { asks: 1, approvals: 1 })];
  const before = JSON.stringify(list);
  pendingTotal(list, "a", { approvals: 5, asks: 5 }, true);
  assert.equal(JSON.stringify(list), before);
  assert.equal(pendingTotal([], "a", { approvals: 3, asks: 3 }, true), 0);
});
