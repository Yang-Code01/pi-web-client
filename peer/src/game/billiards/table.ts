/**
 * 中八球桌（#940 / #941）：台面几何 + 确定性的二维物理 + 一局的权威状态。
 *
 * 这一段是 web 与 peer 共用的（`eslint.config.mjs` 的 SHARED_PEER 白名单）：
 * 页面画球要坐标，peer 跑物理要同一套坐标；两边的球位不能靠各自算。
 *
 * 规则判定在 `rules.ts`（纯函数）；这里只负责把一杆打完、收集事实、按判定落状态：
 * 台面开放 / 定组 / 换人 / 自由球 / 指袋 / 抢 2 / 每杆 60 秒。计时靠 `advance(seconds)`
 * 推（不读系统时钟），本机桥每收到一次请求就按真实流逝喂一次。
 *
 * 物理参数、摆球顺序、袋口大小取自主检出的 `.scratch/billiards/prototype` 可玩原型；
 * 满力沿用 #940 的 9500（原型 6200 是试玩值，SPEC §4 允许微调）。
 */

import {
  groupOf,
  judgeShot,
  otherGroup,
  type BilliardsEndReason,
  type BilliardsFoul,
  type BilliardsGroup,
  type BilliardsPot,
  type BilliardsSeat,
  type BilliardsShotFacts,
} from "./rules.ts";

export type { BilliardsEndReason, BilliardsFoul, BilliardsGroup, BilliardsSeat };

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
} as const;

const MAX_SIM = 20;
const SHOT_CLOCK = 60;
const TIMEOUT_POWER = 0.12;

export type BilliardsPhase = "aim" | "placing" | "rolling" | "over";

/** 现在不能出杆的原因：页面按它决定提示与禁用。 */
export type BilliardsBlock = "place-cue" | "rolling" | "over" | "call-pocket";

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

export interface BilliardsSideView {
  group: BilliardsGroup | null;
  /** 自己组还剩几颗（不含 8 号）。 */
  remaining: number;
  /** 自己的组已清完，只剩 8 号。 */
  onEight: boolean;
  score: number;
}

export interface BilliardsShotResult {
  potted: number[];
  cuePotted: boolean;
  foul: BilliardsFoul | null;
  /** 下一杆谁打；本局结束时是赢家。 */
  next: BilliardsSeat;
}

export interface BilliardsSnapshot {
  rev: number;
  phase: BilliardsPhase;
  /** 本局已击杆数（新的一局清零）。 */
  shot: number;
  aim: BilliardsAim;
  balls: BilliardsBallView[];
  result: BilliardsShotResult | null;
  /** 台面上还剩几颗目标球（不含白球）。 */
  remaining: number;
  turn: BilliardsSeat;
  seats: [BilliardsSideView, BilliardsSideView];
  /** 第几局，1 起。 */
  rack: number;
  /** 还在开球这一杆（开球规则与定组都看它）。 */
  breakShot: boolean;
  /** 台面开放：两组都还没定。 */
  open: boolean;
  calledPocket: number | null;
  /** 本杆还剩几秒；滚球时冻结。 */
  clock: number;
  winner: BilliardsSeat | null;
  reason: BilliardsEndReason | null;
  /** 抢 2 已经分出整场胜负。 */
  matchOver: boolean;
  /** 现在不能出杆的原因；能出杆是 null。 */
  blocked: BilliardsBlock | null;
}

/** 单元测试用的局面（`new BilliardsTable({ balls: [...], groups: [...] })`）。 */
export interface BilliardsSetupBall {
  number: number;
  x: number;
  y: number;
  z?: number;
  vx?: number;
  vy?: number;
  vz?: number;
}

