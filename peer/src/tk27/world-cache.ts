/**
 * 地图碰撞世界与出生点：复用原版 parseTKM / roomFiles / blockMesh / fit。
 * 同一张图共享 base，但每个房间独立 fit（各自门/玻璃状态互不污染）。
 */
import { fetchAssetBytes } from "./assets.ts";
import { loadSim } from "./simmod.ts";
import type { SimApi, SimWorld } from "./simmod.ts";

export interface SpawnPoint {
  x: number;
  y: number;
  z: number;
  yaw: number;
}

export interface PreparedMap {
  map: string;
  name: string;
  base: SimWorld;
  bounds: { x0: number; x1: number; z0: number; z1: number; low?: number };
  blocks: number[][];
  water: { x0?: number; x1?: number; below?: number } | null;
  top?: ((z: number) => number) | null;
  deep?: { x?: number; y?: number } | null;
  fixturesJson: unknown;
  spawns: SpawnPoint[];
}

const mapCache = new Map<string, Promise<PreparedMap>>();
let cachedSim: SimApi | null = null;

function toBuf(b: Uint8Array): ArrayBuffer {
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

function resp(bytes: Uint8Array | null): Response | null {
  if (!bytes) return null;
  const copy = Uint8Array.from(bytes);
  return {
    json: () => Promise.resolve(JSON.parse(Buffer.from(copy).toString("utf8")) as unknown),
    arrayBuffer: () => Promise.resolve(copy.buffer.slice(copy.byteOffset, copy.byteOffset + copy.byteLength)),
  } as unknown as Response;
}

/** 1m 网格下地面可站立且四周净空：用原版物理沉降 30 tick 验证。 */
function groundAt(sim: SimApi, world: SimWorld, x: number, z: number, nearY: number): number | null {
  const cls = sim.rules.CLASSES.vanguard;
  const top = nearY + 1.8;
  const span = 5.5;
  const d = world.ray(x, top, z, 0, -1, 0, span);
  if (d >= span - 0.01) return null;
  const y = top - d;
  if (y - nearY > 0.45 || y - nearY < -1.6) return null;
  const st = sim.move.spawnState(x, y + 0.05, z);
  const g = sim.rules.newGun(cls);
  const cmd = { b: 0, yaw: 0, pitch: 0 };
  const ev: unknown[] = [];
  for (let i = 0; i < 30; i++) sim.rules.playTick(st, g, cmd, cls, world, ev, null, 0);
  if (!st.ground) return null;
  if (Math.abs(st.x - x) > 0.35 || Math.abs(st.z - z) > 0.35 || st.y < y - 2.0 || st.y > y + 0.8) return null;
  for (const [ox, oz] of [
    [0.32, 0],
    [-0.32, 0],
    [0, 0.32],
    [0, -0.32],
  ]) {
    if (world.ray(x, st.y + 0.3, z, ox / 0.32, 0, oz / 0.32, 0.32) < 0.32) return null;
  }
  return st.y;
}

/** 相邻两格之间人可通行：台阶 <=0.45m、下落 <=1.6m，腰部与肩部水平射线均无遮挡。 */
function passable(world: SimWorld, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): boolean {
  const dx = x1 - x0;
  const dz = z1 - z0;
  const len = Math.hypot(dx, dz);
  if (len < 0.05) return true;
  if (y1 - y0 > 0.45 || y0 - y1 > 1.6) return false;
  const ux = dx / len;
  const uz = dz / len;
  return (
    world.ray(x0, y0 + 0.35, z0, ux, 0, uz, len) >= len - 0.1 &&
    world.ray(x0, y0 + 1.2, z0, ux, 0, uz, len) >= len - 0.1
  );
}

const NEIGHBORS: readonly (readonly [number, number])[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, 1],
  [-1, 1],
  [1, -1],
  [-1, -1],
];

interface Cell {
  x: number;
  y: number;
  z: number;
}

/** 从官方 `meta.start`（地面路径图生长起点）做 8 邻接 BFS 洪泛，得到主地面连通分量，杜绝出生在不同高台/集装箱顶互不相见。 */
function inPlayArea(b: SimWorld["bounds"] | undefined, x: number, z: number): boolean {
  if (!b) return true;
  return x > b.x0 + 5 && x < b.x1 - 5 && z > b.z0 + 5 && z < b.z1 - 5;
}

