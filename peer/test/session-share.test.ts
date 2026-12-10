import assert from "node:assert/strict";
import { test } from "node:test";
import { incomingExtras, outgoingExtras } from "../src/message-extras.ts";
import { normalizeSessionShare } from "../src/session-share.ts";

const HEX = "a".repeat(64);

function payload(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    v: 1,
    title: "内网通兼容 mac 主题",
    source: { cwd: "F:\\work\\report-2024" },
    stats: { messages: 42, tools: 12, bytes: 1887436 },
    file: { entryId: "file-1", name: "report-2024.jsonl", size: 1887436, sha256: HEX },
    createdAt: 1765000000000,
    ...over,
  };
}

test("合法的 sessionShare 只留下协议认识的字段", () => {
  const got = normalizeSessionShare({ ...payload(), extra: "drop me" });
  assert.deepEqual(got, {
    v: 1,
    title: "内网通兼容 mac 主题",
    source: { cwd: "F:\\work\\report-2024" },
    stats: { messages: 42, tools: 12, bytes: 1887436 },
    file: { entryId: "file-1", name: "report-2024.jsonl", size: 1887436, sha256: HEX },
    createdAt: 1765000000000,
  });
});

test("缺字段 / 版本不认识 / sha 不是 64 位都降级成 null", () => {
  assert.equal(normalizeSessionShare(payload({ v: 2 })), null);
  assert.equal(normalizeSessionShare(payload({ title: "" })), null);
  assert.equal(normalizeSessionShare(payload({ file: { entryId: "", name: "a.jsonl", size: 1, sha256: HEX } })), null);
  assert.equal(
    normalizeSessionShare(payload({ file: { entryId: "f", name: "a.jsonl", size: 1, sha256: "nope" } })),
    null,
  );
  assert.equal(normalizeSessionShare(payload({ stats: { messages: -1, tools: 0, bytes: 0 } })), null);
  assert.equal(normalizeSessionShare("not an object"), null);
});

test("标题 / cwd / 文件名超过上限或载荷超过 8 KB 都拒绝", () => {
  assert.equal(normalizeSessionShare(payload({ title: "字".repeat(201) })), null);
  assert.equal(normalizeSessionShare(payload({ source: { cwd: "x".repeat(1025) } })), null);
  assert.equal(
    normalizeSessionShare(payload({ file: { entryId: "f", name: `${"x".repeat(201)}.jsonl`, size: 1, sha256: HEX } })),
    null,
  );
  const huge = payload({ title: "字".repeat(200) });
  assert.equal(normalizeSessionShare({ ...huge, padding: "x".repeat(9000) }), null);
});

test("extras 收发：合法载荷随文字消息带上，坏载荷按普通文本降级", () => {
  const out = outgoingExtras({ sessionShare: payload() });
  assert.equal(out.sessionShare?.file.entryId, "file-1");
  assert.throws(() => outgoingExtras({ sessionShare: payload({ v: 9 }) }), /会话分享格式不对/);

  const logs: string[] = [];
  const incoming = incomingExtras({ sessionShare: payload() }, (m) => logs.push(m));
  assert.equal(incoming.sessionShare?.title, "内网通兼容 mac 主题");
  assert.deepEqual(logs, []);

  const bad = incomingExtras({ sessionShare: payload({ v: 9 }) }, (m) => logs.push(m));
  assert.equal(bad.sessionShare, undefined);
  assert.match(logs[0] ?? "", /会话分享格式不对/);
});
