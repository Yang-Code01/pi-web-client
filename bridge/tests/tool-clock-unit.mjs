/**
 * 工具真正开跑的时刻（#1183）：pi 的 `tool_execution_start` 发在审批之前，等审批的那段不能算进用时。
 *
 * Run: node --experimental-strip-types bridge/tests/tool-clock-unit.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import { ToolClock, finishedToolItem } from "../src/tool-clock.ts";
import { TOOL_RESULT_KEEP } from "../src/frames.ts";

const tool = (id) => ({ id: `i:${id}`, kind: "tool", toolCallId: id, name: "bash", args: {}, status: "running" });

function clockOf(...ids) {
  const items = ids.map(tool);
  const sent = [];
  let now = 1000;
  const clock = new ToolClock(
    () => items,
    (phase, item) => sent.push([phase, item.toolCallId]),
    () => now,
  );
  return { items, sent, clock, at: (value) => (now = value) };
}

test("开始执行时把开跑时刻记到工具条目上", () => {
  const { items, clock } = clockOf("c1");
  clock.start("c1");
  assert.equal(items[0].startedAt, 1000);
});

test("审批卡弹出时撤掉还没开跑的时刻，放行后从放行时记", () => {
  const { items, sent, clock, at } = clockOf("c1");
  clock.start("c1");
  clock.hold();
  assert.equal(items[0].startedAt, undefined);
  at(9000);
  clock.resume();
  assert.equal(items[0].startedAt, 9000);
  assert.deepEqual(sent, [
    ["hold", "c1"],
    ["resume", "c1"],
  ]);
});

test("已经有过运行中输出的命令在跑，审批卡不影响它；结束了的也不受影响", () => {
  const { items, sent, clock } = clockOf("running", "done");
  clock.start("running");
  clock.executing("running");
  clock.start("done");
  clock.end("done");
  clock.hold();
  clock.resume();
  assert.deepEqual(sent, []);
  assert.equal(items[0].startedAt, 1000);
});

test("结束时的条目带结果开头 TOOL_RESULT_KEEP 字符", () => {
  const next = finishedToolItem(tool("c1"), { isError: true, result: "x".repeat(TOOL_RESULT_KEEP + 5) });
  assert.equal(next.status, "error");
  assert.equal(next.result.length, TOOL_RESULT_KEEP);
});
