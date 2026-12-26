// Ladders one can climb: where they are, how one gets on, up, down and off. Pure numbers, shared by client and server.
// Found in the maps by tools/ladders.mjs (short level bars above one another); test/ladders.test.mjs checks that every one is still there and leads somewhere.
// x, z: middle of the rungs   nx, nz: towards the climber   y0: lowest rung, gap: between rungs, n: how many   top: height of the ground one steps onto, in: how far behind the rungs   low: feet never below this (water)
import { DT } from './world.js'
import { handOver, holds } from './wounds.js'
import { CLIMB, CT } from './climb.js'
import { far2 } from './far.js'
const L = (x, z, nx, nz, y0, gap, n, top, into, low = -99) => { const l = far2(nx, nz); return { x, z, nx: nx / l, nz: nz / l, y0, gap, n, top, in: into, low } }
export const LADDERS = {
  switchyard: [
    ...[[44.12, 23.4, 1], [55.88, 23.4, -1], [44.12, -12.6, 1], [55.88, -12.6, -1]].map(([x, z, d]) => L(x, z, d, 0, -1.9, 0.28, 8, 0.1, 0.5, -1.4)),          // both quays, out of the water
    L(4.47, 7.75, -0.499, -0.866, -0.95, 0.24, 5, 0.08, 0.5), L(-4.2, -7.9, 0.47, 0.88, -0.95, 0.24, 5, 0.08, 0.5),          // the turntable's pit
    L(25.63, -12.09, 0.41, 0.91, 0.85, 0.27, 9, 4.03, 0.66), L(35.87, -17.53, 0.41, 0.91, 0.85, 0.27, 9, 4.03, 0.7),          // tank wagons
  ],
  stadt: [L(-106, 145.52, -0.06, 1, 5.36, 0.42, 6, 7.9, 0.95), L(-93, 145.46, 0.06, 1, 5.36, 0.42, 6, 7.9, 0.95), L(-67, 145.35, 0.06, 1, 5.36, 0.42, 6, 7.9, 0.95), L(-54, 145.31, -0.06, 1, 5.36, 0.42, 6, 7.9, 0.95)],          // tank wagons in the sidings
  london: [L(60.71, 369.91, 0.993, 0.115, 51.80, 0.3117, 30, 60.90, 0.45, 51.2), L(61.49, 363.20, 0.993, 0.115, 39.25, 0.3047, 41, 51.50, 0.45, 38.6), L(60.71, 369.91, 0.993, 0.115, 21.25, 0.3041, 59, 38.95, 0.45, 20.6), L(61.49, 363.20, 0.993, 0.115, 0.85, 0.3036, 67, 20.95, 0.45, 0.2)],          // Elizabeth Tower, ground to lantern
  ludwigsburg: [L(-40.71, 144.76, -0.27, -0.96, -2.61, 0.33, 39, 9.83, 0.85), L(-47.81, 143.51, -0.27, -0.96, -2.71, 0.33, 36, 8.66, 0.7), L(-43.06, 147.34, -0.41, -0.91, -2.6, 0.33, 28, 6.54, 1.05)],          // the silos of the Franck works: one from the street, two from the roof
}
export const LT = {
  off: 0.40,                                       // middle of the body in front of the rungs
  up: 2.0, quick: 2.7, down: 2.7, accel: 16,       // m/s; quick: with the sprint key
  reach: 1.25,                                     // the feet are this far below the top (or the last rung) when the hands go over the edge
  side: 0.30, near: 0.56,                          // how far beside and in front of the rungs one gets hold
  again: 0.35, jump: [2.8, 2.6, 2.0],              // seconds until the next hold after letting go; jump off: away, to the side, up
}
const F = Math.fround
export const laddersOf = world => world.ladders || LADDERS[world.map] || null
// feet height from which it goes over the top
export const lastStep = l => Math.min(l.top, l.y0 + l.gap * (l.n - 1) + 0.12) - LT.reach
// the ladder somebody else is on: the nearest one
export function ladderNear(world, x, y, z) { let best = null, d = 1.2; for (const l of laddersOf(world) || []) { const q = far2(l.x - x, l.z - z); if (q < d && y < l.top + 0.5) { d = q; best = l } } return best }

