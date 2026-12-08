import {
  BILLIARDS_HALF_LENGTH,
  BILLIARDS_HALF_WIDTH,
  BILLIARDS_POCKETS,
  BILLIARDS_TABLE,
} from "../../../peer/src/game/billiards/table.ts";
import type { BilliardsAim, BilliardsBallView, BilliardsSnapshot } from "./billiards-types.ts";

/**
 * 中八球桌的画布（#940）：侧视 / 俯视两个视角，只画快照，不推进物理。
 * 投影公式与袋口、球色取自主检出的 `.scratch/billiards/prototype`（侧视是带透视的 3/4 机位）。
 */

export type BilliardsView = "side" | "top";

const OUT_X = BILLIARDS_HALF_LENGTH + BILLIARDS_TABLE.rail;
const OUT_Y = BILLIARDS_HALF_WIDTH + BILLIARDS_TABLE.rail;
const TAU = Math.PI * 2;

const BALL_COLORS: Record<number, string> = {
  1: "#e3b33a",
  2: "#2a63b0",
  3: "#c8453c",
  4: "#5b3b86",
  5: "#cf6a24",
  6: "#27795a",
  7: "#7c2530",
  8: "#15171c",
  9: "#e3b33a",
  10: "#2a63b0",
  11: "#c8453c",
  12: "#5b3b86",
  13: "#cf6a24",
  14: "#27795a",
  15: "#7c2530",
};

/** 旋转盘配色跟球台同一套：色值只住在 canvas（D546），面板只拿变量。 */
export const SPIN_DIAL = {
  face: "rgba(246,243,234,.92)",
  ring: "rgba(20,24,28,.35)",
  cross: "rgba(20,24,28,.15)",
  dot: BALL_COLORS[3],
} as const;

interface Cam {
  px: number;
  py: number;
  pz: number;
  fx: number;
  fy: number;
  fz: number;
  rx: number;
  ry: number;
  rz: number;
  ux: number;
  uy: number;
  uz: number;
  fov: number;
  ortho: boolean;
}

interface Point {
  x: number;
  y: number;
  z: number;
}

function makeCam(view: BilliardsView): Cam {
  const side = view === "side";
  const [px, py, pz] = side ? [0, -2600, 3000] : [0, 0, 4800];
  const [lx, ly, lz] = side ? [0, -80, 0] : [0, 0, 0];
  let fx = lx - px;
  let fy = ly - py;
  let fz = lz - pz;
  const fl = Math.hypot(fx, fy, fz) || 1;
  fx /= fl;
  fy /= fl;
  fz /= fl;
  let rx = 1;
  let ry = 0;
  const rz = 0;
  if (side) {
    rx = fy;
    ry = -fx;
    const rl = Math.hypot(rx, ry) || 1;
    rx /= rl;
    ry /= rl;
  }
  let ux = ry * fz - rz * fy;
  let uy = rz * fx - rx * fz;
  let uz = rx * fy - ry * fx;
  const ul = Math.hypot(ux, uy, uz) || 1;
  ux /= ul;
  uy /= ul;
  uz /= ul;
  return { px, py, pz, fx, fy, fz, rx, ry, rz, ux, uy, uz, fov: 900, ortho: !side };
}

export class BilliardsCanvas {
  readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private view: BilliardsView = "side";
  private snap: BilliardsSnapshot | null = null;
  /** 滚球时那块实时覆盖：非 null 就画它（帧插值），否则画快照里的球位。 */
  private live: BilliardsBallView[] | null = null;
  private aim: BilliardsAim | null = null;
  /** 辅助瞄准线/幽灵球；关掉只留球杆，便于练手感。 */
  private assist = true;
  private ghost: { x: number; y: number; valid: boolean } | null = null;
  private called: number | null = null;
  private callable = false;
  private cam = makeCam("side");
  private fit = { cx: 0, cy: 0, s: 1 };
  private cssW = 0;
  private cssH = 0;

  constructor() {
    this.canvas = document.createElement("canvas");
    this.canvas.className = "bl-canvas";
    const ctx = this.canvas.getContext("2d");
    if (!ctx) throw new Error("画布不可用");
    this.ctx = ctx;
  }

