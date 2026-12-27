// Prop Hunt: the loose objects as bodies. The same on both ends of the line: what kinds there are, how one moves as one of them, what a ray meets, where the camera stands and what it looks at.
// Data: public/models/<map>.hunt.json (kinds, real objects) and .hunt.bin (their triangles), made by tools/hunt/bake.mjs.
import { ROOM as TAIL } from './fixtures.js'
import { DT, World } from './world.js'
import { BTN } from './move.js'
const F = Math.fround, clamp = (v, a, b) => Math.min(b, Math.max(a, v)), wrap = a => Math.atan2(Math.sin(a), Math.cos(a))
// numbers of the mode that both ends need. reach: metres from the object to what it wants to become; again: seconds between two changes; step: highest kerb; rest: ticks without moving until others can lean on it
export const PROP = { reach: 7, again: 2, step: 0.3, gravity: 22, accel: 46, stop: 44, turn: 5, rest: 14, skin: 0.018, first: 120, ids: [100, 250] }
// a size as the wire carries it, so that both ends have the very same body
export const sized = v => Math.fround(1 + Math.round((v - 1) * 80) / 80)
export const THING = 99                                              // the class number under which an object travels in the list of players
// too big or fixed to the ground: nobody can become these (reports/hunt.md says why)
const NOT = /^(container|lamp|signal)/
const ROUND = /^(drum|bollard|mooring|cone|hydrant)/
const SAY = { barrier: 'concrete barrier', bench: 'bench', bollard: 'bollard', carton_brown: 'brown carton', carton_tan: 'light carton', cone: 'traffic cone', control_cabinet: 'control cabinet', crate: 'wooden crate', crate_dark: 'dark crate', drum: 'drum', forklift: 'forklift', gas_bottles: 'gas bottles', goods: 'goods on a pallet', hydrant: 'hydrant', mooring: 'mooring post', pallet: 'empty pallet', reel: 'cable reel', relay: 'relay cabinet', sacks: 'sacks on a pallet', skip: 'skip', wheelset: 'wheel set', workbench: 'workbench', container: 'container', lamp: 'lamp', signal: 'signal' }
// what splinters off and how it sounds
const STUFF = { barrier: 'stone', bench: 'wood', carton: 'card', cone: 'plastic', crate: 'wood', goods: 'card', pallet: 'wood', reel: 'wood', sacks: 'sand', workbench: 'wood' }
const nameOf = id => { const p = id.split('_'), c = p[1]; const base = SAY[id] || SAY[id.replace(/_(high|low)$/, '')] || SAY[p[0].replace(/\d$/, '')] || p[0]; return /^(drum|forklift)$/.test(p[0]) ? `${c} ${base}` : base }

