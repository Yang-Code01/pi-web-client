/**
 * 花名册（`t:'roster'`）、快照远端玩家条目与出生/复活逻辑。
 */
import type { ModeInfo, SimApi, SimWorld } from "./simmod.ts";
import type { Tk27Player } from "./room-types.ts";
import type { SpawnPoint } from "./world-cache.ts";

export interface RosterHost {
  sim: SimApi;
  mode: ModeInfo;
  map: string;
  tick: number;
  players: Map<number, Tk27Player>;
  spawns: SpawnPoint[];
  world: SimWorld;
  points: [number, number];
  limit: number;
  endsAtMs: number;
  over: boolean;
}

function randomSpawn(spawns: SpawnPoint[]): SpawnPoint {
  return spawns[Math.floor(Math.random() * spawns.length)] || { x: 0, y: 0, z: 0, yaw: 0 };
}

/** 出生点四周净空程度（0..24）：避免复活时脸贴着集装箱或墙。 */
function clearance(host: RosterHost, sp: SpawnPoint): number {
  const w = host.world;
  let sum = 0;
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4;
    sum += Math.min(3, w.ray(sp.x, sp.y + 1.2, sp.z, Math.cos(a), 0, Math.sin(a), 3));
  }
  return sum;
}

export function pickSpawn(host: RosterHost, self: Tk27Player): SpawnPoint {
  const enemies = [...host.players.values()].filter(
    (q) => q.alive && q.id !== self.id && !(host.mode.teams && q.team === self.team && self.team),
  );
  if (!enemies.length) {
    // 第一个进房的人也从开阔位置出生，而不是随机脸贴墙
    const scored = host.spawns.map((sp) => ({ sp, s: clearance(host, sp) + Math.random() * 4 }));
    scored.sort((a, b) => b.s - a.s);
    const top = scored.slice(0, Math.min(8, scored.length));
    return top[Math.floor(Math.random() * top.length)]?.sp ?? randomSpawn(host.spawns);
  }
  if (host.spawns.length < 3) return randomSpawn(host.spawns);
  const scored = host.spawns
    .map((sp) => {
      let best = Infinity;
      for (const e of enemies) best = Math.min(best, Math.hypot(sp.x - e.s.x, sp.z - e.s.z));
      // 距离敌人 10m 以内容易被堵门刷复活（扣分），10–45m 是交火甜区
      const distScore = best < 10 ? best * 0.3 : Math.min(best, 45);
      return { sp, s: distScore + clearance(host, sp) * 1.5 };
    })
    .sort((a, b) => b.s - a.s);
  const topN = scored.slice(0, Math.min(6, scored.length));
  return topN[Math.floor(Math.random() * topN.length)]?.sp ?? randomSpawn(host.spawns);
}

export function classFor(host: RosterHost, p: Tk27Player): string {
  const mode = host.mode;
  if (mode.cls) return mode.cls;
  if (mode.ladder?.length) {
    const each = mode.each ?? 2;
    const i = Math.max(0, Math.min(mode.ladder.length - 1, Math.floor(p.score / each)));
    return mode.ladder[i];
  }
  if (p.nextClsId && host.sim.rules.CLASSES[p.nextClsId]) {
    p.clsId = p.nextClsId;
    p.nextClsId = null;
  }
  if (!host.sim.rules.CLASSES[p.clsId])
    p.clsId = host.sim.rules.CLASSES.vanguard ? "vanguard" : host.sim.rules.CLIST[0];
  return p.clsId;
}

export function spawnPlayer(host: RosterHost, p: Tk27Player, keepQueue = true): void {
  const clsId = classFor(host, p);
  const fallback = host.sim.rules.CLASSES[host.sim.rules.CLIST[0]];
  const cls = host.sim.rules.CLASSES[clsId] || fallback;
  p.clsId = cls.id;
  p.clsObj = cls;
  const sp = pickSpawn(host, p);
  p.s = host.sim.move.spawnState(sp.x, sp.y + 0.05, sp.z);
  p.simGait = 0;
  p.s.prev = 0;
  p.g = host.sim.rules.newGun(cls);
  p.hp = cls.hp;
  p.alive = true;
  p.life = (p.life % 255) + 1;
  p.yaw = sp.yaw || 0;
  p.pitch = 0;
  p.lastB = 0;
  p.useWas = false;
  p.shieldUntil = Date.now() + Math.max(0, host.mode.shield || 0) * 1000;
  p.lastHurtAt = Date.now();
  p.respawnAt = 0;
  if (!keepQueue) p.queue.length = 0;
}

export function gunLabel(host: RosterHost, p: Tk27Player): string {
  const id = host.sim.rules.heldId(p.clsObj, p.g);
  return id === "knife" ? "fist" : id;
}

export function playerRow(host: RosterHost, p: Tk27Player): Record<string, unknown> {
  void host;
  return {
    id: p.id,
    name: p.name,
    cls: p.clsId,
    team: p.team || 0,
    score: p.score,
    kills: p.kills,
    deaths: p.deaths,
    assists: p.assists,
    look: p.look || "",
    bot: !!p.isBot,
  };
}

export function rosterMsg(host: RosterHost): Record<string, unknown> {
  const players = [...host.players.values()].filter((p) => !p.offlineAt).map((p) => playerRow(host, p));
  return {
    t: "roster",
    players,
    over: host.over,
    limit: host.limit,
    ends: Math.max(0, (host.endsAtMs - Date.now()) / 1000),
    points: [...host.points],
  };
}

export function remoteSnapRow(p: Tk27Player, heldIsKnife: boolean): Record<string, unknown> {
  return {
    id: p.id,
    x: p.s.x,
    y: p.s.y,
    z: p.s.z,
    vx: p.s.vx,
    vz: p.s.vz,
    yaw: p.yaw,
    pitch: p.pitch,
    hp: Math.max(0, Math.min(255, Math.round(p.hp))),
    gait: p.simGait,
    alive: p.alive,
    aim: p.g.ads > 0.3,
    load: p.g.load > 0,
    slot: p.g.slot ? 1 : 0,
    mel: p.g.mel > 0,
    shield: Date.now() < p.shieldUntil,
    spr: !!p.s.spr,
    knife: heldIsKnife,
    shots: p.g.shots & 255,
    life: p.life & 255,
    cls: p.clsObj.index,
    lean: p.s.lean || 0,
    inj: p.s.inj || 0,
  };
}