export interface BilliardsSetup {
  /** 给全就是这套球位；不给就按标准三角摆球。白球可以不在里面（会补在开球点）。 */
  balls?: BilliardsSetupBall[];
  turn?: BilliardsSeat;
  groups?: [BilliardsGroup | null, BilliardsGroup | null];
  score?: [number, number];
  rack?: number;
  breakShot?: boolean;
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

/** 白球能不能摆在这个点（自由球）：在台内、不压球、不进袋。页面画幽灵球也用这一份。 */
export function billiardsCueSpotAllowed(balls: readonly BilliardsBallView[], x: number, y: number): boolean {
  const limX = BILLIARDS_HALF_LENGTH - BILLIARDS_TABLE.ballRadius;
  const limY = BILLIARDS_HALF_WIDTH - BILLIARDS_TABLE.ballRadius;
  if (Math.abs(x) > limX - 0.5 || Math.abs(y) > limY - 0.5) return false;
  for (const b of balls) {
    if (b.potted || b.number === 0) continue;
    if (hypot(x - b.x, y - b.y) < BILLIARDS_TABLE.ballRadius * 2 + 0.5) return false;
  }
  for (const p of BILLIARDS_POCKETS) {
    if (hypot(x - p.x, y - p.y) < p.r + BILLIARDS_TABLE.ballRadius * 0.9) return false;
  }
  return true;
}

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

function layout(rows: BilliardsSetupBall[]): Ball[] {
  return rows.map((row) => {
    const ball = makeBall(row.number, row.x, row.y, row.number === 0);
    ball.z = row.z ?? 0;
    ball.vx = row.vx ?? 0;
    ball.vy = row.vy ?? 0;
    ball.vz = row.vz ?? 0;
    return ball;
  });
}

function makeBall(number: number, x: number, y: number, isCue: boolean): Ball {
  return { number, x, y, z: 0, vx: 0, vy: 0, vz: 0, potted: false, isCue, spinX: 0, spinY: 0 };
}

export class BilliardsTable {
  private balls: Ball[];
  private phase: BilliardsPhase = "aim";
  private turn: BilliardsSeat = 0;
  private groups: [BilliardsGroup | null, BilliardsGroup | null] = [null, null];
  private score: [number, number] = [0, 0];
  private rackNo = 1;
  private breakShot = true;
  private matchOver = false;
  private winner: BilliardsSeat | null = null;
  private reason: BilliardsEndReason | null = null;
  private calledPocket: number | null = null;
  private shot = 0;
  private clock = SHOT_CLOCK;
  private result: BilliardsShotResult | null = null;
  private aimState: BilliardsAim = { angle: 0, power: 0.5, spinX: 0, spinY: 0, elevation: 0 };
  private rev = 0;
  private shotPotted: BilliardsPot[] = [];
  private cuePotted = false;
  private cueOffTable = false;
  private offTable: number[] = [];
  private firstHit: number | null = null;
  private cushionBalls: number[] = [];
  private cushionAfterContact = false;

  constructor(setup?: BilliardsSetup) {
    this.balls = setup?.balls ? layout(setup.balls) : rack();
    if (!this.balls.some((b) => b.isCue)) this.balls.push(makeBall(0, -635, 0, true));
    this.turn = setup?.turn ?? 0;
    this.groups = setup?.groups ? [...setup.groups] : [null, null];
    this.score = setup?.score ? [...setup.score] : [0, 0];
    this.rackNo = setup?.rack ?? 1;
    this.breakShot = setup?.breakShot ?? !setup?.balls;
  }

  snapshot(): BilliardsSnapshot {
    const balls = this.balls.map((b) => ({ number: b.number, x: b.x, y: b.y, z: b.z, potted: b.potted }));
    const remaining = this.balls.filter((b) => !b.isCue && !b.potted).length;
    const open = this.groups[0] === null && this.groups[1] === null;
    return {
      rev: this.rev,
      phase: this.phase,
      shot: this.shot,
      aim: { ...this.aimState },
      balls,
      result: this.result ? { ...this.result, potted: [...this.result.potted] } : null,
      remaining,
      turn: this.turn,
      seats: [this.seatView(0), this.seatView(1)],
      rack: this.rackNo,
      breakShot: this.breakShot,
      open,
      calledPocket: this.calledPocket,
      clock: this.clock,
      winner: this.winner,
      reason: this.reason,
      matchOver: this.matchOver,
      blocked: this.shotBlocker(),
    };
  }

  /** 现在不能出杆的原因；能出杆（瞄准中、该指袋的已经指了）是 null。 */
  shotBlocker(): BilliardsBlock | null {
    if (this.phase === "over") return "over";
    if (this.phase === "rolling") return "rolling";
    if (this.phase === "placing") return "place-cue";
    if (this.seatView(this.turn).onEight && this.calledPocket === null) return "call-pocket";
    return null;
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
    // 瞄准是「下一杆的参数」，不是球桌状态：不推进 rev，否则玩家拖杆时的 aim 会把紧接着的 shoot 顶成 409。
  }

  /** 按当前瞄准参数出杆；返回是否真的出杆了（滚球中 / 该指袋 / 该摆球 / 本局结束都 false）。 */
  shoot(): boolean {
    if (this.phase !== "aim" || this.shotBlocker() !== null) return false;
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
    this.cueOffTable = false;
    this.offTable = [];
    this.firstHit = null;
    this.cushionBalls = [];
    this.cushionAfterContact = false;
    this.result = null;
    this.phase = "rolling";
    this.rev++;
    return true;
  }

