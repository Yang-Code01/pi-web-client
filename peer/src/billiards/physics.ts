/**
 * 3D 台球专用物理（纯 TS，无 DOM / Three.js 依赖）。
 *
 * 单位：米、秒、千克。台面是 XZ 平面，y 轴向上（台呢 y = R）。
 * 固定步长积分，所有状态都可序列化；同一组输入必然得到同一组结果。
 */

export interface BallState {
  num: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  wx: number;
  wy: number;
  wz: number;
  /** 扎杆/抬杆产生的弧线强度（0–1）。 */
  swerve: number;
  pocketed: boolean;
}

export interface ShotParams {
  /** 水平瞄准角（弧度）：x = cos(aim), z = sin(aim)。 */
  aim: number;
  /** 0–1（实际最低 0.06）。 */
  power: number;
  /** 左右塞：-1..1（正为右塞）。 */
  spinX: number;
  /** 高/低杆：-1..1（正为高杆/跟杆）。 */
  spinY: number;
  /** 杆角 0–60°，抬杆用于跳球与弧线。 */
  elevation: number;
}

export type PhysicsEvent =
  | { kind: "cue"; t: number; x: number; z: number; power: number }
  | { kind: "clack"; t: number; x: number; z: number; impulse: number; a: number; b: number }
  | { kind: "rail"; t: number; x: number; z: number; impulse: number; num: number }
  | { kind: "pocket"; t: number; x: number; z: number; num: number }
  | { kind: "land"; t: number; x: number; z: number; impulse: number; num: number };

/** 每颗球的关键帧：[时间, x, y, z]（只记录有变化的时刻）。 */
export interface BallTrack {
  num: number;
  frames: [number, number, number, number][];
}

export interface ShotOutcome {
  firstHit: number | null;
  /** 落袋顺序（白球为 0；跳出台面的球不算落袋）。 */
  pots: number[];
  cuePotted: boolean;
  cueOffTable: boolean;
  finalBalls: BallState[];
  trajectory: BallTrack[];
  events: PhysicsEvent[];
  duration: number;
}

export const PHYSICS = {
  R: 0.028575,
  L: 2.54,
  W: 1.27,
  HALF_L: 1.27,
  HALF_W: 0.635,
  X_MAX: 1.27 - 0.028575,
  Z_MAX: 0.635 - 0.028575,
  G: 9.8,
  MU_S: 0.2,
  A_ROLL: 0.38,
  E_C: 0.82,
  E_B: 0.95,
  MAX_V: 6.2,
  STEP_DT: 1 / 240,
  /** 每个 1/240 步内部再细分的次数，避免高速球碰撞法线因穿透而偏斜。 */
  SUBSTEPS: 4,
  POCKET_R: 0.06,
  CUSHION_H: 0.042,
  MAX_SHOT_TIME: 25,
} as const;

const { R, HALF_L, HALF_W, X_MAX, Z_MAX, G, MU_S, A_ROLL, E_C, E_B, MAX_V, STEP_DT, POCKET_R } = PHYSICS;

export const POCKETS: readonly { x: number; z: number }[] = [
  { x: HALF_L, z: HALF_W },
  { x: HALF_L, z: -HALF_W },
  { x: -HALF_L, z: HALF_W },
  { x: -HALF_L, z: -HALF_W },
  { x: 0, z: HALF_W },
  { x: 0, z: -HALF_W },
];

export function ball(num: number, x: number, z: number): BallState {
  return { num, x, y: R, z, vx: 0, vy: 0, vz: 0, wx: 0, wy: 0, wz: 0, swerve: 0, pocketed: false };
}

