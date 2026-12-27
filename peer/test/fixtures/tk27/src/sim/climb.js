// Vaults and climbs: which one an obstacle asks for, whether the body fits all the way, and the path it takes. Pure numbers, shared by client and server.
import { clear } from './world.js'
import { far2 } from './far.js'
// kinds of climb (state field mk): over low cover at speed, up onto something chest-high, up a tall edge with both hands and the gun put away
export const VAULT = 1, MANTLE = 2, CLIMB = 3
export const CT = {
  tall: 1.28,                                      // a rise above this (from the feet at the moment of the grab) is a climb
  ready: [0, 0.1, 0.14, 0.26],                     // seconds until the gun is up again after each kind
  low: 1.15, ahead: 0.85,                          // highest cover vaulted from a stride away, and how long that stride is
  over: 0.55,                                      // share of a climb spent below the edge: until then the player can let go
  exit: 3.4,                                       // speed over the edge after a climb
}
export const kindOf = (h, quick) => h > CT.tall ? CLIMB : quick > 0.3 && h <= CT.low ? VAULT : MANTLE
export const timeOf = (kind, h, quick, t) => { const low = t.mantleTime * (0.55 + 0.45 * Math.min(1, h / 1.6)); return kind === VAULT ? low * (1 - t.vault * quick) : kind === MANTLE ? low * 1.45 * (1 - t.vault * quick) : 0.32 + 0.25 * h }

// inside the playable area?
export function within(E, x, z) {
  if (!E) return true; if (x < E.x0 || x > E.x1 || z < E.z0 || z > E.z1) return false; const R = E.ring; if (!R) return true; let inn = false
  for (let i = 0, j = R.length - 1; i < R.length; j = i++) { const [ax, az] = R[j], [bx, bz] = R[i]; if ((az > z) !== (bz > z) && x < (bx - ax) * (z - az) / (bz - az) + ax) inn = !inn }
  return inn
}
// Does a hunched body fit all along the way: to the wall, straight up beside it, then over the edge? Steps are far shorter than the body is wide, so no wall, floor or
// railing can be skipped. hang: how far it moves towards the wall first.
const R = 0.26, H = 0.75, STEP = 0.2
export function passable(world, x, y, z, dx, dz, hang, to) {
  const l = far2(to.x - x, to.z - z), top = to.y + 0.1
  world.gather(x + dx * l / 2, y, z + dz * l / 2, l / 2 + 0.45, 0.1, to.y - y + H + 0.3)
  const hx = x + dx * hang, hz = z + dz * hang
  for (let n = Math.ceil(hang / STEP), i = 0; i <= n; i++) { const k = n ? i / n : 0; if (!clear(world, x + (hx - x) * k, y + 0.03, z + (hz - z) * k, R, H)) return false }
  for (let n = Math.ceil((top - y) / STEP), i = 1; i <= n; i++) if (!clear(world, hx, y + (top - y) * i / n, hz, R, H)) return false
  for (let n = Math.ceil((l - hang) / STEP), i = 1; i <= n; i++) { const k = i / n; if (!clear(world, hx + (to.x - hx) * k, top, hz + (to.z - hz) * k, R, H)) return false }
  return true
}
