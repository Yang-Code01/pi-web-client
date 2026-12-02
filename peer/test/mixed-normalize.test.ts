import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeMixedParts, normalizeReplyTo } from "../src/mixed-message.ts";

test("normalizeMixedParts 只留白名单字段、丢掉类型不对的可选项", () => {
  const parts = normalizeMixedParts([
    { kind: "text", text: "hi", evil: 1 },
    {
      kind: "file",
      fileId: "f1",
      extra: "x",
      file: { name: "a.png", mime: "image/png", size: 3, sha256: "nothex", w: -1, h: 2, junk: true },
    },
  ]);
  assert.deepEqual(parts, [
    { kind: "text", text: "hi" },
    { kind: "file", fileId: "f1", file: { name: "a.png", mime: "image/png", size: 3, h: 2 } },
  ]);
});

test("normalizeMixedParts 拒绝少于两段、空文本、未知 kind", () => {
  assert.equal(normalizeMixedParts([{ kind: "text", text: "a" }]), null);
  assert.equal(
    normalizeMixedParts([
      { kind: "text", text: " " },
      { kind: "text", text: "b" },
    ]),
    null,
  );
  assert.equal(
    normalizeMixedParts([
      { kind: "text", text: "a" },
      { kind: "html", text: "b" },
    ]),
    null,
  );
});

test("normalizeReplyTo 只认带 id 的对象", () => {
  assert.equal(normalizeReplyTo("x"), undefined);
  assert.deepEqual(normalizeReplyTo({ id: "m", from: "n", excerpt: "e", x: 1 }), { id: "m", from: "n", excerpt: "e" });
});
