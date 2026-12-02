import { POCKETS, TABLE, type PocketId } from "./geom.ts";

/**
 * 一杆的物理内核（D503）。球在台面上始终贴地，所以不积分三维姿态：
 * 每颗球只有球心速度 `v`、角速度 `w`（`wx`/`wy` 是滚动轴，`wz` 是侧旋）。
 *
 * 接触点的滑移 `u = v + w × r_contact` 才是摩擦力看的东西：`u ≠ 0` 走库仑滑动、
 * `u = 0` 进纯滚动。拉杆与跟杆就是这条公式的自然结果，不是特判出来的。
 *
 * 这一层不认识网络、不认识时钟、不认识页面：`simulate()` 吃一份局面和一杆，吐一份新局面、
 * 一串事件、一串 30 fps 的采样。上层（桌状态机）才负责把它接到协议上。
 */

/** 重力加速度（mm/s²）。摩擦减速都是 `μ · g` 这个量级，单位换成米会算不出东西。 */
const G = 9810;
/** 固定步长：球速 7 m/s 时一步走 14.6 mm，比球半径小，不会穿透。 */
const DT = 1 / 480;
/** 一杆最长虚拟时长：再久就是参数写坏了。 */
const MAX_SECONDS = 20;
/** 帧率：30 fps 足够看球，帧数是体积的主要开销。 */
export const FPS = 30;
/** 判定「已经停下」的速度阈值（mm/s）。 */
const STOP_EPS = 5;
/** 侧旋衰到这么小就不算了。 */
const SPIN_EPS = 0.05;

export interface PhysParams {
  /** 滑动摩擦：拉杆/跟杆能撑多远 */
  muSlide: number;
  /** 滚动摩擦：滚多远 */
  muRoll: number;
  /** 球球恢复系数 */
  eBall: number;
  /** 库边法向恢复系数 */
  eCushion: number;
  /** 库边切向摩擦 */
  muCushion: number;
  /** 侧旋让目标球偏多少 */
  kThrow: number;
  /** 侧旋在库边上变成多少切向速度 */
  kCushion: number;
  /** 前后旋给多少「额外滚动」；> 1 才可能在低杆时把旋向翻过来 */
  kFwd: number;
  /** 侧旋每秒衰减多少 */
  spinDecay: number;
}

export const DEFAULT_PARAMS: PhysParams = {
  muSlide: 0.2,
  muRoll: 0.01,
  eBall: 0.95,
  eCushion: 0.75,
  muCushion: 0.2,
  kThrow: 0.02,
  kCushion: 0.35,
  kFwd: 1.6,
  spinDecay: 1.2,
};

/** 物理里的一颗球。`on` 为假表示已经离台（落袋）。 */
export interface Body {
  id: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  wx: number;
  wy: number;
  wz: number;
  on: boolean;
}

export interface Shot {
  /** 弧度，0 = +x */
  angle: number;
  /** 0.05 – 1 */
  power: number;
  /** fwd > 0 跟杆、< 0 低杆；side 左右塞 */
  spin: { fwd: number; side: number };
}

export type ShotEvent =
  | { t: number; type: "hit"; a: number; b: number }
  | { t: number; type: "cushion"; ball: number }
  | { t: number; type: "pot"; ball: number; pocket: PocketId }
  | { t: number; type: "stop"; t2?: never };

/** 一帧：按球 id 索引的位置；`null` = 这一帧它已经离台。 */
export type FramePositions = (readonly [number, number] | null)[];

export interface Sample {
  t: number;
  positions: FramePositions;
}

export interface SimResult {
  bodies: Body[];
  events: ShotEvent[];
  samples: Sample[];
  durMs: number;
}

/** 出杆：把速度与旋转写给白球。 */
export function launch(cue: Body, shot: Shot, params: PhysParams): void {
  const v0 = 600 + 6400 * clamp(shot.power, 0.05, 1);
  cue.vx = Math.cos(shot.angle) * v0;
  cue.vy = Math.sin(shot.angle) * v0;
  // 纯滚动的角速度是 (vx/R, -vy/R)；前后旋把它整体放大或缩小。
  const factor = 1 + clamp(shot.spin.fwd, -1, 1) * params.kFwd;
  cue.wx = (-cue.vy / TABLE.R) * factor;
  cue.wy = (cue.vx / TABLE.R) * factor;
  cue.wz = clamp(shot.spin.side, -1, 1) * 20;
}

