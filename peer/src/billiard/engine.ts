// 桌面图标台球 · 物理引擎（无 DOM、无时钟依赖，纯函数式步进）
//
// 复刻自 liuxiaogang-com/desktop-icon-billiards 的 dib/table.py：
// 恒定 2:1 的台面、6 个袋口、图标当球、线性摩擦、显式欧拉 + 子步、扫掠防穿透。
// 原版跑在整块桌面工作区上，这里改写成「逻辑坐标系」（默认 1200×600），
// 渲染端再按容器尺寸缩放 —— 这样服务端与两边的客户端算出来的是同一盘棋。
//
// 与原版的差异（有意为之，见 SPEC.md 对照）：
//   · 没有 'finished'（本游戏是杆数制，清台不再结束整局）；
//   · 入袋只记账（score），不做段位/成绩卡。

export type Phase = "ready" | "stroke" | "rolling" | "return_white" | "ball_in_hand";

export interface Pt {
  x: number;
  y: number;
}

/** 一颗图标球。x/y 是球心，w/h 是图标原始像素尺寸（只影响渲染形变）。 */
export interface Ball {
  id: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  /** 撞击形变强度 0…0.23 */
  impact: number;
  sunk: boolean;
  radius: number;
  w: number;
  h: number;
}

export interface Pocket extends Pt {
  /** 在台左半 / 右半（决定入袋旋转方向） */
  left: boolean;
}

/** 入袋动画条目（视觉用） */
export interface Exit {
  id: number;
  x: number;
  y: number;
  tx: number;
  ty: number;
  age: number;
}

export interface Segment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  role: "incoming" | "white" | "target";
}

export interface Preview {
  segments: Segment[];
  circles: { x: number; y: number; r: number; role: "ghost" | "target" }[];
}

export const EXIT_SECONDS = 0.62;
export const MIN_SHOT_CHARGE = 0;
export const RAIL_REBOUND = 0.88;
export const BALL_IMPULSE = 0.96;
export const ROLLING_DRAG = 0.45;
export const STOP_SPEED = 0.008;
export const STROKE_SECONDS = 0.082;
export const RETURN_WHITE_SECONDS = 0.8;
export const MAX_IMPACT = 0.23;
export const MAX_DT = 0.05;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function clamp01(v: number): number {
  return clamp(v, 0, 1);
}

function hypot(x: number, y: number): number {
  return Math.sqrt(x * x + y * y);
}

/** 平滑阶跃，与原版 travel/scale 用的一致 */
function smoothstep(t: number): number {
  return t * t * (3 - 2 * t);
}

export interface Geometry {
  width: number;
  height: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
  pockets: Pocket[];
  pocketRadius: number;
  radius: number;
  tile: number;
  pitch: number;
  columns: number;
  whiteRadius: number;
}

/**
 * 球台几何：恒定 2:1，袋口落在台边线上，球阵从台宽 52% 处向右铺成三角。
 * 公式逐条照 dib/table.py:43-87（见 SPEC.md §1）。
 */
export function computeGeometry(ballCount: number, height = 600): Geometry {
  const h = Math.max(120, Math.round(height));
  const w = h * 2;
  const left = 0;
  const top = 0;
  const right = w;
  const bottom = h;
  const midX = (left + right) / 2;
  const pockets: Pocket[] = [
    { x: left, y: top, left: true },
    { x: midX, y: top, left: false },
    { x: right, y: top, left: false },
    { x: left, y: bottom, left: true },
    { x: midX, y: bottom, left: false },
    { x: right, y: bottom, left: false },
  ];
  const count = Math.max(1, ballCount);
  const columns = Math.max(1, Math.ceil((Math.sqrt(8 * count + 1) - 1) / 2));
  const pitch = Math.min(94, (w * 0.45) / (columns + 0.5), (h * 0.79) / columns);
  const radius = pitch * 0.46;
  return {
    width: w,
    height: h,
    left,
    top,
    right,
    bottom,
    pockets,
    pocketRadius: Math.min(49, Math.max(18, h * 0.047)),
    radius,
    tile: Math.min(64, pitch * 0.7),
    pitch,
    columns,
    whiteRadius: Math.min(25, radius * 0.9),
  };
}

