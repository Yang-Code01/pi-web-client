/**
 * 中八的物理引擎（#949 §5）：纯函数模块，房主 peer 与浏览器共用同一份（eslint 的 SHARED_PEER）。
 *
 * 确定性（硬约束）：只用加减乘除与 Math.sqrt（IEEE-754 精确舍入），固定步长 `DT`，
 * 方向传归一化向量而不是角度，摆球随机用带种子的 mulberry32。同一份输入在两端算出逐位相同的结果。
 * 不碰网络 / 文件 / 时钟 / DOM，也不 import 任何 node 模块。
 *
 * 单位：毫米、秒。速度 mm/s，角速度 rad/s。
 * 坐标：原点在台面左上角内沿，x 向右、y 向下（与 Canvas 一致）。
 */

export const CUE_ID = 0;

export interface PoolBall {
  /** 球号：0 = 母球，1–7 全色，8 黑八，9–15 花色。 */
  id: number;
  x: number;
  y: number;
  /** 球心离台面的高度（跳球用）；贴着台面时为 0。 */
  z: number;
  vx: number;
  vy: number;
  vz: number;
  /** 绕水平两轴的角速度：纯滚动时 `wx = -vy / R`、`wy = vx / R`。 */
  wx: number;
  wy: number;
  /** 绕竖轴的自旋（加塞）：只在碰库时换成切向速度。 */
  spin: number;
  pocketed: boolean;
}

export interface ShotInput {
  /** 击球方向：调用方给归一化向量；这里再归一化一次，零向量当 +x。 */
  dirX: number;
  dirY: number;
  /** 力度 0–100（%），线性映射到 `PHYS.MAX_SPEED`。 */
  power: number;
  /** 击球点横向 -1（左塞）… 1（右塞）。 */
  tipX: number;
  /** 击球点纵向 -1（低杆）… 0（中杆）… 1（高杆）。 */
  tipY: number;
}

export type PoolEvent =
  | { type: "hit"; a: number; b: number; step: number }
  | { type: "rail"; ball: number; step: number }
  | { type: "pocket"; ball: number; pocket: number; step: number }
  /** 跳出台面（高于库边越过）：规则层按白球落袋处理。 */
  | { type: "off"; ball: number; step: number };

/** 一帧里的一颗球：只留画图要用的东西（位置、离台高度、是否已落袋）。 */
export interface PoolFrameBall {
  id: number;
  x: number;
  y: number;
  z: number;
  pocketed: boolean;
}

/** 轨迹上的一帧：第 `step` 步时台面上所有球的位置。 */
export interface ShotFrame {
  step: number;
  balls: PoolFrameBall[];
}

export interface ShotResult {
  balls: PoolBall[];
  events: PoolEvent[];
  /** 实际跑了多少步（到全停或 `maxSteps`）。 */
  steps: number;
  /** 落袋顺序（球号，跳出台面的也算，按发生先后）。 */
  pocketOrder: number[];
  /**
   * 轨迹帧：只有传了 `frameStride` 才录，否则是空数组。
   * 浏览器端按真实时间播放滚动 / 跳球动画就播它 —— 和权威算的是同一份轨迹。
   */
  frames: ShotFrame[];
}

export interface ShotOptions {
  cueId?: number;
  /** 最多跑多少步；默认 `PHYS.MAX_STEPS`（20 秒）。 */
  maxSteps?: number;
  /**
   * 每隔多少步录一帧轨迹（`DT = 1/600`，所以 10 = 60fps、6 = 100fps）。
   * 不传就不录：权威端结算只需要终态与事件。
   */
  frameStride?: number;
}