  resize(width: number, height: number, dpr: number): void {
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    this.cssW = w;
    this.cssH = h;
    this.canvas.width = Math.floor(w * dpr);
    this.canvas.height = Math.floor(h * dpr);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.buildFit(w, h);
    this.render();
  }

  setView(view: BilliardsView): void {
    this.view = view;
    this.cam = makeCam(view);
    this.buildFit(this.cssW, this.cssH);
    this.render();
  }

  setAssist(on: boolean): void {
    this.assist = on;
    this.render();
  }

  /**
   * 滚球帧的球位（#943）：只换得掉画上的球，`snap` 里的其余状态（轮到谁、钟、结果）不受影响。
   * 传 `null` 退回快照。
   */
  setBalls(balls: BilliardsBallView[] | null): void {
    this.live = balls;
    this.render();
  }

  setSnapshot(snap: BilliardsSnapshot | null, aim: BilliardsAim | null): void {
    this.snap = snap;
    this.aim = aim;
    this.render();
  }

  /** 自由球时跟着鼠标的幽灵球；`valid` 决定画绿还是红。 */
  setGhost(ghost: { x: number; y: number; valid: boolean } | null): void {
    this.ghost = ghost;
    this.render();
  }

  /** 该打 8 号时把袋口画成可点的；`called` 是已经指下的那个袋口。 */
  setCallable(callable: boolean, called: number | null): void {
    this.callable = callable;
    this.called = called;
    this.render();
  }

  /** 鼠标点落在哪个袋口上（没落在袋口上返回 null）。 */
  pocketAt(sx: number, sy: number): number | null {
    let best: number | null = null;
    let bestD = Number.POSITIVE_INFINITY;
    BILLIARDS_POCKETS.forEach((p, i) => {
      const c = this.P(p.x, p.y, BILLIARDS_TABLE.railHeight + 1);
      const d = Math.hypot(sx - c.x, sy - c.y);
      const limit = Math.max(18, this.fit.s * p.r * 1.8);
      if (d < limit && d < bestD) {
        bestD = d;
        best = i;
      }
    });
    return best;
  }

  /** 把一个鼠标点换算成台面坐标（z = 台呢高度），用来算瞄准角。 */
  screenToTable(sx: number, sy: number): { x: number; y: number } {
    if (this.cam.ortho) return { x: (sx - this.fit.cx) / this.fit.s, y: -(sy - this.fit.cy) / this.fit.s };
    const A = this.cam.fov;
    const s = this.fit.s;
    const dx = (sx - this.fit.cx) / (A * s);
    const dy = -(sy - this.fit.cy) / (A * s);
    const d = {
      x: this.cam.fx + this.cam.rx * dx + this.cam.ux * dy,
      y: this.cam.fy + this.cam.ry * dx + this.cam.uy * dy,
      z: this.cam.fz + this.cam.rz * dx + this.cam.uz * dy,
    };
    const t = (2 - this.cam.pz) / (d.z || 1e-9);
    return { x: this.cam.px + d.x * t, y: this.cam.py + d.y * t };
  }

  private projRaw(x: number, y: number, z: number): Point {
    const vx = x - this.cam.px;
    const vy = y - this.cam.py;
    const vz = z - this.cam.pz;
    const d = vx * this.cam.fx + vy * this.cam.fy + vz * this.cam.fz;
    if (d < 1) return { x: 0, y: 0, z: 1 };
    const rx = vx * this.cam.rx + vy * this.cam.ry + vz * this.cam.rz;
    const uy = vx * this.cam.ux + vy * this.cam.uy + vz * this.cam.uz;
    return { x: (rx / d) * this.cam.fov, y: -(uy / d) * this.cam.fov, z: d };
  }

  private P(x: number, y: number, z: number): Point {
    if (this.cam.ortho) return { x: this.fit.cx + x * this.fit.s, y: this.fit.cy - y * this.fit.s, z: 4800 - z };
    const r = this.projRaw(x, y, z);
    return { x: this.fit.cx + r.x * this.fit.s, y: this.fit.cy + r.y * this.fit.s, z: r.z };
  }

  private ballR(worldR: number, rawZ: number): number {
    return this.cam.ortho ? worldR * this.fit.s : worldR * (this.cam.fov / rawZ) * this.fit.s;
  }

