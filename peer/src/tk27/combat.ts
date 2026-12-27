/**
 * 房间战斗推进：原版 `shotOf` / `launch` / `fly` / `hitPlayer` / `harm` 跑在服务端权威位置与朝向上。
 * 事件对象严格按 `src/net/proto.js` `encodeSnap` 的字段构造。
 */
import type { Bullet, ModeInfo, SimApi, SimWorld, WeaponInfo } from "./simmod.ts";
import type { FlyingBullet, Tk27Player } from "./room-types.ts";
import { smashGlassAt } from "./doors.ts";

export interface CombatHost {
  sim: SimApi;
  world: SimWorld;
  base: SimWorld;
  mode: ModeInfo;
  tick: number;
  players: Map<number, Tk27Player>;
  bullets: FlyingBullet[];
  emitAll(ev: Record<string, unknown>, exceptId?: number): void;
  sendText(msg: Record<string, unknown>, exceptId?: number): void;
  mate(a: Tk27Player, bId: number): boolean;
  hurt(
    q: Tk27Player,
    attacker: Tk27Player | null,
    dmg: number,
    w: string,
    part: string,
    zone: string,
    dir: number[],
    blast?: number,
  ): void;
}

export function lookDir(yaw: number, pitch: number): number[] {
  const cp = Math.cos(pitch);
  return [-Math.sin(yaw) * cp, Math.sin(pitch), -Math.cos(yaw) * cp];
}

function viewOf(p: Tk27Player): Record<string, unknown> {
  return {
    x: p.s.x,
    y: p.s.y,
    z: p.s.z,
    vx: p.s.vx,
    vz: p.s.vz,
    yaw: p.yaw,
    pitch: p.pitch,
    gait: p.simGait,
    lean: p.s.lean || 0,
  };
}

export function spawnShot(host: CombatHost, p: Tk27Player, spray: number, top: number): void {
  const { sim } = host;
  const w = sim.rules.gunOf(p.clsObj, p.g);
  if (!w?.round) return;
  const gunId = sim.rules.heldId(p.clsObj, p.g);
  const wi = sim.rules.WLIST.indexOf(gunId);
  const eye = sim.rules.eyePos([0, 0, 0], p.s);
  const shot = sim.rules.shotOf(w, p.s, p.g, p.yaw, p.pitch, spray, top, p.id, eye);
  host.emitAll({ k: 1, a: p.id, b: wi, ...shot, late: 0 }, p.id);
  const L = sim.ballistics.launch(w, shot);
  for (const b of L) {
    host.bullets.push({
      b,
      met: new Set<number>(),
      owner: p,
      wi,
      gunId,
      shotN: shot.n & 255,
      dir: [b.vx, b.vy, b.vz],
      bornTick: host.tick,
    });
  }
}

function onBulletTell(host: CombatHost, name: string, b: Bullet, info: Record<string, unknown>): void {
  if (name !== "pane") return;
  const pane = info.pane as { i?: unknown; mat?: unknown } | undefined;
  if (!pane || typeof pane.i !== "number") return;
  const at = Array.isArray(info.at) && info.at.length === 3 ? (info.at as number[]) : [b.x, b.y, b.z];
  const msg = smashGlassAt(
    {
      world: host.world,
      base: host.base,
      sim: host.sim,
      players: host.players.values(),
      lanes: [],
      broadcast: (m: Record<string, unknown>) => host.sendText(m),
    },
    pane.mat === "glass" ? "door" : "pane",
    pane.i,
    at,
    [b.vx, b.vy, b.vz],
  );
  if (msg) host.sendText(msg);
}

function passThrough(
  host: CombatHost,
  f: FlyingBullet,
  target: Tk27Player,
  zone: string,
  part: string,
  d: number[],
  deep: number,
): boolean {
  f.met.add(target.id);
  const w = host.sim.rules.WEAPONS[f.gunId];
  if (!w || !target.alive) return false;
  const dmg = host.sim.ballistics.harm(w, zone, host.sim.ballistics.energyOf(f.b));
  host.hurt(target, f.owner, dmg, f.gunId, part, zone, d);
  const ex = Math.max(-127, Math.min(127, Math.round((f.b.x - target.s.x) * 64)));
  const ey = Math.max(-127, Math.min(127, Math.round((f.b.y - target.s.y - 0.8) * 64)));
  const ez = Math.max(-127, Math.min(127, Math.round((f.b.z - target.s.z) * 64)));
  host.emitAll(
    {
      k: 9,
      a: f.owner.id,
      b: target.id,
      n: f.shotN,
      i: f.b.i & 255,
      zone,
      part,
      stay: false,
      x: ex,
      y: ey,
      z: ez,
      deep: Math.max(0, Math.min(255, Math.round(deep * 100))),
    },
    f.owner.id,
  );
  return host.sim.bodies.through(f.b, host.world, d, zone, deep);
}

