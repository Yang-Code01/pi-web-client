/**
 * 思考阅读框里「一段流式正文怎么变成段落」（`web/src/thinktext.ts`，D472）。
 *
 * 钉住的是三件事：空行才是段落边界（段内换行要原样留着）、三个以上的换行算同一个分界、
 * 最后一段永远是「还在长」的那段（对话框只重画它，前面的段落一个字节都不动）。
 *
 * Run: node --experimental-strip-types --test web/tests/thinktext-unit.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import { hasThinkingText, splitThinking } from "../src/thinktext.ts";

test("没有空行就是一整段：全在 tail 里，还没有定稿的段落", () => {
  assert.deepEqual(splitThinking("Let's check around 1480-1560."), {
    done: [],
    tail: "Let's check around 1480-1560.",
  });
});

test("空行分段：前面的段定稿，最后一段继续长", () => {
  assert.deepEqual(splitThinking("first para\n\nsecond para\n\nthird"), {
    done: ["first para", "second para"],
    tail: "third",
  });
});

test("段内单个换行原样保留（模型常用短行），不能被当成段落边界", () => {
  const text = "line one\nline two\nline three";
  assert.deepEqual(splitThinking(text), { done: [], tail: text });
});

test("三个以上的换行是同一个分界，不额外多出空段", () => {
  assert.deepEqual(splitThinking("a\n\n\n\nb"), { done: ["a"], tail: "b" });
});

test("分界里夹空格 / 制表符也算空行", () => {
  assert.deepEqual(splitThinking("a\n \t \nb"), { done: ["a"], tail: "b" });
});

test("开头与结尾的换行清掉，但不吃掉段内的缩进", () => {
  assert.deepEqual(splitThinking("\n\n  indented start\nsecond line\n\n"), {
    done: ["  indented start\nsecond line"],
    tail: "",
  });
});

test("刚好停在空行上：tail 是空的，下一段正文会从新段落开始", () => {
  assert.deepEqual(splitThinking("done para\n\n"), { done: ["done para"], tail: "" });
});

test("纯空白的段落不出现（否则会多出一个空 <p> 撑高度）", () => {
  assert.deepEqual(splitThinking("a\n\n   \n\nb"), { done: ["a"], tail: "b" });
});

test("切成两半追加：等价于一次给全文", () => {
  const full = "alpha beta\n\ngamma delta\n\nepsilon";
  const half = full.slice(0, 18);
  const first = splitThinking(half);
  // 对话框收到第二半时，是拿「还没定稿的那段 + 新到的正文」再切一次。
  const second = splitThinking(first.tail + full.slice(18));
  assert.deepEqual([...first.done, ...second.done], ["alpha beta", "gamma delta"]);
  assert.equal(second.tail, "epsilon");
});

test("hasThinkingText：纯空白 / 只有空行不算可读", () => {
  assert.equal(hasThinkingText(""), false);
  assert.equal(hasThinkingText("  \n\n\t "), false);
  assert.equal(hasThinkingText("\n\nsome thought\n\n"), true);
});