/** 三角球阵的落点（台宽 52% 起，列距 0.84·pitch，行距 0.95·pitch，每列垂直居中） */
export function rackPositions(geo: Geometry, count: number): Pt[] {
  const out: Pt[] = [];
  const { left, top, bottom, width, pitch, columns } = geo;
  const midY = (top + bottom) / 2;
  for (let column = 0; column < columns; column++) {
    const depth = Math.min(column + 1, count - out.length);
    for (let i = 0; i < depth; i++) {
      out.push({
        x: left + width * 0.52 + column * pitch * 0.84,
        y: midY + (i - (depth - 1) / 2) * pitch * 0.95,
      });
    }
  }
  return out;
}

/** 母球初始位：台宽 20% 处、垂直居中（dib/table.py:85-87） */
export function whiteStart(geo: Geometry): Pt {
  return { x: geo.left + geo.width * 0.2, y: (geo.top + geo.bottom) / 2 };
}

interface BoundaryEvent {
  distance: number;
  kind: "rail" | "pocket";
  contact: Pt;
}

export class BilliardTable {
  readonly geo: Geometry;
  /** 图标球（不含母球） */
  readonly balls: Ball[] = [];
  readonly white: Ball;
  phase: Phase = "ready";
  aim: Pt = { x: 1, y: 0 };
  charge = 0;
  /** 本杆力度 → 出球速度（按下瞬间定死） */
  power = 0;
  /** 进球数（白球不计） */
  pocketed = 0;
  exits: Exit[] = [];
  private strokeTime = 0;
  private readyFor = 0;
  private whiteSunk = false;
  private motion = new Map<number, Pt>();

  constructor(ballCount = 15, height = 600) {
    this.geo = computeGeometry(ballCount, height);
    const geo = this.geo;
    const rack = rackPositions(geo, ballCount);
    rack.forEach((p, i) => {
      this.balls.push({
        id: i + 1,
        x: p.x,
        y: p.y,
        vx: 0,
        vy: 0,
        angle: 0,
        impact: 0,
        sunk: false,
        radius: geo.radius,
        w: geo.tile,
        h: geo.tile,
      });
    });
    const w0 = whiteStart(geo);
    this.white = {
      id: 0,
      x: w0.x,
      y: w0.y,
      vx: 0,
      vy: 0,
      angle: 0,
      impact: 0,
      sunk: false,
      radius: geo.whiteRadius,
      w: geo.tile * 0.92,
      h: geo.tile * 0.92,
    };
    this.aim = this.defaultAim();
  }

  /** 重开一盘：摆回原位、清空所有账（房间号不变，对手可以再来一局） */
  reset(): void {
    const geo = this.geo;
    const rack = rackPositions(geo, this.balls.length);
    this.balls.forEach((b, i) => {
      b.x = rack[i].x;
      b.y = rack[i].y;
      b.vx = 0;
      b.vy = 0;
      b.angle = 0;
      b.impact = 0;
      b.sunk = false;
    });
    const w0 = whiteStart(geo);
    Object.assign(this.white, { x: w0.x, y: w0.y, vx: 0, vy: 0, angle: 0, impact: 0, sunk: false });
    this.phase = "ready";
    this.charge = 0;
    this.power = 0;
    this.pocketed = 0;
    this.exits = [];
    this.whiteSunk = false;
    this.readyFor = 0;
    this.strokeTime = 0;
    this.aim = this.defaultAim();
  }

  /** 屏幕上还活着的球（母球 + 未入袋的图标） */
  activeBalls(): Ball[] {
    const out: Ball[] = [];
    if (!this.whiteSunk) out.push(this.white);
    for (const b of this.balls) if (!b.sunk) out.push(b);
    return out;
  }

  moving(): boolean {
    return this.phase === "rolling" || this.phase === "stroke";
  }