/** 参数表：两端共用，改这里等于改两端。 */
export const PHYS = {
  TABLE_W: 2540,
  TABLE_H: 1270,
  BALL_R: 28.575,
  BALL_MASS: 170,
  RAIL_H: 48,
  E_BALL: 0.95,
  E_RAIL_N: 0.82,
  E_RAIL_T: 0.98,
  /** 加塞碰库时把自旋换成切向速度的比例。 */
  RAIL_SPIN_K: 0.35,
  /** 碰库之后自旋还剩多少。 */
  RAIL_SPIN_KEEP: 0.4,
  /** 滚动摩擦减速度 mm/s²。 */
  MU_ROLL: 400,
  MU_SLIDE: 0.2,
  STOP_V: 12,
  MAX_SPEED: 9500,
  G: 9800,
  DT: 1 / 600,
  MAX_STEPS: 12000,
  POCKET_R_CORNER: 58,
  POCKET_R_MID: 60,
  /** 落回台面的竖直反弹。 */
  E_CLOTH: 0.5,
  /** 击球点低于这个值且力度够大时母球起跳。 */
  JUMP_TIP_MAX: -0.5,
  JUMP_MIN_POWER: 50,
  /** 起跳竖直速度 = 母球初速 × 这个比例。 */
  JUMP_VZ_K: 0.2,
  /** 开球线（母球摆位不能越过）与置球点（摆球顶点）。 */
  HEAD_X: 635,
  FOOT_X: 1905,
  /** 自旋每秒衰减多少 rad/s。 */
  SPIN_DECAY: 60,
} as const;

export interface Pocket {
  x: number;
  y: number;
  r: number;
}

export interface AimGuide {
  /** 第一接触对象：`ball` = 某颗球，`rail` = 库边。 */
  kind: "ball" | "rail";
  /** 接触到的球号（`kind === "ball"` 时才有）。 */
  ballId: number | null;
  /** 母球（假想球）球心在第一接触点的位置。 */
  ghostX: number;
  ghostY: number;
  /** 从母球起点到 ghost ball 的距离。 */
  dist: number;
}

/** 六个袋口：按 角-中-角 / 角-中-角 排。 */
export function pockets(): Pocket[] {
  const w = PHYS.TABLE_W;
  const h = PHYS.TABLE_H;
  const c = PHYS.POCKET_R_CORNER;
  const m = PHYS.POCKET_R_MID;
  return [
    { x: 0, y: 0, r: c },
    { x: w / 2, y: 0, r: m },
    { x: w, y: 0, r: c },
    { x: 0, y: h, r: c },
    { x: w / 2, y: h, r: m },
    { x: w, y: h, r: c },
  ];
}

/** mulberry32：只用整数运算与 `/ 4294967296`，同一个种子在两端给出同一串数。 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function zero(b: PoolBall): void {
  b.vx = 0;
  b.vy = 0;
  b.vz = 0;
  b.wx = 0;
  b.wy = 0;
  b.spin = 0;
}

function ball(id: number, x: number, y: number): PoolBall {
  return { id, x, y, z: 0, vx: 0, vy: 0, vz: 0, wx: 0, wy: 0, spin: 0, pocketed: false };
}

/** Fisher–Yates：只用整数下标与带种子的随机数，同一个种子摆出来的球序两端一致。 */
function shuffle(list: number[], rnd: () => number): number[] {
  for (let i = list.length - 1; i > 0; i--) {
    const k = Math.floor(rnd() * (i + 1));
    const t = list[i];
    list[i] = list[k]!;
    list[k] = t;
  }
  return list;
}

/**
 * 摆球：三角摆，顶点朝开球方（x = `PHYS.FOOT_X`、在中线上），五排各 1…5 颗。
 * 8 号固定在第三排正中；底角一全一花（哪一侧是全色由种子决定）；其余按种子洗牌。
 * 母球默认摆在开球线后方中线上。
 */
export function rackBalls(seed: number): PoolBall[] {
  const rnd = mulberry32(seed);
  const solids = shuffle([1, 2, 3, 4, 5, 6, 7], rnd);
  const stripes = shuffle([9, 10, 11, 12, 13, 14, 15], rnd);
  const cornerSolid = solids[6];
  const cornerStripe = stripes[6];
  const rest = shuffle([...solids.slice(0, 6), ...stripes.slice(0, 6)], rnd);
  const topIsSolid = rnd() < 0.5;
  const rowGap = PHYS.BALL_R * Math.sqrt(3);
  const balls: PoolBall[] = [];
  let n = 0;
  for (let row = 0; row < 5; row++) {
    for (let i = 0; i <= row; i++) {
      const x = PHYS.FOOT_X + row * rowGap;
      const y = PHYS.TABLE_H / 2 + (i - row / 2) * 2 * PHYS.BALL_R;
      let id: number;
      if (row === 2 && i === 1) id = 8;
      else if (row === 4 && i === 0) id = topIsSolid ? cornerSolid : cornerStripe;
      else if (row === 4 && i === 4) id = topIsSolid ? cornerStripe : cornerSolid;
      else id = rest[n++]!;
      balls.push(ball(id, x, y));
    }
  }
  balls.push(ball(CUE_ID, PHYS.HEAD_X / 2, PHYS.TABLE_H / 2));
  return balls;
}

