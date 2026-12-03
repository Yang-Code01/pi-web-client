/**
 * 两条「消息形态」规则的单元测试（用户 2026-12-03 ②③）：
 *
 *   ① `isMixedSend`：一件附件 + 一个字没有 → 不算混合消息（`/send/mixed` 至少两片段，
 *      以前这种发送被后端 400 掉，用户看到「选好图按发送什么也没发生」）。
 *   ② `streamEntries`：记录包的截图（被 `shots[].entryId` 认领的文件条目）不在消息流里再画一遍；
 *      没被认领的文件、以及卡片上「还差 N 张图」的那几张，照旧画。
 *
 *   node --experimental-strip-types --test web/tests/message-shape-unit.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";

import { isMixedSend, streamEntries, claimedShotIds } from "../src/peer/message-shape.ts";

test("一件附件、没有字：不算混合消息（走后端允许的单文件发送）", () => {
  assert.equal(isMixedSend(1, false), false);
});

test("一个字也算一段：字 + 一件附件就是混合消息", () => {
  assert.equal(isMixedSend(1, true), true);
});

test("两件附件起步就是混合消息（两段，后端收）", () => {
  assert.equal(isMixedSend(2, false), true);
  assert.equal(isMixedSend(3, false), true);
  assert.equal(isMixedSend(3, true), true);
});

test("什么都没有：不是混合消息（`send()` 在更前面就返回了）", () => {
  assert.equal(isMixedSend(0, false), false);
});

const note = {
  id: "n1",
  kind: "note",
  note: { shots: [{ entryId: "shot-1" }, { entryId: null }] },
};
const shotFile = { id: "shot-1", kind: "file" };
const plainFile = { id: "f2", kind: "file" };
const text = { id: "t1", kind: "text" };
const receipt = { id: "r1", kind: "receipt" };
const outside = { id: "p1", kind: "pin", outside: true };

test("被记录卡认领的文件条目不再画，其它照旧（顺序不变）", () => {
  const drawn = streamEntries([text, note, shotFile, plainFile]);
  assert.deepEqual(
    drawn.map((e) => e.id),
    ["t1", "n1", "f2"],
  );
});

test("回执 / 撤回 / 回应 / 固定 / 页外的那条都不画", () => {
  assert.deepEqual(
    streamEntries([receipt, outside]).map((e) => e.id),
    [],
  );
});

test("还没对齐到文件的截图（entryId 为空）不会误删别的文件", () => {
  const pending = { id: "n2", kind: "note", note: { shots: [{ entryId: null }] } };
  assert.deepEqual(
    streamEntries([pending, plainFile]).map((e) => e.id),
    ["n2", "f2"],
  );
});

test("没有记录卡时一个文件都不藏", () => {
  assert.deepEqual(
    streamEntries([shotFile, plainFile]).map((e) => e.id),
    ["shot-1", "f2"],
  );
});

test("claimedShotIds 只收有 id 的那些", () => {
  assert.deepEqual([...claimedShotIds([note])], ["shot-1"]);
});
