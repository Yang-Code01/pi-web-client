/**
 * 玩家维度的一 tick 逻辑：指令执行、切枪与 Gun Climb 晋级、回血、受伤与击杀结算。
 */
import type { SimApi, SimWorld } from "./simmod.ts";
import type { CmdItem, Tk27Player } from "./room-types.ts";
import { classFor, spawnPlayer } from "./roster.ts";
import type { RosterHost } from "./roster.ts";

export interface PlayerLogicHost {
  sim: SimApi;
  world: SimWorld;
  players: Map<number, Tk27Player>;
  teams: boolean;
  respawnSec: number;
  healOnKill: number;
  modeLadder: boolean;
  water?: { x0?: number; x1?: number; below?: number } | null;
  deep?: { x?: number; y?: number } | null;
  roster(): RosterHost;
  onShotTick(p: Tk27Player, spray: number, top: number): void;
  onShellFire(p: Tk27Player): void;
  onMelee(p: Tk27Player): void;
  onBoom(p: Tk27Player, boom: number[]): void;
  onRosterChange(): void;
  onTeamPoint(team: number): void;
  emitTo(p: Tk27Player, ev: Record<string, unknown>): void;
  emitAll(ev: Record<string, unknown>, exceptId?: number): void;
}

export function cleanName(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const s = raw.trim().slice(0, 18);
  let out = "";
  for (const ch of s) {
    const code = ch.codePointAt(0) ?? 32;
    if (code >= 32 && code !== 60 && code !== 62) out += ch;
  }
  return out || fallback;
}

function applyClassSwitch(host: PlayerLogicHost, p: Tk27Player, clsId: string): void {
  const cls = host.sim.rules.CLASSES[clsId];
  if (!cls) return;
  p.clsId = cls.id;
  p.clsObj = cls;
  p.g = host.sim.rules.newGun(cls);
  p.hp = cls.hp;
  p.life = (p.life % 255) + 1;
}

function stepSwitching(host: PlayerLogicHost, p: Tk27Player): void {
  if (host.modeLadder) {
    const want = classFor(host.roster(), p);
    if (want !== p.clsId) applyClassSwitch(host, p, want);
  } else if (p.nextClsId && host.sim.rules.CLASSES[p.nextClsId]) {
    const next = p.nextClsId;
    p.nextClsId = null;
    applyClassSwitch(host, p, next);
  }
}

// 榴弹弹道与客户端 net/predict.js 一样传 touch=null（确定性反弹只由墙与引信决定）
const NO_TOUCH = null;

function executeCmds(host: PlayerLogicHost, p: Tk27Player, cmds: CmdItem[]): void {
  const sim = host.sim,
    world = host.world;
  const ev: unknown[] = [];
  void world;
  const touch = NO_TOUCH;
  for (const cmd of cmds) {
    p.lastCmdSeq = cmd.seq;
    p.yaw = cmd.yaw;
    p.pitch = cmd.pitch;
    const out = sim.rules.playTick(p.s, p.g, cmd, p.clsObj, world, ev, touch, p.id);
    p.simGait = sim.rules.gaitIndex(p.s);
    p.lastB = cmd.b;
    // 每发立刻结算一次，保证同一 tick 多发时 shot.n 与 g.shots 一致
    if (out.fired && out.gun?.shell && p.g.nt > 0) host.onShellFire(p);
    else if (out.fired && out.gun?.round) host.onShotTick(p, out.spray, out.top);
    if (out.melee) host.onMelee(p);
    if (out.boom) host.onBoom(p, out.boom);
  }
}

function drainQueue(p: Tk27Player): CmdItem[] {
  // 客户端每 tick 发 1 条 cmd（predict.js），服务端平时每 tick 只消费 1 条；
  // 网络抖动导致积压时最多追 3 条，不一口气把连射冷却跑穿
  const max = p.queue.length > 8 ? 3 : 1;
  const cmds: CmdItem[] = [];
  const n = Math.min(p.queue.length, max);
  for (let i = 0; i < n; i++) {
    const c = p.queue.shift();
    if (c) cmds.push(c);
  }
  return cmds;
}

