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
  const result = reconcileGroupCalls([call("a")]);
  assert.deepEqual(
    result.interrupted.map((item) => item.callId),
    ["a"],
  );
  assert.deepEqual(result.untracked, []);
});

test("对账：SFU 在、状态文件缺失 → 不误杀活会话，记为未落盘", () => {
  const result = reconcileGroupCalls([call("a")], ["b"]);
  assert.deepEqual(
    result.interrupted.map((item) => item.callId),
    ["a"],
  );
  assert.deepEqual(result.untracked, ["b"]);
});