  /** 出杆前送进度 0…1（球杆在 0.082s 内收回，drawCue 用） */
  strokeProgress(): number {
    return this.phase === "stroke" ? clamp01(this.strokeTime / STROKE_SECONDS) : 0;
  }

  /** 光标方向 = 瞄准方向（只在 ready 生效，且光标离球心 2px 以上） */
  aimAt(x: number, y: number): void {
    if (this.phase !== "ready") return;
    this.setAim(x - this.white.x, y - this.white.y);
  }

  setAim(dx: number, dy: number): void {
    const len = hypot(dx, dy);
    if (len <= 2) return;
    this.aim = { x: dx / len, y: dy / len };
  }

  /** 原版出球速度：height·(.12 + 3.05·power)·1.58（线性） */
  shotSpeed(power: number): number {
    return this.geo.height * (0.12 + 3.05 * clamp01(power)) * 1.58;
  }

  shoot(power: number): boolean {
    if (this.phase !== "ready") return false;
    this.phase = "stroke";
    this.strokeTime = 0;
    this.charge = 0;
    this.power = this.shotSpeed(Math.max(MIN_SHOT_CHARGE, power));
    return true;
  }

  /** 摆回母球（球台空处、不压球、不压袋） */
  placeWhite(x: number, y: number): boolean {
    const geo = this.geo;
    const r = this.white.radius;
    if (x < geo.left + r || x > geo.right - r || y < geo.top + r || y > geo.bottom - r) return false;
    for (const p of geo.pockets) {
      if (hypot(p.x - x, p.y - y) < geo.pocketRadius + r) return false;
    }
    for (const b of this.balls) {
      if (b.sunk) continue;
      if (hypot(b.x - x, b.y - y) < r + b.radius + 2) return false;
    }
    this.white.x = x;
    this.white.y = y;
    this.white.vx = 0;
    this.white.vy = 0;
    this.white.impact = 0;
    this.whiteSunk = false;
    this.white.sunk = false;
    this.phase = "ready";
    this.readyFor = 0;
    this.aim = this.defaultAim();
    return true;
  }

  /** 母球入袋后按固定顺序找空位（dib/table.py:477-483） */
  autoPlaceWhite(): boolean {
    const geo = this.geo;
    for (const fx of [0.2, 0.31, 0.42, 0.54, 0.66, 0.78]) {
      for (const fy of [0.5, 0.31, 0.69, 0.19, 0.81]) {
        if (this.placeWhite(geo.left + geo.width * fx, geo.top + geo.height * fy)) return true;
      }
    }
    this.phase = "ball_in_hand";
    return false;
  }

  /** 立刻把一切停下（点击「开下一杆」/ 网络对局换手时用） */
  settle(): void {
    for (const b of this.balls) this.zero(b);
    this.zero(this.white);
    this.exits = [];
    if (this.whiteSunk) {
      this.phase = "return_white";
      this.readyFor = 0;
    } else {
      this.phase = "ready";
      this.charge = 0;
      this.aim = this.defaultAim();
    }
  }

  /**
   * 推进一帧。dt 由调用方给（秒），内部按原版规则钳到 50ms 并拆子步，
   * 所以同样的调用序列一定得到同样的结果。
   */
  update(dtRaw: number): void {
    const dt = clamp(dtRaw, 0, MAX_DT);
    for (let i = this.exits.length - 1; i >= 0; i--) {
      const e = this.exits[i];
      e.age += dt;
      if (e.age >= EXIT_SECONDS) this.exits.splice(i, 1);
    }
    if (this.phase === "return_white") {
      this.readyFor += dt;
      if (this.readyFor >= RETURN_WHITE_SECONDS) {
        this.readyFor = 0;
        this.whiteSunk = false;
        this.white.sunk = false;
        if (!this.autoPlaceWhite()) return;
      }
      return;
    }
    if (this.phase === "ball_in_hand") return;
    if (this.phase === "stroke") {
      this.strokeTime += dt;
      if (this.strokeTime < STROKE_SECONDS) return;
      const rest = this.strokeTime - STROKE_SECONDS;
      this.phase = "rolling";
      this.white.vx = this.aim.x * this.power;
      this.white.vy = this.aim.y * this.power;
      this.integrate(rest);
      return;
    }
    if (this.phase === "rolling") this.integrate(dt);
  }