  /** 自由球：把白球摆到台面 `(x, y)`；位置不合法（压球 / 进袋 / 出台）返回 false。 */
  place(x: number, y: number): boolean {
    if (this.phase !== "placing" || !this.legalCueSpot(x, y)) return false;
    const cue = this.cueBall();
    if (!cue) return false;
    cue.potted = false;
    cue.x = x;
    cue.y = y;
    this.restBall(cue);
    this.phase = "aim";
    this.clock = SHOT_CLOCK;
    this.rev++;
    return true;
  }

  /** 8 号指袋：`pocket` 是 `BILLIARDS_POCKETS` 下标，null 取消。 */
  call(pocket: number | null): boolean {
    if (this.phase !== "aim") return false;
    if (pocket !== null && (!Number.isInteger(pocket) || pocket < 0 || pocket >= BILLIARDS_POCKETS.length)) {
      return false;
    }
    this.calledPocket = pocket;
    this.rev++;
    return true;
  }

  /** 本局结束后开下一局；抢 2 已经分出整场就重开一场。 */
  next(): boolean {
    if (this.phase !== "over") return false;
    if (this.matchOver) {
      this.score = [0, 0];
      this.matchOver = false;
      this.startRack(1, 0);
      return true;
    }
    this.startRack(this.rackNo + 1, this.winner ?? 0);
    return true;
  }

  reset(): BilliardsSnapshot {
    this.score = [0, 0];
    this.matchOver = false;
    this.startRack(1, 0);
    return this.snapshot();
  }

  /** 推进 `seconds` 秒：滚球跑物理、瞄准 / 摆球烧球钟，到点自动轻推。 */
  advance(seconds: number): BilliardsSnapshot {
    if (!Number.isFinite(seconds) || seconds <= 0) return this.snapshot();
    let left = seconds;
    let guard = 0;
    while (left > 1e-9 && guard++ < 8) {
      if (this.phase === "rolling") left = this.simulate(left);
      else if (this.phase === "aim" || this.phase === "placing") left = this.tickClock(left);
      else break;
    }
    return this.snapshot();
  }

  private startRack(no: number, breaker: BilliardsSeat): void {
    this.balls = rack();
    this.phase = "aim";
    this.turn = breaker;
    this.groups = [null, null];
    this.rackNo = no;
    this.breakShot = true;
    this.calledPocket = null;
    this.shot = 0;
    this.clock = SHOT_CLOCK;
    this.result = null;
    this.winner = null;
    this.reason = null;
    this.aimState = { angle: 0, power: 0.5, spinX: 0, spinY: 0, elevation: 0 };
    this.rev++;
  }

  private seatView(seat: BilliardsSeat): BilliardsSideView {
    const group = this.groups[seat];
    const remaining = group ? this.balls.filter((b) => !b.isCue && !b.potted && groupOf(b.number) === group).length : 0;
    return { group, remaining, onEight: group !== null && remaining === 0, score: this.score[seat] };
  }

  /** 跑物理，返回没吃完的时间（球提前停住时剩下的时间继续烧球钟）。 */
  private simulate(seconds: number): number {
    const total = Math.min(seconds, MAX_SIM);
    const steps = Math.max(1, Math.ceil(total / PHYS.DT));
    const h = total / steps;
    let used = 0;
    for (let i = 0; i < steps; i++) {
      this.step(h);
      used += h;
      if (!this.rolling()) break;
    }
    if (!this.rolling()) this.finishShot();
    return Math.max(0, seconds - used);
  }

  private tickClock(left: number): number {
    const room = Math.max(0, this.clock);
    if (room > left) {
      this.clock -= left;
      return 0;
    }
    this.clock = 0;
    this.timeout();
    return left - room;
  }

  /** 球钟到 0：瞄准中就按 12% 力度沿当前瞄准轻推，摆球中就自动找位置。 */
  private timeout(): void {
    if (this.phase === "placing") {
      const spot = this.findCueSpot();
      this.place(spot.x, spot.y);
      return;
    }
    if (this.phase !== "aim") return;
    if (this.seatView(this.turn).onEight && this.calledPocket === null) this.calledPocket = this.nearestPocket(8);
    const saved = this.aimState.power;
    this.aimState.power = TIMEOUT_POWER;
    this.shoot();
    this.aimState.power = saved;
  }