/**
 * 母球摆位是否合法：在开球线之后（球心不超过 `PHYS.HEAD_X`）、球心不出台面、且不与任何在台面上的球重叠。
 */
export function isLegalCueSpot(balls: readonly PoolBall[], x: number, y: number): boolean {
  const r = PHYS.BALL_R;
  if (x < r || x > PHYS.HEAD_X) return false;
  if (y < r || y > PHYS.TABLE_H - r) return false;
  const min = 2 * r;
  for (const b of balls) {
    if (b.id === CUE_ID || b.pocketed) continue;
    const dx = b.x - x;
    const dy = b.y - y;
    if (dx * dx + dy * dy < min * min) return false;
  }
  return true;
}

/** 球心 (x, y) 离任何一个袋口都够远吗（放上去就等于白送一颗）。 */
function clearOfPockets(x: number, y: number): boolean {
  for (const p of POCKETS) {
    const dx = p.x - x;
    const dy = p.y - y;
    const min = p.r + PHYS.BALL_R;
    if (dx * dx + dy * dy < min * min) return false;
  }
  return true;
}

/**
 * 自由球摆位是否合法：母球必须完全在台面内、不与任何在台面上的球重叠、不在袋口上。
 * 比 {@link isLegalCueSpot} 宽 —— 不受开球线限制。
 */
export function isLegalFreeSpot(balls: readonly PoolBall[], x: number, y: number): boolean {
  const r = PHYS.BALL_R;
  if (x < r || x > PHYS.TABLE_W - r) return false;
  if (y < r || y > PHYS.TABLE_H - r) return false;
  if (!clearOfPockets(x, y)) return false;
  const min = 2 * r;
  for (const b of balls) {
    if (b.id === CUE_ID || b.pocketed) continue;
    const dx = b.x - x;
    const dy = b.y - y;
    if (dx * dx + dy * dy < min * min) return false;
  }
  return true;
}

/** 置球点（脚点）：台面右侧四分之一处、中线上。目标球出台后放回这里。 */
export function footSpot(): { x: number; y: number } {
  return { x: PHYS.FOOT_X, y: PHYS.TABLE_H / 2 };
}

/**
 * 找一个离 `want` 最近的合法位置：先试 `want` 本身，被占就沿中线朝台面左侧
 * （开球区一侧）一格一格挪，挪到合法为止。用纯加法，不用三角函数。
 */
export function spotNear(balls: readonly PoolBall[], want: { x: number; y: number }): { x: number; y: number } {
  const step = PHYS.BALL_R / 2;
  const y = want.y;
  let x = want.x;
  while (x > PHYS.BALL_R) {
    if (isLegalFreeSpot(balls, x, y)) return { x, y };
    x -= step;
  }
  return { x: PHYS.BALL_R, y };
}

/** 接触点速度：线速度 + 角速度 × r（r 从球心指向台面）。为零就是纯滚动。 */
function contactSpeed(b: PoolBall): number {
  const ux = b.vx - b.wy * PHYS.BALL_R;
  const uy = b.vy + b.wx * PHYS.BALL_R;
  return Math.sqrt(ux * ux + uy * uy);
}

/** 出杆：按力度给线速度，按击球点给角速度（高低杆）与自旋（左右塞）。 */
function kick(cue: PoolBall, shot: ShotInput): void {
  const len = Math.sqrt(shot.dirX * shot.dirX + shot.dirY * shot.dirY);
  const dx = len > 0 ? shot.dirX / len : 1;
  const dy = len > 0 ? shot.dirY / len : 0;
  const power = clamp(shot.power, 0, 100);
  const v0 = (PHYS.MAX_SPEED * power) / 100;
  const roll = v0 / PHYS.BALL_R;
  const tipY = clamp(shot.tipY, -1, 1);
  cue.vx = dx * v0;
  cue.vy = dy * v0;
  // tipY = 1 正好是纯滚动，0 是纯滑动，-1 是全回旋（低杆）。
  cue.wy = dx * roll * tipY;
  cue.wx = -dy * roll * tipY;
  cue.spin = clamp(shot.tipX, -1, 1) * roll;
  if (tipY <= PHYS.JUMP_TIP_MAX && power >= PHYS.JUMP_MIN_POWER) cue.vz = v0 * PHYS.JUMP_VZ_K;
}