  /** 子步推进 + 静止判定 */
  private integrate(dt: number): void {
    if (dt <= 0) return;
    const geo = this.geo;
    const active = this.activeBalls();
    let maxSpeed = 0;
    for (const b of active) maxSpeed = Math.max(maxSpeed, hypot(b.vx, b.vy));
    const steps = Math.max(
      1,
      Math.ceil(dt * Math.max(180, (maxSpeed / Math.max(0.5, geo.whiteRadius)) * 1.7)),
    );
    const h = dt / steps;
    for (let s = 0; s < steps; s++) this.substep(h, active);

    let top = 0;
    for (const b of active) if (!b.sunk) top = Math.max(top, hypot(b.vx, b.vy));
    if (top < geo.height * STOP_SPEED) {
      for (const b of this.balls) this.zero(b);
      this.zero(this.white);
      this.charge = 0;
      this.readyFor = 0;
      if (this.whiteSunk) {
        this.phase = "return_white";
      } else {
        this.phase = "ready";
        this.aim = this.defaultAim();
      }
    }
  }

  private substep(h: number, active: Ball[]): void {
    this.motion.clear();
    for (const b of active) {
      if (b.sunk) continue;
      const speed = hypot(b.vx, b.vy);
      if (!this.inPocket(b) && speed > 0) {
        const ev = this.boundaryEvent(b.x, b.y, b.vx / speed, b.vy / speed, b.radius);
        if (ev && ev.kind === "pocket" && ev.distance <= speed * h) this.sink(b, ev.contact);
      }
    }
    for (const b of active) {
      if (b.sunk) continue;
      b.x += b.vx * h;
      b.y += b.vy * h;
      if (this.inPocket(b)) {
        this.sink(b, { x: b.x, y: b.y });
        continue;
      }
      const before = { x: b.x, y: b.y };
      const touched = this.walls(b);
      if (!touched) this.motion.set(b.id, before);
    }
    this.collisions(active, h);
    for (const b of active) if (!b.sunk) this.walls(b);
    for (const b of active) {
      if (b.sunk) continue;
      const speed = hypot(b.vx, b.vy);
      if (speed <= 0) continue;
      const drag = Math.max(0, 1 - (this.geo.height * ROLLING_DRAG * h) / speed);
      b.vx *= drag;
      b.vy *= drag;
      b.impact *= Math.exp(-h * 12);
      b.angle *= Math.exp(-h * 4);
    }
  }

  /** 袋口判定：球心落在袋心 capture 半径内（dib/table.py:428-432） */
  private inPocket(b: Ball): boolean {
    const capture = this.geo.pocketRadius + b.radius * 0.55;
    for (const p of this.geo.pockets) {
      if (hypot(p.x - b.x, p.y - b.y) <= capture) return true;
    }
    return false;
  }

  private sink(b: Ball, contact: Pt): void {
    if (b.sunk) return;
    b.sunk = true;
    if (b.id === 0) {
      this.whiteSunk = true;
      b.vx = 0;
      b.vy = 0;
      return;
    }
    this.pocketed += 1;
    const pocket = this.nearestPocket(contact);
    this.exits.push({ id: b.id, x: b.x, y: b.y, tx: pocket.x, ty: pocket.y, age: 0 });
    b.vx = 0;
    b.vy = 0;
  }

  private nearestPocket(p: Pt): Pocket {
    let best = this.geo.pockets[0];
    let bestD = Infinity;
    for (const q of this.geo.pockets) {
      const d = hypot(q.x - p.x, q.y - p.y);
      if (d < bestD) {
        bestD = d;
        best = q;
      }
    }
    return best;
  }

