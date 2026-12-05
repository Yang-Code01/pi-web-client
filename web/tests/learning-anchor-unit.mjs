/**
 * 追问链的锚点（#868）：一段选文怎么落成「哪条回答的第几个字到第几个字」，隔一次刷新又怎么找回来。
 *
 * 这一层不碰 DOM：页面那边（`anchors-dom.ts`）负责把 Range 换成字符偏移、再把区间包成能点的下划线，
 * 由 `probes/learning-chain.mjs` 在真页面上量。这里只钉住「偏移优先、原文兜底、重叠合并」三件事。
 *
 *   node --experimental-strip-types web/tests/learning-anchor-unit.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";

const { locateIn, mergeRanges, trimRange, anchorOf } = await import("../src/learning/anchor.ts");

const TEXT = "索引之所以快，是因为它跳过大部分行。就像查字典不用从头翻。";

test("偏移对得上就用偏移（同一个词出现两次时才分得清是哪一个）", () => {
  const twice = `${TEXT}再跳过一行。`;
  const first = twice.indexOf("跳过");
  const second = twice.lastIndexOf("跳过");
  // 前提：这个词真的出现了两次 —— 只出现一次时 lastIndexOf 与 indexOf 同值，这条用例钉不住任何东西。
  assert.notEqual(first, second);
  assert.deepEqual(locateIn(twice, { qa: "qa-1", start: second, end: second + 2, text: "跳过" }), {
    start: second,
    end: second + 2,
  });
  // 给第一个的偏移就指回第一个：偏移优先，不是「永远挑最后一次出现」。
  assert.deepEqual(locateIn(twice, { qa: "qa-1", start: first, end: first + 2, text: "跳过" }), {
    start: first,
    end: first + 2,
  });
});

test("偏移对不上（渲染改过了）：按原文找一次，仍然指回那句话", () => {
  const at = TEXT.indexOf("查字典");
  const got = locateIn(TEXT, { qa: "qa-1", start: 0, end: 3, text: "查字典" });
  assert.deepEqual(got, { start: at, end: at + 3 });
});

test("偏移越界也算对不上：不拿 slice 出来的空串去凑", () => {
  const at = TEXT.indexOf("大部分行");
  const got = locateIn(TEXT, { qa: "qa-1", start: 999, end: 1003, text: "大部分行" });
  assert.deepEqual(got, { start: at, end: at + 4 });
});

test("原文也找不到：null（页面据此不画那根下划线，卡片照样在）", () => {
  assert.equal(locateIn(TEXT, { qa: "qa-1", start: 0, end: 2, text: "这段话不在里面" }), null);
  assert.equal(locateIn("", { qa: "qa-1", start: 0, end: 1, text: "字" }), null);
});

test("空选文不进定位：零长度的下划线谁也点不到", () => {
  assert.equal(locateIn(TEXT, { qa: "qa-1", start: 3, end: 3, text: "" }), null);
});

test("重叠的区间合并成一段：两根下划线叠在一起时只认先长出来的那条", () => {
  const got = mergeRanges(
    [
      { id: "c-2", start: 5, end: 9 },
      { id: "c-1", start: 3, end: 7 },
      { id: "c-3", start: 20, end: 24 },
    ],
    100,
  );
  assert.deepEqual(got, [
    { id: "c-1", start: 3, end: 9, ids: ["c-1", "c-2"] },
    { id: "c-3", start: 20, end: 24, ids: ["c-3"] },
  ]);
});

test("区间合并：首尾相接不算重叠，越界的夹回正文", () => {
  const got = mergeRanges(
    [
      { id: "a", start: 0, end: 4 },
      { id: "b", start: 4, end: 8 },
      { id: "c", start: TEXT.length - 4, end: 999 },
    ],
    TEXT.length,
  );
  assert.deepEqual(
    got.map((r) => [r.start, r.end]),
    [
      [0, 4],
      [4, 8],
      [TEXT.length - 4, TEXT.length],
    ],
  );
});

test("合并时丢掉零长度与完全在正文之外的区间", () => {
  const got = mergeRanges(
    [
      { id: "a", start: 5, end: 5 },
      { id: "b", start: 200, end: 210 },
      { id: "c", start: 1, end: 2 },
    ],
    TEXT.length,
  );
  assert.deepEqual(
    got.map((r) => r.id),
    ["c"],
  );
});

test("trimRange：框选顺手多带上的两端空白不算选进去的字", () => {
  const text = "  跳过 大部分行  ";
  assert.deepEqual(trimRange(text, 0, text.length), { start: 2, end: 9 });
  assert.deepEqual(trimRange(text, 2, 4), { start: 2, end: 4 }, "已经贴边了就不动");
  assert.deepEqual(trimRange("   ", 0, 3), { start: 0, end: 3 }, "整段都是空白：原样交回去");
});

test("anchorOf：偏移与原文对得上就原样收下，对不上就按原文重算", () => {
  const got = anchorOf(TEXT, "qa-1", 3, 5);
  assert.deepEqual(got, { qa: "qa-1", start: 3, end: 5, text: TEXT.slice(3, 5) });
  const stale = anchorOf(TEXT, "qa-1", 0, 2, "查字典");
  const at = TEXT.indexOf("查字典");
  assert.deepEqual(stale, { qa: "qa-1", start: at, end: at + 3, text: "查字典" });
  assert.equal(anchorOf(TEXT, "qa-1", 0, 0), null, "空选文没有锚点");
});
