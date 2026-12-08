import assert from "node:assert/strict";
import { test } from "node:test";
import { reconcileGroupCalls, type PersistedGroupCall } from "../src/group-reconcile.ts";

function call(callId: string): PersistedGroupCall {
  return {
    callId,
    groupId: `g-${callId}`,
    title: "群通话",
    hostNodeId: "host",
    hostAddr: "127.0.0.1",
    hostPort: 7865,
    createdAt: 1,
    members: [
      { nodeId: "host", nickname: "主持人", addr: "127.0.0.1", port: 7865, token: "t", state: "joined", away: false },
    ],
  };
}

test("对账：状态文件里有、SFU 没起来 → 标记中断", () => {
  const result = reconcileGroupCalls([call("a")], []);
  assert.deepEqual(
    result.interrupted.map((item) => item.callId),
    ["a"],
  );
  assert.deepEqual(result.missing, []);
});

test("对账：SFU 活着、状态文件缺失 → 补写，不中断", () => {
  const result = reconcileGroupCalls([], [call("a")]);
  assert.deepEqual(result.interrupted, []);
  assert.deepEqual(
    result.missing.map((item) => item.callId),
    ["a"],
  );
});

test("对账：两边都有的会议保留，只在一边的分别中断 / 补写", () => {
  const result = reconcileGroupCalls([call("a"), call("b")], [call("b"), call("c")]);
  assert.deepEqual(
    result.interrupted.map((item) => item.callId),
    ["a"],
  );
  assert.deepEqual(
    result.missing.map((item) => item.callId),
    ["c"],
  );
});