function makeMeet(host: CombatHost, f: FlyingBullet) {
  const now = Date.now();
  return (o: number[], d: number[], far: number): { t: number; pass: () => boolean } | null => {
    let bestT = far;
    let found: { q: Tk27Player; zone: string; part: string } | null = null;
    for (const q of host.players.values()) {
      if (!q.alive || q.id === f.owner.id || f.met.has(q.id) || host.mate(f.owner, q.id) || now < q.shieldUntil)
        continue;
      const h = host.sim.rules.hitPlayer(o, d, viewOf(q), bestT);
      if (h && h.t <= bestT) {
        bestT = h.t;
        found = { q, zone: h.zone || h.part, part: h.part };
      }
    }
    if (!found) return null;
    const target = found.q,
      zone = found.zone,
      part = found.part,
      deep = host.sim.bodies.hitDepth(o, d, viewOf(target), bestT);
    return { t: bestT, pass: () => passThrough(host, f, target, zone, part, d, deep) };
  };
}

export function stepBullets(host: CombatHost): void {
  const keep: FlyingBullet[] = [];
  for (const f of host.bullets) {
    if (!f.b.on || host.tick - f.bornTick > 2400) continue;
    host.sim.ballistics.fly(f.b, host.world, makeMeet(host, f), (n, b, info) => onBulletTell(host, n, b, info));
    const speed = Math.hypot(f.b.vx, f.b.vy, f.b.vz) || 1;
    f.dir = [f.b.vx / speed, f.b.vy / speed, f.b.vz / speed];
    if (f.b.on) keep.push(f);
  }
  host.bullets.length = 0;
  host.bullets.push(...keep);
}

export function doMelee(host: CombatHost, p: Tk27Player): void {
  const { sim } = host;
  const eye = sim.rules.eyePos([0, 0, 0], p.s);
  const d = lookDir(p.yaw, p.pitch);
  const reach = sim.rules.FIST.reach;
  const far = Math.min(reach, host.world.ray(eye[0], eye[1], eye[2], d[0], d[1], d[2], reach));
  const now = Date.now();
  for (const q of host.players.values()) {
    if (!q.alive || q.id === p.id || host.mate(p, q.id) || now < q.shieldUntil) continue;
    const h = sim.rules.hitPlayer(eye, d, viewOf(q), far);
    if (h) host.hurt(q, p, sim.rules.FIST.dmg, "fist", h.part, h.zone || h.part, d);
  }
}

export function doBoom(host: CombatHost, p: Tk27Player, boom: number[]): void {
  const { SHELL } = host.sim.rules;
  const [x, y, z] = boom;
  host.emitAll({ k: 6, a: p.id, b: boom[3] ? 1 : 0, x, y, z }, p.id);
  const blastId = SHELL_DMG_FALLBACK(host.sim);
  const now = Date.now();
  for (const q of host.players.values()) {
    if (!q.alive || now < q.shieldUntil) continue;
    const dx = q.s.x - x,
      dy = q.s.y + 0.8 - y,
      dz = q.s.z - z;
    const dist = Math.hypot(dx, dy, dz);
    if (dist >= SHELL.radius) continue;
    const k = 1 - dist / SHELL.radius;
    const dir = dist > 1e-3 ? [dx / dist, Math.max(0.2, dy / dist), dz / dist] : [0, 1, 0];
    if (q.id !== p.id) {
      q.s.vx += dir[0] * k * SHELL.push;
      q.s.vy += Math.max(2, dir[1] * k * SHELL.push);
      q.s.vz += dir[2] * k * SHELL.push;
    }
    const selfScale = q.id === p.id ? SHELL.self : 1;
    const dmg = Math.round(95 * k * selfScale);
    if (dmg > 0) host.hurt(q, q.id === p.id ? null : p, dmg, blastId, "torso", "torso", dir, Math.min(1, k));
  }
}

function SHELL_DMG_FALLBACK(sim: SimApi): string {
  return sim.rules.WLIST.includes("shell") ? "shell" : "bomb";
}

export type { ModeInfo, WeaponInfo };
