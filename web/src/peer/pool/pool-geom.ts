/**
 * 中八球台的页面几何：台面怎么塞进画布、屏幕点怎么换回台面坐标、击球点怎么吸附、蓄力怎么换力度。
 *
 * 这里只做「显示侧」的换算，量纲与权威物理一致（毫米；原点在台面左上角内沿，x 向右、y 向下）。
 * 瞄准求交与母球合法位置不在这里算 —— 直接用 `peer/src/game/pool/physics.ts` 的 `aimGuide` /
 * `isLegalCueSpot`，页面与权威共用同一份。
 */
import { PHYS } from "../../../../peer/src/game/pool/physics.ts";

/** 画布上给库边留的边距（毫米，台面内外沿之间）。 */
export const TABLE_RAIL = 60;

/** 按住蓄力多久蓄满（毫秒）。 */
export const CHARGE_MS = 1500;

/** 击球点九档的档位值：左塞 / 中 / 右塞 × 低杆 / 中杆 / 高杆。 */
const TIP_STEP = 0.7;

export interface Point {
  x: number;
  y: number;
}

/** 台面 → 画布的等比映射：`scale` 是毫米到 px 的比例，`ox` / `oy` 是台面左上角在画布上的位置。 */
export interface TableFit {
  scale: number;
  ox: number;
  oy: number;
}

/** 库边加台面在毫米下占的总宽 / 总高。 */
const OUTER_W = PHYS.TABLE_W + TABLE_RAIL * 2;
const OUTER_H = PHYS.TABLE_H + TABLE_RAIL * 2;

/**
 * 把台面等比放进 `w × h` 的画布：横竖都不溢出（连库边一起），整体居中。
 * 画布太窄时按宽受限，太扁时按高受限；画布比球台还小就照样缩小，不放大超过 1:1 的上限由调用方决定。
 */
export function fitTable(w: number, h: number): TableFit {
  const scale = Math.max(Math.min(w / OUTER_W, h / OUTER_H), 1e-6);
  return {
    scale,
    ox: (w - OUTER_W * scale) / 2 + TABLE_RAIL * scale,
    oy: (h - OUTER_H * scale) / 2 + TABLE_RAIL * scale,
  };
}

/** 台面坐标（毫米）→ 画布坐标（px）。 */
export function toScreen(p: Point, fit: TableFit): Point {
  return { x: fit.ox + p.x * fit.scale, y: fit.oy + p.y * fit.scale };
}

/** 画布坐标（px）→ 台面坐标（毫米）。 */
export function toTable(s: Point, fit: TableFit): Point {
  return { x: (s.x - fit.ox) / fit.scale, y: (s.y - fit.oy) / fit.scale };
}

function nearestStep(v: number): number {
  const k = Math.max(-1, Math.min(1, Math.round(v / TIP_STEP)));
  // `-0` 过 JSON 会变回 `0`，但 `deepEqual` 认得出来；统一成 `0`，免得档位值在测试与快照里长得不一样。
  return k === 0 ? 0 : k * TIP_STEP;
}

/**
 * 击球点小圆盘上的归一化坐标（圆心 0,0；x 右为右塞、y 下为低杆）→ 九档之一。
 * 圆盘外的点先夹回圆内再吸附；吸附用「就近取档」，所以手感是档位而不是连续值。
 */
export function snapTip(nx: number, ny: number): { tipX: number; tipY: number } {
  const len = Math.sqrt(nx * nx + ny * ny);
  const k = len > 1 ? 1 / len : 1;
  return { tipX: nearestStep(nx * k), tipY: nearestStep(ny * k) };
}

/** 按住 `ms` 毫秒对应的力度（0–100），`CHARGE_MS` 蓄满后封顶；负时长按 0 算。 */
export function chargePower(ms: number): number {
  if (!(ms > 0)) return 0;
  return Math.min(100, (ms / CHARGE_MS) * 100);
}