  /** 库边：钳位 + 朝外才反弹（dib/table.py:485-501）。返回是否改动过位置。 */
  private walls(b: Ball): boolean {
    const geo = this.geo;
    const r = b.radius;
    let touched = false;
    const speed = hypot(b.vx, b.vy);
    if (speed > 0) {
      const ev = this.boundaryEvent(b.x, b.y, b.vx / speed, b.vy / speed, r);
      if (ev && ev.kind === "pocket") return touched;
    }
    const axes: [0 | 1, number, number, number][] = [
      [0, b.vx, geo.left + r, geo.right - r],
      [1, b.vy, geo.top + r, geo.bottom - r],
    ];
    for (const [axis, speed1, low, high] of axes) {
      const pos = axis === 0 ? b.x : b.y;
      if (pos < low || pos > high) {
        touched = true;
        if (axis === 0) b.x = clamp(pos, low, high);
        else b.y = clamp(pos, low, high);
        const outward = (pos < low && speed1 < 0) || (pos > high && speed1 > 0);
        if (outward) {
          const bounced = -speed1 * RAIL_REBOUND;
          if (axis === 0) b.vx = bounced;
          else b.vy = bounced;
          b.impact = Math.max(
            b.impact,
            Math.min(MAX_IMPACT, (Math.abs(speed1) / geo.height) * 0.25),
          );
        }
      }
    }
    return touched;
  }

  /** 球球碰撞：等质量、法向交换乘 0.96，重叠各退一半（dib/table.py:521-562） */
  private collisions(active: Ball[], h: number): void {
    for (let i = 0; i < active.length; i++) {
      const a = active[i];
      if (a.sunk) continue;
      for (let j = i + 1; j < active.length; j++) {
        const b = active[j];
        if (b.sunk) continue;
        this.collide(a, b);
      }
    }
  }

  private collide(a: Ball, b: Ball): void {
    const limit = a.radius + b.radius;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const distance = hypot(dx, dy);
    if (distance >= limit) return;
    const nx = distance > 1e-9 ? dx / distance : 1;
    const ny = distance > 1e-9 ? dy / distance : 0;
    const rvx = b.vx - a.vx;
    const rvy = b.vy - a.vy;
    const closing = rvx * nx + rvy * ny;
    // 分离：各退一半（不参与回退，链式碰撞时不把已解算的球拽回去）
    const correction = Math.max(0, limit - distance) * 0.5;
    a.x -= nx * correction;
    a.y -= ny * correction;
    b.x += nx * correction;
    b.y += ny * correction;
    if (closing >= 0) return;
    const impulse = -closing * BALL_IMPULSE;
    a.vx -= nx * impulse;
    a.vy -= ny * impulse;
    b.vx += nx * impulse;
    b.vy += ny * impulse;
    const impact = Math.min(MAX_IMPACT, (impulse / this.geo.height) * 0.3);
    a.impact = Math.max(a.impact, impact);
    b.impact = Math.max(b.impact, impact);
    a.angle -= ny * impact * 95;
    b.angle += ny * impact * 95;
  }