  private findCueSpot(): { x: number; y: number } {
    const limX = BILLIARDS_HALF_LENGTH - BILLIARDS_TABLE.ballRadius;
    const limY = BILLIARDS_HALF_WIDTH - BILLIARDS_TABLE.ballRadius;
    for (let x = -limX + 40; x <= limX - 40; x += 80) {
      for (let y = -limY + 40; y <= limY - 40; y += 80) {
        if (this.legalCueSpot(x, y)) return { x, y };
      }
    }
    return { x: 0, y: 0 };
  }

  private legalCueSpot(x: number, y: number): boolean {
    return billiardsCueSpotAllowed(this.balls, x, y);
  }

  private nearestPocket(seed: number): number {
    const ball = this.balls.find((b) => b.number === seed);
    if (!ball) return 0;
    let best = 0;
    let bestD = Number.POSITIVE_INFINITY;
    BILLIARDS_POCKETS.forEach((p, i) => {
      const d = hypot(ball.x - p.x, ball.y - p.y);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    return best;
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
      if (this.offTableNow(b)) continue;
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

  /** 跳起的球越过库边（高过库高）就是出台；贴着台面的球照旧被库弹回。 */
  private offTableNow(b: Ball): boolean {
    const limX = BILLIARDS_HALF_LENGTH - BILLIARDS_TABLE.ballRadius;
    const limY = BILLIARDS_HALF_WIDTH - BILLIARDS_TABLE.ballRadius;
    const escaped = Math.abs(b.x) > limX + 0.5 || Math.abs(b.y) > limY + 0.5;
    if (!escaped || b.z <= BILLIARDS_TABLE.railHeight) return false;
    this.knockOff(b);
    return true;
  }

  private knockOff(ball: Ball): void {
    this.restBall(ball);
    ball.potted = true;
    if (ball.isCue) this.cueOffTable = true;
    else this.offTable.push(ball.number);
  }

  private bounceRail(b: Ball): void {
    const limX = BILLIARDS_HALF_LENGTH - BILLIARDS_TABLE.ballRadius;
    const limY = BILLIARDS_HALF_WIDTH - BILLIARDS_TABLE.ballRadius;
    const moveSpeed = hypot(b.vx, b.vy);
    let hit = false;
    if (b.x < -limX) {
      b.x = -limX;
      b.vx = Math.abs(b.vx) * PHYS.RAIL_E;
      b.vy += (b.spinY * 0.12 + b.spinX * 0.02) * moveSpeed;
      hit = true;
    } else if (b.x > limX) {
      b.x = limX;
      b.vx = -Math.abs(b.vx) * PHYS.RAIL_E;
      b.vy -= (b.spinY * 0.12 + b.spinX * 0.02) * moveSpeed;
      hit = true;
    }
    if (b.y < -limY) {
      b.y = -limY;
      b.vy = Math.abs(b.vy) * PHYS.RAIL_E;
      b.vx -= (b.spinY * 0.12 - b.spinX * 0.02) * moveSpeed;
      hit = true;
    } else if (b.y > limY) {
      b.y = limY;
      b.vy = -Math.abs(b.vy) * PHYS.RAIL_E;
      b.vx += (b.spinY * 0.12 - b.spinX * 0.02) * moveSpeed;
      hit = true;
    }
    if (!hit) return;
    this.cushionBalls.push(b.number);
    if (this.firstHit !== null) this.cushionAfterContact = true;
  }

  private tryPocket(b: Ball): void {
    for (let i = 0; i < BILLIARDS_POCKETS.length; i++) {
      const p = BILLIARDS_POCKETS[i];
      if (!p) continue;
      if (b.z > BILLIARDS_TABLE.ballRadius * 0.75) continue;
      if (hypot(b.x - p.x, b.y - p.y) < p.r * 0.95) {
        this.pocket(b, i);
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
        if (a.isCue && this.firstHit === null) this.firstHit = b.number;
        if (b.isCue && this.firstHit === null) this.firstHit = a.number;
        this.separate(a, b, nx, ny, rr - d);
        this.impulse(a, b, nx, ny);
      }
    }
  }

  private separate(a: Ball, b: Ball, nx: number, ny: number, overlap: number): void {
    a.x -= (nx * overlap) / 2;
    a.y -= (ny * overlap) / 2;
    b.x += (nx * overlap) / 2;
    b.y += (ny * overlap) / 2;
  }

  private impulse(a: Ball, b: Ball, nx: number, ny: number): void {
    const rvx = b.vx - a.vx;
    const rvy = b.vy - a.vy;
    const vn = rvx * nx + rvy * ny;
    if (vn >= 0) return;
    const impulse = (-(1 + PHYS.BALL_E) * vn) / 2;
    a.vx -= impulse * nx;
    a.vy -= impulse * ny;
    b.vx += impulse * nx;
    b.vy += impulse * ny;
    if (!a.isCue) return;
    a.vx -= nx * a.spinY * 650;
    a.vy -= ny * a.spinY * 650;
    a.vx += -ny * a.spinX * 240;
    a.vy += nx * a.spinX * 240;
    b.vx += ny * a.spinX * 60;
    b.vy += -nx * a.spinX * 60;
    a.spinX *= 0.45;
    a.spinY *= 0.45;
  }

  private pocket(ball: Ball, pocket: number): void {
    if (ball.potted) return;
    this.restBall(ball);
    ball.potted = true;
    if (ball.isCue) this.cuePotted = true;
    else this.shotPotted.push({ number: ball.number, pocket });
  }

  private restBall(ball: Ball): void {
    ball.vx = 0;
    ball.vy = 0;
    ball.vz = 0;
    ball.z = 0;
    ball.spinX = 0;
    ball.spinY = 0;
  }

  private facts(): BilliardsShotFacts {
    const shooter = this.turn;
    const group = this.groups[shooter];
    const seat = this.seatView(shooter);
    return {
      shooter,
      breakShot: this.breakShot,
      openTable: this.groups[0] === null && this.groups[1] === null,
      group,
      onEight: seat.onEight,
      calledPocket: this.calledPocket,
      potted: [...this.shotPotted],
      cuePotted: this.cuePotted,
      cueOffTable: this.cueOffTable,
      offTable: [...this.offTable],
      firstHit: this.firstHit,
      cushionAfterContact: this.cushionAfterContact,
      cushionBalls: [...this.cushionBalls],
    };
  }

  /** 停下来的那一杆：按规则落状态（换人 / 定组 / 自由球 / 本局结束）。 */
  private finishShot(): void {
    for (const b of this.balls) if (!b.potted) this.restBall(b);
    const facts = this.facts();
    const verdict = judgeShot(facts);
    const potted = this.shotPotted.map((p) => p.number);
    if (verdict.kind === "rack") {
      this.winner = verdict.winner;
      this.reason = verdict.reason;
      this.score[verdict.winner] += 1;
      this.matchOver = this.score[verdict.winner] >= 2;
      this.result = { potted, cuePotted: this.cuePotted, foul: null, next: verdict.winner };
      this.phase = "over";
      this.rev++;
      return;
    }
    this.result = { potted, cuePotted: this.cuePotted, foul: verdict.foul, next: verdict.next };
    if (verdict.assign) {
      this.groups[facts.shooter] = verdict.assign;
      this.groups[facts.shooter === 0 ? 1 : 0] = otherGroup(verdict.assign);
    }
    this.turn = verdict.next;
    this.breakShot = false;
    this.calledPocket = null;
    this.clock = SHOT_CLOCK;
    this.respotOffTable();
    if (verdict.ballInHand) {
      const cue = this.cueBall();
      if (cue) {
        this.restBall(cue);
        cue.potted = true;
      }
      this.phase = "placing";
      this.rev++;
      return;
    }
    this.phase = "aim";
    this.rev++;
  }

  /** 出台的目标球重摆到脚点（或最近能放下的点），不算进袋。 */
  private respotOffTable(): void {
    for (const number of this.offTable) {
      if (number === 8) continue;
      const ball = this.balls.find((b) => b.number === number);
      if (!ball) continue;
      const spot = this.findBallSpot(ball);
      ball.potted = false;
      ball.x = spot.x;
      ball.y = spot.y;
      this.restBall(ball);
    }
  }

  private findBallSpot(ball: Ball): { x: number; y: number } {
    const limX = BILLIARDS_HALF_LENGTH - BILLIARDS_TABLE.ballRadius;
    const limY = BILLIARDS_HALF_WIDTH - BILLIARDS_TABLE.ballRadius;
    const free = (x: number, y: number): boolean => {
      if (Math.abs(x) > limX || Math.abs(y) > limY) return false;
      for (const other of this.balls) {
        if (other === ball || other.potted) continue;
        if (hypot(x - other.x, y - other.y) < BILLIARDS_TABLE.ballRadius * 2 + 0.5) return false;
      }
      return true;
    };
    const foot = 635;
    if (free(foot, 0)) return { x: foot, y: 0 };
    for (let radius = 60; radius <= 1200; radius += 60) {
      for (let step = 0; step < 16; step++) {
        const angle = (step / 16) * Math.PI * 2;
        const x = foot + Math.cos(angle) * radius;
        const y = Math.sin(angle) * radius;
        if (free(x, y)) return { x, y };
      }
    }
    return { x: foot, y: 0 };
  }
}
