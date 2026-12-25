/**
 * 原版门与玻璃同步：复用 `world.fix`（Fixtures）的碰撞与开合推进，广播文本消息给房内各条 lane。
 * 所有索引一律用 `F.doors` / `F.panes` 的数组下标（原版构造 Fixtures 时 `d.i`/`q.i` 即数组下标）。
 */
import type { DoorInfo, SimApi, SimWorld } from "./simmod.ts";
import type { Tk27Lane, Tk27Player } from "./room-types.ts";

export interface DoorBridge {
  world: SimWorld;
  base: SimWorld;
  sim: SimApi;
  players: Iterable<Tk27Player>;
  lanes: Iterable<Tk27Lane>;
  broadcast: (msg: Record<string, unknown>) => void;
}

const BTN_USE = 32768;

export function fullFixState(world: SimWorld): Record<string, unknown> {
  const F = world.fix;
  if (!F) return { t: "fix", d: [], p: [], g: [] };
  const d: [number, number, number, number][] = F.doors.map((x) => [x.i, x.goal, x.side, Number(x.p.toFixed(3))]);
  const p: number[] = [];
  for (let i = 0; i < F.panes.length; i++) if (F.panes[i].broken) p.push(i);
  const g: number[] = [];
  for (let i = 0; i < F.doors.length; i++) if (F.doors[i].mat === "glass" && F.doors[i].broken) g.push(i);
  return { t: "fix", d, p, g };
}

function doorMsg(e: DoorInfo, how: string, by: number, rest?: boolean): Record<string, unknown> {
  return rest
    ? { t: "door", i: e.i, to: e.goal, side: e.side, how, by, rest: 1 }
    : { t: "door", i: e.i, to: e.goal, side: e.side, how, by };
}

function pushDoor(bridge: DoorBridge, e: DoorInfo, how: string, by: number, rest?: boolean): void {
  e.how = how;
  e.rate = bridge.sim.autodoor.AUTO.rate[how] ?? 1;
  bridge.broadcast(doorMsg(e, how, by, rest));
}

export function toggleDoor(bridge: DoorBridge, d: DoorInfo, x: number, z: number, how: string, by: number): void {
  const F = bridge.world.fix;
  if (!F) return;
  for (const e of F.toggle(d, x, z)) pushDoor(bridge, e, how, by);
}

/** 客户端 fixtures.js `text` 契约：`m.d !== undefined` 查 `F.doors[m.d]`（玻璃门），`m.i` 查 `F.panes`（玻璃块）。 */
export function smashGlassAt(
  bridge: DoorBridge,
  kind: "pane" | "door",
  index: number,
  at: number[],
  vel: number[],
  how = "shot",
): Record<string, unknown> | null {
  const F = bridge.world.fix;
  if (!F) return null;
  if (kind === "door") {
    const d = F.doors[index];
    if (!d || d.broken || !F.smash(d)) return null;
    return { t: "pane", d: index, at, v: vel, how };
  }
  const q = F.panes[index];
  if (!q || q.broken || !F.smash(q)) return null;
  return { t: "pane", i: index, at, v: vel, how };
}

function stepPlayerDoors(
  bridge: DoorBridge,
  p: Tk27Player,
  wanted: DoorInfo[],
  wantedBy: Map<DoorInfo, Tk27Player>,
): void {
  const F = bridge.world.fix;
  if (!F || !p.alive || p.offlineAt) return;
  if (p.lastB & BTN_USE) {
    if (!p.useWas) {
      const eye = bridge.sim.rules.eyePos([0, 0, 0], p.s);
      const pk = F.pick(p.s, eye, p.yaw, p.pitch, bridge.base);
      if (pk?.door) toggleDoor(bridge, pk.door, p.s.x, p.s.z, "push", p.id);
    }
    p.useWas = true;
  } else {
    p.useWas = false;
  }
  const auto = bridge.sim.autodoor.calls(F, p.s, p.lastB, p.yaw, bridge.base, []);
  for (const d of auto) {
    if (d.goal !== 1 && !wantedBy.has(d)) {
      wantedBy.set(d, p);
      wanted.push(d);
    }
  }
}

/** 每 tick 推进门开合、玩家自动推门与 F（USE）手动开门。 */
export function stepDoors(bridge: DoorBridge): void {
  const F = bridge.world.fix;
  if (!F) return;
  const players = [...bridge.players];
  const bodies = players.filter((p) => p.alive).map((p) => p.s);
  F.step(bodies, (d) => pushDoor(bridge, d, d.how ?? "push", 0, true));

  const wanted: DoorInfo[] = [];
  const wantedBy = new Map<DoorInfo, Tk27Player>();
  for (const p of players) stepPlayerDoors(bridge, p, wanted, wantedBy);
  for (const d of wanted) {
    const opener = wantedBy.get(d);
    if (!opener) continue;
    toggleDoor(bridge, d, opener.s.x, opener.s.z, bridge.sim.autodoor.manner(d, opener.s), opener.id);
  }
}
