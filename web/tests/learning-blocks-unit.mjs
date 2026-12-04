/**
 * 回答里的块（#866）：种类、正文、`steps` 的每一页。
 *
 * 这一层只管「块里说了什么」，不建节点（建节点那条路由 `probes/learning-ask.mjs` 在真页面上量）。
 * 之所以把它单独拆出来：模型写的东西形状天天变，而「一页一页说完」的模型必须是可测的纯函数。
 *
 *   node --experimental-strip-types web/tests/learning-blocks-unit.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";

const { blockKind, blockText, blockTitle, blockAlt, stepPages } = await import("../src/learning/blocks.ts");

const SVG = '<svg viewBox="0 0 720 300"><text x="10" y="20">图</text></svg>';

test("三种认识的块：text / draw / steps", () => {
  assert.equal(blockKind({ t: "text", md: "先说一句" }), "text");
  assert.equal(blockKind({ t: "view", kind: "draw", svg: SVG }), "draw");
  assert.equal(blockKind({ t: "view", kind: "steps", steps: [], svg: SVG }), "steps");
  assert.equal(blockKind({ t: "saved", path: "files/x.md" }), "saved");
});

test("不认识的种类归 other：11 种结构化图还没画法，别当 text 硬渲染", () => {
  for (const block of [
    { t: "view", kind: "tree", root: { name: "x" } },
    { t: "view", kind: "compare" },
    { t: "view" },
    { t: "blob" },
    {},
    { t: "text" },
  ]) {
    const kind = blockKind(block);
    assert.ok(["other", "text"].includes(kind), JSON.stringify(block));
    if (block.t === "view" || block.t === undefined || block.t === "blob") assert.equal(kind, "other");
  }
});

test("text 块：正文去掉首尾空白；空块给空串，不抛错", () => {
  assert.equal(blockText({ t: "text", md: "  两句话\n第二句  " }), "两句话\n第二句");
  assert.equal(blockText({ t: "text" }), "");
  assert.equal(blockText({ t: "text", md: 42 }), "");
});

test("标题与 alt：缺了就是空串（调用方据此决定要不要那行）", () => {
  assert.equal(blockTitle({ t: "view", kind: "draw", title: " 这张图在看什么 " }), "这张图在看什么");
  assert.equal(blockTitle({ t: "view", kind: "draw" }), "");
  assert.equal(blockAlt({ t: "view", kind: "draw", alt: "画了一把钥匙" }), "画了一把钥匙");
  assert.equal(blockAlt({ t: "view", kind: "draw" }), "");
});

test("steps：每页一句话 + 一张图；页自己的图优先，没有就用顶层那张", () => {
  const pages = stepPages({
    t: "view",
    kind: "steps",
    svg: SVG,
    steps: [{ say: "第一页", svg: "<svg viewBox='0 0 1 1'></svg>" }, { say: "第二页" }, {}],
  });
  assert.equal(pages.length, 3, "写了三页就是三页（哪怕第三页什么都没有）");
  assert.equal(pages[0].say, "第一页");
  assert.match(pages[0].svg, /viewBox='0 0 1 1'/, "页自己的图优先");
  assert.equal(pages[1].svg, SVG, "没有自己的图就用顶层那张");
  assert.equal(pages[2].say, "");
});

test("steps 形状坏掉：不是数组 / 里面不是对象都不抛错，能取几页取几页", () => {
  assert.deepEqual(stepPages({ t: "view", kind: "steps", svg: SVG, steps: "一页" }), []);
  assert.deepEqual(stepPages({ t: "view", kind: "steps", steps: undefined }), []);
  const mixed = stepPages({ t: "view", kind: "steps", svg: SVG, steps: [null, 3, "第五页", { say: "第六页" }] });
  assert.equal(mixed.length, 4, "不是对象的那几项也占一页（当空页），别把后面的挤掉");
  assert.equal(mixed[3].say, "第六页");
  assert.equal(mixed[0].say, "");
});