export function simulate(input: readonly Body[], shot: Shot, params: PhysParams = DEFAULT_PARAMS): SimResult {
  const bodies = input.map((b) => ({ ...b }));
  const cue = bodies.find((b) => b.id === 0);
  if (cue?.on) launch(cue, shot, params);

  const events: ShotEvent[] = [];
  const samples: Sample[] = [sampleAt(bodies, 0)];
  const stepMs = 1000 / FPS;
  let nextSample = stepMs;
  let t = 0;
  const limit = Math.round(MAX_SECONDS / DT);

  for (let i = 0; i < limit; i++) {
    if (!anyMoving(bodies)) break;
    step(bodies, DT, params, events, t);
    t += DT;
    while (t * 1000 >= nextSample) {
      samples.push(sampleAt(bodies, t));
      nextSample += stepMs;
    }
  }

  // 最后两帧必须一模一样：页面靠这一点知道「播到头了」，测试也靠它断「一定会停」。
  samples.push(sampleAt(bodies, t), sampleAt(bodies, t));
  events.push({ t, type: "stop" });

  return { bodies, events, samples, durMs: Math.round(t * 1000) };
}

// ---------------------------------------------------------------- 一帧里发生的事

/** 一步之内可能发生好几件事（撞球再碰库再落袋），所以按「最早接触」逐件解。 */
function step(bodies: Body[], dt: number, params: PhysParams, events: ShotEvent[], t0: number): void {
  let left = dt;
  for (let guard = 0; guard < 16 && left > 1e-9; guard++) {
    const impact = firstImpact(bodies, left);
    const advance = impact ? impact.t : left;
    moveAll(bodies, advance, params, t0 + dt - left);
    left -= advance;
    if (!impact) break;
    resolve(bodies, impact, params, events, t0 + dt - left);
  }
  relax(bodies, params, dt);
}

function moveAll(bodies: Body[], dt: number, params: PhysParams, at: number): void {
  for (const b of bodies) {
    if (!b.on) continue;
    applyFriction(b, dt, params);
    b.x += b.vx * dt;
    b.y += b.vy * dt;
    b.wz *= Math.exp(-params.spinDecay * dt);
    if (Math.abs(b.wz) < SPIN_EPS) b.wz = 0;
  }
  void at;
}

/**
 * 摩擦。滑动阶段用库仑摩擦把**接触点滑移**拉向 0（滑移收敛比速度收敛快 3.5 倍，
 * 这是一颗球在桌上真实的样子）；滑移归零之后才是纯滚动的滚动阻力。
 */
function applyFriction(b: Body, dt: number, params: PhysParams): void {
  const r = TABLE.R;
  const ux = b.vx - r * b.wy;
  const uy = b.vy + r * b.wx;
  const slip = Math.hypot(ux, uy);
  const slide = params.muSlide * G;

  if (slip > 1e-6) {
    const reduce = Math.min(slip, 3.5 * slide * dt);
    const dv = reduce / 3.5;
    const k = dv / slip;
    b.vx -= ux * k;
    b.vy -= uy * k;
    b.wx -= ((5 / (2 * r)) * dv * uy) / slip;
    b.wy += ((5 / (2 * r)) * dv * ux) / slip;
    return;
  }

  const speed = Math.hypot(b.vx, b.vy);
  const dv = params.muRoll * G * dt;
  if (speed <= dv) {
    b.vx = 0;
    b.vy = 0;
    b.wx = 0;
    b.wy = 0;
    return;
  }
  b.vx -= (b.vx / speed) * dv;
  b.vy -= (b.vy / speed) * dv;
  b.wx = -b.vy / r;
  b.wy = b.vx / r;
}

