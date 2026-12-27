// A bullet's way through somebody, for both ends.
import { hitPlayer, depthOf } from './rules.js'
import { flesh } from './ballistics.js'
const BACK = [0, 0, 0], END = [0, 0, 0]
// how much body lies behind the point where a line goes in
export function hitDepth(o, d, q, t) {
  for (let i = 0; i < 3; i++) { BACK[i] = -d[i]; END[i] = o[i] + d[i] * (t + 1.6) } const h = hitPlayer(END, BACK, q, 1.6); return Math.round((h ? Math.max(0.05, Math.min(0.6, 1.6 - h.t)) : 0.1) * 100) / 100
}
// slower and turned, out on the far side unless a wall is there first
export function through(b, world, d, part, deep) {
  const x = d[0], y = d[1], z = d[2]; if (!flesh(b, part, deep / depthOf(part))) return false; const l = Math.max(0, Math.min(deep, world.ray(b.x, b.y, b.z, x, y, z, deep + 0.02) - 0.01)); b.x += x * l; b.y += y * l; b.z += z * l; return true
}
