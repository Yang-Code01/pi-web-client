import {
  BILLIARDS_HALF_LENGTH,
  BILLIARDS_HALF_WIDTH,
  BILLIARDS_POCKETS,
  BILLIARDS_TABLE,
} from "../../../peer/src/game/billiards/table.ts";
import type { BilliardsAim, BilliardsBallView, BilliardsSnapshot } from "./billiards-types.ts";
import { BALL_COLORS, billiardsBallGloss, billiardsBallSprite } from "./billiards-ball-art.ts";
import { drawBilliardsRoom, drawBilliardsTable } from "./billiards-table-art.ts";

/**
 * 中八球桌的画布（#940）：侧视 / 俯视两个视角，只画快照，不推进物理。
 * 投影公式与袋口、球色取自主检出的 `.scratch/billiards/prototype`（侧视是带透视的 3/4 机位）。
 */

export type BilliardsView = "side" | "top";

const OUT_X = BILLIARDS_HALF_LENGTH + BILLIARDS_TABLE.rail;
const OUT_Y = BILLIARDS_HALF_WIDTH + BILLIARDS_TABLE.rail;
const TAU = Math.PI * 2;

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

interface ScreenPoint {
  x: number;
  y: number;
}

interface Point extends ScreenPoint {
  z: number;
}

