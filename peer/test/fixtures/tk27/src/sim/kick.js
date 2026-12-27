// What a shot does to the shooter's own movement: it slows him for a moment and pushes him against the line of fire. Shared by client and server, part of the 120 Hz step, so both ends count the same.
// How much is the gun's business: `slow` (share of the speed taken away while it fires) and `shove` (metres per second at the shoulder) in WEAPONS (rules.js). What the body shows of it: src/motion/recoil.js.
// s.slow: that share, s.slot: seconds until it is over; s.kx, s.kz: the push. The push is a speed of its own beside vx, vz: it dies down by itself, so nobody gains pace by firing backwards.
import { DT } from './world.js'
export const KICK = {
  hold: 0.1, fade: 0.12, more: 0.6,          // seconds the slowing stays full after a shot (just longer than between two rounds of any automatic), then fades: that long, and longer the heavier the gun
  foot: 0.09, slide: 0.16, air: 0.3,         // how long a push lasts (time constant): boots on the ground, sliding, with nothing to stand on
  grip: 0.25, low: 0.6,                      // a man who stands still takes this much without moving, so automatic fire never walks him backwards; crouched he is moved less
  free: 0.45,                                // no floor within this below the middle of the body: the push alone does not carry him there
}
const E = [KICK.foot, KICK.slide, KICK.air].map(t => Math.exp(-DT / t))
const lasts = slow => KICK.fade + KICK.more * slow
// what is left of the speed right now: multiply
export function paceOf(s) { if (!(s.slot > 0)) return 1; const k = Math.min(1, s.slot / lasts(s.slow)); return 1 - s.slow * k * k * (3 - 2 * k) }
// a round has left the barrel of w, fired along yaw and pitch
export function kicked(s, w, yaw, pitch) {
  if (w.slow) { if (!(s.slot > 0) || w.slow > s.slow) s.slow = w.slow; s.slot = Math.max(s.slot, KICK.hold + lasts(w.slow)) }
  if (!w.shove || s.mt > 0 || s.lad > 0) return
  let k = w.shove * Math.cos(pitch); if (s.ground && !s.slide) { if (s.duck > 0) k *= KICK.low; if (Math.hypot(s.vx, s.vz) < 0.5) k = Math.max(0, k - KICK.grip) }
  s.kx += Math.sin(yaw) * k; s.kz += Math.cos(yaw) * k
}
// one tick, at the start of the step
export function kickStep(s) {
  if (s.slot > 0 && (s.slot = Math.max(0, s.slot - DT)) === 0) s.slow = 0
  if (!s.kx && !s.kz) return
  const e = E[s.ground ? s.slide ? 1 : 0 : 2]; s.kx *= e; s.kz *= e
  if (s.mt > 0 || s.lad > 0 || s.kx * s.kx + s.kz * s.kz < 1e-4) s.kx = s.kz = 0
}
// on the ground: may the push carry him to (x, z)? Never over an edge
export const footing = (world, x, y, z) => world.ray(x, y + 0.3, z, 0, -1, 0, 0.3 + KICK.free) < 0.3 + KICK.free
