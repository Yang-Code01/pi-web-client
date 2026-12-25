// The launcher's round can skip off what it hits. Server and client decide alike: the chance comes from a fixed hash of shooter and shot number.
// g.nb holds all of it (sent with the gun): ((shooter * 256 + shot) * 2 + snow) * 4 + bounces so far
import { matterOf } from './matter.js'

export const SKIP = { most: 3, square: 0.08, flat: 0.82, hard: 4, back: 0.45, keep: 0.7 }          // hard: m/s into a surface that still sets off a round which has bounced
const F = Math.fround, NONE = new Set(['edge', 'glass', 'lamp', 'plastic', 'plaster board']), TOP = new Set(['steel', 'concrete', 'asphalt'])
export const hardness = q => q.soft || NONE.has(q.name) ? 0 : TOP.has(q.name) ? 1 : 0.65
export const chance = (h, sine) => h * (SKIP.square + SKIP.flat * (1 - Math.min(1, Math.max(0, sine))))          // sine: of the angle to the surface, 1 is square on
export const launchWord = (who, shot, snow) => ((who & 255) * 256 + (shot & 255)) * 8 + (snow ? 4 : 0)
export function roll(nb) {
  let h = Math.imul((nb >>> 3) * 4 + (nb & 3) + 1, 0x9e3779b1); h = Math.imul(h ^ h >>> 15, 0x85ebca6b); h = Math.imul(h ^ h >>> 13, 0xc2b2ae35)
  return ((h ^ h >>> 16) >>> 0) / 4294967296
}

// The round at g.nx.. has met face `hit` with normal n at v m/s. True: it goes on (velocity turned), false: it goes off
export function skip(g, world, n, hit, v, dt) {
  const into = -(g.ux * n[0] + g.uy * n[1] + g.uz * n[2]), q = matterOf(world.mat?.[hit] ?? 0), b = g.nb & 3
  const turn = (back, keep) => { g.ux = F((g.ux + n[0] * into) * keep + n[0] * into * back); g.uy = F((g.uy + n[1] * into) * keep + n[1] * into * back); g.uz = F((g.uz + n[2] * into) * keep + n[2] * into * back) }
  if (b && into < SKIP.hard) {          // it has bounced and only brushes or drops on this: it tumbles on until the fuse is through
    if (into < 0.6) turn(0, Math.max(0, 1 - (q.soft ? 8 : 2.5) * dt)); else turn(q.soft ? 0.15 : 0.35, q.soft ? 0.5 : 0.8)
    return true
  }
  const h = hardness(q)
  if (b >= SKIP.most || !h || (g.nb & 4) && n[1] > 0.7 && world.ray(g.nx, g.ny + 0.05, g.nz, 0, 1, 0, 30) >= 30) return false          // snow lies on whatever is under open sky
  if (roll(g.nb) >= chance(h, into / v)) return false
  turn(SKIP.back, SKIP.keep); g.nb++
  g.skipped = { at: [g.nx, g.ny, g.nz], n: [n[0], n[1], n[2]], metal: q.dust === 'metal', into }          // for the eye and the ear (game.js), not part of the state
  return true
}
