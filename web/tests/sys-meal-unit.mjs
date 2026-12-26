/** 订餐周期（上月 21 号到本月 20 号）的日期算术。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cycleCells, cycleOf, localToday, shiftCycle } from "../src/sys-meal-model.ts";

test("21 号起算下一个周期，跨年也对", () => {
  assert.equal(cycleOf("2026-12-20"), "2026-12");
  assert.equal(cycleOf("2026-12-21"), "2027-01");
  assert.equal(shiftCycle("2027-01", -1), "2026-12");
  assert.equal(shiftCycle("2026-12", 1), "2027-01");
});

test("一个周期从上月 21 到本月 20，周一开头", () => {
  const cells = cycleCells("2027-01");
  const days = cells.filter(Boolean);
  assert.equal(days[0], "2026-12-21");
  assert.equal(days.at(-1), "2027-01-20");
  assert.equal(days.length, 31);
  assert.equal(cells.indexOf("2026-12-21"), 0, "2026-12-21 是周一，前面不补空");
  assert.equal(cycleCells("2026-03").filter(Boolean).length, 28, "2 月 21 到 3 月 20");
});

test("今天按本地日算", () => assert.equal(localToday(new Date(2026, 11, 26, 0, 5)), "2026-12-26"));
