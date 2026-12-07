/**
 * 中八球桌（#940）：台面几何 + 确定性的二维物理。
 *
 * 这一段是 web 与 peer 共用的（`eslint.config.mjs` 的 SHARED_PEER 白名单）：
 * 页面画球要坐标，peer 跑物理要同一套坐标；两边的球位不能靠各自算。
 *
 * 物理参数、摆球顺序、袋口大小都取自主检出的 `.scratch/billiards/prototype` 可玩原型，
 * 先按「练习台」收窄：没有分组、自由球、三犯、抢 2、60 秒，只保留进球与白球落袋。
 */

/** CBSA 九尺台，单位毫米。 */
export const BILLIARDS_TABLE = {
  length: 2540,
  width: 1270,
  rail: 180,
  railHeight: 48,
  cornerRadius: 58,
  sideRadius: 60,
  ballRadius: 28.575,
} as const;

export const BILLIARDS_HALF_LENGTH = BILLIARDS_TABLE.length / 2;
export const BILLIARDS_HALF_WIDTH = BILLIARDS_TABLE.width / 2;

export const BILLIARDS_POCKETS = [
  { x: -BILLIARDS_HALF_LENGTH, y: -BILLIARDS_HALF_WIDTH, r: BILLIARDS_TABLE.cornerRadius },
  { x: BILLIARDS_HALF_LENGTH, y: -BILLIARDS_HALF_WIDTH, r: BILLIARDS_TABLE.cornerRadius },
  { x: -BILLIARDS_HALF_LENGTH, y: BILLIARDS_HALF_WIDTH, r: BILLIARDS_TABLE.cornerRadius },
  { x: BILLIARDS_HALF_LENGTH, y: BILLIARDS_HALF_WIDTH, r: BILLIARDS_TABLE.cornerRadius },
  { x: 0, y: -BILLIARDS_HALF_WIDTH, r: BILLIARDS_TABLE.sideRadius },
  { x: 0, y: BILLIARDS_HALF_WIDTH, r: BILLIARDS_TABLE.sideRadius },
] as const;

const PHYS = {
  DT: 1 / 600,
  FRICTION: 380,
  RAIL_E: 0.82,
  BALL_E: 0.95,
  STOP: 12,
  MAX_V: 9500,
  GRAVITY: 9800,
  MAX_SIM: 20,
} as const;

export type BilliardsPhase = "aim" | "rolling";

export interface BilliardsAim {
  /** 弧度，0 = 向 +x（台尾朝台头）。 */
  angle: number;
  /** 0.02–1。 */
  power: number;
  /** 左右塞，-1–1。 */
  spinX: number;
  /** 高低塞，-1–1。 */
  spinY: number;
  /** 杆头抬起角度（度），0–60。 */
  elevation: number;
}

export interface BilliardsBallView {
  /** 白球是 0。 */
  number: number;
  x: number;
  y: number;
  /** 跳球时离台面的高度。 */
  z: number;
  potted: boolean;
}

export interface BilliardsShotResult {
  potted: number[];
  cuePotted: boolean;
  /** 给结果条用的一句话。 */
  message: string;
}

export interface BilliardsSnapshot {
  rev: number;
  phase: BilliardsPhase;
  /** 已击杆数。 */
  shot: number;
  aim: BilliardsAim;
  balls: BilliardsBallView[];
  result: BilliardsShotResult | null;
  remaining: number;
}

interface Ball extends BilliardsBallView {
  vx: number;
  vy: number;
  vz: number;
  isCue: boolean;
  spinX: number;
  spinY: number;
}

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const hypot = (x: number, y: number): number => Math.sqrt(x * x + y * y);

/** 摆球：白球在开球点，15 颗按 1-9-2-10-8-3-11-4-12-5-6-13-7-14-15 摆成三角。 */
function rack(): Ball[] {
  const balls: Ball[] = [makeBall(0, -635, 0, true)];
  const numbers = [1, 9, 2, 10, 8, 3, 11, 4, 12, 5, 6, 13, 7, 14, 15];
  const d = BILLIARDS_TABLE.ballRadius * 2 * 1.002 + 0.35;
  const rowGap = d * 0.8660254;
  let k = 0;
  for (let row = 0; row < 5; row++) {
    for (let i = 0; i <= row; i++) {
      balls.push(makeBall(numbers[k++], 635 + row * rowGap, (i - row / 2) * d, false));
    }
  }
  return balls;
}

function makeBall(number: number, x: number, y: number, isCue: boolean): Ball {
  return { number, x, y, z: 0, vx: 0, vy: 0, vz: 0, potted: false, isCue, spinX: 0, spinY: 0 };
}

export class BilliardsTable {
  private balls: Ball[] = rack();
  private phase: BilliardsPhase = "aim";
  private shot = 0;
  private result: BilliardsShotResult | null = null;
  private aimState: BilliardsAim = { angle: 0, power: 0.5, spinX: 0, spinY: 0, elevation: 0 };
  private rev = 0;
  private shotPotted: number[] = [];
  private cuePotted = false;