function floodCells(sim: SimApi, world: SimWorld, meta: { start: number[]; bounds: SimWorld["bounds"] }): Cell[] {
  const start = meta.start;
  const gx = Math.round(start[0] ?? 0);
  const gz = Math.round(start[2] ?? 0);
  const sy = groundAt(sim, world, gx, gz, (start[1] ?? 0) + 1.5) ?? start[1] ?? 0;
  const seen = new Map<string, number>([[`${gx},${gz}`, sy]]);
  const queue: (readonly [number, number])[] = [[gx, gz]];
  const cells: Cell[] = [{ x: gx, y: sy, z: gz }];
  for (let qi = 0; qi < queue.length && qi < 12000; qi++) {
    const [cx, cz] = queue[qi];
    const cy = seen.get(`${cx},${cz}`) ?? sy;
    for (const [dx, dz] of NEIGHBORS) {
      const nx = cx + dx;
      const nz = cz + dz;
      const key = `${nx},${nz}`;
      if (seen.has(key) || !inPlayArea(meta.bounds, nx, nz)) continue;
      const ny = groundAt(sim, world, nx, nz, cy);
      if (ny === null || !passable(world, cx, cy, cz, nx, ny, nz)) continue;
      seen.set(key, ny);
      queue.push([nx, nz]);
      cells.push({ x: nx, y: ny, z: nz });
    }
  }
  return cells;
}

/** 最远点贪心挑 28 个间距尽量大的出生点（全部落在同一主连通分量里）。 */
function pickSpawns(sim: SimApi, world: SimWorld, meta: { start: number[]; bounds: SimWorld["bounds"] }): SpawnPoint[] {
  const cells = floodCells(sim, world, meta);
  const chosen: Cell[] = [];
  if (cells.length) chosen.push(cells[0]);
  while (chosen.length < 28 && cells.length > chosen.length) {
    let best: Cell | null = null;
    let bestScore = -1;
    for (const c of cells) {
      let minD2 = Infinity;
      for (const p of chosen) {
        const d2 = (c.x - p.x) ** 2 + (c.z - p.z) ** 2 + ((c.y - p.y) * 2) ** 2;
        if (d2 < minD2) minD2 = d2;
      }
      if (minD2 > bestScore) {
        bestScore = minD2;
        best = c;
      }
    }
    if (!best) break;
    chosen.push(best);
  }
  const [sx, , sz] = meta.start;
  const out: SpawnPoint[] = chosen.map((c) => ({
    x: c.x,
    y: c.y,
    z: c.z,
    yaw: Math.atan2(-(sx - c.x), -(sz - c.z)),
  }));
  if (!out.length) out.push({ x: meta.start[0] ?? 0, y: (meta.start[1] ?? 0) + 0.2, z: meta.start[2] ?? 0, yaw: 0 });
  return out;
}

export async function prepareMap(map: string): Promise<PreparedMap> {
  let p = mapCache.get(map);
  if (!p) {
    p = (async () => {
      const sim = await loadSim();
      cachedSim = sim;
      const meta = sim.maps.MAPS[map];
      if (!meta) throw new Error(`不支持的地图: ${map}`);
      const bin = await fetchAssetBytes(`public/models/${map}.bin`);
      if (!bin) throw new Error(`地图模型拉取失败: ${map}.bin`);
      const fixturesRaw = await fetchAssetBytes(`public/models/${map}.fixtures.json`);
      let fixturesJson: unknown = { doors: [], panes: [] };
      if (fixturesRaw) {
        try {
          fixturesJson = JSON.parse(Buffer.from(fixturesRaw).toString("utf8"));
        } catch {
          fixturesJson = { doors: [], panes: [] };
        }
      }
      const { list, solids } = await sim.roomfiles.roomFiles(
        async (rel) => resp(await fetchAssetBytes("public/" + rel)),
        map,
      );
      const meshes = [...sim.tkm.parseTKM(toBuf(bin)), ...solids];
      const free = sim.fixtures.freeBlocks(meta.blocks || [], list);
      if (free.length) meshes.push(sim.world.blockMesh(free));
      const base = new sim.world.World(meshes);
      base.map = map;
      base.bounds = meta.bounds;
      const probe = sim.fixtures.fit(base, fixturesJson);
      const spawns = pickSpawns(sim, probe, {
        start: meta.start,
        bounds: meta.bounds,
      });
      return {
        map,
        name: meta.name,
        base,
        bounds: meta.bounds,
        blocks: meta.blocks || [],
        water: meta.water ?? null,
        top: meta.top ?? null,
        deep: meta.deep ?? null,
        fixturesJson,
        spawns,
      };
    })();
    mapCache.set(map, p);
  }
  return p;
}

/** 为单个房间实例化独立的门/玻璃状态。 */
export function instantiateRoomWorld(pm: PreparedMap, sim: SimApi): SimWorld {
  void cachedSim;
  return sim.fixtures.fit(pm.base, pm.fixturesJson);
}