export class Kinds {
  // json: the list; meshes: [{pos, idx, tint}] in the same order (parseTKM)
  constructor(json, meshes) {
    this.objects = json.objects; this.at = new Map()
    this.list = json.kinds.map((k, i) => {
      const [hx, h, hz] = k.half, c = Math.cbrt(8 * hx * hz * h / 2 * 1), m = meshes[i], tri = new Float32Array(m.idx.length * 3), mat = new Uint8Array(m.idx.length / 3); this.at.set(k.id, i)
      for (let t = 0; t < m.idx.length; t++) for (let e = 0; e < 3; e++) tri[t * 3 + e] = m.pos[m.idx[t] * 3 + e]; for (let t = 0; t < mat.length; t++) mat[t] = m.tint ? m.tint[m.idx[t * 3] * 4 + 3] : 0
      const round = ROUND.test(k.id), group = k.id.split('_')[0].replace(/\d$/, '')
      return { i, id: k.id, name: nameOf(k.id), group, stuff: STUFF[group] || 'metal', hx, h, hz, r: Math.hypot(hx, hz), play: !NOT.test(k.id), round, bx: round ? Math.max(hx, hz) * 0.92 : hx, bz: round ? Math.max(hx, hz) * 0.92 : hz, tri, mat, n: mat.length,
        hp: Math.round(clamp(5 + 90 * c, 40, 220)), speed: clamp(6.9 - 1.5 * c, 3.4, 6.4), jump: clamp(7.3 - 1.1 * c, 4.6, 6.8), far: clamp(2.1 + 1.5 * Math.hypot(hx, hz, h / 2), 2.5, 6.4) }
    })
    this.play = this.list.filter(k => k.play).map(k => k.i)
  }
  of(s) { return this.list[s.shape - 1] || null }
  // nearest triangle of an object along a ray, or max. o: {x, y, z, yaw, s}
  ray(k, o, p, d, max) {
    const K = this.list[k], c = Math.cos(o.yaw), s = Math.sin(o.yaw), q = 1 / (o.s || 1), ax = p[0] - o.x, ay = p[1] - o.y, az = p[2] - o.z
    const ox = (c * ax - s * az) * q, oy = ay * q, oz = (s * ax + c * az) * q, dx = (c * d[0] - s * d[2]) * q, dy = d[1] * q, dz = (s * d[0] + c * d[2]) * q
    let a = 0, b = max; for (const [u, v, lo, hi] of [[ox, dx, -K.hx - 0.02, K.hx + 0.02], [oy, dy, -0.02, K.h + 0.03], [oz, dz, -K.hz - 0.02, K.hz + 0.02]]) { if (Math.abs(v) < 1e-9) { if (u < lo || u > hi) return max; continue } let m = (lo - u) / v, n = (hi - u) / v; if (m > n) { const t = m; m = n; n = t } if (m > a) a = m; if (n < b) b = n; if (a > b) return max }
    const T = K.tri; let best = max
    for (let t = 0; t < T.length; t += 9) { const r = hit(T, t, ox, oy, oz, dx, dy, dz, best); if (r < best) best = r }
    return best
  }
}
function hit(T, o, ox, oy, oz, dx, dy, dz, best) {
  const e1x = T[o + 3] - T[o], e1y = T[o + 4] - T[o + 1], e1z = T[o + 5] - T[o + 2], e2x = T[o + 6] - T[o], e2y = T[o + 7] - T[o + 1], e2z = T[o + 8] - T[o + 2]
  const hx = dy * e2z - dz * e2y, hy = dz * e2x - dx * e2z, hz = dx * e2y - dy * e2x, det = e1x * hx + e1y * hy + e1z * hz; if (det > -1e-10 && det < 1e-10) return best
  const f = 1 / det, qx = ox - T[o], qy = oy - T[o + 1], qz = oz - T[o + 2], u = f * (qx * hx + qy * hy + qz * hz); if (u < 0 || u > 1) return best
  const rx = qy * e1z - qz * e1y, ry = qz * e1x - qx * e1z, rz = qx * e1y - qy * e1x, v = f * (dx * rx + dy * ry + dz * rz); if (v < 0 || u + v > 1) return best
  const d = f * (e2x * rx + e2y * ry + e2z * rz); return d > 1e-4 && d < best ? d : best
}

