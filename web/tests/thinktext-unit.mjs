/**
 * 思考阅读框里「一段流式正文怎么变成段落」（`web/src/thinktext.ts`，D481）。
 *
 * 钉住的是三件事：空行才是段落边界（段内换行要原样留着）、三个以上的换行算同一个分界、
 * 最后一段永远是「还在长」的那段（对话框只重画它，前面的段落一个字节都不动）。
 *
 * Run: node --experimental-strip-types --test web/tests/thinktext-unit.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import { hasParagraphBreak, hasThinkingText, splitThinking, visibleTail } from "../src/thinktext.ts";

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

test("连着几个只有空白的行是同一个分界，不许漏进下一段", () => {
  // 只认「一个空行」的写法会在这里停住，把中间的 "  \n" 并进第二段。
  const split = splitThinking("a\n \n  \n b");
  assert.deepEqual(split.done, ["a"]);
  // 尾段只剩下一行自己的缩进（那个空格属于下一段的首行），空白行一个都没漏进来。
  assert.equal(split.tail, " b");
});

test("定稿段落去掉首尾换行，但不吃掉段内的缩进", () => {
  assert.deepEqual(splitThinking("\n\n  indented start\nsecond line\n\n"), {
    done: ["  indented start\nsecond line"],
    // 分界的两个换行被切走了，所以尾段是空的（不是 "\n\n"）。
    tail: "",
  });
});

test("tail 原样保留首尾换行（下一段追加要靠它凑空行），显示时才交给 visibleTail", () => {
  assert.equal(splitThinking("a\n").tail, "a\n");
  // 显示时首尾的换行不画：pre-wrap 里末尾那个换行会多占一行空行。
  assert.equal(visibleTail("a\n"), "a");
  assert.equal(visibleTail("\n  indented"), "  indented");
  assert.equal(visibleTail("a\nb"), "a\nb");
});

test("刚好停在空行上：tail 是空的，下一段正文会从新段落开始", () => {
  assert.deepEqual(splitThinking("done para\n\n"), { done: ["done para"], tail: "" });
});

test("纯空白的段落不出现（否则会多出一个空 <p> 撑高度）", () => {
  assert.deepEqual(splitThinking("a\n\n   \n\nb"), { done: ["a"], tail: "b" });
});

/**
 * 对话框收到第二半时，是拿「还没定稿的那段（原样）+ 新到的正文」再切一次 —— 这里逐字模拟它，
 * 切点落在**单个换行之后**（流里的 chunk 边界就是这样，词元怎么切都有可能）。
 */
function appendLikeDialog(full, cuts) {
  const done = [];
  let pending = "";
  let at = 0;
  for (const cut of [...cuts, full.length]) {
    const split = splitThinking(pending + full.slice(at, cut));
    done.push(...split.done);
    pending = split.tail;
    at = cut;
  }
  return { done, tail: pending };
}

test("切成两半追加：等价于一次给全文", () => {
  const full = "alpha beta\n\ngamma delta\n\nepsilon";
  const whole = splitThinking(full);
  const cut = full.indexOf("\n\n") + 1; // 正好停在分界的第一个换行之后
  const streamed = appendLikeDialog(full, [cut]);
  assert.deepEqual(streamed.done, whole.done);
  assert.equal(visibleTail(streamed.tail), visibleTail(whole.tail));
});

test("分界的两个换行分两次到达：照样断成两段，不许拼成一段", () => {
  const full = "a\n\nb";
  const cut = full.indexOf("a\n") + 2; // 第一半只有 "a\n"，空行还没凑齐
  const streamed = appendLikeDialog(full, [cut]);
  assert.deepEqual(streamed.done, ["a"]);
  assert.equal(visibleTail(streamed.tail), "b");
});

test("单换行单独成块：段内的换行不会被吞掉", () => {
  const full = "line one\nline two";
  const streamed = appendLikeDialog(full, [full.indexOf("\n") + 1]);
  assert.deepEqual(streamed.done, []);
  assert.equal(visibleTail(streamed.tail), "line one\nline two");
});

test("逐字符喂进去：与一次给全文完全一致", () => {
  // 分界里带**多个只有空白的行**：那是唯一会破坏「分块追加 == 一次给全文」的形状
  //（空白先到、换行后到，一小段空白行会暂时落在 tail 里）。
  const full = "para one\nline two\n \n  \n b\n\nfour";
  const streamed = appendLikeDialog(
    full,
    [...full].map((_, i) => i + 1),
  );
  const whole = splitThinking(full);
  assert.deepEqual(streamed.done, whole.done);
  assert.equal(visibleTail(streamed.tail), visibleTail(whole.tail));
  // 「 b」前面那个空格属于下一段的首行缩进，不是分界里的空白行 —— 两种切法都得留下它。
  assert.deepEqual(streamed.done, ["para one\nline two", " b"]);
  assert.equal(visibleTail(streamed.tail), "four");
});

test("visibleTail 吃掉开头残留的空白行，但不吃下一段自己的缩进", () => {
  assert.equal(visibleTail("  \n b"), " b");
  assert.equal(visibleTail("\n \t\n b"), " b");
  assert.equal(visibleTail("  indented first line"), "  indented first line");
});

test("visibleTail 也不画结尾那半行空白（空格先到、换行还没到）", () => {
  // 流停在 "a\n  " 时，尾段里那点空格会在 pre-wrap 下多出一个只有空格的空行。
  assert.equal(visibleTail("a\n  "), "a");
  assert.equal(visibleTail("a\n \t"), "a");
  assert.equal(visibleTail("   "), "");
  assert.equal(visibleTail("\n \n  "), "");
});

test("hasParagraphBreak：分界才算，段内单个换行不算（分块追加的门槛）", () => {
  assert.equal(hasParagraphBreak("a\n\nb"), true);
  assert.equal(hasParagraphBreak("\n \t\n"), true);
  assert.equal(hasParagraphBreak("a\nb"), false);
  assert.equal(hasParagraphBreak("\n"), false);
  assert.equal(hasParagraphBreak(""), false);
});

test("hasThinkingText：纯空白 / 只有空行不算可读", () => {
  assert.equal(hasThinkingText(""), false);
  assert.equal(hasThinkingText("  \n\n\t "), false);
  assert.equal(hasThinkingText("\n\nsome thought\n\n"), true);
});