  /**
   * 射线 vs 边界：返回最近的一次「碰库 / 进袋」。
   * 角袋在真实台边高度上开一个口子（corner_mouth），否则角袋会变成硬墙。
   */
  private boundaryEvent(x: number, y: number, dx: number, dy: number, radius: number): BoundaryEvent | null {
    const geo = this.geo;
    let best: BoundaryEvent | null = null;
    const railX =
      Math.abs(dx) > 1e-6
        ? ((dx > 0 ? geo.right - radius : geo.left + radius) - x) / dx
        : Infinity;
    const railY =
      Math.abs(dy) > 1e-6
        ? ((dy > 0 ? geo.bottom - radius : geo.top + radius) - y) / dy
        : Infinity;
    const rail = Math.max(0, Math.min(railX, railY));
    if (Number.isFinite(rail)) {
      best = {
        distance: rail,
        kind: "rail",
        contact: { x: x + dx * rail, y: y + dy * rail },
      };
    }
    const edgeX =
      Math.abs(dx) > 1e-6 ? ((dx > 0 ? geo.right : geo.left) - x) / dx : Infinity;
    const edgeY =
      Math.abs(dy) > 1e-6 ? ((dy > 0 ? geo.bottom : geo.top) - y) / dy : Infinity;
    const edge = Math.max(0, Math.min(edgeX, edgeY));
    for (const p of geo.pockets) {
      const capture = geo.pocketRadius + radius * 0.55;
      const entry = rayCircle(x, y, dx, dy, p.x, p.y, capture);
      if (entry === null) continue;
      const cornerMouth =
        (p.x === geo.left || p.x === geo.right) &&
        Number.isFinite(edge) &&
        hypot(x + dx * edge - p.x, y + dy * edge - p.y) <= geo.pocketRadius;
      if (
        best === null ||
        entry <= best.distance ||
        (best.kind === "rail" && cornerMouth)
      ) {
        best = { distance: entry, kind: "pocket", contact: { x: p.x, y: p.y } };
      }
    }
    return best;
  }

  /** 球杆默认朝向：朝最近一颗活球（原版还会找 ghost 点，这里只保留直冲球心） */
  private defaultAim(): Pt {
    let best: Ball | null = null;
    let bestD = Infinity;
    for (const b of this.balls) {
      if (b.sunk) continue;
      const d = hypot(b.x - this.white.x, b.y - this.white.y);
      if (d < bestD) {
        bestD = d;
        best = b;
      }
    }
    if (!best) return { x: 1, y: 0 };
    const dx = best.x - this.white.x;
    const dy = best.y - this.white.y;
    const len = hypot(dx, dy) || 1;
    return { x: dx / len, y: dy / len };
  }

  /**
   * 瞄准辅助线：入射段 + 第一次接触后的两腿（原版 aim_preview，dib/table.py:249-306）。
   * 只在 ready 时有用；不解「能不能走到」。
   */
  preview(): Preview {
    const segments: Segment[] = [];
    const circles: Preview["circles"] = [];
    if (this.phase !== "ready") return { segments, circles };
    const geo = this.geo;
    const r = this.white.radius;
    const gap = r + 5;
    const w = this.white;
    // 入射段：从白球边缘往瞄准方向，到第一次接触
    const hit = this.rayFirstContact(w.x, w.y, this.aim.x, this.aim.y, w.id, r);
    const startX = w.x + this.aim.x * gap;
    const startY = w.y + this.aim.y * gap;
    if (hit && hit.distance > gap) {
      segments.push({
        x1: startX,
        y1: startY,
        x2: w.x + this.aim.x * hit.distance,
        y2: w.y + this.aim.y * hit.distance,
        role: "incoming",
      });
    } else if (!hit) {
      segments.push({ x1: startX, y1: startY, x2: w.x + this.aim.x * 900, y2: w.y + this.aim.y * 900, role: "incoming" });
    }
    if (!hit) return { segments, circles };
    const v = { x: this.aim.x, y: this.aim.y };
    if (hit.kind === "rail") {
      const out = {
        x: hit.axis === "x" ? -v.x * RAIL_REBOUND : v.x,
        y: hit.axis === "y" ? -v.y * RAIL_REBOUND : v.y,
      };
      this.leg(segments, hit.x, hit.y, out, null, w.id);
      return { segments, circles };
    }
    // 撞球：白球出射 v - impulse·n，目标球出射 impulse·n
    const len = hypot(hit.x - w.x, hit.y - w.y) || 1;
    const n = { x: (hit.x - w.x) / len, y: (hit.y - w.y) / len };
    const impulse = (v.x * n.x + v.y * n.y) * BALL_IMPULSE;
    if (hit.ball) {
      circles.push({ x: hit.x, y: hit.y, r, role: "ghost" });
      circles.push({ x: hit.ball.x, y: hit.ball.y, r: hit.ball.radius, role: "target" });
    }
    this.leg(segments, hit.x, hit.y, { x: v.x - impulse * n.x, y: v.y - impulse * n.y }, null, w.id);
    if (impulse > 0 && hit.ball) {
      this.leg(segments, hit.ball.x, hit.ball.y, { x: impulse * n.x, y: impulse * n.y }, hit.ball.id, w.id);
    }
    return { segments, circles };
  }

