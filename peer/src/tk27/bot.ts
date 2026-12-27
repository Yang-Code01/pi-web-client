/**
 * MiniCod 人机模式的服务端 AI：普通实体玩家（进 `room.players`、走同一份 `playTick`、弹道与计分），
 * 不经过 WebSocket，由房间每 tick 根据地图视线/射线与寻路网格直接生成 `CmdItem`。
 */
import type { SimApi, SimWorld } from "./simmod.ts";
import type { CmdItem, Tk27Player } from "./room-types.ts";
import type { SpawnPoint } from "./world-cache.ts";

export interface BotNavCell {
  x: number;
  y: number;
  z: number;
  /** 预先算好的邻居格子下标（省得每次 A* 全表扫几千格）。 */
  adj?: number[];
}

export interface BotBrain {
  path: number[]; // 剩余路径的格子下标队列（含当前目标格）
  goalCell: number; // 目标格子下标（-2 表示正在重算）
  repathAt: number;
  targetId: number;
  nextShotAt: number;
  burstLeft: number;
  burstRestUntil: number;
  jitterYaw: number;
  jitterPitch: number;
  nextJitterAt: number;
  stuckSince: number;
  lastPosX: number;
  lastPosZ: number;
  lastCheckAt: number;
  seq: number;
  aimReadyAt: number;
}

export interface BotContext {
  sim: SimApi;
  world: SimWorld;
  players: Map<number, Tk27Player>;
  nav: BotNavCell[];
  spawns: SpawnPoint[];
  modeTeams: boolean;
  tick: number;
  isMate(a: Tk27Player, bId: number): boolean;
}

const BTN = { F: 1, B: 2, L: 4, JUMP: 16, AIM: 128, FIRE: 64, RELOAD: 256, SPRINT: 2048 } as const;
const VIEW_RANGE = 72;
const FOV_COS = Math.cos(1.8); // 前方约 ±103° 视锥（近身 8m 内不卡视锥，避免背后偷袭站着挨打）
const GRID_SPACING = 1.5;

export function createBotBrain(): BotBrain {
  return {
    path: [],
    goalCell: -2,
    repathAt: 0,
    targetId: 0,
    nextShotAt: 0,
    burstLeft: 0,
    burstRestUntil: 0,
    jitterYaw: 0,
    jitterPitch: 0,
    nextJitterAt: 0,
    stuckSince: 0,
    lastPosX: 0,
    lastPosZ: 0,
    lastCheckAt: 0,
    seq: 1000 + Math.floor(Math.random() * 100000),
    aimReadyAt: 0,
  };
}

/** 相邻格可通行：水平距离 ≤ 2.4m、落差合理、腰肩射线畅通。 */
function canStep(world: SimWorld, a: BotNavCell, b: BotNavCell): boolean {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const len = Math.hypot(dx, dz);
  if (len < 0.05 || len > 2.4) return false;
  const dy = b.y - a.y;
  if (dy > 0.55 || dy < -2.4) return false;
  const ux = dx / len;
  const uz = dz / len;
  return (
    world.ray(a.x, a.y + 0.45, a.z, ux, 0, uz, len) >= len - 0.15 &&
    world.ray(a.x, a.y + 1.35, a.z, ux, 0, uz, len) >= len - 0.15
  );
}

interface NavBucket {
  add(c: BotNavCell): void;
  near(x: number, z: number): { idx: number; cell: BotNavCell }[];
}

function makeNavBucket(): NavBucket {
  const cells: { cell: BotNavCell; idx: number }[] = [];
  const map = new Map<string, number[]>();
  return {
    add(c: BotNavCell): void {
      const k = `${Math.floor(c.x / 4)},${Math.floor(c.z / 4)}`;
      const arr = map.get(k);
      const idx = cells.length;
      cells.push({ cell: c, idx });
      if (arr) arr.push(idx);
      else map.set(k, [idx]);
    },
    near(x: number, z: number): { idx: number; cell: BotNavCell }[] {
      const bx = Math.floor(x / 4);
      const bz = Math.floor(z / 4);
      const out: { idx: number; cell: BotNavCell }[] = [];
      for (let ix = bx - 1; ix <= bx + 1; ix++) {
        for (let iz = bz - 1; iz <= bz + 1; iz++) {
          for (const idx of map.get(`${ix},${iz}`) ?? []) out.push(cells[idx]);
        }
      }
      return out;
    },
  };
}