  private buildFit(w: number, h: number): void {
    if (this.view === "top") {
      const s = Math.min((w - 40) / 2900, (h - 32) / 1630);
      this.fit = { s, cx: w / 2, cy: h / 2 };
      return;
    }
    const corners = [
      [-OUT_X, -OUT_Y, 0],
      [OUT_X, -OUT_Y, 0],
      [OUT_X, OUT_Y, 0],
      [-OUT_X, OUT_Y, 0],
      [-OUT_X, -OUT_Y, BILLIARDS_TABLE.railHeight],
      [OUT_X, -OUT_Y, BILLIARDS_TABLE.railHeight],
      [OUT_X, OUT_Y, BILLIARDS_TABLE.railHeight],
      [-OUT_X, OUT_Y, BILLIARDS_TABLE.railHeight],
    ].map(([x, y, z]) => this.projRaw(x, y, z));
    const xs = corners.map((p) => p.x);
    const ys = corners.map((p) => p.y);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const s = Math.min((w - 44) / Math.max(1, maxX - minX), (h - 34) / Math.max(1, maxY - minY));
    this.fit = {
      s,
      cx: w / 2 - ((minX + maxX) / 2) * s,
      cy: h / 2 - ((minY + maxY) / 2) * s,
    };
  }

  private path(pts: Point[]): void {
    this.ctx.beginPath();
    pts.forEach((p, i) => (i ? this.ctx.lineTo(p.x, p.y) : this.ctx.moveTo(p.x, p.y)));
    this.ctx.closePath();
  }

  private fill(pts: Point[], fill: string | CanvasGradient): void {
    this.path(pts);
    this.ctx.fillStyle = fill;
    this.ctx.fill();
  }

  private line(a: Point, b: Point, color: string, width: number, dash?: number[]): void {
    this.ctx.save();
    this.ctx.beginPath();
    this.ctx.moveTo(a.x, a.y);
    this.ctx.lineTo(b.x, b.y);
    this.ctx.strokeStyle = color;
    this.ctx.lineWidth = width;
    if (dash) this.ctx.setLineDash(dash);
    this.ctx.stroke();
    this.ctx.restore();
  }

  private ring(cx: number, cy: number, r: number, zValue: number): Point[] {
    const pts: Point[] = [];
    for (let i = 0; i < 40; i++) {
      const a = (i / 40) * TAU;
      pts.push(this.P(cx + Math.cos(a) * r, cy + Math.sin(a) * r, zValue));
    }
    return pts;
  }

  private rect(x0: number, y0: number, x1: number, y1: number, z: number): Point[] {
    return [this.P(x0, y0, z), this.P(x1, y0, z), this.P(x1, y1, z), this.P(x0, y1, z)];
  }

