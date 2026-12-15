/**
 * 中八单机 AI：三档难度 + 自适应升降档；确定性（同一 seed 同一局面同一选择）。
 * 只读 snapshot，不接触表格内部状态。
 */
import { PHYSICS, POCKETS, deterministicRandom, simulateShot, type BallState, type ShotParams } from "./physics.ts";
import type { BilliardsGroup, BilliardsSnapshot } from "./table.ts";

export type AiDifficulty = 0 | 1 | 2;

export interface AiShotChoice {
  params: ShotParams;
  place?: { x: number; z: number };
}

export interface AiSnapshot {
  turn: 0 | 1;
  balls: BallState[];
  groups: [BilliardsGroup | null, BilliardsGroup | null];
  ballInHand: boolean;
  rev: number;
}

const R = PHYSICS.R;
const TWO_R = 2 * R;
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

/** 最近 10 局胜率 >60% 升一档、<30% 降一档，范围 0..2。 */
export function nextDifficulty(cur: number, recent: ("win" | "loss")[]): AiDifficulty {
  const last = recent.slice(-10);
  const c = clamp(cur, 0, 2);
  if (last.length === 0) return Math.round(c) as AiDifficulty;
  const wins = last.filter((r) => r === "win").length;
  const rate = wins / last.length;
  if (rate > 0.6) return clamp(c + 1, 0, 2) as AiDifficulty;
  if (rate < 0.3) return clamp(c - 1, 0, 2) as AiDifficulty;
  return clamp(c, 0, 2) as AiDifficulty;
}

const isSolid = (n: number): boolean => n >= 1 && n <= 7;
const isStripe = (n: number): boolean => n >= 9 && n <= 15;

function targetNums(snap: AiSnapshot): number[] {
  const seat = snap.turn;
  const group = snap.groups[seat];
  const active = snap.balls.filter((b) => !b.pocketed);
  const ofGroup = (g: BilliardsGroup): number[] =>
    active.filter((b) => (g === "solid" ? isSolid(b.num) : isStripe(b.num))).map((b) => b.num);
  if (group === "solid" || group === "stripe") {
    const list = ofGroup(group);
    if (list.length > 0) return list;
    return active.some((b) => b.num === 8) ? [8] : [];
  }
  const colors = active.filter((b) => isSolid(b.num) || isStripe(b.num)).map((b) => b.num);
  if (colors.length > 0) return colors;
  return active.some((b) => b.num === 8) ? [8] : [];
}

function segmentDistance(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const len2 = dx * dx + dz * dz;
  if (len2 < 1e-12) return Math.hypot(px - ax, pz - az);
  const t = clamp(((px - ax) * dx + (pz - az) * dz) / len2, 0, 1);
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
}

function pathClear(
  balls: BallState[],
  ax: number,
  az: number,
  bx: number,
  bz: number,
  ignore: Set<number>,
  margin = 0.0015,
): boolean {
  for (const b of balls) {
    if (b.pocketed || ignore.has(b.num)) continue;
    if (segmentDistance(b.x, b.z, ax, az, bx, bz) < TWO_R - margin) return false;
  }
  return true;
}

function insideTable(x: number, z: number, margin = 0.001): boolean {
  if (Math.abs(x) > PHYSICS.X_MAX - margin || Math.abs(z) > PHYSICS.Z_MAX - margin) return false;
  for (const p of POCKETS) {
    if (Math.hypot(x - p.x, z - p.z) < PHYSICS.POCKET_R + 0.01) return false;
  }
  return true;
}

function validPlacement(balls: BallState[], x: number, z: number): boolean {
  if (!insideTable(x, z)) return false;
  for (const b of balls) {
    if (b.pocketed || b.num === 0) continue;
    if (Math.hypot(x - b.x, z - b.z) < TWO_R + 0.002) return false;
  }
  return true;
}

function withCueAt(balls: BallState[], x: number, z: number): BallState[] {
  return balls.map((b) =>
    b.num === 0 ? { ...b, x, z, y: R, pocketed: false, vx: 0, vy: 0, vz: 0, wx: 0, wy: 0, wz: 0, swerve: 0 } : { ...b },
  );
}

function potParams(
  cueX: number,
  cueZ: number,
  tx: number,
  tz: number,
  px: number,
  pz: number,
  difficulty: AiDifficulty,
): {
  params: ShotParams;
  distCG: number;
  distTP: number;
} | null {
  const pdx = px - tx;
  const pdz = pz - tz;
  const distTP = Math.hypot(pdx, pdz);
  if (distTP < 1e-4) return null;
  const dirX = pdx / distTP;
  const dirZ = pdz / distTP;
  const gx = tx - dirX * TWO_R;
  const gz = tz - dirZ * TWO_R;
  if (!insideTable(gx, gz, -0.02)) return null;
  const cgx = gx - cueX;
  const cgz = gz - cueZ;
  const distCG = Math.hypot(cgx, cgz);
  if (distCG < 0.06) return null;
  const ux = cgx / distCG;
  const uz = cgz / distCG;
  // 来球方向必须有一部分沿“目标球→袋口”方向，否则只是擦过
  if (ux * dirX + uz * dirZ < 0.25) return null;
  const aim = Math.atan2(cgz, cgx);
  const power = clamp(0.24 + 0.16 * (distCG + distTP) + 0.025 * difficulty, 0.24, 0.95);
  return { params: { aim, power, spinX: 0, spinY: 0, elevation: 0 }, distCG, distTP };
}

