/**
 * Claude 新模型（opus-5.5 / sonnet-5.6 / fable-5.1）把工具调用之间的正文放进 `type: "thinking"` 块里，
 * 只在签名里标 `narration`。网页主对话不显示 thinking，于是「要不要修这两个问题？」前面那段说明
 * 整段看不见。这里钉住：历史回放与分享副本里 narration 都是正文，推理摘要仍是思考。
 *
 * Run: node --experimental-strip-types bridge/tests/narration-unit.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import { entriesToItems } from "../src/items.ts";
import { portableEntries } from "../src/peer-session-share.ts";

/** 仿真签名：真签名是一段 protobuf 的 base64，里面带着明文的块类型。 */
const sig = (kind) => Buffer.from(`\x12\x07\x42${kind}\x1a\x04abcd`, "latin1").toString("base64");
const thinking = (text, kind) => ({ type: "thinking", thinking: text, thinkingSignature: sig(kind) });
const entry = (content) => ({
  id: "a1",
  type: "message",
  timestamp: "2026-12-29T10:07:51.232Z",
  message: { role: "assistant", content, model: "claude-sonnet-5.6", stopReason: "toolUse" },
});
const ask = { type: "toolCall", id: "c1", name: "ask_user_question", arguments: {} };
const assistantOf = (content) => entriesToItems([entry(content)]).find((item) => item.kind === "assistant");

test("narration 块是正文，推理摘要仍是思考", () => {
  const item = assistantOf([thinking("I'm checking…", "thinking"), thinking("问题是令牌过期。\n\n", "narration"), ask]);
  assert.equal(item.text, "问题是令牌过期。\n\n");
  assert.equal(item.thinking, "I'm checking…");
});

test("多段正文之间空一行；没有签名或签名不认得的仍按思考", () => {
  const item = assistantOf([
    { type: "text", text: "甲" },
    thinking("乙", "narration"),
    { type: "thinking", thinking: "丙" },
    thinking("丁", "something-else"),
  ]);
  assert.equal(item.text, "甲\n\n乙");
  assert.equal(item.thinking, "丙丁");
});

test("分享副本删签名之前先把 narration 落成 text，接收方照样看得见", () => {
  const [copy] = portableEntries([entry([thinking("摘要", "thinking"), thinking("正文", "narration"), ask])]);
  assert.deepEqual(copy.message.content.slice(0, 2), [
    { type: "thinking", thinking: "摘要" },
    { type: "text", text: "正文" },
  ]);
});
