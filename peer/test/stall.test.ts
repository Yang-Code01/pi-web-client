/**
 * 队头卡住时，排在后面的消息也得说得出原因 —— 否则气泡一直「发送中…」，没有「立即重试」。
 * 队头故意放在另一个会话里：按会话过滤之后再找队头是找不到它的。
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { inheritStall } from "../src/stall.ts";
import type { Queued } from "../src/outbox.ts";

function item(id: string, peerId: string, over: Partial<Queued> = {}): Queued {
  return { id, peerId, addr: "a", port: 1, kind: "text", payload: {}, at: 0, tries: 0, nextAt: 0, ...over };
}

test("排在后面的借队头的次数和原因，队头在别的会话里也一样", () => {
  const head = item("head", "p", { thread: "grp-x", tries: 5, lastError: "timeout" });
  const behind = item("behind", "p");
  const [seen] = inheritStall([head, behind], [behind]);
  assert.equal(seen.tries, 5);
  assert.equal(seen.lastError, "timeout");
  assert.equal(behind.tries, 0, "队列里的原件不能改");
});

test("别人的队头卡住不牵连我；队头还没失败过就照旧", () => {
  const other = item("other", "q", { tries: 9, lastError: "timeout" });
  const fresh = item("fresh", "p");
  const next = item("next", "p");
  const out = inheritStall([other, fresh, next], [fresh, next]);
  assert.deepEqual(
    out.map((x) => [x.tries, x.lastError]),
    [
      [0, undefined],
      [0, undefined],
    ],
  );
});
