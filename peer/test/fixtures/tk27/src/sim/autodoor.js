// Doors that open by themselves. The same numbers on server and client (the client shows its own door at once, the server has the last word).
//  - A shop's sliding door (SLIDE) has a sensor: it parts for whoever stands or walks in front of it.
//  - Every other door is pushed: it opens for somebody who is on his way through it, just before he is there (the faster, the earlier).
//  - Both close again when nobody is near for a moment. Shut by hand (quietly), a door leaves the one who shut it alone.
import { BTN } from './move.js'
import { far2 } from './far.js'
// glass entrances of shops and halls in the new Bietigheim: door id -> the side its leaf runs on (the inside), sign of the normal (-dz, dx)
export const SLIDE = { lidl_a: -1, lidl_b: 1, mcd_a: -1, post_a0: -1, post_a1: 1, bhf_0: -1, bhf_1: -1, bhf_2: -1, bhf_rz: -1, apo: -1, auto_a0: -1, auto_a1: 1 }
export const AUTO = {
  sense: 1.8, senseSpeed: 0.3,                 // sliding: metres in front of the opening, and more per m/s
  push: 0.75, pushSpeed: 0.13,                 // hinged: the same for the hand or shoulder
  keep: { slide: 4.2, hinge: 2.2 },            // nobody this near the doorway ...
  wait: { slide: 1.1, hinge: 1.6 },            // ... for this many seconds: it closes
  barge: 7.8, offset: 0.075,                   // m/s from which one goes through shoulder first; how far a sliding leaf runs beside the wall
  rate: { key: 1, push: 1, barge: 1.7, quiet: 0.6, slide: 0.85, close: 0.7, keyshut: 0.7 },          // times DOOR.time
}
export const kindOf = d => d.slide ? 'slide' : 'hinge'
// where somebody means to go: the keys held, else the way he is moving
export function wish(s, b, yaw) {
  const f = (b & BTN.F ? 1 : 0) - (b & BTN.B ? 1 : 0), r = (b & BTN.R ? 1 : 0) - (b & BTN.L ? 1 : 0)
  if (f || r) { const x = -Math.sin(yaw) * f + Math.cos(yaw) * r, z = -Math.cos(yaw) * f - Math.sin(yaw) * r, l = far2(x, z); return [x / l, z / l] }
  const v = far2(s.vx || 0, s.vz || 0); return v > 1 ? [s.vx / v, s.vz / v] : null
}
// does this door open for him? base: the map alone, for walls in between
export function wants(d, s, b, yaw, base) {
  if (d.goal || d.broken || Math.abs(s.y - d.at[1]) > 1.2) return false
  const x = s.x - d.at[0], z = s.z - d.at[2], u = x * d.dx + z * d.dz, v = -x * d.dz + z * d.dx, far = Math.abs(v), sp = Math.min(10.5, far2(s.vx || 0, s.vz || 0))
  if (d.slide) { if (far > AUTO.sense + AUTO.senseSpeed * sp || u < -0.35 || u > d.w + 0.35) return false }
  else {
    if (far > AUTO.push + AUTO.pushSpeed * sp || u < -0.6 || u > d.w + 0.6) return false
    const w = wish(s, b, yaw); if (!w) return false
    const toward = -(-w[0] * d.dz + w[1] * d.dx) * Math.sign(v); if (!(toward > 0.5)) return false
    const cross = u + (w[0] * d.dx + w[1] * d.dz) / toward * far; if (cross < -0.15 || cross > d.w + 0.15) return false          // his way goes past the doorway, not through it
  }
  if (base) { const k = Math.min(0.85 * d.w, Math.max(0.15 * d.w, u)), px = d.at[0] + d.dx * k - s.x, pz = d.at[2] + d.dz * k - s.z, l = far2(px, pz), m = l - 0.12; if (l > 0.4 && base.ray(s.x, d.at[1] + 1.05, s.z, px / l, 0, pz / l, m) < m) return false }
  return true
}
// all doors that open for him now
export function calls(F, s, b, yaw, base, out = []) {
  out.length = 0
  const B = F.flatBox, W = F.by(F.nighDoors, s.x, s.z); for (let w = 0; w < W.length; w++) { const j = W[w] * 6; if (s.x < B[j] - 4 || s.x > B[j + 3] + 4 || s.z < B[j + 2] - 4 || s.z > B[j + 5] + 4 || s.y > B[j + 4] + 1 || s.y + 2 < B[j + 1]) continue; const g = F.groups[W[w]]          // NET-town
    for (const d of g.doors) if (wants(d, s, b, yaw, base)) out.push(d) }
  return out
}
// is he near enough to hold it open?
export function near(d, s) { const k = d.mate ? d.w : d.w / 2; return Math.abs(s.y - d.at[1]) < 1.6 && far2(s.x - d.at[0] - d.dx * k, s.z - d.at[2] - d.dz * k) < AUTO.keep[kindOf(d)] }
// how it is opened by walking: crouched one eases it open, running one goes through shoulder first
export const manner = (d, s) => { const v = far2(s.vx || 0, s.vz || 0); return d.slide ? 'slide' : v > AUTO.barge ? 'barge' : (s.duck || 0) > 0.5 && v < 4 ? 'quiet' : 'push' }