function relax(bodies: Body[], params: PhysParams, dt: number): void {
  void params;
  separateOverlaps(bodies);
  for (const b of bodies) {
    if (!b.on) continue;
    // 位置也要夹回台面：解算里互相分开的那一下可能把球推到库外
    b.x = Math.min(TABLE.W - TABLE.R, Math.max(TABLE.R, b.x));
    b.y = Math.min(TABLE.H - TABLE.R, Math.max(TABLE.R, b.y));
    const speed = Math.hypot(b.vx, b.vy);
    const slip = Math.hypot(b.vx - TABLE.R * b.wy, b.vy + TABLE.R * b.wx);
    if (speed < STOP_EPS && slip < STOP_EPS && Math.abs(b.wz) < SPIN_EPS) {
      b.vx = 0;
      b.vy = 0;
      b.wx = 0;
      b.wy = 0;
      b.wz = 0;
    }
  }
  void dt;
}

/** 只推位置、不改速度的重叠修正：碰撞冲量交给 TOI 解算，这里只负责「别黏在一起」。 */
function separateOverlaps(bodies: readonly Body[]): void {
  const gap = 2 * TABLE.R;
  for (let i = 0; i < bodies.length; i++) {
    const a = bodies[i];
    if (!a.on) continue;
    for (let j = i + 1; j < bodies.length; j++) {
      const b = bodies[j];
      if (!b.on) continue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const d = Math.hypot(dx, dy);
      if (d >= gap || d < 1e-9) continue;
      const push = (gap - d) / 2;
      a.x -= (dx / d) * push;
      a.y -= (dy / d) * push;
      b.x += (dx / d) * push;
      b.y += (dy / d) * push;
    }
  }
}

// ---------------------------------------------------------------- 找最早的那一下

type Wall = "left" | "right" | "top" | "bottom";

type Impact =
  | { t: number; kind: "ball"; a: number; b: number }
  | { t: number; kind: "cushion"; ball: number; wall: Wall }
  | { t: number; kind: "pot"; ball: number; pocket: PocketId };

function firstImpact(bodies: Body[], limit: number): Impact | null {
  let best: Impact | null = null;
  const keep = (c: Impact | null) => {
    if (c && c.t >= 0 && c.t <= limit && (!best || c.t < best.t)) best = c;
  };
  for (let i = 0; i < bodies.length; i++) {
    const a = bodies[i];
    if (!a.on) continue;
    for (let j = i + 1; j < bodies.length; j++) {
      const b = bodies[j];
      if (b.on) keep(ballImpact(a, b));
    }
    keep(cushionImpact(a));
    for (const p of POCKETS) keep(pocketImpact(a, p.id, p.x, p.y, p.r));
  }
  return best;
}

/** 两颗等半径圆的首次接触时刻；**正在分开的一律不算接触** —— 否则贴着的两颗会永远互相「撞」下去。 */
function ballImpact(a: Body, b: Body): Impact | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dvx = b.vx - a.vx;
  const dvy = b.vy - a.vy;
  // 相对位置与相对速度同向 = 在分开，没有碰撞可言
  if (dx * dvx + dy * dvy >= 0) return null;
  const gap = dx * dx + dy * dy - 4 * TABLE.R * TABLE.R;
  const t = gap <= 0 ? 0 : firstRoot(dvx * dvx + dvy * dvy, 2 * (dx * dvx + dy * dvy), gap);
  return t === null ? null : { t, kind: "ball", a: a.id, b: b.id };
}

/** 球心离最近那面库还剩多少；**把哪面库一起带出去** —— 让解算按那面库来，别自己再猜一遍。 */
function cushionImpact(b: Body): Impact | null {
  const { R, W, H } = TABLE;
  const walls: [Wall, number][] = [
    ["left", b.vx < 0 ? (R - b.x) / b.vx : Infinity],
    ["right", b.vx > 0 ? (W - R - b.x) / b.vx : Infinity],
    ["top", b.vy < 0 ? (R - b.y) / b.vy : Infinity],
    ["bottom", b.vy > 0 ? (H - R - b.y) / b.vy : Infinity],
  ];
  let best: [Wall, number] | null = null;
  for (const entry of walls)
    if (Number.isFinite(entry[1]) && entry[1] >= 0 && (!best || entry[1] < best[1])) best = entry;
  return best ? { t: best[1], kind: "cushion", ball: b.id, wall: best[0] } : null;
}

function pocketImpact(b: Body, id: PocketId, px: number, py: number, r: number): Impact | null {
  const dx = b.x - px;
  const dy = b.y - py;
  const t = firstRoot(b.vx * b.vx + b.vy * b.vy, 2 * (dx * b.vx + dy * b.vy), dx * dx + dy * dy - r * r);
  return t === null ? null : { t, kind: "pot", ball: b.id, pocket: id };
}