function probeCell(sim: SimApi, world: SimWorld, x: number, z: number, hintY: number): BotNavCell | null {
  const cls = sim.rules.CLASSES.vanguard;
  const top = Math.min(hintY + 2.4, 30);
  const d = world.ray(x, top, z, 0, -1, 0, 6);
  if (d >= 6) return null;
  const y = top - d;
  if (y - hintY > 0.6 || y - hintY < -1.8) return null;
  for (const [ox, oz] of [
    [0.3, 0],
    [-0.3, 0],
    [0, 0.3],
    [0, -0.3],
  ]) {
    if (world.ray(x, y + 0.4, z, ox / 0.3, 0, oz / 0.3, 0.32) < 0.32) return null;
  }
  const st = sim.move.spawnState(x, y + 0.05, z);
  const gg = sim.rules.newGun(cls);
  for (let i = 0; i < 8; i++) sim.rules.playTick(st, gg, { b: 0, yaw: 0, pitch: 0 }, cls, world, [], null, 0);
  return st.ground || Math.abs(st.vy) < 2.5 ? { x: st.x, y: st.y, z: st.z } : null;
}

function linkNeighbors(cells: BotNavCell[], bucket: NavBucket, world: SimWorld): void {
  const rev = new Map<number, number[]>();
  cells.forEach((a, i) => {
    const adj: number[] = [];
    for (const nb of bucket.near(a.x, a.z)) {
      if (nb.idx === i || !canStep(world, a, nb.cell)) continue;
      adj.push(nb.idx);
      const list = rev.get(nb.idx);
      if (list) list.push(i);
      else rev.set(nb.idx, [i]);
    }
    a.adj = adj;
  });
  for (const [idx, prevs] of rev) {
    cells[idx].adj = [...new Set([...(cells[idx].adj ?? []), ...prevs])];
  }
}

/** 在地图上均匀撒点、验证能站稳，用空间哈希桶把去重与邻接构建降到近 O(N)。 */
export function buildNavCells(
  sim: SimApi,
  world: SimWorld,
  bounds: { x0: number; x1: number; z0: number; z1: number },
  spawns: SpawnPoint[],
): BotNavCell[] {
  const cells: BotNavCell[] = [];
  const bucket = makeNavBucket();
  const tryAdd = (c: BotNavCell | null): void => {
    if (!c) return;
    if (bucket.near(c.x, c.z).some((o) => Math.hypot(o.cell.x - c.x, o.cell.z - c.z) < 1.2)) return;
    bucket.add(c);
    cells.push(c);
  };
  for (const sp of spawns) tryAdd(probeCell(sim, world, sp.x, sp.z, sp.y));
  outer: for (let x = Math.ceil(bounds.x0 + 4); x <= bounds.x1 - 4; x += GRID_SPACING) {
    for (let z = Math.ceil(bounds.z0 + 4); z <= bounds.z1 - 4; z += GRID_SPACING) {
      if (cells.length >= 2500) break outer;
      tryAdd(probeCell(sim, world, x, z, 0.2));
    }
  }
  linkNeighbors(cells, bucket, world);
  return cells;
}

