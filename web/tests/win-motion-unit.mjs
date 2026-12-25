/**
 * win-motion 纯函数守卫：源点缩放参数计算与第 0 帧中心偏差精修。
 *
 * 跑法：node --experimental-strip-types web/tests/win-motion-unit.mjs
 */
import assert from "node:assert/strict";
import {
  computeZoomVars,
  refineZoomVars,
  MIN_SOURCE_SCALE,
  MAX_SOURCE_SCALE,
  LOCAL_ENTER_SCALE,
} from "../src/win-motion.ts";

let passed = 0;
const ok = (cond, msg) => {
  assert.ok(cond, msg);
  passed += 1;
  console.log(`  ✓ ${msg}`);
};

// 1. 有触发按钮：源按钮中心在右侧 (1000, 700)，面板在 (200..600, 100..500)（中心 400, 300，宽 400）
const vars = computeZoomVars({ left: 200, top: 100, width: 400, height: 300 }, { cx: 1000, cy: 700, w: 80 });
ok(
  Math.abs(vars.tx - 600) < 1e-6 && Math.abs(vars.ty - 450) < 1e-6,
  "源按钮位移 = 按钮中心 (1000,700) − 面板中心 (400,250)",
);
ok(
  vars.scale === MIN_SOURCE_SCALE,
  `宽 80 的按钮对 400 宽弹窗（比值 0.2）夹到下限 ${MIN_SOURCE_SCALE}（${vars.scale}）`,
);
ok(vars.sourceCx === 1000 && vars.sourceCy === 700, "记录源按钮中心坐标");

// 2. 适中的按钮宽度比例在上下限之间
const mid = computeZoomVars({ left: 300, top: 200, width: 500, height: 300 }, { cx: 900, cy: 600, w: 200 });
ok(
  mid.scale > MIN_SOURCE_SCALE && mid.scale < MAX_SOURCE_SCALE && Math.abs(mid.scale - 0.4) < 1e-6,
  "缩放比 = 源宽 / 面板宽（在上下限内不夹）",
);

// 3. 无源按钮：原地轻微缩放（不带位移）
const local = computeZoomVars({ left: 0, top: 0, width: 400, height: 300 }, null);
ok(
  local.tx === 0 && local.ty === 0 && local.scale === LOCAL_ENTER_SCALE && local.sourceCx === null,
  "找不到触发源 → 原地缩放降级（tx=ty=0）",
);

// 4. 精修：假设祖先 zoom 为 1.5，第 0 帧实测面板中心偏了 (+30, -15) 视觉 px，修正后剩余偏差应为 0
let cur = refineZoomVars(vars, { cx: 1030, cy: 685 }, 1.5);
ok(
  Math.abs(cur.tx - (vars.tx - 20)) < 1e-6 && Math.abs(cur.ty - (vars.ty + 10)) < 1e-6,
  "refineZoomVars 按祖先 zoom 把屏幕像素偏差折算回局部 px",
);

console.log(`win-motion-unit: ${passed} passed`);