/** 空中：只受重力，不吃台呢摩擦；落回台面按 `E_CLOTH` 反弹。 */
function fly(b: PoolBall): void {
  const dt = PHYS.DT;
  b.vz -= PHYS.G * dt;
  b.x += b.vx * dt;
  b.y += b.vy * dt;
  b.z += b.vz * dt;
  if (b.z > 0) return;
  b.z = 0;
  b.vz = b.vz < -PHYS.STOP_V ? -b.vz * PHYS.E_CLOTH : 0;
}

/** 台面上：滑动阶段按滑动摩擦改线速度与角速度，转入纯滚动后按滚动摩擦减速。 */
function roll(b: PoolBall): void {
  const dt = PHYS.DT;
  const r = PHYS.BALL_R;
  let left = dt;
  const ux = b.vx - b.wy * r;
  const uy = b.vy + b.wx * r;
  const u = Math.sqrt(ux * ux + uy * uy);
  if (u > 0) {
    // 接触点速度以 (7/2)·μ·g 的速率衰减到零：这段时间内摩擦同时改线速度与角速度。
    const need = u / ((7 / 2) * PHYS.MU_SLIDE * PHYS.G);
    const t = need < left ? need : left;
    const k = (PHYS.MU_SLIDE * PHYS.G * t) / u;
    const ax = -ux * k;
    const ay = -uy * k;
    b.vx += ax;
    b.vy += ay;
    b.wx += (5 / 2 / r) * ay;
    b.wy -= (5 / 2 / r) * ax;
    left -= t;
  }
  if (left > 0) {
    const speed = Math.sqrt(b.vx * b.vx + b.vy * b.vy);
    const drop = PHYS.MU_ROLL * left;
    if (drop >= speed) {
      b.vx = 0;
      b.vy = 0;
    } else {
      const k = (speed - drop) / speed;
      b.vx *= k;
      b.vy *= k;
    }
    b.wx = -b.vy / r;
    b.wy = b.vx / r;
  }
  const spinDrop = PHYS.SPIN_DECAY * dt;
  b.spin = b.spin > spinDrop ? b.spin - spinDrop : b.spin < -spinDrop ? b.spin + spinDrop : 0;
  b.x += b.vx * dt;
  b.y += b.vy * dt;
  stopIfSlow(b);
}

/** 慢到阈值以下（线速度、接触点速度、自旋都够小）就彻底停住。 */
function stopIfSlow(b: PoolBall): void {
  if (b.z > 0) return;
  const lim = PHYS.STOP_V * PHYS.STOP_V;
  const v2 = b.vx * b.vx + b.vy * b.vy + b.vz * b.vz;
  const u = contactSpeed(b);
  const spinLim = PHYS.STOP_V / PHYS.BALL_R;
  if (v2 < lim && u * u < lim && b.spin * b.spin < spinLim * spinLim) zero(b);
}

const POCKETS: readonly Pocket[] = pockets();

/** 球心落进哪个袋口（返回袋口序号，没进返回 -1）。 */
function pocketAt(b: PoolBall): number {
  for (let i = 0; i < POCKETS.length; i++) {
    const p = POCKETS[i];
    const dx = b.x - p.x;
    const dy = b.y - p.y;
    if (dx * dx + dy * dy < p.r * p.r) return i;
  }
  return -1;
}

/**
 * 加塞碰库：自旋在库边上的摩擦里换成切向速度（并衰减自旋）。
 * 冲量方向 `K·s·R·(ny, -nx)`（n 是库边的内法线）：右塞（tipX > 0 ⇒ s > 0）让球
 * 朝出杆方向的右手侧偏，正面撞右库就是 +y。
 */
function english(b: PoolBall, nx: number, ny: number): void {
  const k = PHYS.RAIL_SPIN_K * b.spin * PHYS.BALL_R;
  b.vx += k * ny;
  b.vy -= k * nx;
  b.spin *= PHYS.RAIL_SPIN_KEEP;
}