  snapshot(): BilliardsSnapshot {
    const balls = this.balls.map((b) => ({ number: b.number, x: b.x, y: b.y, z: b.z, potted: b.potted }));
    const remaining = this.balls.filter((b) => !b.isCue && !b.potted).length;
    return {
      rev: this.rev,
      phase: this.phase,
      shot: this.shot,
      aim: { ...this.aimState },
      balls,
      result: this.result ? { ...this.result, potted: [...this.result.potted] } : null,
      remaining,
    };
  }

  /** 只改瞄准参数；击球中不许改，免得下一杆用的是上一杆的手感。 */
  aim(patch: Partial<BilliardsAim>): void {
    if (this.phase !== "aim") return;
    const next = { ...this.aimState, ...patch };
    this.aimState = {
      angle: Number.isFinite(next.angle) ? next.angle : this.aimState.angle,
      power: clamp(Number.isFinite(next.power) ? next.power : this.aimState.power, 0.02, 1),
      spinX: clamp(Number.isFinite(next.spinX) ? next.spinX : this.aimState.spinX, -1, 1),
      spinY: clamp(Number.isFinite(next.spinY) ? next.spinY : this.aimState.spinY, -1, 1),
      elevation: clamp(Number.isFinite(next.elevation) ? next.elevation : this.aimState.elevation, 0, 60),
    };
    this.rev++;
  }

  /** 按当前瞄准参数出杆；返回是否真的出杆了（滚球中 / 没开台时 false）。 */
  shoot(): boolean {
    if (this.phase !== "aim") return false;
    const cue = this.cueBall();
    if (!cue || cue.potted) return false;
    const { angle, power, spinX, spinY, elevation } = this.aimState;
    const elev = (elevation * Math.PI) / 180;
    const speed = power * PHYS.MAX_V;
    cue.spinX = spinX;
    cue.spinY = spinY;
    cue.vx = Math.cos(angle) * speed;
    cue.vy = Math.sin(angle) * speed;
    cue.vz = elev > 0.34 ? Math.min(2100, Math.tan(elev) * speed * 0.22 + 180) : 0;
    cue.z = 0;
    this.shot++;
    this.shotPotted = [];
    this.cuePotted = false;
    this.result = null;
    this.phase = "rolling";
    this.rev++;
    return true;
  }

  /** 推进 `seconds` 秒；最多按原型的上限吃 6 秒，避免卡顿时一步跳完整局。 */
  advance(seconds: number): BilliardsSnapshot {
    if (this.phase !== "rolling" || !Number.isFinite(seconds) || seconds <= 0) return this.snapshot();
    const total = Math.min(seconds, PHYS.MAX_SIM);
    const steps = Math.max(1, Math.ceil(total / PHYS.DT));
    const h = total / steps;
    for (let i = 0; i < steps; i++) this.step(h);
    if (!this.rolling()) this.finishShot();
    this.rev++;
    return this.snapshot();
  }

  reset(): BilliardsSnapshot {
    this.balls = rack();
    this.phase = "aim";
    this.shot = 0;
    this.result = null;
    this.aimState = { angle: 0, power: 0.5, spinX: 0, spinY: 0, elevation: 0 };
    this.shotPotted = [];
    this.cuePotted = false;
    this.rev++;
    return this.snapshot();
  }

  private cueBall(): Ball | undefined {
    return this.balls.find((b) => b.isCue);
  }

  private rolling(): boolean {
    return this.balls.some((b) => !b.potted && (hypot(b.vx, b.vy) > 0.1 || b.vz !== 0 || b.z > 0.05));
  }

  private step(h: number): void {
    for (const b of this.balls) {
      if (b.potted) continue;
      this.moveBall(b, h);
      this.bounceRail(b);
      this.tryPocket(b);
    }
    this.collide();
  }

  private moveBall(b: Ball, h: number): void {
    if (b.z > 0 || b.vz !== 0) {
      b.z += b.vz * h;
      b.vz -= PHYS.GRAVITY * h;
      if (b.z <= 0) {
        b.z = 0;
        if (b.vz < 0) b.vz = 0;
      }
    }

    const speed = hypot(b.vx, b.vy);
    if (speed <= 0) return;
    const decel = PHYS.FRICTION * h;
    const next = Math.max(0, speed - decel);
    if (next < PHYS.STOP && b.z <= 0.1) {
      b.vx = 0;
      b.vy = 0;
      return;
    }
    const ux = b.vx / speed;
    const uy = b.vy / speed;
    b.vx = ux * next;
    b.vy = uy * next;
    if (b.z <= 0.1 && Math.abs(b.spinX) > 0.12 && next > 240) {
      const mag = PHYS.FRICTION * 0.85 * Math.abs(b.spinX) * clamp(next / 1600, 0.12, 1);
      const sign = b.spinX > 0 ? 1 : -1;
      b.vx += -uy * mag * sign * h;
      b.vy += ux * mag * sign * h;
    }
    b.x += b.vx * h;
    b.y += b.vy * h;
  }