  private render(): void {
    const ctx = this.ctx;
    const w = this.cssW;
    const h = this.cssH;
    if (!w || !h) return;
    ctx.clearRect(0, 0, w, h);
    const bg = ctx.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, "#20262c");
    bg.addColorStop(1, "#0d1013");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    this.drawTable();
    if (this.snap) {
      this.drawPocketMarks();
      this.drawGhost();
      this.drawAim();
      this.drawBalls();
    }
  }

  private drawPocketMarks(): void {
    if (!this.callable) return;
    const ctx = this.ctx;
    for (let i = 0; i < BILLIARDS_POCKETS.length; i++) {
      const p = BILLIARDS_POCKETS[i];
      if (!p) continue;
      const ring = this.ring(p.x, p.y, p.r + 6, BILLIARDS_TABLE.railHeight + 2);
      ctx.save();
      this.path(ring);
      const called = this.called === i;
      ctx.strokeStyle = called ? "rgba(240,199,94,.95)" : "rgba(240,199,94,.45)";
      ctx.lineWidth = called ? 2.4 : 1.2;
      ctx.setLineDash(called ? [] : [5, 5]);
      ctx.stroke();
      ctx.restore();
    }
  }

  private drawGhost(): void {
    const ghost = this.ghost;
    if (!ghost) return;
    const ctx = this.ctx;
    const c = this.P(ghost.x, ghost.y, BILLIARDS_TABLE.ballRadius);
    const r = Math.max(2, this.ballR(BILLIARDS_TABLE.ballRadius, c.z));
    ctx.save();
    ctx.beginPath();
    ctx.arc(c.x, c.y, r, 0, TAU);
    ctx.fillStyle = ghost.valid ? "rgba(84,206,142,.34)" : "rgba(226,94,88,.34)";
    ctx.fill();
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = ghost.valid ? "rgba(120,232,175,.9)" : "rgba(246,124,118,.9)";
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.restore();
  }

  private drawTable(): void {
    const ctx = this.ctx;
    const outer = this.rect(-OUT_X, -OUT_Y, OUT_X, OUT_Y, BILLIARDS_TABLE.railHeight);
    ctx.save();
    ctx.filter = "blur(10px)";
    ctx.translate(0, 8);
    this.fill(outer, "rgba(0,0,0,.5)");
    ctx.restore();

    const inner = this.rect(
      -BILLIARDS_HALF_LENGTH,
      -BILLIARDS_HALF_WIDTH,
      BILLIARDS_HALF_LENGTH,
      BILLIARDS_HALF_WIDTH,
      2,
    );
    const ib = this.bounds(inner);
    const cloth = ctx.createRadialGradient(
      ib.cx,
      ib.y + ib.h * 0.32,
      0,
      ib.cx,
      ib.y + ib.h * 0.32,
      Math.max(ib.w, ib.h) * 0.7,
    );
    cloth.addColorStop(0, "#2c8d6d");
    cloth.addColorStop(0.55, "#1d6550");
    cloth.addColorStop(1, "#103c31");
    this.fill(inner, cloth);

    const frame = ctx.createLinearGradient(0, ib.y - 30, 0, ib.y + ib.h + 30);
    frame.addColorStop(0, "#8a5c35");
    frame.addColorStop(0.5, "#5d3b23");
    frame.addColorStop(1, "#34200f");
    ctx.beginPath();
    outer.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.closePath();
    inner.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.closePath();
    ctx.fillStyle = frame;
    ctx.fill("evenodd");

    for (const p of BILLIARDS_POCKETS) {
      const mouth = this.ring(p.x, p.y, p.r, BILLIARDS_TABLE.railHeight + 1);
      const mb = this.bounds(mouth);
      const g = this.ctx.createRadialGradient(mb.cx, mb.cy, 1, mb.cx, mb.cy, Math.max(mb.w, mb.h) * 0.55);
      g.addColorStop(0, "#050709");
      g.addColorStop(1, "#171b20");
      this.fill(mouth, g);
      this.ctx.save();
      this.ctx.strokeStyle = "rgba(201,162,90,.55)";
      this.ctx.lineWidth = 1.5;
      this.path(this.ring(p.x, p.y, p.r + 2, BILLIARDS_TABLE.railHeight + 1.5));
      this.ctx.stroke();
      this.ctx.restore();
    }
  }

  private bounds(pts: Point[]): { x: number; y: number; w: number; h: number; cx: number; cy: number } {
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    const w = Math.max(...xs) - x;
    const h = Math.max(...ys) - y;
    return { x, y, w, h, cx: x + w / 2, cy: y + h / 2 };
  }

  private drawAim(): void {
    const snap = this.snap;
    const aim = this.aim;
    if (!snap || !aim || snap.phase !== "aim") return;
    const cue = snap.balls.find((b) => b.number === 0);
    if (!cue || cue.potted) return;
    if (!this.assist) return;
    const dir = { x: Math.cos(aim.angle), y: Math.sin(aim.angle) };
    const hit = this.firstHit(snap, cue.x, cue.y, dir);
    const start = this.P(
      cue.x + dir.x * BILLIARDS_TABLE.ballRadius,
      cue.y + dir.y * BILLIARDS_TABLE.ballRadius,
      BILLIARDS_TABLE.ballRadius,
    );
    const rail = this.railPoint(cue.x, cue.y, dir);
    const end = hit
      ? this.P(cue.x + dir.x * hit.t, cue.y + dir.y * hit.t, BILLIARDS_TABLE.ballRadius)
      : this.P(rail.x, rail.y, BILLIARDS_TABLE.ballRadius);
    this.line(start, end, "rgba(238,246,252,.42)", 1.2, [5, 6]);
    if (hit) {
      const ghost = this.P(cue.x + dir.x * hit.t, cue.y + dir.y * hit.t, BILLIARDS_TABLE.ballRadius);
      const r = this.ballR(BILLIARDS_TABLE.ballRadius, ghost.z);
      this.ctx.save();
      this.ctx.beginPath();
      this.ctx.arc(ghost.x, ghost.y, Math.max(1, r), 0, TAU);
      this.ctx.setLineDash([3, 4]);
      this.ctx.strokeStyle = "rgba(238,246,252,.55)";
      this.ctx.lineWidth = 1;
      this.ctx.stroke();
      this.ctx.restore();
    }
  }

  private firstHit(snap: BilliardsSnapshot, x: number, y: number, dir: { x: number; y: number }): { t: number } | null {
    let best: { t: number } | null = null;
    for (const b of snap.balls) {
      if (b.number === 0 || b.potted) continue;
      const ox = b.x - x;
      const oy = b.y - y;
      const proj = ox * dir.x + oy * dir.y;
      if (proj <= 0) continue;
      const perp2 = ox * ox + oy * oy - proj * proj;
      const rr = BILLIARDS_TABLE.ballRadius * 2;
      if (perp2 > rr * rr) continue;
      const t = proj - Math.sqrt(rr * rr - perp2);
      if (t > 0 && (!best || t < best.t)) best = { t };
    }
    return best;
  }

  private railPoint(x: number, y: number, dir: { x: number; y: number }): { x: number; y: number } {
    let t = 5000;
    const limX = BILLIARDS_HALF_LENGTH - BILLIARDS_TABLE.ballRadius;
    const limY = BILLIARDS_HALF_WIDTH - BILLIARDS_TABLE.ballRadius;
    if (dir.x > 1e-6) t = Math.min(t, (limX - x) / dir.x);
    else if (dir.x < -1e-6) t = Math.min(t, (-limX - x) / dir.x);
    if (dir.y > 1e-6) t = Math.min(t, (limY - y) / dir.y);
    else if (dir.y < -1e-6) t = Math.min(t, (-limY - y) / dir.y);
    t = Math.max(0, t);
    return { x: x + dir.x * t, y: y + dir.y * t };
  }

  private drawBalls(): void {
    const ctx = this.ctx;
    for (const b of this.live ?? this.snap?.balls ?? []) {
      if (b.potted) continue;
      const c = this.P(b.x, b.y, b.z + BILLIARDS_TABLE.ballRadius);
      const r = Math.max(1.5, this.ballR(BILLIARDS_TABLE.ballRadius * 1.02, c.z));
      const color = b.number === 0 ? "#f6f3ea" : (BALL_COLORS[b.number] ?? "#888");
      const stripe = b.number > 8;
      const g = ctx.createRadialGradient(c.x - r * 0.6, c.y - r * 0.7, 0, c.x, c.y, r * 1.12);
      g.addColorStop(0, "rgba(255,255,255,.55)");
      g.addColorStop(0.3, color);
      g.addColorStop(1, this.darken(color, 0.45));
      ctx.beginPath();
      ctx.arc(c.x, c.y, r, 0, TAU);
      ctx.fillStyle = stripe ? "#f2eee3" : g;
      ctx.fill();
      if (stripe) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(c.x, c.y, r, 0, TAU);
        ctx.clip();
        ctx.fillStyle = g;
        ctx.fillRect(c.x - r, c.y - r * 0.52, r * 2, r * 1.04);
        ctx.restore();
      }
      ctx.save();
      ctx.beginPath();
      ctx.arc(c.x, c.y, r - 0.4, 0, TAU);
      ctx.strokeStyle = "rgba(0,0,0,.28)";
      ctx.lineWidth = 0.8;
      ctx.stroke();
      ctx.restore();
      if (b.number !== 0 && r > 6) {
        ctx.fillStyle = "rgba(25,28,32,.9)";
        ctx.font = `600 ${Math.min(r * 0.8, 11)}px "Segoe UI", "PingFang SC", sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(String(b.number), c.x, c.y + 0.5);
      }
    }
  }

  private darken(hex: string, amount: number): string {
    const n = Number.parseInt(hex.slice(1), 16);
    const r = Math.round(((n >> 16) & 255) * (1 - amount));
    const g = Math.round(((n >> 8) & 255) * (1 - amount));
    const b = Math.round((n & 255) * (1 - amount));
    return `rgb(${r},${g},${b})`;
  }
}
