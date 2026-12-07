/**
 * 中八球台的画布（#949）：2D 俯视，只画传进来的球位，不推进物理。
 *
 * 画法：台面（呢绒）→ 库边 → 袋口 → 影子 → 球 → 瞄准线。
 * 跳球表现按高度来：球离台面越高画得越大，影子留在台面上并朝右下方偏（`z` 越大偏得越远），
 * 所以「这颗球在空中」一眼能看出来；落袋的球直接不画。
 */

import { PHYS, pockets } from "../../../../peer/src/game/pool/physics.ts";
import type { AimGuide, PoolFrameBall } from "../../../../peer/src/game/pool/physics.ts";
import { TABLE_RAIL, fitTable, toScreen, toTable } from "./pool-geom.ts";
import type { Point, TableFit } from "./pool-geom.ts";

/** 1–7 全色、9–15 花色、8 号黑；母球单独一个白。颜色取自台球实物，不跟 mac 主题走。 */
const BALL_COLORS: Record<number, string> = {
  1: "#e3b33a",
  2: "#2a63b0",
  3: "#c8453c",
  4: "#5b3b86",
  5: "#cf6a24",
  6: "#27795a",
  7: "#7c2530",
  8: "#17191e",
  9: "#e3b33a",
  10: "#2a63b0",
  11: "#c8453c",
  12: "#5b3b86",
  13: "#cf6a24",
  14: "#27795a",
  15: "#7c2530",
};
const CUE_COLOR = "#f4f1e8";

const CLOTH = "#2f7d5b";
const CLOTH_DARK = "#256a4c";
const RAIL_FILL = "#5a3a26";
const RAIL_LINE = "#3c2516";
const POCKET_FILL = "#0d0f10";
const AIM_LINE = "rgba(255, 255, 255, 0.72)";
const GHOST_LINE = "rgba(255, 255, 255, 0.9)";
/** 拖自由球时的落点圈：合法绿、非法红（规格 §3.5）。 */
const PLACE_OK = "#5fe08d";
const PLACE_BAD = "#ff5a52";
const SHADOW = "rgba(0, 0, 0, 0.28)";
const STRIPE = "#f6f3ea";
const INK = "#16181c";

/** 跳起时每毫米高度把球放大多少（0.35 → 球顶到 `RAIL_H` 时大约大 17%）。 */
const LIFT_SCALE = 0.0035;
/** 影子每毫米高度偏移多少像素（换算成台面毫米后再乘 scale）。 */
const SHADOW_SHIFT = 0.9;
/** 球号在多大以上才画得下（屏幕像素半径）。 */
const LABEL_MIN_R = 9;

function isStripe(id: number): boolean {
  return id >= 9 && id <= 15;
}

function colorOf(id: number): string {
  return id === 0 ? CUE_COLOR : (BALL_COLORS[id] ?? CUE_COLOR);
}

/** 顶栏 / 进袋球列表用：给一颗球画一个带号的小圆片（不是台面上的球）。 */
export function ballChip(id: number, size = 18): HTMLCanvasElement {
  const cv = document.createElement("canvas");
  cv.className = "pool-chip";
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  cv.width = Math.round(size * dpr);
  cv.height = Math.round(size * dpr);
  cv.style.width = `${size}px`;
  cv.style.height = `${size}px`;
  const ctx = cv.getContext("2d");
  if (!ctx) return cv;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const r = size / 2 - 1;
  drawBall(ctx, size / 2, size / 2, r, id, 5);
  return cv;
}

