/**
 * 荧光笔标记与页颜色（#870）：定位、回退、合并、增删。
 *
 * 这一层不碰 DOM：把标记画成 `<mark>`、把色盘摆出来、量「100% 与 150% 下是不是同一段字」都在页面那边
 * （`anchors-dom.ts` / `topic.ts`）与探针里（`probes/learning-marks.mjs`）。
 *
 *   node --experimental-strip-types web/tests/learning-marks-unit.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";

const { TONE_COUNT, toneClass, markSpans, markOfSelection, addMark, removeMark } = await import(
  "../src/learning/marks.ts"
);

const TEXT = "索引之所以快，是因为它跳过大部分行。就像查字典不用从头翻。";

test("页颜色：只认 0~17 的整数，其余一律没有颜色（不是「凑到最近一档」）", () => {
  assert.equal(TONE_COUNT, 18);
  assert.equal(toneClass(0), "tone-0");
  assert.equal(toneClass(17), "tone-17");
  for (const raw of [18, -1, 3.5, "3", null, undefined, Number.NaN]) assert.equal(toneClass(raw), null, String(raw));
});

test("标记按偏移定位；同一段字出现两次时分得清是哪一个", () => {
  const twice = "跳过很多，跳过更多。";
  const second = twice.lastIndexOf("跳过");
  const first = twice.indexOf("跳过");
  const spans = markSpans(twice, [
    { start: second, end: second + 2, text: "跳过" },
    { start: first, end: first + 2, text: "跳过" },
  ]);
  assert.deepEqual(spans, [
    { start: first, end: first + 2 },
    { start: second, end: second + 2 },
  ]);
});

test("偏移对不上时按原文回退一次（渲染改过了，标记不该跟着丢）", () => {
  const at = TEXT.indexOf("查字典");
  const spans = markSpans(TEXT, [{ start: 0, end: 3, text: "查字典" }]);
  assert.deepEqual(spans, [{ start: at, end: at + 3 }]);
});

test("原文也找不到：数据留着，页面不画（不是画在半路上）", () => {
  assert.deepEqual(markSpans(TEXT, [{ start: 0, end: 3, text: "这段不在里面" }]), []);
  assert.deepEqual(markSpans("", [{ start: 0, end: 3, text: "索引" }]), []);
});

test("重叠的两处标记合并成一段（叠着画只会点一次删掉一半）", () => {
  const spans = markSpans(TEXT, [
    { start: 3, end: 8, text: TEXT.slice(3, 8) },
    { start: 5, end: 10, text: TEXT.slice(5, 10) },
  ]);
  assert.deepEqual(spans, [{ start: 3, end: 10 }]);
});

test("坏形状逐条丢掉，不影响别的标记", () => {
  const ok = TEXT.indexOf("大部分行");
  const spans = markSpans(TEXT, [
    "不是对象",
    { start: 5, end: 3, text: "反着的" },
    { start: 0, end: 2, text: "   " },
    { start: "0", end: 2, text: "不是数字" },
    { start: ok, end: ok + 4, text: "大部分行" },
  ]);
  assert.deepEqual(spans, [{ start: ok, end: ok + 4 }]);
  assert.deepEqual(markSpans(TEXT, "不是数组"), []);
});

test("选中一段：两端空白不算，空选文给 null", () => {
  const got = markOfSelection("  跳过 大部分行  ", 0, 13);
  assert.deepEqual(got, { start: 2, end: 9, text: "跳过 大部分行" });
  assert.equal(markOfSelection(TEXT, 4, 4), null);
  assert.equal(markOfSelection("   ", 0, 3), null);
});

test("加一处标记：已经标过的这段不重复加；挨着的不合并", () => {
  const a = { start: 0, end: 4, text: TEXT.slice(0, 4) };
  const b = { start: 4, end: 8, text: TEXT.slice(4, 8) };
  let list = addMark([], a);
  list = addMark(list, { start: 1, end: 3, text: TEXT.slice(1, 3) });
  assert.deepEqual(list, [a], "叠在已有的那处上，不再加一条");
  list = addMark(list, b);
  assert.deepEqual(list, [a, b], "首尾相接是两处");
});

test("取消标记：点到的区间与它相交就删掉它，别的标记不动", () => {
  const a = { start: 0, end: 4, text: TEXT.slice(0, 4) };
  const b = { start: 10, end: 14, text: TEXT.slice(10, 14) };
  assert.deepEqual(removeMark([a, b], { start: 2, end: 6 }), [b]);
  assert.deepEqual(removeMark([a, b], { start: 5, end: 8 }), [a, b], "没碰到的不删");
});