export function stepPlayerLogic(host: PlayerLogicHost, p: Tk27Player, now: number): void {
  if (p.offlineAt && !p.isBot) return;
  if (!p.alive) {
    if (!p.respawnAt || now >= p.respawnAt) spawnPlayer(host.roster(), p, false);
    else p.queue.length = 0;
    return;
  }
  stepSwitching(host, p);
  const cmds = drainQueue(p);
  if (cmds.length) executeCmds(host, p, cmds);
  if (p.hp < p.clsObj.hp && now - p.lastHurtAt > (host.sim.rules.RULES.calm || 4) * 1000) {
    p.hp = Math.min(p.clsObj.hp, p.hp + (host.sim.rules.RULES.regen || 25) / 120);
  }
  if (p.s.y < (host.world.bounds?.low ?? -12) - 8 || inHazard(host, p)) {
    finishKill(host, p, null, p.hp, p.hp, "fist", "torso", "torso", now);
  }
}

/** 掉进水沟/河面下属于环境阵亡（原版 maps.js 的 water / deep 语义）。 */
function inHazard(host: PlayerLogicHost, p: Tk27Player): boolean {
  const w = host.water;
  if (w && typeof w.x0 === "number" && typeof w.x1 === "number" && typeof w.below === "number") {
    if (p.s.x > w.x0 && p.s.x < w.x1 && p.s.y < w.below) return true;
  }
  const d = host.deep;
  if (d && typeof d.x === "number" && typeof d.y === "number") {
    if (p.s.x > d.x && p.s.y < d.y) return true;
  }
  return false;
}

function goreFor(
  sim: SimApi,
  q: Tk27Player,
  tickSeed: number,
  w: string,
  part: string,
  dmg: number,
  left: number,
  blast: number,
  duck: boolean,
) {
  return sim.gore.decide({
    w: w === "knife" ? "fist" : w,
    part,
    dmg,
    left,
    h: 1.2,
    lat: ((q.id % 7) - 3) / 20,
    blast,
    dir: 0,
    seed: tickSeed & 255,
    duck,
  });
}

function finishKill(
  host: PlayerLogicHost,
  q: Tk27Player,
  killer: Tk27Player | null,
  dmg: number,
  leftBefore: number,
  w: string,
  part: string,
  zone: string,
  now: number,
  blast?: number,
): void {
  const sim = host.sim;
  q.hp = 0;
  q.alive = false;
  q.deaths++;
  q.respawnAt = now + Math.max(0.2, host.respawnSec) * 1000;
  q.queue.length = 0;
  q.s.down = 0;
  const realKiller = killer && killer.id !== q.id ? killer : null;
  if (realKiller) {
    realKiller.kills++;
    realKiller.score += 1;
    if (host.healOnKill) realKiller.hp = realKiller.clsObj.hp;
    if (host.teams && realKiller.team) host.onTeamPoint(realKiller.team);
  }
  const wi = Math.max(0, sim.rules.WLIST.indexOf(w === "knife" ? "fist" : w));
  const gore = goreFor(sim, q, q.deaths * 97 + q.id * 31, w, part, dmg, leftBefore, blast ?? 0, q.s.duck > 0.3);
  host.emitAll({
    k: 4,
    a: realKiller ? realKiller.id : q.id,
    b: q.id,
    zone,
    part,
    dmg: Math.min(255, Math.round(dmg)),
    dead: true,
    w: wi,
    gore,
  });
  if (realKiller) {
    host.emitTo(realKiller, {
      k: 2,
      a: realKiller.id,
      b: q.id,
      zone,
      part,
      dmg: Math.min(255, Math.round(dmg)),
      dead: true,
      w: wi,
    });
  }
  host.onRosterChange();
}

export function hurtPlayerLogic(
  host: PlayerLogicHost,
  q: Tk27Player,
  attacker: Tk27Player | null,
  dmg: number,
  wId: string,
  part: string,
  zone: string,
  _dir: number[],
  now: number,
  blast?: number,
): void {
  if (!q.alive || dmg <= 0 || now < q.shieldUntil) return;
  const leftBefore = q.hp;
  const wi = Math.max(0, host.sim.rules.WLIST.indexOf(wId === "knife" ? "fist" : wId));
  q.hp = Math.max(0, q.hp - dmg);
  q.lastHurtAt = now;
  if (q.hp <= 0) {
    finishKill(host, q, attacker, dmg, leftBefore, wId, part, zone, now, blast);
    return;
  }
  const dmgR = Math.min(255, Math.max(1, Math.round(dmg)));
  host.emitTo(q, { k: 3, a: attacker ? attacker.id : q.id, b: q.id, zone, part, dmg: dmgR, dead: false, w: wi });
  if (attacker && attacker.id !== q.id) {
    host.emitTo(attacker, { k: 2, a: attacker.id, b: q.id, zone, part, dmg: dmgR, dead: false, w: wi });
  }
}