// ---- a world with things in it that come and go: rays and bodies meet them like the rest of the map
const DOORS = TAIL, ROOM = 60000                                     // the place behind the map's triangles that doors use (sim/fixtures.js), and ours behind it
export class Things {
  // base: the map's World. own: a copy for one match, so that other rooms on the same map notice nothing
  constructor(base, kinds, own = false) {
    const n = base.count, b = this.w = own ? Object.create(base) : base, grow = (a, k) => { const c = new a.constructor((n + DOORS + ROOM) * k); c.set(a.subarray(0, Math.min(a.length, (n + DOORS) * k))); return c }; this.kinds = kinds; this.n = n + DOORS; this.map = new Map(); this.top = 0; this.skip = 0; this.at = null; this.version = 0
    if (b.tri.length < this.n * 9 + ROOM * 9) { b.tri = grow(base.tri, 9); b.box = grow(base.box, 6); b.walk = grow(base.walk, 1); b.mat = grow(base.mat, 1); if (own || b.tail === undefined) b.tail = null }
    if (own) { b.mark = new Uint32Array(n); b.stamp = 0; b.hits = new Uint32Array(16384); b.near = 0 }
    const P = World.prototype
    b.query = (ax, ay, az, bx, by, bz) => { let k = P.query.call(b, ax, ay, az, bx, by, bz); const H = b.hits, B = b.box; for (const t of this.map.values()) { const G = t.box; if (t.id === this.skip || G[0] > bx || G[3] < ax || G[1] > by || G[4] < ay || G[2] > bz || G[5] < az) continue; for (let i = t.first; i < t.last; i++) { const o = i * 6; if (B[o] > bx || B[o + 3] < ax || B[o + 1] > by || B[o + 4] < ay || B[o + 2] > bz || B[o + 5] < az || k >= H.length) continue; H[k++] = i } } return k }
    b.ray = (ox, oy, oz, dx, dy, dz, max) => {
      let d = P.ray.call(b, ox, oy, oz, dx, dy, dz, max); this.at = null
      for (const t of this.map.values()) {
        if (t.id === this.skip || !slab(t.box, ox, oy, oz, dx, dy, dz, d)) continue; const T = b.tri
        for (let i = t.first; i < t.last; i++) { const r = hit(T, i * 9, ox, oy, oz, dx, dy, dz, d); if (r >= d) continue; d = r; b.hit = i; this.at = t; const o = i * 9, ax = T[o + 3] - T[o], ay = T[o + 4] - T[o + 1], az = T[o + 5] - T[o + 2], cx = T[o + 6] - T[o], cy = T[o + 7] - T[o + 1], cz = T[o + 8] - T[o + 2], nx = ay * cz - az * cy, ny = az * cx - ax * cz, nz = ax * cy - ay * cx, l = Math.hypot(nx, ny, nz) * (nx * dx + ny * dy + nz * dz > 0 ? -1 : 1) || 1; b.n = [nx / l, ny / l, nz / l] }
      } return d
    }
    b.hunt = this; this.grid()
  }
  drop() { this.map.clear(); this.top = 0; delete this.w.query; delete this.w.ray; this.w.hunt = null }
  clear() { this.map.clear(); this.top = 0; this.version++ }
  set(id, k, x, y, z, yaw, s = 1) {
    const was = this.map.get(id); if (was && was.k === k && was.x === x && was.y === y && was.z === z && was.yaw === yaw && was.s === s) return was; const K = this.kinds.list[k], b = this.w; this.version++
    let first = was && was.last - was.first === K.n ? was.first : -1; if (was) this.map.delete(id)
    if (first < 0) { if (this.top + K.n > ROOM) { const all = [...this.map.values()]; this.map.clear(); this.top = 0; for (const t of all) this.set(t.id, t.k, t.x, t.y, t.z, t.yaw, t.s) } if (this.top + K.n > ROOM) return null; first = this.n + this.top; this.top += K.n }
    const T = b.tri, B = b.box, S = K.tri, c = Math.cos(yaw) * s, n = Math.sin(yaw) * s, box = [1e9, 1e9, 1e9, -1e9, -1e9, -1e9]
    for (let i = 0; i < K.n; i++) {
      const o = (first + i) * 9, q = (first + i) * 6; for (let j = 0; j < 9; j += 3) { const px = S[i * 9 + j], pz = S[i * 9 + j + 2]; T[o + j] = x + c * px + n * pz; T[o + j + 1] = y + S[i * 9 + j + 1] * s; T[o + j + 2] = z - n * px + c * pz }
      for (let e = 0; e < 3; e++) { B[q + e] = Math.min(T[o + e], T[o + 3 + e], T[o + 6 + e]); B[q + 3 + e] = Math.max(T[o + e], T[o + 3 + e], T[o + 6 + e]); if (B[q + e] < box[e]) box[e] = B[q + e]; if (B[q + 3 + e] > box[e + 3]) box[e + 3] = B[q + 3 + e] }
      const ux = T[o + 3] - T[o], uy = T[o + 4] - T[o + 1], uz = T[o + 5] - T[o + 2], vx = T[o + 6] - T[o], vy = T[o + 7] - T[o + 1], vz = T[o + 8] - T[o + 2], a2 = uy * vz - uz * vy, b2 = uz * vx - ux * vz, c2 = ux * vy - uy * vx; b.walk[first + i] = Math.abs(b2) > 0.68 * Math.hypot(a2, b2, c2) ? 1 : 0; b.mat[first + i] = K.mat[i]
    }
    const t = { id, k, x, y, z, yaw, s, first, last: first + K.n, box }; this.map.set(id, t); return t
  }
  del(id) { if (this.map.delete(id)) this.version++ }
  // the real ones, to find the one a ray ended on
  grid() { this.cells = new Map(); this.kinds.objects.forEach((o, i) => { const K = this.kinds.list[o.k], h = o.box || [K.hx * o.s, K.h * o.s, K.hz * o.s], r = Math.hypot(h[0], h[2]), e = { i, k: o.k, x: o.at[0], y: o.at[1], z: o.at[2], yaw: o.yaw, s: o.s, h, r }; for (let a = Math.floor((e.x - r) / 4); a <= Math.floor((e.x + r) / 4); a++) for (let b = Math.floor((e.z - r) / 4); b <= Math.floor((e.z + r) / 4); b++) { const k = a * 1000 + b; (this.cells.get(k) || this.cells.set(k, []).get(k)).push(e) } }) }
  real(x, y, z, more = 0.04) { let best = null, v = 1e9; for (const e of this.cells.get(Math.floor(x / 4) * 1000 + Math.floor(z / 4)) || []) { const c = Math.cos(e.yaw), s = Math.sin(e.yaw), a = Math.abs(c * (x - e.x) - s * (z - e.z)), b = Math.abs(s * (x - e.x) + c * (z - e.z)); if (a < e.h[0] + more && b < e.h[2] + more && y > e.y - more && y < e.y + e.h[1] + more) { const q = e.h[0] * e.h[1] * e.h[2]; if (q < v) { v = q; best = e } } } return best }
  near(x, z, r) { const out = new Set(); for (let a = Math.floor((x - r) / 4); a <= Math.floor((x + r) / 4); a++) for (let b = Math.floor((z - r) / 4); b <= Math.floor((z + r) / 4); b++) for (const e of this.cells.get(a * 1000 + b) || []) if (Math.hypot(e.x - x, e.z - z) < r) out.add(e); return [...out] }
}
function slab(B, ox, oy, oz, dx, dy, dz, max) {
  let a = 0, b = max, p, q, t
  if (Math.abs(dx) < 1e-9) { if (ox < B[0] || ox > B[3]) return false } else { p = (B[0] - ox) / dx; q = (B[3] - ox) / dx; if (p > q) { t = p; p = q; q = t } if (p > a) a = p; if (q < b) b = q; if (a > b) return false }
  if (Math.abs(dy) < 1e-9) { if (oy < B[1] || oy > B[4]) return false } else { p = (B[1] - oy) / dy; q = (B[4] - oy) / dy; if (p > q) { t = p; p = q; q = t } if (p > a) a = p; if (q < b) b = q; if (a > b) return false }
  if (Math.abs(dz) < 1e-9) { if (oz < B[2] || oz > B[5]) return false } else { p = (B[2] - oz) / dz; q = (B[5] - oz) / dz; if (p > q) { t = p; p = q; q = t } if (p > a) a = p; if (q < b) b = q; if (a > b) return false }
  return true
}