function makeCam(view: BilliardsView): Cam {
  const side = view === "side";
  const [px, py, pz] = side ? [0, -4300, 3700] : [0, 0, 4800];
  const [lx, ly, lz] = side ? [0, -60, 0] : [0, 0, 0];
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
  fit = { cx: 0, cy: 0, s: 1 };
  cssW = 0;
  cssH = 0;
  /** 拖杆时往后拉的距离（0–1），由面板在 pointermove 里写。 */
  private pull = 0;
  /** 每颗球滚过的角度：号码/条纹跟着转，光影不转。 */
  private roll = new Map<number, { x: number; y: number; angle: number }>();
  private rollKey = "";
  /** 出杆后的 140ms：球杆继续画在球上，杆头从拉满的位置抽回去。 */
  private strike: { x: number; y: number; angle: number; elevation: number; at: number; power: number } | null = null;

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

  /** 拖杆的力度；画布只负责把球杆往后带，不改击球参数。 */
  setPull(power: number): void {
    this.pull = Math.max(0, Math.min(1, power));
    this.render();
  }

  /** 松手出杆：从当前白球位置抽杆、跟进、淡出。 */
  strikeCue(): void {
    const cue = this.snap?.balls.find((b) => b.number === 0 && !b.potted);
    const aim = this.aim;
    if (!cue || !aim) return;
    this.strike = {
      x: cue.x,
      y: cue.y,
      angle: aim.angle,
      elevation: aim.elevation,
      at: performance.now(),
      power: Math.max(this.pull, aim.power),
    };
    this.pull = 0;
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
    const key = snap ? String(snap.rack) : "";
    if (key !== this.rollKey) {
      this.roll.clear();
      this.rollKey = key;
    }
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

  P(x: number, y: number, z: number): Point {
    if (this.cam.ortho) return { x: this.fit.cx + x * this.fit.s, y: this.fit.cy - y * this.fit.s, z: 4800 - z };
    const r = this.projRaw(x, y, z);
    return { x: this.fit.cx + r.x * this.fit.s, y: this.fit.cy + r.y * this.fit.s, z: r.z };
  }

  ballR(worldR: number, rawZ: number): number {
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
    const s = Math.min((w - 64) / Math.max(1, maxX - minX), (h - 52) / Math.max(1, maxY - minY)) * 0.985;
    this.fit = {
      s,
      cx: w / 2 - ((minX + maxX) / 2) * s,
      cy: h / 2 - ((minY + maxY) / 2) * s - 4,
    };
  }

  private path(pts: ScreenPoint[]): void {
    this.ctx.beginPath();
    pts.forEach((p, i) => (i ? this.ctx.lineTo(p.x, p.y) : this.ctx.moveTo(p.x, p.y)));
    this.ctx.closePath();
  }

  private fill(pts: ScreenPoint[], fill: string | CanvasGradient): void {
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
    drawBilliardsRoom(ctx, this);
    drawBilliardsTable(ctx, this);
    if (this.snap) {
      this.drawPocketMarks();
      this.drawGhost();
      this.drawAim();
      this.drawCue();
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
      const gx = cue.x + dir.x * hit.t;
      const gy = cue.y + dir.y * hit.t;
      const ghost = this.P(gx, gy, BILLIARDS_TABLE.ballRadius);
      const r = this.ballR(BILLIARDS_TABLE.ballRadius, ghost.z);
      this.ctx.save();
      this.ctx.beginPath();
      this.ctx.arc(ghost.x, ghost.y, Math.max(1, r), 0, TAU);
      this.ctx.setLineDash([3, 4]);
      this.ctx.strokeStyle = "rgba(238,246,252,.55)";
      this.ctx.lineWidth = 1;
      this.ctx.stroke();
      this.ctx.restore();

      // 全辅助再多给一条目标球会往哪走的短线：接触点法线方向，240mm。
      const nx = (hit.ball.x - gx) / (BILLIARDS_TABLE.ballRadius * 2);
      const ny = (hit.ball.y - gy) / (BILLIARDS_TABLE.ballRadius * 2);
      const target = this.P(hit.ball.x + nx * 240, hit.ball.y + ny * 240, BILLIARDS_TABLE.ballRadius);
      this.line(ghost, target, "rgba(242,205,124,.5)", 1.1, [2, 4]);
    }
  }

  private firstHit(
    snap: BilliardsSnapshot,
    x: number,
    y: number,
    dir: { x: number; y: number },
  ): { t: number; ball: BilliardsBallView } | null {
    let best: { t: number; ball: BilliardsBallView } | null = null;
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
      if (t > 0 && (!best || t < best.t)) best = { t, ball: b };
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
    const R = BILLIARDS_TABLE.ballRadius;
    const balls = (this.live ?? this.snap?.balls ?? []).filter((b) => !b.potted).sort((a, b) => a.y - b.y);

    // 先落一层影子：近处的球不能把远处球的影子盖掉。
    for (const b of balls) {
      const s = this.P(b.x + 13, b.y + 16, 0);
      const sr = Math.max(1.4, this.ballR(R, s.z));
      const g = ctx.createRadialGradient(s.x, s.y, 0, s.x, s.y, sr * 1.16);
      g.addColorStop(0, "rgba(0,0,0,.5)");
      g.addColorStop(0.58, "rgba(0,0,0,.26)");
      g.addColorStop(1, "rgba(0,0,0,0)");
      ctx.beginPath();
      ctx.ellipse(s.x, s.y, sr * 1.12, sr * 0.48, 0, 0, TAU);
      ctx.fillStyle = g;
      ctx.fill();
    }

    const gloss = billiardsBallGloss();
    const alive = new Set<number>();
    for (const b of balls) {
      alive.add(b.number);
      const prev = this.roll.get(b.number);
      const dx = prev ? b.x - prev.x : 0;
      const dy = prev ? b.y - prev.y : 0;
      const dist = Math.hypot(dx, dy);
      const angle = prev ? prev.angle + (dist > 0.4 ? (dx - dy) / R : 0) : 0;
      this.roll.set(b.number, { x: b.x, y: b.y, angle });

      const c = this.P(b.x, b.y, b.z + R);
      const r = Math.max(2.2, this.ballR(R, c.z));
      ctx.save();
      ctx.translate(c.x, c.y);
      ctx.rotate(angle);
      ctx.drawImage(billiardsBallSprite(b.number), -r, -r, r * 2, r * 2);
      ctx.restore();
      ctx.drawImage(gloss, c.x - r, c.y - r, r * 2, r * 2);
    }
    for (const key of [...this.roll.keys()]) if (!alive.has(key)) this.roll.delete(key);
  }

  /** 球杆：跟着瞄准角转；拖杆时往后带，出杆后 160ms 内抽回、跟进、淡出。 */
  private drawCue(): void {
    const snap = this.snap;
    if (!snap) return;
    const R = BILLIARDS_TABLE.ballRadius;
    const strike = this.strike;
    let x: number;
    let y: number;
    let angle: number;
    let elevation: number;
    let gap: number;
    let alpha = 1;
    if (strike) {
      const t = (performance.now() - strike.at) / 160;
      if (t >= 1) {
        this.strike = null;
        return;
      }
      const pulled = R + 14 + 360 * strike.power;
      x = strike.x;
      y = strike.y;
      angle = strike.angle;
      elevation = strike.elevation;
      gap = t < 0.38 ? pulled + (R + 1 - pulled) * (t / 0.38) : R + 1 - 38 * ((t - 0.38) / 0.62);
      alpha = t < 0.55 ? 1 : 1 - (t - 0.55) / 0.45;
    } else {
      if (snap.phase !== "aim" || !this.aim) return;
      const cue = snap.balls.find((b) => b.number === 0 && !b.potted);
      if (!cue) return;
      x = cue.x;
      y = cue.y;
      angle = this.aim.angle;
      elevation = this.aim.elevation;
      gap = R + 14 + 360 * this.pull;
    }

    const dir = { x: Math.cos(angle), y: Math.sin(angle) };
    const elev = (elevation * Math.PI) / 180;
    const length = 1400;
    const tip = { x: x - dir.x * (R + gap), y: y - dir.y * (R + gap), z: R * 0.96 };
    const butt = {
      x: tip.x - dir.x * Math.cos(elev) * length,
      y: tip.y - dir.y * Math.cos(elev) * length,
      z: tip.z + Math.sin(elev) * length * 0.92,
    };
    this.paintCue(tip, butt, alpha);
  }

  /** 一根有锥度、接头、皮头和皮革握把的球杆；投影后按屏幕长度分配各段宽度。 */
  private paintCue(tip: Point, butt: Point, alpha: number): void {
    const a = this.P(tip.x, tip.y, tip.z);
    const b = this.P(butt.x, butt.y, butt.z);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const l = Math.hypot(dx, dy);
    if (l < 8) return;
    const nx = -dy / l;
    const ny = dx / l;
    const r = Math.max(2.2, this.ballR(BILLIARDS_TABLE.ballRadius, a.z));
    const w0 = Math.max(2.2, r * 0.16);
    const w1 = Math.max(5.5, r * 0.44);
    const w = (t: number) => w0 + (w1 - w0) * t;
    const at = (t: number) => ({ x: a.x + dx * t, y: a.y + dy * t });
    const quad = (t0: number, t1: number, color: string | CanvasGradient) => {
      const p0 = at(t0);
      const p1 = at(t1);
      this.fill(
        [
          { x: p0.x + nx * w(t0), y: p0.y + ny * w(t0) },
          { x: p1.x + nx * w(t1), y: p1.y + ny * w(t1) },
          { x: p1.x - nx * w(t1), y: p1.y - ny * w(t1) },
          { x: p0.x - nx * w(t0), y: p0.y - ny * w(t0) },
        ],
        color,
      );
    };
    const ctx = this.ctx;
    ctx.save();
    ctx.globalAlpha = alpha;
    // 整根的影子先落一层，别让每一段各投一次影。
    ctx.save();
    ctx.shadowColor = "rgba(0,0,0,.42)";
    ctx.shadowBlur = 10;
    ctx.shadowOffsetX = 4;
    ctx.shadowOffsetY = 8;
    ctx.fillStyle = "rgba(20,12,6,.9)";
    ctx.beginPath();
    ctx.moveTo(a.x + nx * w0, a.y + ny * w0);
    ctx.lineTo(b.x + nx * w1, b.y + ny * w1);
    ctx.lineTo(b.x - nx * w1, b.y - ny * w1);
    ctx.lineTo(a.x - nx * w0, a.y - ny * w0);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    const shaft = ctx.createLinearGradient(a.x, a.y, b.x, b.y);
    shaft.addColorStop(0, "#e9d2a6");
    shaft.addColorStop(0.22, "#c9a678");
    shaft.addColorStop(0.42, "#a77c4f");
    quad(0.045, 0.42, shaft);
    quad(0.42, 0.7, "#3c2314");
    quad(0.7, 0.925, "#211710");
    quad(0.925, 1, "#4a2d17");
    quad(0.012, 0.045, "#efe9da");
    quad(0.004, 0.012, "#c9a15e");
    quad(0, 0.004, "#5e83a0");
    quad(0.42, 0.432, "#c9a15e");
    quad(0.688, 0.7, "rgba(214,176,96,.85)");

    // 杆身一条高光，跟球杆方向平行。
    ctx.beginPath();
    const h0 = at(0.06);
    const h1 = at(0.42);
    ctx.moveTo(h0.x + nx * w0 * 0.42, h0.y + ny * w0 * 0.42);
    ctx.lineTo(h1.x + nx * w1 * 0.4, h1.y + ny * w1 * 0.4);
    ctx.strokeStyle = "rgba(255,244,214,.26)";
    ctx.lineWidth = Math.max(0.5, w0 * 0.32);
    ctx.stroke();
    ctx.restore();
  }
}
