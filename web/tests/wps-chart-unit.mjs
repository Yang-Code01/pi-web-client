// WPS 幻灯片图表的纯函数单测：值轴自动刻度（Excel 规则）与数字格式。
// 期望值取自 WPS 截图：柱状图 82/88/79/91 → 轴 72..92；折线 92/94/90/95/97 → 轴 86..98。
import assert from "node:assert/strict";
import { test } from "node:test";
import { fmtNum, scaleOf } from "../src/slides/wps/chart.ts";

const bar = { groups: [], fmt: undefined };

test("柱状图：数据离 0 远时不从 0 起（与 WPS 截图一致 72..92）", () => {
  const s = scaleOf(bar, [82, 88, 79, 91]);
  assert.equal(s.lo, 72);
  assert.equal(s.hi, 92);
});

test("折线图：自动刻度 86..98", () => {
  const s = scaleOf(bar, [92, 94, 90, 95, 97]);
  assert.equal(s.lo, 86);
  assert.equal(s.hi, 98);
});

test("数据从 0 起、范围大：从 0 起", () => {
  const s = scaleOf(bar, [10, 50, 30]);
  assert.equal(s.lo, 0);
  assert.ok(s.hi >= 50);
});

test("显式 min/max/majorUnit 优先", () => {
  const s = scaleOf({ ...bar, min: 0, max: 100, major: 20 }, [82, 88]);
  assert.deepEqual([s.lo, s.hi, s.step], [0, 100, 20]);
});

test("majorUnit 为 0 不死循环", () => {
  const s = scaleOf({ ...bar, major: 0 }, [1, 2, 3]);
  assert.ok(s.step > 0);
});

test("数字格式：百分号（引号字面量不乘 100，裸 % 乘 100）", () => {
  assert.equal(fmtNum(40, '0"%"'), "40%");
  assert.equal(fmtNum(0.4, "0.0%"), "40.0%");
  assert.equal(fmtNum(91), "91");
  assert.equal(fmtNum(1234.5, "#,##0.0"), "1,234.5");
  assert.equal(fmtNum(-3, "0"), "-3");
});