function nearestCell(nav: BotNavCell[], x: number, y: number, z: number): number {
  let best = -1;
  let bestD = Infinity;
  for (let i = 0; i < nav.length; i++) {
    const c = nav[i];
    const dy = Math.abs(c.y - y);
    if (dy > 3.5) continue;
    const d = (c.x - x) ** 2 + (c.z - z) ** 2 + dy * dy * 4;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

function popBestOpen(open: number[], gScore: Map<number, number>, h: (i: number) => number): number {
  let bestAt = 0;
  let bestF = (gScore.get(open[0]) ?? 0) + h(open[0]);
  for (let i = 1; i < open.length; i++) {
    const f = (gScore.get(open[i]) ?? 0) + h(open[i]);
    if (f < bestF) {
      bestF = f;
      bestAt = i;
    }
  }
  return open.splice(bestAt, 1)[0];
}

function tracePath(came: Map<number, number>, from: number, to: number): number[] {
  const out: number[] = [];
  let n = to;
  while (n !== from && came.has(n)) {
    out.unshift(n);
    n = came.get(n)!;
  }
  return n === from ? out : [];
}

function relaxNeighbors(
  nav: BotNavCell[],
  world: SimWorld,
  cur: number,
  open: number[],
  closed: Set<number>,
  came: Map<number, number>,
  gScore: Map<number, number>,
): void {
  const a = nav[cur];
  const ng = gScore.get(cur) ?? 0;
  const neighbors = a.adj ?? nav.map((_, i) => i).filter((i) => i !== cur && canStep(world, a, nav[i]));
  for (const i of neighbors) {
    if (closed.has(i)) continue;
    const b = nav[i];
    const rough = Math.hypot(b.x - a.x, b.z - a.z);
    if (rough < 0.05 || rough > 2.4) continue;
    const cand = ng + rough;
    if (cand >= (gScore.get(i) ?? Infinity)) continue;
    came.set(i, cur);
    gScore.set(i, cand);
    if (!open.includes(i)) open.push(i);
  }
}

/** A* 在 nav 格子上找从起点格到终点格的下标序列（不含起点格），最多扩展 900 个节点防爆 CPU。 */
export function findPath(nav: BotNavCell[], world: SimWorld, from: number, to: number): number[] {
  if (from < 0 || to < 0 || from >= nav.length || to >= nav.length || from === to) return [];
  const goal = nav[to];
  if (Math.hypot(nav[from].x - goal.x, nav[from].z - goal.z) < 1.5) return [];
  const open: number[] = [from];
  const gScore = new Map<number, number>([[from, 0]]);
  const came = new Map<number, number>();
  const closed = new Set<number>();
  const h = (i: number) => Math.hypot(nav[i].x - goal.x, nav[i].z - goal.z);
  let expanded = 0;
  while (open.length && expanded++ < 900) {
    const cur = popBestOpen(open, gScore, h);
    if (cur === to) return tracePath(came, from, to);
    closed.add(cur);
    relaxNeighbors(nav, world, cur, open, closed, came, gScore);
  }
  return [];
}

function lineClear(ctx: BotContext, eye: number[], tx: number, ty: number, tz: number, max: number): boolean {
  const dx = tx - eye[0];
  const dy = ty - eye[1];
  const dz = tz - eye[2];
  const dist = Math.hypot(dx, dy, dz);
  if (dist < 0.05 || dist > max) return false;
  const hit = ctx.world.ray(eye[0], eye[1], eye[2], dx / dist, dy / dist, dz / dist, dist);
  return hit >= dist - 0.6;
}

function canSee(ctx: BotContext, bot: Tk27Player, eye: number[], q: Tk27Player): boolean {
  const dx = q.s.x - bot.s.x;
  const dz = q.s.z - bot.s.z;
  const d = Math.hypot(dx, dz);
  if (d > VIEW_RANGE) return false;
  if (d > 6) {
    const fx = -Math.sin(bot.yaw);
    const fz = -Math.cos(bot.yaw);
    if ((fx * dx + fz * dz) / d < FOV_COS) return false;
  }
  return lineClear(ctx, eye, q.s.x, q.s.y + 1.15, q.s.z, d + 1);
}

function pickTarget(ctx: BotContext, bot: Tk27Player, eye: number[]): { target: Tk27Player | null; visible: boolean } {
  let best: Tk27Player | null = null;
  let bestScore = Infinity;
  let anyVisible: Tk27Player | null = null;
  let anyScore = Infinity;
  for (const q of ctx.players.values()) {
    if (!q.alive || q.id === bot.id || ctx.isMate(bot, q.id)) continue;
    const d = Math.hypot(q.s.x - bot.s.x, q.s.z - bot.s.z);
    const score = d - (targetPrefers(bot, q.id) ? 5 : 0);
    if (score < bestScore) {
      bestScore = score;
      best = q;
    }
    if (canSee(ctx, bot, eye, q) && score < anyScore) {
      anyScore = score;
      anyVisible = q;
    }
  }
  return { target: anyVisible ?? best, visible: !!anyVisible };
}

function targetPrefers(bot: Tk27Player, qid: number): boolean {
  return bot.botBrain?.targetId === qid;
}

function desiredYawPitch(from: number[], tx: number, ty: number, tz: number): [number, number] {
  const dx = tx - from[0];
  const dz = tz - from[2];
  const dy = ty - from[1];
  // 原版 shotDir：dir = [-sin(yaw)cos(p), sin(p), -cos(yaw)cos(p)]，所以 atan2(-dx, -dz)
  const yaw = Math.atan2(-dx, -dz);
  const pitch = Math.atan2(dy, Math.hypot(dx, dz));
  return [yaw, pitch];
}

function approachAngle(cur: number, want: number, maxStep: number): number {
  let d = want - cur;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  if (Math.abs(d) <= maxStep) return want;
  return cur + Math.sign(d) * maxStep;
}

function pickWanderGoal(ctx: BotContext, bot: Tk27Player): number {
  // 优先挑离当前位置 10–45m 的可走格子，避免原地打转
  let best = 0;
  let bestScore = -Infinity;
  for (let i = 0; i < 18; i++) {
    const idx = Math.floor(Math.random() * ctx.nav.length);
    const c = ctx.nav[idx];
    if (!c) continue;
    const d = Math.hypot(c.x - bot.s.x, c.z - bot.s.z);
    if (d < 8) continue;
    const score = 40 - Math.abs(d - 26) + Math.random() * 8;
    if (score > bestScore) {
      bestScore = score;
      best = idx;
    }
  }
  return best;
}

function followPath(ctx: BotContext, bot: Tk27Player, brain: BotBrain): [number, number, number] {
  // returns [moveX, moveZ, goalDist]
  const nav = ctx.nav;
  while (brain.path.length) {
    const wp = nav[brain.path[0]];
    if (!wp) {
      brain.path.shift();
      continue;
    }
    if (Math.hypot(wp.x - bot.s.x, wp.z - bot.s.z) < 0.75 && Math.abs(wp.y - bot.s.y) < 1.4) {
      brain.path.shift();
      continue;
    }
    return [wp.x - bot.s.x, wp.z - bot.s.z, Math.hypot(wp.x - bot.s.x, wp.z - bot.s.z)];
  }
  return [0, 0, 0];
}

function stuckJump(bot: Tk27Player, brain: BotBrain): boolean {
  const now = Date.now();
  if (now - brain.lastCheckAt < 600) return false;
  brain.lastCheckAt = now;
  const moved = Math.hypot(bot.s.x - brain.lastPosX, bot.s.z - brain.lastPosZ);
  brain.lastPosX = bot.s.x;
  brain.lastPosZ = bot.s.z;
  if (moved < 0.18) {
    brain.stuckSince++;
    return brain.stuckSince >= 2;
  }
  brain.stuckSince = 0;
  return false;
}

interface AimPlan {
  wantYaw: number;
  wantPitch: number;
  turnSpeed: number;
  extraBtns: number;
  fire: boolean;
  backOff: boolean;
}

function updateBurstAndFire(bot: Tk27Player, brain: BotBrain, yaw: number, pitch: number, now: number): boolean {
  if (brain.burstLeft <= 0 && now >= brain.burstRestUntil) brain.burstLeft = 3 + Math.floor(Math.random() * 5);
  const aligned = Math.abs(angleDiff(bot.yaw, yaw)) < 0.09 && Math.abs(pitch - bot.pitch) < 0.11;
  if (!aligned || bot.g.load > 0 || bot.g.ammo <= 0 || now < brain.nextShotAt || brain.burstLeft <= 0) return false;
  brain.burstLeft -= 1;
  if (brain.burstLeft <= 0) brain.burstRestUntil = now + 260 + Math.random() * 360;
  brain.nextShotAt = now + 130 + Math.random() * 90;
  return true;
}

function combatPlan(
  bot: Tk27Player,
  target: Tk27Player,
  eye: number[],
  wx: number,
  wz: number,
  brain: BotBrain,
  now: number,
): AimPlan {
  const dist = Math.hypot(target.s.x - bot.s.x, target.s.z - bot.s.z);
  if (now >= brain.nextJitterAt) {
    brain.jitterYaw = (Math.random() - 0.5) * 0.07;
    brain.jitterPitch = (Math.random() - 0.5) * 0.05;
    brain.nextJitterAt = now + 180 + Math.random() * 220;
  }
  const ty = target.s.y + (dist > 18 ? 1.3 : 1.05);
  const [ay, ap] = desiredYawPitch(eye, target.s.x, ty, target.s.z);
  const wantYaw = ay + brain.jitterYaw;
  const wantPitch = ap + brain.jitterPitch;
  const fire = updateBurstAndFire(bot, brain, wantYaw, wantPitch, now);
  let extraBtns: number = dist < 45 ? BTN.AIM : 0;
  let backOff = false;
  let overrideYaw: number | null = null;
  if (dist < 7) backOff = true;
  else if (dist >= 26 && Math.hypot(wx, wz) < 1) {
    overrideYaw = Math.atan2(-(target.s.x - bot.s.x), -(target.s.z - bot.s.z));
  } else if (dist < 26) {
    extraBtns = BTN.AIM | (bot.id % 2 === 0 ? 8 : 4);
  }
  return {
    wantYaw: overrideYaw ?? wantYaw,
    wantPitch: overrideYaw !== null ? 0 : wantPitch,
    turnSpeed: 6.5,
    extraBtns,
    fire,
    backOff,
  };
}

function updateBotPath(
  ctx: BotContext,
  bot: Tk27Player,
  brain: BotBrain,
  target: Tk27Player | null,
  visible: boolean,
  now: number,
): void {
  if (now < brain.repathAt && brain.path.length > 0) return;
  brain.repathAt = now + (visible ? 900 : 1600);
  const fromIdx = nearestCell(ctx.nav, bot.s.x, bot.s.y, bot.s.z);
  const goal =
    visible && target
      ? nearestCell(ctx.nav, target.s.x, target.s.y, target.s.z)
      : brain.goalCell >= 0 && brain.path.length > 2
        ? brain.goalCell
        : pickWanderGoal(ctx, bot);
  brain.goalCell = goal;
  if (goal >= 0) brain.path = findPath(ctx.nav, ctx.world, fromIdx, goal);
}

function wasdFor(wx: number, wz: number, yaw: number, visible: boolean, plan: AimPlan): number {
  let b = plan.extraBtns | (plan.fire ? BTN.FIRE : 0);
  const forward = wx * -Math.sin(yaw) + wz * -Math.cos(yaw);
  const right = wx * Math.cos(yaw) - wz * Math.sin(yaw);
  if (plan.backOff) b |= BTN.B;
  else if (forward > 0.15) b |= BTN.F;
  if (right > 0.3) b |= 8;
  else if (right < -0.3) b |= 4;
  if (!visible && Math.hypot(wx, wz) > 3) b |= BTN.SPRINT;
  return b;
}

/** 生成一个人机这一 tick 的指令（push 到 p.queue 后由原版 stepPlayerLogic/playTick 执行）。 */
export function stepBotBrain(ctx: BotContext, bot: Tk27Player, brain: BotBrain): CmdItem {
  const now = Date.now();
  const eye = ctx.sim.rules.eyePos([0, 0, 0], bot.s);
  const { target, visible } = pickTarget(ctx, bot, eye);
  brain.targetId = target?.id ?? 0;
  updateBotPath(ctx, bot, brain, target, visible, now);

  const [wx, wz] = followPath(ctx, bot, brain);
  const moveYaw = Math.hypot(wx, wz) > 0.05 ? Math.atan2(-wx, -wz) : bot.yaw;
  let plan: AimPlan = { wantYaw: moveYaw, wantPitch: 0, turnSpeed: 3.4, extraBtns: 0, fire: false, backOff: false };
  if (target && visible) {
    plan = combatPlan(bot, target, eye, wx, wz, brain, now);
  } else {
    brain.burstLeft = 0;
  }

  if (stuckJump(bot, brain)) {
    plan.extraBtns |= BTN.JUMP;
    if (Math.random() < 0.4) brain.repathAt = 0;
  }
  if (!visible && bot.g.ammo < 10 && bot.g.load <= 0) plan.extraBtns |= BTN.RELOAD;

  const stepTurn = plan.turnSpeed / 120;
  const yaw = approachAngle(bot.yaw, plan.wantYaw, stepTurn);
  const pitch = Math.max(
    -1.2,
    Math.min(1.2, bot.pitch + Math.max(-stepTurn, Math.min(stepTurn, plan.wantPitch - bot.pitch))),
  );

  brain.seq += 1;
  return { seq: brain.seq, b: wasdFor(wx, wz, yaw, visible, plan), yaw, pitch };
}

function angleDiff(a: number, b: number): number {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}