function noisyParams(p: ShotParams, difficulty: AiDifficulty, rng: () => number): ShotParams {
  const aimNoise = difficulty === 2 ? 0.002 : difficulty === 1 ? 0.012 : 0.03;
  const powerNoise = difficulty === 2 ? 0.02 : difficulty === 1 ? 0.06 : 0.14;
  const da = (rng() * 2 - 1) * aimNoise;
  const pm = 1 + (rng() * 2 - 1) * powerNoise;
  return { ...p, aim: p.aim + da, power: clamp(p.power * pm, 0.2, 1) };
}

function shotSucceeds(
  balls: BallState[],
  params: ShotParams,
  target: number,
  requirePot: boolean,
  legalTargets: Set<number>,
): boolean {
  let res;
  try {
    res = simulateShot(balls, params);
  } catch {
    return false;
  }
  if (res.cuePotted || res.cueOffTable) return false;
  if (res.firstHit === null || !legalTargets.has(res.firstHit)) return false;
  if (requirePot) {
    if (res.firstHit !== target) return false;
    if (!res.pots.includes(target)) return false;
  }
  return true;
}

interface ShotCandidate {
  params: ShotParams;
  score: number;
  target: number;
}

function buildPotCandidates(
  balls: BallState[],
  cueX: number,
  cueZ: number,
  targets: number[],
  difficulty: AiDifficulty,
): ShotCandidate[] {
  const candidates: ShotCandidate[] = [];
  const clearSet = new Set<number>([0]);
  for (const tn of targets) {
    const tb = balls.find((b) => b.num === tn);
    if (!tb) continue;
    const ignore = new Set(clearSet).add(tn);
    for (const p of POCKETS) {
      const got = potParams(cueX, cueZ, tb.x, tb.z, p.x, p.z, difficulty);
      if (!got) continue;
      const ghostX = tb.x - ((p.x - tb.x) / got.distTP) * TWO_R;
      const ghostZ = tb.z - ((p.z - tb.z) / got.distTP) * TWO_R;
      if (!pathClear(balls, cueX, cueZ, ghostX, ghostZ, ignore)) continue;
      if (!pathClear(balls, tb.x, tb.z, p.x, p.z, ignore)) continue;
      // 高难度优先近而直的球
      candidates.push({ params: got.params, score: got.distCG + got.distTP, target: tn });
    }
  }
  return candidates.sort((a, b) => a.score - b.score);
}

function pickCandidateParams(
  c: ShotCandidate,
  balls: BallState[],
  legal: Set<number>,
  difficulty: AiDifficulty,
  rng: () => number,
): ShotParams | null {
  const params = difficulty === 2 ? c.params : noisyParams(c.params, difficulty, rng);
  if (shotSucceeds(balls, params, c.target, true, legal)) return params;
  if (difficulty === 2 && shotSucceeds(balls, c.params, c.target, true, legal)) return c.params;
  return null;
}

function tryFindShot(
  snap: AiSnapshot,
  cueX: number,
  cueZ: number,
  targets: number[],
  difficulty: AiDifficulty,
  rng: () => number,
  placement?: { x: number; z: number },
): AiShotChoice | null {
  const balls = placement ? withCueAt(snap.balls, cueX, cueZ) : snap.balls.map((b) => ({ ...b }));
  const legal = new Set(targets);
  const candidates = buildPotCandidates(balls, cueX, cueZ, targets, difficulty);
  for (const c of candidates) {
    if (difficulty === 0 && rng() > 0.45) continue;
    const params = pickCandidateParams(c, balls, legal, difficulty, rng);
    if (params) return placement ? { params, place: placement } : { params };
  }
  return null;
}