// ---- an upright box against the gathered triangles. True when nothing of the world is in it
const V = new Float64Array(9)
export function fits(w, x, y, z, yaw, hx, h, hz) {
  const c = Math.cos(yaw), s = Math.sin(yaw), hy = h / 2, cy = y + hy, ex = Math.abs(c) * hx + Math.abs(s) * hz, ez = Math.abs(s) * hx + Math.abs(c) * hz, T = w.tri, B = w.box, H = w.hits
  tri: for (let q = 0; q < w.near; q++) {
    const i = H[q], b = i * 6; if (B[b] > x + ex || B[b + 3] < x - ex || B[b + 1] > y + h || B[b + 4] < y || B[b + 2] > z + ez || B[b + 5] < z - ez) continue
    const o = i * 9; for (let j = 0; j < 9; j += 3) { const px = T[o + j] - x, pz = T[o + j + 2] - z; V[j] = c * px - s * pz; V[j + 1] = T[o + j + 1] - cy; V[j + 2] = s * px + c * pz }
    if (Math.min(V[0], V[3], V[6]) > hx || Math.max(V[0], V[3], V[6]) < -hx || Math.min(V[2], V[5], V[8]) > hz || Math.max(V[2], V[5], V[8]) < -hz) continue
    const ax = V[3] - V[0], ay = V[4] - V[1], az = V[5] - V[2], bx = V[6] - V[3], by = V[7] - V[4], bz = V[8] - V[5], nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx
    if (Math.abs(nx * V[0] + ny * V[1] + nz * V[2]) > hx * Math.abs(nx) + hy * Math.abs(ny) + hz * Math.abs(nz)) continue
    for (let e = 0; e < 3; e++) {
      const m = e * 3, n = (e + 1) % 3 * 3, k = (e + 2) % 3 * 3, fx = V[n] - V[m], fy = V[n + 1] - V[m + 1], fz = V[n + 2] - V[m + 2]; let p, r, R
      p = V[m + 2] * fy - V[m + 1] * fz; r = V[k + 2] * fy - V[k + 1] * fz; R = hy * Math.abs(fz) + hz * Math.abs(fy); if (Math.min(p, r) > R || Math.max(p, r) < -R) continue tri
      p = V[m] * fz - V[m + 2] * fx; r = V[k] * fz - V[k + 2] * fx; R = hx * Math.abs(fz) + hz * Math.abs(fx); if (Math.min(p, r) > R || Math.max(p, r) < -R) continue tri
      p = V[m + 1] * fx - V[m] * fy; r = V[k + 1] * fx - V[k] * fy; R = hx * Math.abs(fy) + hy * Math.abs(fx); if (Math.min(p, r) > R || Math.max(p, r) < -R) continue tri
    }
    return false
  }
  return true
}
const gather = (w, K, s, x, y, z, more) => w.gather(x, y + K.h * s / 2, z, K.r * s + more, K.h * s / 2 + more + 0.35, K.h * s / 2 + more + 0.35)
// room for this object here? up: how far off the ground the test begins
export const roomFor = (w, K, s, x, y, z, yaw, up = 0.03) => fits(w, x, y + up, z, yaw, K.bx * s - PROP.skin, K.h * s - up - 0.01, K.bz * s - PROP.skin)
// a place for it at this spot or a hand's breadth beside it: [x, y, z] or null. people: bodies it must not swallow
export function place(w, K, s, x, y, z, yaw, people = [], wide = 0.45) {
  gather(w, K, s, x, y, z, wide + 0.4); const ok = (a, b, c) => roomFor(w, K, s, a, b, c, yaw) && !people.some(p => { const u = p.x - a, v = p.z - c, C = Math.cos(yaw), S = Math.sin(yaw); return Math.abs(C * u - S * v) < K.bx * s + 0.3 && Math.abs(S * u + C * v) < K.bz * s + 0.3 && p.y < b + K.h * s && p.y + 1.6 > b })
  for (const up of [0, 0.06, 0.15]) for (const r of [0, 0.12, 0.25, wide]) for (let i = 0; i < (r ? 8 : 1); i++) { const a = x + Math.cos(i * 0.7854) * r, c = z + Math.sin(i * 0.7854) * r; if (ok(a, y + up, c)) return [a, y + up, c] }
  return null
}