const FWD = 1, BACK = 2, LEFT = 4, RIGHT = 8, JUMP = 16, CROUCH = 32, AIM = 128, SPRINT = 2048          // BTN of move.js, which imports this file
// Walking against a ladder takes hold of it; so does falling past one with the face to it. True when it did
export function takeLadder(s, b, sy, cy, world, ev) {
  const all = laddersOf(world); if (!all || s.lw > 0 || s.shape || !holds(s.inj) || b & (AIM | CROUCH) || !(b & (FWD | BACK)) || s.vy < -12) return false
  for (let i = 0; i < all.length; i++) {
    const l = all[i], x = s.x - l.x, z = s.z - l.z; if (x > 1 || x < -1 || z > 1 || z < -1) continue
    const a = x * l.nx + z * l.nz, side = x * l.nz - z * l.nx, facing = sy * l.nx + cy * l.nz; if (a < 0.04 || a > LT.near || Math.abs(side) > LT.side || facing < 0.6) continue
    const back = !(b & FWD); if (back && s.ground || s.y < l.low - 0.3 || s.y > l.top + (back ? 0.1 : -0.6)) continue
    if (!s.ground && s.vy > 3) continue                                     // still flying up past it
    s.lad = i + 1; s.vx = s.vz = 0; s.vy = Math.max(-2, Math.min(1, s.vy)); s.ground = s.slide = s.spr = s.arm = s.coy = s.air = 0; s.buf = b & JUMP ? -1 : 0; s.grab = 0; ev?.push('ladder'); return true
  }
  return false
}
// one tick on a ladder. b: buttons, pressed: those that went down just now. Leaves with s.lad = 0
export function onLadder(s, b, pressed, sy, cy, world, ev) {
  const l = laddersOf(world)?.[s.lad - 1]; if (!l) { s.lad = 0; return }
  const f = (b & FWD ? 1 : 0) - (b & BACK ? 1 : 0), g = (b & RIGHT ? 1 : 0) - (b & LEFT ? 1 : 0), wx = -sy * f + cy * g, wz = -cy * f - sy * g, away = wx * l.nx + wz * l.nz
  s.out = CT.ready[CLIMB]; s.mk = CLIMB; s.ground = s.slide = s.spr = s.air = s.coy = 0; s.wt = 0
  const off = (vx, vy, vz, ground = 0) => { s.lad = 0; s.lw = LT.again; s.vx = vx; s.vy = vy; s.vz = vz; s.ground = ground; s.air = ground ? 0 : 0.1; s.buf = b & JUMP ? -1 : 0; ev?.push('letgo') }
  if (!holds(s.inj)) return off(l.nx, 0, l.nz)          // shot off it: a leg or an arm is gone
  if (pressed & JUMP) { const q = Math.max(-1, Math.min(1, wx * l.nz - wz * l.nx)) * LT.jump[1]; return off(l.nx * LT.jump[0] + l.nz * q, LT.jump[2], l.nz * LT.jump[0] - l.nx * q) }
  if (pressed & CROUCH) return off(l.nx, 0, l.nz)
  // the floor under it, and whether there is anything in the way of the head
  const h = world.ray(s.x, s.y + 0.6, s.z, 0, -1, 0, 1.2), floor = h < 1.2 ? s.y + 0.6 - h : -1e3, last = Math.max(lastStep(l), floor); let y = s.y
  if (f <= 0 && y <= floor + 0.03 || f > 0 && away > 0.7 && y <= floor + 0.03) { s.y = Math.max(y, floor); return off(0, 0, 0, 1) }          // back on the ground
  if (f > 0 && y >= last - 1e-3) {                                          // over the top: the same way as any other edge (climb.js)
    const rise = l.top - y; s.lad = 0; s.lw = 0; s.mk = CLIMB; s.mh = Math.max(0, (s.x - l.x) * l.nx + (s.z - l.z) * l.nz - LT.off + 0.04); s.md = s.mt = 0.32 + 0.25 * Math.max(1, rise); s.vx = s.vz = 0; s.vy = 0.9; s.m0x = s.x; s.m0y = y; s.m0z = s.z; s.m1x = l.x - l.nx * l.in; s.m1y = l.top + 0.02; s.m1z = l.z - l.nz * l.in; s.mv = 1.8; ev?.push('mantle'); return
  }
  let want = f > 0 ? b & SPRINT ? LT.quick : LT.up : f < 0 ? -LT.down : 0; if (y > last + 0.02 && f <= 0) want = -LT.down          // taken from above: down until both hands have a rung
  if (want > 0 && world.ray(s.x, y + 1, s.z, 0, 1, 0, 0.8) < 0.8) want = 0
  want *= handOver(s.inj); const d = LT.accel * DT; s.vy += Math.max(-d, Math.min(d, want - s.vy)); y += s.vy * DT
  if (y > last && s.vy > 0) y = last; const min = Math.max(floor, l.low); if (y < min && s.vy <= 0) { y = Math.max(min, Math.min(s.y, y + 3 * DT)); s.vy = 0 }
  s.y = y; const tx = l.x + l.nx * LT.off - s.x, tz = l.z + l.nz * LT.off - s.z, t = far2(tx, tz), k = t > 3.2 * DT ? 3.2 * DT / t : 1; s.x += tx * k; s.z += tz * k; s.vx = s.vz = 0
}
