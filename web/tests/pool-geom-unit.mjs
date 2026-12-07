/**
 * 中八球台几何与输入换算的单测（`node --experimental-strip-types --test web/tests/pool-geom-unit.mjs`）。
 *
 * 页面这一侧不重算物理：瞄准求交（`aimGuide`）与母球合法位置（`isLegalCueSpot`）都是
 * `peer/src/game/pool/physics.ts` 的导出，权威与页面共用一份，在 `peer/test/pool-physics.test.ts` 里测。
 * 这里只钉住页面独有的三件事：台面怎么塞进画布、屏幕点怎么换回台面坐标、击球点怎么吸附成九档。
 */
import assert from "node:assert/strict";
import test from "node:test";

import { PHYS } from "../../peer/src/game/pool/physics.ts";
import { chargePower, fitTable, snapTip, toScreen, toTable } from "../src/peer/pool/pool-geom.ts";

const RAIL = 60; // 台边（画布上留给库边的边距），与 pool-geom.ts 的 TABLE_RAIL 一致

test("fitTable：等比缩放，横竖都不溢出画布", () => {
  const fit = fitTable(800, 400);
  const w = PHYS.TABLE_W * fit.scale;
  const h = PHYS.TABLE_H * fit.scale;

  assert.ok(w <= 800, `台面宽 ${w} 超过画布 800`);
  assert.ok(h <= 400, `台面高 ${h} 超过画布 400`);
  // 台面连库边一起要在画布内。
  assert.ok(w + RAIL * 2 * fit.scale <= 800 + 1e-6);
  assert.ok(h + RAIL * 2 * fit.scale <= 400 + 1e-6);
});

test("fitTable：窄画布按宽受限，扁画布按高受限", () => {
  const narrow = fitTable(400, 2000);
  assert.ok(narrow.scale > 0);
  // 宽受限：台面宽 + 两条库边 ≈ 画布宽。
  assert.ok(Math.abs(PHYS.TABLE_W * narrow.scale + RAIL * 2 * narrow.scale - 400) < 1e-6);

  const flat = fitTable(2000, 200);
  assert.ok(Math.abs(PHYS.TABLE_H * flat.scale + RAIL * 2 * flat.scale - 200) < 1e-6);
});

test("fitTable：台面居中，左右留白相等", () => {
  const fit = fitTable(1000, 500);
  const left = toScreen({ x: 0, y: 0 }, fit).x;
  const right = 1000 - toScreen({ x: PHYS.TABLE_W, y: 0 }, fit).x;

  assert.ok(Math.abs(left - right) < 1e-6, `左留白 ${left} ≠ 右留白 ${right}`);
});

test("toScreen / toTable 互逆：台面上任一点往返误差为零", () => {
  const fit = fitTable(900, 520);
  const spots = [
    { x: 0, y: 0 },
    { x: PHYS.TABLE_W, y: PHYS.TABLE_H },
    { x: PHYS.HEAD_X, y: PHYS.TABLE_H / 2 },
    { x: 1234.5, y: 678.25 },
  ];

  for (const p of spots) {
    const back = toTable(toScreen(p, fit), fit);
    assert.ok(Math.abs(back.x - p.x) < 1e-6, `${p.x} → ${back.x}`);
    assert.ok(Math.abs(back.y - p.y) < 1e-6, `${p.y} → ${back.y}`);
  }
});

test("toScreen：y 轴朝下（台面 y 越大，屏幕上越靠下），与物理坐标一致", () => {
  const fit = fitTable(900, 520);
  const top = toScreen({ x: 100, y: 0 }, fit);
  const bottom = toScreen({ x: 100, y: PHYS.TABLE_H }, fit);

  assert.ok(bottom.y > top.y, `y 应朝下：${top.y} vs ${bottom.y}`);
  assert.equal(top.x, bottom.x);
});

test("snapTip：圆盘上任意点吸附到九档（3×3）", () => {
  // 正中。
  assert.deepEqual(snapTip(0, 0), { tipX: 0, tipY: 0 });
  // 四个角。
  assert.deepEqual(snapTip(0.95, 0.95), { tipX: 0.7, tipY: 0.7 });
  assert.deepEqual(snapTip(-0.95, -0.95), { tipX: -0.7, tipY: -0.7 });
  // 边中。
  assert.deepEqual(snapTip(0.9, 0.05), { tipX: 0.7, tipY: 0 });
  // 落在两档之间取近的那一档。
  assert.deepEqual(snapTip(0.2, -0.2), { tipX: 0, tipY: 0 });
  assert.deepEqual(snapTip(0.5, 0.1), { tipX: 0.7, tipY: 0 });
});

test("snapTip：圆盘外（半径 > 1）先夹回圆内再吸附，结果仍在九档上", () => {
  const out = snapTip(3, -4);
  const steps = [-0.7, 0, 0.7];

  assert.ok(steps.includes(out.tipX), `tipX=${out.tipX} 不在九档上`);
  assert.ok(steps.includes(out.tipY), `tipY=${out.tipY} 不在九档上`);
  // 第四象限方向（x 正、y 负）→ 右塞 + 低杆。
  assert.deepEqual(out, { tipX: 0.7, tipY: -0.7 });
});

test("snapTip：低杆那两档够得着跳球门槛（tipY <= JUMP_TIP_MAX）", () => {
  assert.ok(snapTip(0, -0.9).tipY <= PHYS.JUMP_TIP_MAX, "正低杆应能触发跳球");
  assert.ok(snapTip(0.9, -0.9).tipY <= PHYS.JUMP_TIP_MAX, "低杆加塞应能触发跳球");
  assert.ok(snapTip(0, 0).tipY > PHYS.JUMP_TIP_MAX, "中杆不该触发跳球");
});

test("chargePower：按住越久力度越大，到 100 封顶", () => {
  assert.equal(chargePower(0), 0);
  assert.ok(chargePower(300) > chargePower(100));
  assert.equal(chargePower(10_000), 100);
  assert.equal(chargePower(1_000_000), 100);
});

test("chargePower：蓄满用时固定（可预期的手感），负时长按 0 算", () => {
  // 蓄满时间写在 pool-geom.ts 的 CHARGE_MS 里：这里按「1.5 秒蓄满」这个口径钉住。
  assert.equal(chargePower(750), 50);
  assert.equal(chargePower(1500), 100);
  assert.equal(chargePower(-50), 0);
});