/** 库边：球心高度低于库边高就照常反弹，高于库边高越过即出台。 */
function walls(b: PoolBall, step: number, events: PoolEvent[], order: number[]): void {
  const r = PHYS.BALL_R;
  const right = PHYS.TABLE_W - r;
  const bottom = PHYS.TABLE_H - r;
  const overX = b.x < r || b.x > right;
  const overY = b.y < r || b.y > bottom;
  if (!overX && !overY) return;
  if (b.z + r >= PHYS.RAIL_H) {
    b.pocketed = true;
    zero(b);
    events.push({ type: "off", ball: b.id, step });
    order.push(b.id);
    return;
  }
  let hit = false;
  if (b.x < r) {
    b.x = r;
    if (b.vx < 0) {
      b.vx = -b.vx * PHYS.E_RAIL_N;
      b.vy *= PHYS.E_RAIL_T;
      english(b, 1, 0);
      hit = true;
    }
  } else if (b.x > right) {
    b.x = right;
    if (b.vx > 0) {
      b.vx = -b.vx * PHYS.E_RAIL_N;
      b.vy *= PHYS.E_RAIL_T;
      english(b, -1, 0);
      hit = true;
    }
  }
  if (b.y < r) {
    b.y = r;
    if (b.vy < 0) {
      b.vy = -b.vy * PHYS.E_RAIL_N;
      b.vx *= PHYS.E_RAIL_T;
      english(b, 0, 1);
      hit = true;
    }
  } else if (b.y > bottom) {
    b.y = bottom;
    if (b.vy > 0) {
      b.vy = -b.vy * PHYS.E_RAIL_N;
      b.vx *= PHYS.E_RAIL_T;
      english(b, 0, -1);
      hit = true;
    }
  }
  if (hit) events.push({ type: "rail", ball: b.id, step });
}

/** 落袋：球心进了袋口半径就算进了，记一笔顺序并把球从台面上拿掉。 */
function drop(b: PoolBall, pocket: number, step: number, events: PoolEvent[], order: number[]): void {
  b.pocketed = true;
  zero(b);
  events.push({ type: "pocket", ball: b.id, pocket, step });
  order.push(b.id);
}

function integrate(b: PoolBall): void {
  if (b.z > 0 || b.vz > 0) fly(b);
  else roll(b);
}

/** 两颗等质量球的碰撞：沿连心线交换法向动量（恢复系数 `E_BALL`），角速度不动 —— 跟进 / 后缩由此而来。 */
function resolvePair(a: PoolBall, b: PoolBall, step: number, events: PoolEvent[]): void {
  const min = 2 * PHYS.BALL_R;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const d2 = dx * dx + dy * dy;
  if (d2 >= min * min) return;
  // 高度差够大就真的越过去了，不算碰。
  const dz = a.z - b.z;
  if (dz >= PHYS.BALL_R || dz <= -PHYS.BALL_R) return;
  const d = Math.sqrt(d2);
  const nx = d > 0 ? dx / d : 1;
  const ny = d > 0 ? dy / d : 0;
  const push = (min - d) / 2;
  a.x -= nx * push;
  a.y -= ny * push;
  b.x += nx * push;
  b.y += ny * push;
  const vn = (a.vx - b.vx) * nx + (a.vy - b.vy) * ny;
  if (vn <= 0) return;
  const j = ((1 + PHYS.E_BALL) / 2) * vn;
  a.vx -= j * nx;
  a.vy -= j * ny;
  b.vx += j * nx;
  b.vy += j * ny;
  events.push({ type: "hit", a: a.id, b: b.id, step });
}

function collide(balls: PoolBall[], step: number, events: PoolEvent[]): void {
  for (let i = 0; i < balls.length; i++) {
    const a = balls[i];
    if (a.pocketed) continue;
    for (let k = i + 1; k < balls.length; k++) {
      const b = balls[k];
      if (b.pocketed) continue;
      resolvePair(a, b, step, events);
    }
  }
}

function moving(balls: PoolBall[]): boolean {
  for (const b of balls) {
    if (b.pocketed) continue;
    if (b.z > 0 || b.vx !== 0 || b.vy !== 0 || b.vz !== 0 || b.wx !== 0 || b.wy !== 0 || b.spin !== 0) return true;
  }
  return false;
}

/** 球心沿方向能走到库边的最远距离（四个方向各一个上限，取最小）。 */
function railLimit(cx: number, cy: number, dx: number, dy: number): number {
  let t = Number.POSITIVE_INFINITY;
  if (dx > 0) t = Math.min(t, (PHYS.TABLE_W - PHYS.BALL_R - cx) / dx);
  if (dx < 0) t = Math.min(t, (PHYS.BALL_R - cx) / dx);
  if (dy > 0) t = Math.min(t, (PHYS.TABLE_H - PHYS.BALL_R - cy) / dy);
  if (dy < 0) t = Math.min(t, (PHYS.BALL_R - cy) / dy);
  return t;
}