  /** 从某点沿方向画出射腿，到下一次几何接触为止 */
  private leg(segments: Segment[], x: number, y: number, dir: Pt, skip: number | null, self: number): void {
    const len = hypot(dir.x, dir.y);
    if (len < 1e-9) return;
    const dx = dir.x / len;
    const dy = dir.y / len;
    const hit = this.rayFirstContact(x, y, dx, dy, skip === null ? self : skip, this.white.radius);
    if (!hit) return;
    if (hit.distance < 2) return;
    segments.push({
      x1: x,
      y1: y,
      x2: x + dx * hit.distance,
      y2: y + dy * hit.distance,
      role: hit.kind === "ball" ? "target" : "white",
    });
  }

  /** 射线找最近的接触（球或库/袋），忽略 ignore 号球与母球 */
  private rayFirstContact(
    x: number,
    y: number,
    dx: number,
    dy: number,
    ignore: number,
    radius: number,
  ): { kind: "ball"; ball: Ball; x: number; y: number; distance: number } | { kind: "rail"; x: number; y: number; distance: number; axis: "x" | "y" } | null {
    const geo = this.geo;
    let best: { kind: "ball"; ball: Ball; x: number; y: number; distance: number } | null = null;
    for (const b of this.activeBalls()) {
      if (b.id === ignore || b.id === 0) continue;
      const t = rayCircle(x, y, dx, dy, b.x, b.y, radius + b.radius);
      if (t === null || t < 0) continue;
      if (!best || t < best.distance) {
        best = { kind: "ball", ball: b, x: x + dx * t, y: y + dy * t, distance: t };
      }
    }
    const railX = Math.abs(dx) > 1e-6 ? ((dx > 0 ? geo.right - radius : geo.left + radius) - x) / dx : Infinity;
    const railY = Math.abs(dy) > 1e-6 ? ((dy > 0 ? geo.bottom - radius : geo.top + radius) - y) / dy : Infinity;
    const rail = Math.max(0, Math.min(railX, railY));
    if (Number.isFinite(rail) && (!best || rail < best.distance)) {
      return {
        kind: "rail",
        x: x + dx * rail,
        y: y + dy * rail,
        distance: rail,
        axis: railX <= railY ? "x" : "y",
      };
    }
    return best;
  }

  private zero(b: Ball): void {
    b.vx = 0;
    b.vy = 0;
    b.impact = 0;
    b.angle = 0;
  }

  /** 入袋动画的当前视觉参数（dib/table.py:439-457） */
  exitVisual(e: Exit): { x: number; y: number; fade: number; scale: number; spin: number } {
    const progress = clamp01(e.age / EXIT_SECONDS);
    const slide = Math.min(1, progress / 0.5);
    const travel = smoothstep(slide);
    const fade = clamp01((progress - 0.4) / 0.6);
    const shrink = clamp01((progress - 0.1) / 0.8);
    const scale = 1 - 0.7 * smoothstep(shrink);
    const spin = (e.tx < this.geo.width / 2 ? 260 : -260) * progress * progress;
    return {
      x: e.x + (e.tx - e.x) * travel,
      y: e.y + (e.ty - e.y) * travel,
      fade,
      scale,
      spin,
    };
  }
}

/** 射线与圆的前向交点距离（从圆内出发返回 0） */
export function rayCircle(
  ox: number,
  oy: number,
  dx: number,
  dy: number,
  cx: number,
  cy: number,
  radius: number,
): number | null {
  const px = cx - ox;
  const py = cy - oy;
  const forward = px * dx + py * dy;
  const across = px * dy - py * dx;
  const clearance = radius * radius - across * across;
  if (clearance <= 0 || forward <= 0) return null;
  return Math.max(0, forward - Math.sqrt(clearance));
}
