/**
 * #998 会话分享预览的「连续工具调用聚合」纯函数（`web/src/peer/session-share-group.ts`）。
 *
 * 钉住四件事：只有 tool / bash 进组；其余 kind 各自成段并断组；单调用也无条件成组；
 * 组头统计（数量 / 按首现顺序的分布 / 失败数）的口径 —— 失败 = 工具 isError 或命令 exitCode ≠ 0。
 *
 * Run: node --experimental-strip-types --test web/tests/session-share-preview-unit.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import { groupShareItems, shareGroupStats, toolNameOf, isToolFailed } from "../src/peer/session-share-group.ts";

const tool = (name, extra = {}) => ({ kind: "tool", name, ...extra });
const bash = (command, extra = {}) => ({ kind: "bash", command, ...extra });
const user = () => ({ kind: "user", text: "你好" });

test("连续 tool / bash 收成一段组；bash 的名字是 bash", () => {
  const items = [bash("npm start"), tool("read"), bash("npm run build")];
  const segments = groupShareItems(items);
  assert.equal(segments.length, 1);
  assert.equal(segments[0].kind, "group");
  assert.deepEqual(segments[0].items, items);
  assert.equal(toolNameOf(bash("x")), "bash");
  assert.equal(toolNameOf(tool("read")), "read");
  assert.equal(toolNameOf({ kind: "tool" }), ""); // 兜底文案「工具」在渲染层补
});

test("其余 kind 各自成段并断组：user / assistant / skill / summary / notice 都不进组", () => {
  const items = [
    user(),
    bash("a"),
    tool("read"),
    user(),
    tool("write"),
    bash("b"),
    { kind: "summary", text: "s" },
    tool("edit"),
  ];
  const segments = groupShareItems(items);
  assert.deepEqual(
    segments.map((s) => s.kind),
    ["single", "group", "single", "group", "single", "group"],
  );
  // 组里条数：第 1 组 2 条（bash+read）、第 2 组 2 条（write+bash）、第 3 组 1 条
  assert.deepEqual(
    segments.filter((s) => s.kind === "group").map((s) => s.items.length),
    [2, 2, 1],
  );
});

test("无条件分组：两条消息之间只有一个调用也成组", () => {
  const only = tool("read");
  const segments = groupShareItems([user(), only, user()]);
  assert.deepEqual(
    segments.map((s) => s.kind),
    ["single", "group", "single"],
  );
  assert.equal(segments[1].items.length, 1);
});

test("空输入不出任何段", () => {
  assert.deepEqual(groupShareItems([]), []);
});

test("统计：数量、按首现顺序的分布、失败数（isError / exitCode ≠ 0）", () => {
  const items = [
    bash("a", { exitCode: 0 }),
    tool("read"),
    bash("b", { exitCode: 1 }),
    tool("read", { isError: true }),
    bash("c"), // 没记 exitCode：不算失败
  ];
  const stats = shareGroupStats(items);
  assert.equal(stats.count, 5);
  assert.deepEqual(stats.dist, [
    ["bash", 3],
    ["read", 2],
  ]);
  assert.equal(stats.fails, 2);
  assert.equal(isToolFailed(bash("c")), false);
  assert.equal(isToolFailed(bash("c", { exitCode: null })), false);
  assert.equal(isToolFailed(bash("c", { exitCode: 0 })), false);
  assert.equal(isToolFailed(bash("c", { exitCode: 2 })), true);
  assert.equal(isToolFailed(tool("read")), false);
  assert.equal(isToolFailed(tool("read", { isError: true })), true);
});
