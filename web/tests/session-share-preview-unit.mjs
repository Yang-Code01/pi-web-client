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
import {
  groupShareItems,
  shareGroupStats,
  toolNameOf,
  isToolFailed,
  shareRowOf,
} from "../src/peer/session-share-group.ts";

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

test("有正文的助手、技能提示与摘要一样都断组（透明只限正文为空的那一轮）", () => {
  const items = [bash("a"), assistant("先说一句"), bash("b"), { kind: "skill", name: "tdd" }, bash("c")];
  assert.deepEqual(
    groupShareItems(items).map((s) => s.kind),
    ["group", "single", "group", "single", "group"],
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

const assistant = (text, extra = {}) => ({ kind: "assistant", text, ...extra });

test("正文为空的助手轮不切断命令组：前后两组并成一组", () => {
  const items = [bash("a"), tool("read"), assistant(""), bash("b"), tool("edit")];
  const segments = groupShareItems(items);
  assert.deepEqual(
    segments.map((s) => s.kind),
    ["group"],
  );
  assert.deepEqual(
    segments[0].items.map((i) => i.name ?? i.command),
    ["a", "read", "b", "edit"],
  );
});

test("正文为空但带错误信息的助手轮不能被吞：单独成段并断开前后两组", () => {
  const items = [tool("read"), assistant("", { errorMessage: "boom" }), bash("a")];
  const segments = groupShareItems(items);
  assert.deepEqual(
    segments.map((s) => s.kind),
    ["group", "single", "group"],
  );
  assert.equal(segments[1].item.errorMessage, "boom");
});

test("首尾的空助手轮不产出任何段，整段只有空助手轮时什么都不出", () => {
  assert.deepEqual(
    groupShareItems([assistant(""), tool("read"), assistant(" \n ")]).map((s) => s.kind),
    ["group"],
  );
  assert.deepEqual(groupShareItems([assistant(""), assistant("")]), []);
});

test("被中断且没留下正文的那一轮跟空轮一样吞掉（不因为「已中断」就重新切组）", () => {
  const items = [tool("read"), assistant("", { stopReason: "aborted" }), bash("a")];
  assert.deepEqual(
    groupShareItems(items).map((s) => s.kind),
    ["group"],
  );
});

test("行分类：一条条目画成什么（透明 / 正文气泡 / 报错行 / 工具 / 命令 / 摘要 / 技能 / 提示）", () => {
  assert.equal(shareRowOf(assistant("")), "skip");
  assert.equal(shareRowOf(assistant("   \n ")), "skip");
  assert.equal(shareRowOf(assistant("", { errorMessage: "boom" })), "error");
  assert.equal(shareRowOf(assistant("说到一半", { errorMessage: "boom" })), "bubble");
  assert.equal(shareRowOf({ kind: "user", text: "你好" }), "bubble");
  assert.equal(shareRowOf(tool("read")), "tool");
  assert.equal(shareRowOf(bash("a")), "bash");
  assert.equal(shareRowOf({ kind: "summary", text: "s" }), "summary");
  assert.equal(shareRowOf({ kind: "skill", name: "tdd" }), "skill");
  assert.equal(shareRowOf({ kind: "notice", text: "n" }), "notice");
  // 桥端将来新增的 kind：不认识就当提示行画出来，别静默丢掉。
  assert.equal(shareRowOf({ kind: "unknown-future-kind", text: "n" }), "notice");
});