function drawBall(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, id: number, labelMin: number): void {
  ctx.fillStyle = colorOf(id);
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();

  if (isStripe(id)) {
    // 花色球：上下两条色带之间露出白底。
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = STRIPE;
    ctx.fillRect(x - r, y - r * 0.42, r * 2, r * 0.84);
    ctx.restore();
  }
  if (id !== 0 && r >= labelMin) {
    ctx.fillStyle = isStripe(id) ? INK : STRIPE;
    ctx.font = `600 ${Math.round(r * 0.9)}px system-ui, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String(id), x, y + 0.5);
  }
}

/** 投影：球离台面 `z` 毫米时影子落在哪（朝右下方偏）。 */
function shadowOf(b: PoolFrameBall): { x: number; y: number; r: number; alpha: number } {
  const lift = Math.max(0, b.z);
  const grow = 1 + lift * LIFT_SCALE;
  return {
    x: b.x + lift * SHADOW_SHIFT,
    y: b.y + lift * SHADOW_SHIFT * 0.6,
    r: PHYS.BALL_R * grow,
    alpha: Math.max(0.35, 1 - lift / 160),
  };
}

export class PoolCanvas {
  readonly el: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private fit: TableFit = fitTable(0, 0);
  private width = 0;
  private height = 0;
  private dpr = 1;
  private balls: readonly PoolFrameBall[] = [];
  private aim: AimGuide | null = null;
  private cueAt: Point | null = null;
  private placing = false;
  private placingLegal = true;

  constructor() {
    this.el = document.createElement("canvas");
    this.el.className = "pool-canvas";
    const ctx = this.el.getContext("2d");
    if (!ctx) throw new Error("2d 画布不可用");
    this.ctx = ctx;
  }

  resize(width: number, height: number, dpr: number): void {
    this.width = Math.max(1, Math.floor(width));
    this.height = Math.max(1, Math.floor(height));
    this.dpr = Math.max(1, dpr);
    this.el.width = Math.round(this.width * this.dpr);
    this.el.height = Math.round(this.height * this.dpr);
    this.fit = fitTable(this.width, this.height);
    this.draw();
  }

  /** 当前球位（静止快照，或动画里的一帧）。 */
  setBalls(balls: readonly PoolFrameBall[]): void {
    this.balls = balls;
  }

  /** 瞄准线（只到第一接触点）；`cueAt` 是瞄准起点（拖动白球时就是白球的新位置）。 */
  setAim(aim: AimGuide | null, cueAt: Point | null): void {
    this.aim = aim;
    this.cueAt = cueAt;
  }

  /** 是否处于「正在拖白球」的视觉态（画一个落点圈）；`legal` 决定圈是绿是红。 */
  setPlacing(on: boolean, legal = true): void {
    this.placing = on;
    this.placingLegal = legal;
  }

  /** 画布像素（相对画布左上角）→ 台面毫米。 */
  screenToTable(sx: number, sy: number): Point {
    return toTable({ x: sx, y: sy }, this.fit);
  }

  draw(): void {
    const { ctx } = this;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);
    this.drawTable();
    this.drawShadows();
    this.drawBalls();
    this.drawAim();
  }

  private drawTable(): void {
    const { ctx, fit } = this;
    const rail = TABLE_RAIL * fit.scale;
    const tl = toScreen({ x: 0, y: 0 }, fit);
    const w = PHYS.TABLE_W * fit.scale;
    const h = PHYS.TABLE_H * fit.scale;

    ctx.fillStyle = RAIL_FILL;
    ctx.fillRect(tl.x - rail, tl.y - rail, w + rail * 2, h + rail * 2);
    ctx.strokeStyle = RAIL_LINE;
    ctx.lineWidth = 1;
    ctx.strokeRect(tl.x - rail + 0.5, tl.y - rail + 0.5, w + rail * 2 - 1, h + rail * 2 - 1);

    ctx.fillStyle = CLOTH;
    ctx.fillRect(tl.x, tl.y, w, h);
    ctx.strokeStyle = CLOTH_DARK;
    ctx.lineWidth = 1;
    ctx.strokeRect(tl.x + 0.5, tl.y + 0.5, w - 1, h - 1);

    // 开球线：摆白球不能越过它。
    const head = toScreen({ x: PHYS.HEAD_X, y: 0 }, fit);
    ctx.strokeStyle = CLOTH_DARK;
    ctx.beginPath();
    ctx.moveTo(head.x, tl.y);
    ctx.lineTo(head.x, tl.y + h);
    ctx.stroke();

    ctx.fillStyle = POCKET_FILL;
    for (const p of pockets()) {
      const c = toScreen(p, fit);
      ctx.beginPath();
      ctx.arc(c.x, c.y, p.r * fit.scale, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  private drawShadows(): void {
    const { ctx, fit } = this;
    ctx.fillStyle = SHADOW;
    for (const b of this.balls) {
      if (b.pocketed) continue;
      const s = shadowOf(b);
      const c = toScreen(s, fit);
      ctx.globalAlpha = s.alpha;
      ctx.beginPath();
      ctx.arc(c.x, c.y, s.r * fit.scale, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  private drawBalls(): void {
    const { ctx, fit } = this;
    const base = PHYS.BALL_R * fit.scale;
    // 空气中的球后画，免得不飞的球被挡住。
    const order = [...this.balls].sort((p, q) => p.z - q.z);
    for (const b of order) {
      if (b.pocketed) continue;
      const c = toScreen(b, fit);
      const r = base * (1 + Math.max(0, b.z) * LIFT_SCALE);
      drawBall(ctx, c.x, c.y, r, b.id, LABEL_MIN_R);
    }
    if (this.placing && this.cueAt) {
      const c = toScreen(this.cueAt, fit);
      ctx.strokeStyle = this.placingLegal ? PLACE_OK : PLACE_BAD;
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.arc(c.x, c.y, base + 3, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  private drawAim(): void {
    const { ctx, fit } = this;
    if (!this.aim) return;
    const from = this.cueAt ?? this.balls.find((b) => b.id === 0 && !b.pocketed);
    if (!from) return;
    const a = toScreen({ x: from.x, y: from.y }, fit);
    const g = toScreen({ x: this.aim.ghostX, y: this.aim.ghostY }, fit);

    ctx.strokeStyle = AIM_LINE;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(g.x, g.y);
    ctx.stroke();

    // ghost ball：第一接触点上母球会停在哪。
    ctx.strokeStyle = GHOST_LINE;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.arc(g.x, g.y, PHYS.BALL_R * fit.scale, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
  }
}
