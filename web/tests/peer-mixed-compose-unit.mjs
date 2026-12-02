/**
 * 内网通 composer 的附件 token 必须把富文本切成有序 text/file parts，且兼容旧草稿。
 * Run: node --experimental-strip-types --test web/tests/peer-mixed-compose-unit.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import { splitMixedComposeHtml } from "../src/peer/mixed-compose.ts";

const file = (key, name = `${key}.png`) => ({ key, name, size: 12, path: `/tmp/${name}` });

test("文本—附件—文本按编辑器顺序拆分，文件只出现一次", () => {
  const parts = splitMixedComposeHtml("<p>前文 [[peer-file:s1]] 后文</p>", [file("s1")]);
  assert.deepEqual(parts, [
    { kind: "text", text: "<p>前文 </p>" },
    { kind: "file", key: "s1", name: "s1.png", size: 12, path: "/tmp/s1.png" },
    { kind: "text", text: "<p> 后文</p>" },
  ]);
});

test("切开富文本标签时两边都保持有效格式", () => {
  const parts = splitMixedComposeHtml("<p><strong>重点 [[peer-file:s1]] 继续</strong></p>", [file("s1")]);
  assert.deepEqual(parts, [
    { kind: "text", text: "<p><strong>重点 </strong></p>" },
    { kind: "file", key: "s1", name: "s1.png", size: 12, path: "/tmp/s1.png" },
    { kind: "text", text: "<p><strong> 继续</strong></p>" },
  ]);
});

test("旧草稿里没有插入标记的暂存附件仍追加到消息末尾", () => {
  const parts = splitMixedComposeHtml("<p>旧草稿</p>", [file("s1"), file("s2", "doc.txt")]);
  assert.deepEqual(parts, [
    { kind: "text", text: "<p>旧草稿</p>" },
    { kind: "file", key: "s1", name: "s1.png", size: 12, path: "/tmp/s1.png" },
    { kind: "file", key: "s2", name: "doc.txt", size: 12, path: "/tmp/doc.txt" },
  ]);
});

test("重复或未知 token 不丢附件，也不重复发送", () => {
  const parts = splitMixedComposeHtml("<p>[[peer-file:s1]] / [[peer-file:s1]] / [[peer-file:missing]]</p>", [
    file("s1"),
  ]);
  assert.deepEqual(parts, [
    { kind: "file", key: "s1", name: "s1.png", size: 12, path: "/tmp/s1.png" },
    { kind: "text", text: "<p> /  / [[peer-file:missing]]</p>" },
  ]);
});
