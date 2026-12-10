/**
 * 通话卡按 callId 折叠（#973）：同一通电话的 ringing→active→ended 只该出一张卡。
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { foldEntries } from "../src/history.ts";
import type { Entry } from "../src/history.ts";

const ME = "99999999-8888-4777-8666-555555555555";
const PEER = "aaaaaaaa-1111-4111-8111-111111111111";
const at = Date.now() - 60_000;

function call(id: string, callId: string, state: "ringing" | "ended" | "missed"): Entry {
  return {
    id,
    at,
    from: { nodeId: PEER, nickname: "小张", hostname: "probe", port: 1 },
    to: { kind: "node", id: ME },
    kind: "call",
    text: state === "missed" ? "未接来电" : `语音通话 ${state}`,
    call: { callId, mode: "direct", state, host: PEER, title: "小张", startedAt: at },
  };
}

test("同一 callId 的多次状态只留最后一条", () => {
  const out = foldEntries(
    [call("1", "c1", "ringing"), call("2", "c1", "ended"), call("3", "c2", "missed")],
    ME,
    new Set(),
  );
  assert.equal(out.length, 2);
  assert.equal(out[0].kind, "call");
  assert.equal((out[0] as Entry & { call: { state: string } }).call.state, "ended");
  assert.equal((out[1] as Entry & { call: { callId: string } }).call.callId, "c2");
});

test("没有 callId 的旧通话条目原样保留", () => {
  const legacy = { ...call("1", "c1", "ended"), call: undefined };
  const out = foldEntries([legacy, legacy], ME, new Set());
  assert.equal(out.length, 2);
});