// ---- one tick as an object: s is the movement state of move.js with shape (kind + 1), size, turn (which way it stands), lock, look (where the view was)
// keys: walk, jump; AIM: turn it with the view; RELOAD: lock its direction (and set it square if it nearly is)
export function propStep(s, cmd, w, ev) {
  const T = w.base?.hunt || w.hunt, K = T.kinds.of(s), z0 = s.size || 1, hold = s.hold < 0, b = hold ? 0 : cmd.b, hit = b & ~s.prev, sy = Math.sin(cmd.yaw), cy = Math.cos(cmd.yaw); if (s.hold < 0) s.hold++
  let f = (b & BTN.F ? 1 : 0) - (b & BTN.B ? 1 : 0), g = (b & BTN.R ? 1 : 0) - (b & BTN.L ? 1 : 0); const l = f && g ? Math.SQRT1_2 : 1; f *= l; g *= l
  const wx = -sy * f + cy * g, wz = -cy * f - sy * g, wish = f || g, slow = b & BTN.CROUCH ? 0.4 : 1, top = K.speed * slow * s.pace
  let { x, y, z, vx, vy, vz } = s; const hx = K.bx * z0 - PROP.skin, hz = K.bz * z0 - PROP.skin, h = K.h * z0
  // at rest and nothing new around it: this tick would change nothing
  if (s.calm === T.version && !wish && !(b & (BTN.AIM | BTN.JUMP | BTN.RELOAD)) && s.cx === s.x && s.cy === s.y && s.cz === s.z && s.ct === s.turn && s.ground && !vx && !vz) { s.step = F(s.step * Math.exp(-DT / 0.085)); s.buf = F(Math.max(0, s.buf - DT)); s.look = F(cmd.yaw); s.prev = cmd.b; return s }
  gather(w, K, z0, x, y, z, 0.4); const free = (a, c, d, t = s.turn) => fits(w, a, c + 0.03, d, t, hx, h - 0.04, hz), low = c => fits(w, x, c + 0.002, z, s.turn, hx - 0.01, h - 0.012, hz - 0.01)
  // ---- which way it stands
  if (hit & BTN.RELOAD) { s.lock = s.lock ? 0 : 1; const q = Math.round(s.turn / (Math.PI / 2)) * Math.PI / 2; if (s.lock && Math.abs(wrap(q - s.turn)) < 0.3 && free(x, y, z, q)) s.turn = q; ev?.push(s.lock ? 'lock' : 'unlock') }
  let to = s.turn; if (b & BTN.AIM) to = s.turn + wrap(cmd.yaw - s.look)
  else if (wish && !s.lock && !K.round) { const go = Math.atan2(-wx, -wz) + (K.bx > K.bz ? Math.PI / 2 : 0); let d = wrap(go - s.turn); if (d > Math.PI / 2) d -= Math.PI; else if (d < -Math.PI / 2) d += Math.PI; to = s.turn + clamp(d, -PROP.turn * DT, PROP.turn * DT) }          // the narrow side goes first, the shorter way round
  if (to !== s.turn && free(x, y, z, to)) s.turn = wrap(to); s.look = cmd.yaw
  // ---- speed
  if (s.ground) { const tx = wx * top - vx, tz = wz * top - vz, d = Math.hypot(tx, tz), a = (wish ? PROP.accel : PROP.stop) * DT, k = d > a ? a / d : 1; vx += tx * k; vz += tz * k } else if (wish) { vx += wx * 12 * DT; vz += wz * 12 * DT; const v = Math.hypot(vx, vz); if (v > top) { vx *= top / v; vz *= top / v } }
  s.buf = hit & BTN.JUMP ? 0.1 : Math.max(0, s.buf - DT); const was = s.ground
  if (s.buf > 0 && (s.ground || s.coy > 0)) { vy = K.jump; s.ground = 0; s.buf = 0; s.coy = 0; s.air = DT; ev?.push('hop') }
  // ---- along the ground, in short hops; a kerb is climbed, along a wall it slides
  const v = Math.hypot(vx, vz), n = v ? Math.max(1, Math.ceil(v * DT / 0.1)) : 0
  for (let i = 0; i < n; i++) {
    const dx = vx * DT / n, dz = vz * DT / n; if (free(x + dx, y, z + dz)) { x += dx; z += dz; continue }
    let up = 0; if (s.ground || vy <= 0) for (const u of [0.08, 0.16, PROP.step]) if (free(x, y + u, z) && free(x + dx + Math.sign(dx) * 0.01, y + u, z + dz + Math.sign(dz) * 0.01)) { up = u; break }
    if (up) { x += dx; z += dz; y += up; s.step = Math.max(-0.5, s.step + up); continue }
    let ok = false; for (const a of [0.35, 0.8, 1.25]) { for (const m of [a, -a]) { const c = Math.cos(m), q = Math.sin(m), ax = (dx * c - dz * q) * c, az = (dx * q + dz * c) * c; if (free(x + ax, y, z + az)) { x += ax; z += az; vx = ax * n / DT; vz = az * n / DT; ok = true; break } } if (ok) break }
    if (!ok) { vx = vz = 0; break }
  }
  // ---- up and down
  const under = d => { let lo = 0, hi = d; for (let i = 0; i < 9; i++) { const m = (lo + hi) / 2; if (low(y - m)) lo = m; else hi = m } return lo }
  if (s.ground) {
    if (!low(y - 0.012)) vy = 0
    else { const d = PROP.step + 0.05; if (low(y - d)) { s.ground = 0; s.coy = 0.08; vy = 0 } else { const q = under(d); y -= q; if (q > 0.03) s.step = Math.max(-0.5, s.step - q); vy = 0 } }
  }
  if (!s.ground) {
    s.coy = Math.max(0, s.coy - DT); s.air += DT; vy = Math.max(-30, vy - PROP.gravity * DT); const dy = vy * DT, n = Math.max(1, Math.ceil(Math.abs(dy) / 0.1))
    for (let i = 0; i < n; i++) { if (vy < 0 ? low(y + dy / n) : free(x, y + dy / n, z)) { y += dy / n; continue } if (vy < 0) { y -= under(-dy / n); s.ground = 1; if (s.air > 0.2) ev?.push(vy < -8 ? 'land!' : 'land'); s.air = 0 } vy = 0; break }
  }
  // nothing under its middle: it tips off the edge instead of hanging in the air
  if (s.ground && !wish) { let sx = 0, sz = 0, on = 0, mid = false; const c = Math.cos(s.turn), q = Math.sin(s.turn); T.skip = s.self || T.skip; for (let i = 0; i < 5; i++) { const a = i ? (i & 1 ? 0.8 : -0.8) * hx : 0, d = i ? (i & 2 ? 0.8 : -0.8) * hz : 0, px = c * a + q * d, pz = -q * a + c * d; if (w.ray(x + px, y + 0.1, z + pz, 0, -1, 0, 0.28) < 0.28) { on++; sx += px; sz += pz; if (!i) mid = true } } if (!mid && on < 3 && on) { const l = Math.hypot(sx, sz); if (l > 0.05) { vx -= sx / l * 9 * DT; vz -= sz / l * 9 * DT; const a = -sx / l * 0.004, d = -sz / l * 0.004; if (free(x + a, y, z + d)) { x += a; z += d } } } }
  const E = w.bounds; if (E) { x = clamp(x, E.x0, E.x1); z = clamp(z, E.z0, E.z1) }
  s.step *= Math.exp(-DT / 0.085); s.duck = s.slide = s.spr = s.mt = 0; s.x = F(x); s.y = F(y); s.z = F(z); s.vx = F(vx); s.vy = F(vy); s.vz = F(vz); s.prev = cmd.b
  for (const k of ['turn', 'look', 'lock', 'step', 'buf', 'coy', 'air', 'size']) s[k] = F(s[k]); if (!was && s.ground) s.reb = 0
  s.calm = s.ground && !wish && !s.vx && !s.vz && s.cx === s.x && s.cy === s.y && s.cz === s.z && s.ct === s.turn ? T.version : -1; s.cx = s.x; s.cy = s.y; s.cz = s.z; s.ct = s.turn; return s
}