function safetyChoice(
  snap: AiSnapshot,
  cueX: number,
  cueZ: number,
  targets: number[],
  difficulty: AiDifficulty,
  rng: () => number,
  placement?: { x: number; z: number },
): AiShotChoice | null {
  const balls = placement ? withCueAt(snap.balls, cueX, cueZ) : snap.balls.map((b) => ({ ...b }));
  const legal = new Set(targets);
  const withAimNoise = (base: ShotParams): ShotParams => {
    const noise = difficulty === 2 ? 0.004 : difficulty === 1 ? 0.014 : 0.032;
    return { ...base, aim: base.aim + (rng() * 2 - 1) * noise };
  };
  const ordered = targets
    .map((tn) => {
      const tb = balls.find((b) => b.num === tn);
      if (!tb) return null;
      return { tn, tb, d: Math.hypot(tb.x - cueX, tb.z - cueZ) };
    })
    .filter((v): v is { tn: number; tb: BallState; d: number } => Boolean(v))
    .sort((a, b) => a.d - b.d);
  for (const item of ordered) {
    const base: ShotParams = {
      aim: Math.atan2(item.tb.z - cueZ, item.tb.x - cueX),
      power: clamp(0.3 + item.d * 0.15, 0.3, 0.72),
      spinX: 0,
      spinY: 0,
      elevation: 0,
    };
    const params = withAimNoise(base);
    if (shotSucceeds(balls, params, 0, false, legal)) {
      return placement ? { params, place: placement } : { params };
    }
    if (shotSucceeds(balls, base, 0, false, legal)) {
      return placement ? { params: base, place: placement } : { params: base };
    }
  }
  return null;
}

function fallbackPlacement(snap: AiSnapshot): { x: number; z: number } | null {
  const grid: { x: number; z: number }[] = [];
  for (let x = -PHYSICS.X_MAX + 0.05; x <= PHYSICS.X_MAX - 0.05; x += 0.1) {
    for (let z = -PHYSICS.Z_MAX + 0.05; z <= PHYSICS.Z_MAX - 0.05; z += 0.1) {
      grid.push({ x, z });
    }
  }
  grid.sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z));
  for (const g of grid) if (validPlacement(snap.balls, g.x, g.z)) return g;
  return null;
}

function chooseWithPlacement(
  snap: AiSnapshot,
  targets: number[],
  difficulty: AiDifficulty,
  rng: () => number,
): AiShotChoice {
  const active = snap.balls.filter((b) => !b.pocketed);
  const placements: { x: number; z: number }[] = [];
  for (const tn of targets) {
    const tb = active.find((b) => b.num === tn);
    if (!tb) continue;
    for (const p of POCKETS) {
      const dx = p.x - tb.x;
      const dz = p.z - tb.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 1e-4) continue;
      const dirX = dx / dist;
      const dirZ = dz / dist;
      const gx = tb.x - dirX * TWO_R;
      const gz = tb.z - dirZ * TWO_R;
      for (const back of [0.28, 0.42, 0.58, 0.78]) {
        const x = gx - dirX * back;
        const z = gz - dirZ * back;
        if (validPlacement(snap.balls, x, z)) placements.push({ x, z });
      }
    }
  }
  // 去重并优先靠近台心
  placements.sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z));
  const seen = new Set<string>();
  for (const place of placements) {
    const key = `${place.x.toFixed(2)},${place.z.toFixed(2)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const pot = tryFindShot(snap, place.x, place.z, targets, difficulty, rng, place);
    if (pot) return pot;
  }
  const place = fallbackPlacement(snap) ?? { x: -PHYSICS.L / 4, z: 0 };
  const safety = safetyChoice(snap, place.x, place.z, targets, difficulty, rng, place);
  if (safety) return safety;
  // 极端兜底：对着目标方向轻推
  const tb = active.find((b) => targets.includes(b.num));
  const aim = tb ? Math.atan2(tb.z - place.z, tb.x - place.x) : 0;
  return { place, params: { aim, power: 0.4, spinX: 0, spinY: 0, elevation: 0 } };
}

export function chooseAiShot(
  snapshot: AiSnapshot | BilliardsSnapshot,
  difficulty: number,
  seed: number | string,
): AiShotChoice {
  const snap: AiSnapshot = {
    turn: snapshot.turn,
    balls: snapshot.balls,
    groups: snapshot.groups,
    ballInHand: snapshot.ballInHand,
    rev: snapshot.rev,
  };
  const d = clamp(Math.round(difficulty), 0, 2) as AiDifficulty;
  const rng = deterministicRandom(`ai:${String(seed)}:${d}:${snap.rev}:${snap.balls.length}`);
  const targets = targetNums(snap);
  if (targets.length === 0) {
    return { params: { aim: 0, power: 0.3, spinX: 0, spinY: 0, elevation: 0 } };
  }
  const cue = snap.balls.find((b) => b.num === 0);
  if (snap.ballInHand || !cue || cue.pocketed) {
    return chooseWithPlacement(snap, targets, d, rng);
  }
  const pot = tryFindShot(snap, cue.x, cue.z, targets, d, rng);
  if (pot) return pot;
  const safety = safetyChoice(snap, cue.x, cue.z, targets, d, rng);
  if (safety) return safety;
  const tb = snap.balls.find((b) => b.num === targets[0]);
  const aim = tb ? Math.atan2(tb.z - cue.z, tb.x - cue.x) : 0;
  return { params: { aim, power: 0.45, spinX: 0, spinY: 0, elevation: 0 } };
}