/**
 * `a t² + b t + c = 0` 在 `(0, +∞)` 上的最小根。
 * 已经满足（c ≤ 0，比如球心已经在袋口圆里）时给 0，让它在这一次解算里立刻落袋。
 */
function firstRoot(a: number, b: number, c: number): number | null {
  if (c <= 0) return 0;
  if (a <= 1e-12) return null;
  const disc = b * b - 4 * a * c;
  if (disc < 0) return null;
  const root = (-b - Math.sqrt(disc)) / (2 * a);
  return root > 0 ? root : null;
}

// ---------------------------------------------------------------- 解算

function resolve(bodies: Body[], impact: Impact, params: PhysParams, events: ShotEvent[], t: number): void {
  const byId = (id: number) => bodies.find((x) => x.id === id)!;
  if (impact.kind === "ball") {
    strikeBall(byId(impact.a), byId(impact.b), params);
    events.push({ t, type: "hit", a: impact.a, b: impact.b });
    return;
  }
  const ball = byId(impact.ball);
  if (impact.kind === "cushion") {
    bounceOffCushion(ball, impact.wall, params);
    events.push({ t, type: "cushion", ball: ball.id });
    return;
  }
  ball.on = false;
  ball.vx = 0;
  ball.vy = 0;
  ball.wx = 0;
  ball.wy = 0;
  ball.wz = 0;
  events.push({ t, type: "pot", ball: ball.id, pocket: impact.pocket });
}

/** 等质量弹性碰撞 + 由侧旋带出来的偏向（throw）。 */
function strikeBall(a: Body, b: Body, params: PhysParams): void {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const d = Math.hypot(dx, dy) || 1e-9;
  const nx = dx / d;
  const ny = dy / d;
  // 先分开，别让它们黏在一起
  const overlap = 2 * TABLE.R - d;
  if (overlap > 0) {
    a.x -= nx * overlap * 0.5;
    a.y -= ny * overlap * 0.5;
    b.x += nx * overlap * 0.5;
    b.y += ny * overlap * 0.5;
  }
  const relative = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
  if (relative > 0) return;
  const impulse = (-(1 + params.eBall) * relative) / 2;
  a.vx -= impulse * nx;
  a.vy -= impulse * ny;
  b.vx += impulse * nx;
  b.vy += impulse * ny;

  // 侧旋让目标球轻微斜出去：方向跟着旋向，量级很小（D503 的 kThrow）
  const kick = params.kThrow * TABLE.R * a.wz;
  b.vx += -ny * kick;
  b.vy += nx * kick;
}

function bounceOffCushion(b: Body, wall: Wall, params: PhysParams): void {
  const { R, W, H } = TABLE;
  if (wall === "left") {
    b.x = R;
    b.vx = Math.abs(b.vx) * params.eCushion;
    b.vy += params.kCushion * R * b.wz;
  } else if (wall === "right") {
    b.x = W - R;
    b.vx = -Math.abs(b.vx) * params.eCushion;
    b.vy -= params.kCushion * R * b.wz;
  } else if (wall === "top") {
    b.y = R;
    b.vy = Math.abs(b.vy) * params.eCushion;
    b.vx -= params.kCushion * R * b.wz;
  } else {
    b.y = H - R;
    b.vy = -Math.abs(b.vy) * params.eCushion;
    b.vx += params.kCushion * R * b.wz;
  }
  b.wz *= 1 - params.muCushion;
  // 碰库之后滚动轴被题库按住了，重新按切向速度为它定轴
  b.wx = -b.vy / TABLE.R;
  b.wy = b.vx / TABLE.R;
}

// ---------------------------------------------------------------- 杂项

function anyMoving(bodies: readonly Body[]): boolean {
  return bodies.some((b) => b.on && (b.vx !== 0 || b.vy !== 0 || b.wx !== 0 || b.wy !== 0 || b.wz !== 0));
}

function sampleAt(bodies: readonly Body[], t: number): Sample {
  return {
    t,
    positions: bodies.map((b) => (b.on ? ([b.x, b.y] as const) : null)),
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo;
}