// ---- the camera of an object: behind and above it, never through a wall. Returns [x, y, z] in out
const R0 = [[0, 0], [0.16, 0], [-0.16, 0], [0, 0.14], [0, -0.14]]
export function camera(w, K, size, x, y, z, yaw, pitch, out = [0, 0, 0], skip = null) {
  const T = w.base?.hunt || w.hunt, h = K.h * size, cp = Math.cos(pitch), bx = Math.sin(yaw) * cp, by = -Math.sin(pitch), bz = Math.cos(yaw) * cp, rx = Math.cos(yaw), rz = -Math.sin(yaw), was = T.skip; if (skip !== null) T.skip = skip
  let py = y + h + 0.22; const up = w.ray(x, y + h * 0.5, z, 0, 1, 0, h * 0.5 + 0.4); py = Math.min(py, y + h * 0.5 + up - 0.12)
  let d = K.far * (0.7 + 0.3 * size); for (const [a, b] of R0) { const q = w.ray(x + rx * a, py + b, z + rz * a, bx, by, bz, d + 0.2) - 0.2; if (q < d) d = Math.max(0.05, q) } T.skip = was
  out[0] = x + bx * d; out[1] = py + by * d; out[2] = z + bz * d; out.d = d; return out
}
// what the camera looks at: {k, s, yaw, x, y, z, id (a thing) or i (a real one)}, or null. Straight ahead first, else the one closest to the middle of the picture
const CAM = [0, 0, 0]
export function aimed(w, s, yaw, pitch, skip) {
  const T = w.base?.hunt || w.hunt, L = T.kinds, K = L.of(s); if (!K) return null; const was = T.skip; T.skip = skip; const c = camera(w, K, s.size, s.x, s.y, s.z, yaw, pitch, CAM), cp = Math.cos(pitch), dx = -Math.sin(yaw) * cp, dy = Math.sin(pitch), dz = -Math.cos(yaw) * cp, reach = PROP.reach + K.r
  const okay = e => e && L.list[e.k].play && Math.hypot(e.x - s.x, e.z - s.z) < reach + (e.r || L.list[e.k].r) && Math.abs(e.y - s.y) < 4, made = (e, id) => ({ k: e.k, s: e.s, yaw: e.yaw, x: e.x, y: e.y, z: e.z, id, i: id ? -1 : e.i })
  const max = c.d + reach + 3, d = w.ray(c[0], c[1], c[2], dx, dy, dz, max); let best = null
  if (d < max) { const t = T.at; if (t && okay(t)) best = made(t, t.id); else if (!t) { const e = T.real(c[0] + dx * (d + 0.02), c[1] + dy * (d + 0.02), c[2] + dz * (d + 0.02)); if (okay(e)) best = made(e, 0) } }
  if (!best) {
    let v = 0.13; const look = (e, id) => { const q = L.list[e.k]; if (!okay(e)) return; const my = e.y + q.h * e.s / 2, ax = e.x - c[0], ay = my - c[1], az = e.z - c[2], l = Math.hypot(ax, ay, az) || 1, a = Math.acos(clamp((ax * dx + ay * dy + az * dz) / l, -1, 1)) - Math.min(0.3, q.r * e.s / l * 0.8); if (a >= v || w.ray(c[0], c[1], c[2], ax / l, ay / l, az / l, l) < l - q.r * e.s - 0.25) return; v = a; best = made(e, id) }
    for (const e of T.near(s.x, s.z, reach + 1.5)) look(e, 0); for (const t of T.map.values()) if (t.id !== skip) look(t, t.id)
  }
  T.skip = was; return best
}
