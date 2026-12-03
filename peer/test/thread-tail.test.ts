import assert from "node:assert/strict";
import { test } from "node:test";
import { afterWatermark, arrivedAt, summarizeTail } from "../src/thread-tail.ts";
import type { Entry } from "../src/history.ts";

const ME = "99999999-8888-4777-8666-555555555555";
const PEER = "aaaaaaaa-1111-4111-8111-111111111111";

function entry(over: Partial<Entry> = {}): Entry {
  return {
    id: "m1",
    at: 1000,
    from: { nodeId: PEER, nickname: "小张", port: 1 },
    to: { kind: "node", id: ME },
    kind: "text",
    text: "x",
    ...over,
  };
}

// #882 / D521：补投到的消息「什么时候写的」和「什么时候到」可以差好几天。未读必须按到达算，
// 否则对方离线三天发的那条会静悄悄塞进历史（我的已读水位早就比它的 at 新了）。
test("arrivedAt：没有到达时刻时就是发送时刻（老历史行为不变）", () => {
  assert.equal(arrivedAt({ at: 1000 }), 1000);
});

test("arrivedAt：两个都有时取大的那个", () => {
  assert.equal(arrivedAt({ at: 1000, rcvAt: 5000 }), 5000);
  // 时钟回拨也不该让消息排到未来去
  assert.equal(arrivedAt({ at: 5000, rcvAt: 1000 }), 5000);
});

test("afterWatermark：迟到的消息按到达时刻算，不按发送时刻", () => {
  const late = { at: 500, rcvAt: 2000, id: "m-late" };
  // 水位 1000：按发送时刻 500 会被判成「早就读过」，按到达时刻 2000 才是新的。
  assert.equal(afterWatermark(late, 1000, ""), true);
  assert.equal(afterWatermark({ at: 500, id: "m-old" }, 1000, ""), false);
});

test("summarizeTail：补投到的消息即使 at 比水位旧，也算未读", () => {
  const tail = [
    entry({ id: "old", at: 100, text: "早先那条" }),
    entry({ id: "late", at: 200, rcvAt: 3000, text: "他离线时发的" }),
  ];
  const summary = summarizeTail(tail, { me: ME, readAt: 1000 });
  assert.equal(summary.unread, 1, "只有补投到的那条算未读（早先那条在水位之前）");
  assert.equal(summary.last?.id, "late");
});