/**
 * 瞄准辅助：从母球沿方向求第一接触点（球-球 / 球-库），返回 ghost ball 位置。
 * 纯算术，不跑物理；只给到第一接触点，不画反弹线、不预告杆法效果。
 * 方向必须是归一化向量（零向量当 +x）。
 */
export function aimGuide(balls: readonly PoolBall[], dir: { dirX: number; dirY: number }): AimGuide {
  let dx = dir.dirX;
  let dy = dir.dirY;
  const len = Math.sqrt(dx * dx + dy * dy);
  if (len === 0) {
    dx = 1;
    dy = 0;
  } else {
    dx = dx / len;
    dy = dy / len;
  }

  const cue = balls.find((b) => b.id === CUE_ID);
  const cx = cue ? cue.x : 0;
  const cy = cue ? cue.y : 0;
  const d = 2 * PHYS.BALL_R;

  // 球-库：球心能走的最远距离。
  let t = railLimit(cx, cy, dx, dy);
  let kind: "ball" | "rail" = "rail";
  let ballId: number | null = null;

  // 球-球：沿射线的点与目标球心距等于直径的最早 t。
  for (const b of balls) {
    if (b.id === CUE_ID || b.pocketed) continue;
    const ox = b.x - cx;
    const oy = b.y - cy;
    const along = ox * dx + oy * dy;
    if (along <= 0) continue;
    const perpSq = ox * ox + oy * oy - along * along;
    if (perpSq >= d * d) continue;
    const hit = along - Math.sqrt(d * d - perpSq);
    if (hit >= 0 && hit < t) {
      t = hit;
      kind = "ball";
      ballId = b.id;
    }
  }

  if (!Number.isFinite(t)) t = 0;
  return { kind, ballId, ghostX: cx + dx * t, ghostY: cy + dy * t, dist: t };
}

/**
 * 把一杆算到底：返回停稳后的球位、事件序列（首次碰到的球、落袋顺序、碰库、出台）与步数。
 * 不改传入的球位 —— 同一份输入跑两次结果逐位相同。
 */
/** 录一帧：只留画图要用的东西（球号、位置、离台高度、是否已落袋）。 */
function recordFrame(frames: ShotFrame[], state: readonly PoolBall[], step: number): void {
  frames.push({
    step,
    balls: state.map((b) => ({ id: b.id, x: b.x, y: b.y, z: b.z, pocketed: b.pocketed })),
  });
}

/** 推进一步：积分 + 落袋 / 碰库 + 球与球的碰撞。 */
function advance(state: PoolBall[], step: number, events: PoolEvent[], order: number[]): void {
  for (const b of state) {
    if (b.pocketed) continue;
    integrate(b);
    const pocket = pocketAt(b);
    if (pocket >= 0) drop(b, pocket, step, events, order);
    else walls(b, step, events, order);
  }
  collide(state, step, events);
}

export function simulateShot(balls: readonly PoolBall[], shot: ShotInput, opts: ShotOptions = {}): ShotResult {
  const state = balls.map((b) => ({ ...b }));
  const cueId = opts.cueId ?? CUE_ID;
  const cue = state.find((b) => b.id === cueId);
  if (!cue || cue.pocketed) throw new Error("母球不在台面上");
  kick(cue, shot);

  const events: PoolEvent[] = [];
  const pocketOrder: number[] = [];
  const frames: ShotFrame[] = [];
  const stride = opts.frameStride ?? 0;
  const maxSteps = opts.maxSteps ?? PHYS.MAX_STEPS;
  let steps = 0;
  while (steps < maxSteps) {
    steps++;
    advance(state, steps, events, pocketOrder);
    if (stride > 0 && steps % stride === 0) recordFrame(frames, state, steps);
    if (!moving(state)) break;
  }
  // 最后不足一个步长的那一段补一帧停稳状态，保证「最后一帧 = 终态」。
  if (stride > 0 && frames[frames.length - 1]?.step !== steps) recordFrame(frames, state, steps);
  return { balls: state, events, steps, pocketOrder, frames };
}
