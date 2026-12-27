/** 订餐页的日期算术、状态判断与草稿。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  allOrdered,
  cycleCells,
  cycleOf,
  dayKind,
  localToday,
  pruneDrafts,
  scopeDays,
  setDraft,
  shiftCycle,
  statsOf,
} from "../src/sys-meal-model.ts";

const day = (date, ordered = false, editable = true, reason = "") => ({ date, ordered, editable, reason });

test("21 号起算下一个周期，跨年也对", () => {
  assert.equal(cycleOf("2026-12-20"), "2026-12");
  assert.equal(cycleOf("2026-12-21"), "2027-01");
  assert.equal(shiftCycle("2027-01", -1), "2026-12");
  assert.equal(shiftCycle("2026-12", 1), "2027-01");
});

test("日历格：上月 21 到本月 20，周一开头，首尾补满整周", () => {
  const cells = cycleCells("2027-01");
  const inside = cells.filter((c) => c.inside);
  assert.equal(cells[0].date, "2026-12-21", "这天是周一，前面不补");
  assert.equal(inside.at(-1).date, "2027-01-20");
  assert.equal(inside.length, 31);
  assert.equal(cells.at(-1).date, "2027-01-24");
  for (const c of ["2026-03", "2026-07", "2026-12"]) assert.equal(cycleCells(c).length % 7, 0, c);
  assert.equal(cycleCells("2026-03").filter((c) => c.inside).length, 28, "2 月 21 到 3 月 20");
});

test("今天按本地日算", () => assert.equal(localToday(new Date(2026, 11, 26, 0, 5)), "2026-12-26"));

test("从原因认出锁定与休息日", () => {
  assert.equal(dayKind(day("2026-12-28")), "open");
  assert.equal(dayKind(day("2026-12-28", false, null)), "open");
  assert.equal(dayKind(day("2026-12-28", true, false, "这天被管理员锁定了，需要找管理员解锁")), "locked");
  assert.equal(dayKind(day("2027-01-01", false, false, "休息日（周末，或公司调休的节假日）")), "rest");
  assert.equal(dayKind(day("2026-12-26", false, false, "这天已经过去了，不能再改")), "rest", "过去的周六");
  assert.equal(dayKind(day("2026-12-25", false, false, "这天已经过去了，不能再改")), "closed");
});

test("统计：草稿算进去，休息日不算", () => {
  const days = [day("2026-12-25", true, false, "过去"), day("2026-12-26", false, false, "过去"), day("2026-12-28")];
  assert.deepEqual(statsOf(days, new Map()), { ordered: 1, notOrdered: 1, rate: 50 });
  assert.deepEqual(statsOf(days, new Map([["2026-12-28", true]])), { ordered: 2, notOrdered: 0, rate: 100 });
  assert.deepEqual(statsOf([], new Map()), { ordered: 0, notOrdered: 0, rate: 0 });
});

test("本周是周一到周日，只含能改的；周日也落在同一周", () => {
  const days = [
    day("2026-12-27"),
    day("2026-12-28"),
    day("2026-12-31", false, false, "休息日"),
    day("2027-01-03"),
    day("2027-01-04"),
  ];
  const week = (today) => scopeDays(days, "week", today).map((d) => d.date);
  assert.deepEqual(week("2026-12-30"), ["2026-12-28", "2027-01-03"]);
  assert.deepEqual(week("2027-01-03"), ["2026-12-28", "2027-01-03"]);
  assert.equal(scopeDays(days, "cycle", "2026-12-30").length, 4);
  assert.equal(allOrdered([], new Map()), false);
});

test("草稿：改回原样就不算；新数据来了丢掉失效的", () => {
  const drafts = new Map();
  const a = day("2026-12-28");
  setDraft(drafts, a, true);
  assert.equal(drafts.size, 1);
  setDraft(drafts, a, false);
  assert.equal(drafts.size, 0);
  for (const d of ["2026-12-28", "2026-12-29", "2026-12-30", "2027-02-01"]) drafts.set(d, true);
  pruneDrafts(drafts, [day("2026-12-28"), day("2026-12-29", true), day("2026-12-30", false, false, "锁定")]);
  assert.deepEqual([...drafts], [["2026-12-28", true]]);
});
