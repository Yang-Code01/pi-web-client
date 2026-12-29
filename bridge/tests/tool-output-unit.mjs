/**
 * 工具运行中的输出转给页面时取**末尾**（#1183）：取开头的话，输出一长，页面上的进度就停住了。
 *
 * Run: node --experimental-strip-types bridge/tests/tool-output-unit.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import { partialToolText } from "../src/tool-output.ts";

test("运行中输出超长时保留末尾 8000 字符", () => {
  const text = partialToolText(`开头${"x".repeat(9000)}最新进度 87%`);
  assert.equal(text.length, 8000);
  assert.ok(text.endsWith("最新进度 87%"));
  assert.ok(!text.includes("开头"));
});

test("裸内容数组与 ToolResult 包装两种形状都读得出文字", () => {
  const content = [{ type: "text", text: "下载中" }];
  assert.equal(partialToolText(content), "下载中");
  assert.equal(partialToolText({ content }), "下载中");
  assert.equal(partialToolText(undefined), "");
});