export function deterministicRandom(seed: number | string): () => number {
  const text = String(seed);
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  let state = h >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(arr: T[], rnd: () => number): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function rackBalls(seed: number | string = Math.random()): BallState[] {
  const rnd = deterministicRandom(seed);
  const balls: BallState[] = [ball(0, -PHYSICS.L / 4, 0)];
  const solids = shuffle([1, 2, 3, 4, 5, 6, 7], rnd);
  const stripes = shuffle([9, 10, 11, 12, 13, 14, 15], rnd);
  const gap = 2 * R + 0.0012;
  const rowDx = (gap * Math.sqrt(3)) / 2;
  const slots: { x: number; z: number; row: number; k: number }[] = [];
  for (let row = 0; row < 5; row++) {
    for (let k = 0; k <= row; k++) {
      slots.push({ x: PHYSICS.L / 4 + row * rowDx, z: (k - row / 2) * gap, row, k });
    }
  }
  for (const s of slots) {
    let num: number;
    if (s.row === 2 && s.k === 1) num = 8;
    else if (s.row === 4 && s.k === 0) num = solids.pop()!;
    else {
      const pool = solids.length >= stripes.length ? solids : stripes;
      num = pool.pop()!;
    }
    balls.push(ball(num, s.x, s.z));
  }
  return balls;
}

function cloneBalls(balls: BallState[]): BallState[] {
  return balls.map((b) => ({ ...b }));
}

interface SimState {
  balls: BallState[];
  t: number;
  firstHit: number | null;
  pots: number[];
  cuePotted: boolean;
  cueOffTable: boolean;
  events: PhysicsEvent[];
  tracks: Map<number, [number, number, number, number][]>;
  lastFrameAt: Map<number, number>;
}

const round4 = (v: number): number => Math.round(v * 1e4) / 1e4;
const round3 = (v: number): number => Math.round(v * 1e3) / 1e3;

function applyStrike(cue: BallState, p: ShotParams, sim: SimState): void {
  const speed = Math.max(0.06, Math.min(1, p.power)) * MAX_V;
  const th = (Math.max(0, Math.min(60, p.elevation)) * Math.PI) / 180;
  const cth = Math.cos(th);
  const sth = Math.sin(th);
  const fx = Math.cos(p.aim);
  const fz = Math.sin(p.aim);
  cue.y = R;
  cue.vx = fx * speed * cth;
  cue.vz = fz * speed * cth;
  cue.vy = speed * sth * 0.42;
  const spinX = Math.max(-1, Math.min(1, p.spinX));
  const spinY = Math.max(-1, Math.min(1, p.spinY));
  const spinFactor = (2.5 * (speed * cth)) / R;
  // 上轴 = 侧塞；right = cross(forward, up) = (-fz, 0, fx)
  cue.wy = spinX * spinFactor;
  cue.wx = fz * spinY * spinFactor;
  cue.wz = -fx * spinY * spinFactor;
  cue.swerve = sth;
  sim.events.push({ kind: "cue", t: 0, x: round4(cue.x), z: round4(cue.z), power: round3(p.power) });
}

function integrateAir(b: BallState, dt: number, sim: SimState): boolean {
  const airborne = b.y > R + 1e-4 || Math.abs(b.vy) > 1e-4;
  if (!airborne) return false;
  b.vy -= G * dt;
  b.x += b.vx * dt;
  b.y += b.vy * dt;
  b.z += b.vz * dt;
  if (b.y <= R) {
    b.y = R;
    if (b.vy < -0.12) {
      const impact = -b.vy;
      b.vy = impact * 0.28;
      b.vx *= 0.97;
      b.vz *= 0.97;
      if (impact > 0.35) {
        sim.events.push({
          kind: "land",
          t: round3(sim.t),
          x: round4(b.x),
          z: round4(b.z),
          impulse: round3(impact),
          num: b.num,
        });
      }
    } else {
      b.vy = 0;
    }
  }
  return true;
}

function integrateGround(b: BallState, dt: number): void {
  const slipx = b.vx + b.wz * R;
  const slipz = b.vz - b.wx * R;
  const slip = Math.hypot(slipx, slipz);
  if (slip > 0.015) {
    const a = MU_S * G;
    const ux = slipx / slip;
    const uz = slipz / slip;
    b.vx -= a * ux * dt;
    b.vz -= a * uz * dt;
    b.wx += ((a * uz) / (0.4 * R)) * dt;
    b.wz -= ((a * ux) / (0.4 * R)) * dt;
    if (b.swerve > 0.01 && Math.abs(b.wy) > 1) {
      const vx0 = b.vx;
      const vz0 = b.vz;
      const vmag = Math.hypot(vx0, vz0);
      if (vmag > 0.08) {
        const lat = 0.0024 * b.swerve * b.wy;
        b.vx += (-vz0 / vmag) * lat * dt;
        b.vz += (vx0 / vmag) * lat * dt;
      }
    }
  } else {
    const sp = Math.hypot(b.vx, b.vz);
    if (sp > 1e-4) {
      const dec = Math.min(sp, A_ROLL * dt);
      b.vx -= (b.vx / sp) * dec;
      b.vz -= (b.vz / sp) * dec;
    }
    b.wz = -b.vx / R;
    b.wx = b.vz / R;
    b.wy *= Math.exp(-1.1 * dt);
  }
  b.wy *= Math.exp(-0.3 * dt);
  b.vy = 0;
  b.x += b.vx * dt;
  b.z += b.vz * dt;
  b.y = R;
}

function integrateBall(b: BallState, dt: number, sim: SimState): void {
  if (integrateAir(b, dt, sim)) return;
  integrateGround(b, dt);
}

function collideBalls(a: BallState, b: BallState, sim: SimState): void {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dz = b.z - a.z;
  const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
  const minD = 2 * R;
  if (dist >= minD || dist < 1e-7) return;
  const nx = dx / dist;
  const ny = dy / dist;
  const nz = dz / dist;
  const rvn = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny + (b.vz - a.vz) * nz;
  const overlap = minD - dist;
  a.x -= (nx * overlap) / 2;
  a.y -= (ny * overlap) / 2;
  a.z -= (nz * overlap) / 2;
  b.x += (nx * overlap) / 2;
  b.y += (ny * overlap) / 2;
  b.z += (nz * overlap) / 2;
  if (rvn >= 0) return;
  const j = (-(1 + E_B) * rvn) / 2;
  a.vx -= nx * j;
  a.vy -= ny * j;
  a.vz -= nz * j;
  b.vx += nx * j;
  b.vy += ny * j;
  b.vz += nz * j;
  const impact = -rvn;
  if (a.num === 0 || b.num === 0) {
    const other = a.num === 0 ? b.num : a.num;
    sim.firstHit ??= other;
  }
  if (impact > 0.06) {
    const ev: PhysicsEvent = {
      kind: "clack",
      t: round3(sim.t),
      x: round4((a.x + b.x) / 2),
      z: round4((a.z + b.z) / 2),
      impulse: round3(impact),
      a: a.num,
      b: b.num,
    };
    sim.events.push(ev);
  }
}

function pocketBall(b: BallState, sim: SimState, offTable = false): void {
  if (b.pocketed) return;
  b.pocketed = true;
  b.vx = 0;
  b.vy = 0;
  b.vz = 0;
  b.wx = 0;
  b.wy = 0;
  b.wz = 0;
  b.swerve = 0;
  if (offTable) {
    if (b.num === 0) sim.cueOffTable = true;
    return;
  }
  sim.pots.push(b.num);
  if (b.num === 0) sim.cuePotted = true;
  sim.events.push({ kind: "pocket", t: round3(sim.t), x: round4(b.x), z: round4(b.z), num: b.num });
}

function bounceX(b: BallState, s: number, sim: SimState): void {
  const impact = Math.abs(b.vx);
  b.x = s * X_MAX;
  b.vx = -b.vx * E_C;
  b.vz = b.vz * 0.92 + 0.25 * b.wy * R * s;
  b.vy = 0;
  b.wy *= 0.58;
  b.wx *= 0.85;
  b.wz *= 0.85;
  if (impact > 0.12)
    sim.events.push({
      kind: "rail",
      t: round3(sim.t),
      x: round4(b.x),
      z: round4(b.z),
      impulse: round3(impact),
      num: b.num,
    });
}

function bounceZ(b: BallState, s: number, sim: SimState): void {
  const impact = Math.abs(b.vz);
  b.z = s * Z_MAX;
  b.vz = -b.vz * E_C;
  b.vx = b.vx * 0.92 + 0.25 * b.wy * R * s;
  b.vy = 0;
  b.wy *= 0.58;
  b.wx *= 0.85;
  b.wz *= 0.85;
  if (impact > 0.12)
    sim.events.push({
      kind: "rail",
      t: round3(sim.t),
      x: round4(b.x),
      z: round4(b.z),
      impulse: round3(impact),
      num: b.num,
    });
}

function resolveBounds(b: BallState, sim: SimState): void {
  if (b.y <= R + 0.012) {
    for (const p of POCKETS) {
      const dx = b.x - p.x;
      const dz = b.z - p.z;
      if (dx * dx + dz * dz < POCKET_R * POCKET_R) {
        pocketBall(b, sim);
        return;
      }
    }
  }
  if (b.y > R + 0.02) {
    // 腾空高过库边鼻口：越出内沿就不再是弹库，落台外即跳出台面
    if (Math.abs(b.x) > HALF_L || Math.abs(b.z) > HALF_W) {
      pocketBall(b, sim, true);
    }
    return;
  }
  if (b.y > R + 0.012) return;
  if (b.x > X_MAX) bounceX(b, 1, sim);
  else if (b.x < -X_MAX) bounceX(b, -1, sim);
  if (b.z > Z_MAX) bounceZ(b, 1, sim);
  else if (b.z < -Z_MAX) bounceZ(b, -1, sim);
}

function stepPhysics(sim: SimState, dt: number): void {
  const active = sim.balls.filter((b) => !b.pocketed);
  for (const b of active) integrateBall(b, dt, sim);
  for (let i = 0; i < active.length; i++) {
    for (let j = i + 1; j < active.length; j++) {
      if (!active[i].pocketed && !active[j].pocketed) collideBalls(active[i], active[j], sim);
    }
  }
  for (const b of active) if (!b.pocketed) resolveBounds(b, sim);
}

function allSettled(balls: BallState[]): boolean {
  for (const b of balls) {
    if (b.pocketed) continue;
    if (b.y > R + 1e-3) return false;
    if (Math.hypot(b.vx, b.vz) > 0.008 || Math.abs(b.vy) > 0.02) return false;
    const slipx = b.vx + b.wz * R;
    const slipz = b.vz - b.wx * R;
    if (Math.hypot(slipx, slipz) > 0.03) return false;
  }
  return true;
}

function recordFrame(sim: SimState, force = false): void {
  // 每 1/30 秒采一帧，只记动过的球（由调用方按节拍触发）
  for (const b of sim.balls) {
    if (b.pocketed) continue;
    const last = sim.lastFrameAt.get(b.num) ?? -1;
    const moving = Math.hypot(b.vx, b.vz) > 0.005 || b.y > R + 0.001;
    if (!force && !moving) continue;
    if (moving || last < 0) {
      const frames = sim.tracks.get(b.num) ?? [];
      frames.push([round3(sim.t), round4(b.x), round4(b.y), round4(b.z)]);
      sim.tracks.set(b.num, frames);
      sim.lastFrameAt.set(b.num, sim.t);
    }
  }
}

function finalize(balls: BallState[], sim: SimState): ShotOutcome {
  for (const b of balls) {
    if (b.pocketed) continue;
    b.vx = 0;
    b.vy = 0;
    b.vz = 0;
    b.wx = 0;
    b.wy = 0;
    b.wz = 0;
    b.swerve = 0;
    if (b.y < R || b.y > R + 0.02) b.y = R;
  }
  recordFrame(sim, true);
  const trajectory: BallTrack[] = balls.map((b) => ({ num: b.num, frames: sim.tracks.get(b.num) ?? [] }));
  return {
    firstHit: sim.firstHit,
    pots: sim.pots,
    cuePotted: sim.cuePotted,
    cueOffTable: sim.cueOffTable,
    finalBalls: balls,
    trajectory,
    events: sim.events,
    duration: round3(sim.t),
  };
}

export function validateShotParams(p: ShotParams): void {
  const num = (v: unknown): boolean => typeof v === "number" && Number.isFinite(v);
  if (!num(p.aim) || !num(p.power) || !num(p.spinX) || !num(p.spinY) || !num(p.elevation)) {
    throw new Error("击球参数不合法");
  }
  if (p.power < 0.06 || p.power > 1) throw new Error("力度参数超出范围");
  if (p.spinX < -1 || p.spinX > 1 || p.spinY < -1 || p.spinY > 1) throw new Error("击球点参数超出范围");
  if (p.elevation < 0 || p.elevation > 60) throw new Error("杆角参数超出范围");
}

export function simulateShot(balls: BallState[], params: ShotParams): ShotOutcome {
  validateShotParams(params);
  const state = cloneBalls(balls);
  const sim: SimState = {
    balls: state,
    t: 0,
    firstHit: null,
    pots: [],
    cuePotted: false,
    cueOffTable: false,
    events: [],
    tracks: new Map(),
    lastFrameAt: new Map(),
  };
  const cue = state.find((b) => b.num === 0);
  if (!cue || cue.pocketed) return finalize(state, sim);
  for (const b of state) {
    b.vx = 0;
    b.vy = 0;
    b.vz = 0;
    b.wx = 0;
    b.wy = 0;
    b.wz = 0;
    b.swerve = 0;
  }
  applyStrike(cue, params, sim);
  recordFrame(sim, true);
  const subDt = STEP_DT / PHYSICS.SUBSTEPS;
  const frameDt = 1 / 30;
  let nextFrameAt = frameDt;
  while (sim.t < PHYSICS.MAX_SHOT_TIME) {
    for (let s = 0; s < PHYSICS.SUBSTEPS; s++) {
      sim.t += subDt;
      stepPhysics(sim, subDt);
    }
    if (sim.t >= nextFrameAt) {
      recordFrame(sim);
      nextFrameAt = Math.floor(sim.t / frameDt + 1) * frameDt;
      if (nextFrameAt <= sim.t) nextFrameAt += frameDt;
      if (sim.t > 0.25 && allSettled(sim.balls)) break;
    }
  }
  return finalize(state, sim);
}
