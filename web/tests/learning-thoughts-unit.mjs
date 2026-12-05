/**
 * 思维模型（#871）：收藏的是块序号，不是图的副本。
 *
 *   node --experimental-strip-types web/tests/learning-thoughts-unit.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";

const { keptBlocks, keptViews } = await import("../src/learning/thoughts.ts");

const SVG = '<svg viewBox="0 0 480 240"><text x="10" y="20">图</text></svg>';
const TEXT =
  [
    JSON.stringify({ t: "text", md: "先讲一句" }),
    JSON.stringify({ t: "view", kind: "draw", title: "你讲的模型", svg: SVG }),
    JSON.stringify({ t: "view", kind: "draw", title: "改过来的模型", svg: SVG }),
  ].join(String.fromCharCode(10)) + String.fromCharCode(10);

test("按序号取块：收了两张就取两张，序号是原文里的位置", () => {
  const got = keptBlocks(TEXT, [1, 2]);
  assert.deepEqual(
    got.map((item) => [item.index, item.block.title]),
    [
      [1, "你讲的模型"],
      [2, "改过来的模型"],
    ],
  );
});

test("越界 / 重复 / 坏序号都跳过，不抛错", () => {
  assert.deepEqual(
    keptBlocks(TEXT, [9, 1, 1, -2, 1.5, "2", null]).map((item) => item.index),
    [1],
  );
  assert.deepEqual(keptBlocks(TEXT, []), []);
  assert.deepEqual(keptBlocks(TEXT, "不是数组"), []);
  assert.deepEqual(keptBlocks("", [0]), [], "原文空的时候一处也取不到");
});

test("列表页只画图：文字块与「已存到资料」那行不算思维模型", () => {
  const text = TEXT + JSON.stringify({ t: "saved", path: "files/x.md", note: "存了" }) + String.fromCharCode(10);
  assert.deepEqual(
    keptViews(text, [0, 1]).map((item) => item.index),
    [1],
  );
});