  private bounceRail(b: Ball): void {
    const limX = BILLIARDS_HALF_LENGTH - BILLIARDS_TABLE.ballRadius;
    const limY = BILLIARDS_HALF_WIDTH - BILLIARDS_TABLE.ballRadius;
    const moveSpeed = hypot(b.vx, b.vy);
    if (b.x < -limX) {
      b.x = -limX;
      b.vx = Math.abs(b.vx) * PHYS.RAIL_E;
      b.vy += (b.spinY * 0.12 + b.spinX * 0.02) * moveSpeed;
    } else if (b.x > limX) {
      b.x = limX;
      b.vx = -Math.abs(b.vx) * PHYS.RAIL_E;
      b.vy -= (b.spinY * 0.12 + b.spinX * 0.02) * moveSpeed;
    }
    if (b.y < -limY) {
      b.y = -limY;
      b.vy = Math.abs(b.vy) * PHYS.RAIL_E;
      b.vx -= (b.spinY * 0.12 - b.spinX * 0.02) * moveSpeed;
    } else if (b.y > limY) {
      b.y = limY;
      b.vy = -Math.abs(b.vy) * PHYS.RAIL_E;
      b.vx += (b.spinY * 0.12 - b.spinX * 0.02) * moveSpeed;
    }
  }

  private tryPocket(b: Ball): void {
    for (const p of BILLIARDS_POCKETS) {
      if (b.z > BILLIARDS_TABLE.ballRadius * 0.75) continue;
      if (hypot(b.x - p.x, b.y - p.y) < p.r * 0.95) {
        this.pocket(b);
        return;
      }
    }
  }

  private collide(): void {
    for (let i = 0; i < this.balls.length; i++) {
      const a = this.balls[i];
      if (!a || a.potted) continue;
      for (let j = i + 1; j < this.balls.length; j++) {
        const b = this.balls[j];
        if (!b || b.potted) continue;
        if (a.z > BILLIARDS_TABLE.ballRadius * 1.25 || b.z > BILLIARDS_TABLE.ballRadius * 1.25) continue;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d2 = dx * dx + dy * dy;
        const rr = BILLIARDS_TABLE.ballRadius * 2;
        if (d2 >= rr * rr || d2 < 1e-9) continue;
        const d = Math.sqrt(d2);
        const nx = dx / d;
        const ny = dy / d;
        const overlap = rr - d;
        a.x -= (nx * overlap) / 2;
        a.y -= (ny * overlap) / 2;
        b.x += (nx * overlap) / 2;
        b.y += (ny * overlap) / 2;
        const rvx = b.vx - a.vx;
        const rvy = b.vy - a.vy;
        const vn = rvx * nx + rvy * ny;
        if (vn >= 0) continue;
        const impulse = (-(1 + PHYS.BALL_E) * vn) / 2;
        a.vx -= impulse * nx;
        a.vy -= impulse * ny;
        b.vx += impulse * nx;
        b.vy += impulse * ny;
        if (a.isCue) {
          a.vx -= nx * a.spinY * 650;
          a.vy -= ny * a.spinY * 650;
          a.vx += -ny * a.spinX * 240;
          a.vy += nx * a.spinX * 240;
          b.vx += ny * a.spinX * 60;
          b.vy += -nx * a.spinX * 60;
          a.spinX *= 0.45;
          a.spinY *= 0.45;
        }
      }
    }
  }

  private pocket(ball: Ball): void {
    if (ball.potted) return;
    ball.potted = true;
    ball.vx = 0;
    ball.vy = 0;
    ball.vz = 0;
    ball.z = 0;
    if (ball.isCue) this.cuePotted = true;
    else this.shotPotted.push(ball.number);
  }

  /** 停下来的那一杆结算：白球落袋就摆回开球点，记一句话给结果条。 */
  private finishShot(): void {
    const cue = this.cueBall();
    if (cue?.potted) {
      cue.potted = false;
      cue.x = -635;
      cue.y = 0;
      cue.z = 0;
      cue.vx = 0;
      cue.vy = 0;
      cue.vz = 0;
      cue.spinX = 0;
      cue.spinY = 0;
    }
    let message: string;
    if (this.shotPotted.length) message = `打进 ${this.shotPotted.join("、")} 号球`;
    else if (this.cuePotted) message = "白球落袋，已摆回开球点";
    else message = "本杆未进球";
    if (this.shotPotted.length && this.cuePotted) message += "；白球也落袋了，已摆回";
    this.result = { potted: [...this.shotPotted], cuePotted: this.cuePotted, message };
    this.phase = "aim";
    for (const b of this.balls) {
      if (b.potted) continue;
      b.vx = 0;
      b.vy = 0;
      b.vz = 0;
      b.z = 0;
      b.spinX = 0;
      b.spinY = 0;
    }
  }
}
