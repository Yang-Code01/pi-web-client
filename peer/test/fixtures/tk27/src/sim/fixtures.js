// Doors that open and panes that break, the same on every map and on both ends of the line.
// A map's list is public/models/<map>.fixtures.json (made by tools/fixtures.mjs or exported with the rooms):
//   doors: [{id, room, at: [x, y, z] foot of the hinge, dir: [x, z] from the hinge to the lock side when shut, w, h, t, mat: wood | steel | glass, swing: 0 both ways, 1 or -1 one way only, max: widest angle, look, pair: id of the other leaf of a double door}]
//   panes: [{id, room, kind: glass | mirror, p: [12 numbers: four corners, round the pane]}]
// fit(world, list) puts them into a World without copying the map: the shared arrays get a tail that belongs to whichever match asks at the moment.
// Who opens them without a key is in autodoor.js. A sliding leaf (d.slide) does not turn: it runs back beside the wall.
// Bodies are held by shut doors and whole panes only. A leaf on the move or open never touches anybody, so nobody is crushed, pushed or caught, and a door one opens lets one through at once.
// Rays (rounds, eyes) meet the leaf where it really is; glass lets them pass.
import { DT } from './world.js'
import { AUTO, SLIDE } from './autodoor.js'
import { far2, far3 } from './far.js'
export const DOOR = { time: 0.42, max: 1.75, reach: 1.75, view: 0.35, t: 0.045, hold: 0.36, wood: 0.6, strong: 30, cost: 80 }          // cost: ticks a shut door adds to a bot's route; reach: metres to the leaf; view: least cosine between look and door; hold: how near a body stops the leaf; wood: what a strong round keeps
const smooth = k => k * k * (3 - 2 * k), clamp = (v, a, b) => Math.min(b, Math.max(a, v))
export const NIGH = 4.5, SQUARE = 16; const NONE = new Int32Array(0)
export const EMPTY = { doors: [], panes: [] }

export class Fixtures {
  constructor(list = EMPTY) {
    this.doors = (list.doors || []).map((d, i) => { const l = Math.hypot(...d.dir) || 1; return { t: DOOR.t, swing: 0, max: DOOR.max, mat: 'wood', ...d, i, dx: d.dir[0] / l, dz: d.dir[1] / l, side: 1, p: 0, goal: 0, held: 0, broken: 0, rate: 1, slide: SLIDE[d.id] || d.slide || 0 } })
    for (const d of this.doors) if (d.slide) d.look = { ...d.look, style: 'slide' }
    this.panes = (list.panes || []).map((q, i) => { const [ax, ay, az, bx, by, bz, , , , dx, dy, dz] = q.p, u = [bx - ax, by - ay, bz - az], v = [dx - ax, dy - ay, dz - az], n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], l = Math.hypot(...n) || 1
      return { kind: 'glass', ...q, i, u, v, n: n.map(x => x / l), uu: u[0] ** 2 + u[1] ** 2 + u[2] ** 2, vv: v[0] ** 2 + v[1] ** 2 + v[2] ** 2, broken: 0 } })
    for (const d of this.doors) d.mate = d.pair && this.doors.find(e => e.id === d.pair) || null
    // what lies close together is looked at together
    const G = new Map(), put = (f, x, z, r, y0, y1) => { const k = Math.floor(x / 12) + ',' + Math.floor(z / 12); let g = G.get(k); if (!g) G.set(k, g = { box: [1e9, 1e9, 1e9, -1e9, -1e9, -1e9], doors: [], panes: [] }); f.box = [x - r, y0, z - r, x + r, y1, z + r]; for (let e = 0; e < 3; e++) { g.box[e] = Math.min(g.box[e], f.box[e]); g.box[e + 3] = Math.max(g.box[e + 3], f.box[e + 3]) } return g }
    for (const d of this.doors) put(d, d.at[0], d.at[2], d.w + d.t, d.at[1], d.at[1] + d.h).doors.push(d)
    for (const q of this.panes) { const X = [0, 3, 6, 9].map(k => q.p[k]), Y = [1, 4, 7, 10].map(k => q.p[k]), Z = [2, 5, 8, 11].map(k => q.p[k]), x = (Math.min(...X) + Math.max(...X)) / 2, z = (Math.min(...Z) + Math.max(...Z)) / 2; put(q, x, z, Math.max(...X.map((v, k) => Math.max(Math.abs(v - x), Math.abs(Z[k] - z)))) + 0.05, Math.min(...Y), Math.max(...Y)).panes.push(q) }
    this.groups = [...G.values()]; this.flatBox = Float64Array.from(this.groups.flatMap(g => g.box)); this.withDoors = Int32Array.from(this.groups.flatMap((g, i) => g.doors.length ? [i] : [])); this.every = Int32Array.from(this.groups, (g, i) => i); this.lay(); this.moving = new Set(); this.count = this.doors.length * 12 + this.panes.length * 2
    // the triangles that hold bodies: they never change, only whether they count does
    this.tri = new Float32Array(this.count * 9); this.box = new Float32Array(this.count * 6); this.flat = new Uint8Array(this.count)
    let o = 0; const T = this.tri, add = (a, b, c) => { T.set(a, o * 9); T.set(b, o * 9 + 3); T.set(c, o * 9 + 6); for (let e = 0; e < 3; e++) { this.box[o * 6 + e] = Math.min(a[e], b[e], c[e]); this.box[o * 6 + 3 + e] = Math.max(a[e], b[e], c[e]) } o++ }
    for (const d of this.doors) {
      d.first = o; const [x, y, z] = d.at, nx = -d.dz * d.t / 2, nz = d.dx * d.t / 2, X = x + d.dx * d.w, Z = z + d.dz * d.w, Y = y + d.h, P = [[x - nx, y, z - nz], [X - nx, y, Z - nz], [X + nx, y, Z + nz], [x + nx, y, z + nz]], Q = P.map(p => [p[0], Y, p[2]])
      for (const q of [[P[0], P[1], Q[1], Q[0]], [P[1], P[2], Q[2], Q[1]], [P[2], P[3], Q[3], Q[2]], [P[3], P[0], Q[0], Q[3]], [Q[0], Q[1], Q[2], Q[3]], [P[3], P[2], P[1], P[0]]]) { add(q[0], q[1], q[2]); add(q[0], q[2], q[3]) } d.last = o
    }
    for (const q of this.panes) { q.first = o; const c = k => q.p.slice(k * 3, k * 3 + 3); add(c(0), c(1), c(2)); add(c(0), c(2), c(3)); q.last = o }
  }
  // which groups reach to within NIGH metres of a square of the map (plan view), in the order of the whole list: whoever asks about a small place looks at those few instead of all
  lay() {
    const G = this.groups; let x0 = 1e9, z0 = 1e9, x1 = -1e9, z1 = -1e9; for (const g of G) { x0 = Math.min(x0, g.box[0]); z0 = Math.min(z0, g.box[2]); x1 = Math.max(x1, g.box[3]); z1 = Math.max(z1, g.box[5]) }
    const c = v => Math.floor(v / SQUARE); this.gx = c(x0 - NIGH); this.gz = c(z0 - NIGH); this.gw = G.length ? c(x1 + NIGH) - this.gx + 1 : 0; this.gh = G.length ? c(z1 + NIGH) - this.gz + 1 : 0
    const L = Array.from({ length: this.gw * this.gh }, () => null); G.forEach((g, i) => { const b = g.box; for (let x = c(b[0] - NIGH); x <= c(b[3] + NIGH); x++) for (let z = c(b[2] - NIGH); z <= c(b[5] + NIGH); z++) (L[(x - this.gx) * this.gh + z - this.gz] ||= []).push(i) })
    const D = new Set(this.withDoors), keep = f => L.map(l => { const q = l?.filter(f); return q?.length ? Int32Array.from(q) : NONE }); this.nigh = keep(() => true); this.nighDoors = keep(i => D.has(i))
  }
  // the groups (or those with doors) that matter to anything within NIGH metres of x, z
  by(L, x, z) { const i = Math.floor(x / SQUARE) - this.gx, k = Math.floor(z / SQUARE) - this.gz; return i >= 0 && k >= 0 && i < this.gw && k < this.gh ? L[i * this.gh + k] : NONE }
  // the angle of a leaf now, with its sign
  angle(d) { return d.slide ? 0 : smooth(d.p) * d.max * d.side }
  // where the leaf begins now: the hinge, or for a sliding one the place it has run to
  hinge(d, out = [0, 0]) { if (!d.slide || !d.p) { out[0] = d.at[0]; out[1] = d.at[2]; return out } const k = smooth(d.p) * (d.w - 0.06), n = Math.min(1, d.p * 5) * AUTO.offset * d.slide; out[0] = d.at[0] - d.dx * k - d.dz * n; out[1] = d.at[2] - d.dz * k + d.dx * n; return out }
  shut(d) { return !d.p && !d.goal }
  solid(d) { return this.shut(d) && !d.broken }
  // direction of the leaf, hinge to lock side
  leaf(d, out = [0, 0]) { const a = this.angle(d), c = Math.cos(a), s = Math.sin(a); out[0] = d.dx * c - d.dz * s; out[1] = d.dx * s + d.dz * c; return out }
  // which way it opens for somebody standing there: away from them
  away(d, x, z) { const s = (x - d.at[0]) * -d.dz + (z - d.at[2]) * d.dx > 0 ? -1 : 1; return d.swing || s }
  // both leaves of a double door go together; returns those that move
  toggle(d, x, z) { const L = d.mate && d.mate.goal === d.goal ? [d, d.mate] : [d]; for (const e of L) { if (e.goal) e.goal = 0; else { if (!e.p) e.side = this.away(e, x, z); e.goal = 1 } this.moving.add(e) } return L }
  set(d, goal, side, p = goal) { d.goal = goal; if (side) d.side = side; d.p = p; if (p === goal) this.moving.delete(d); else this.moving.add(d) }
  smash(q) { if (q.broken) return false; q.broken = 1; return true }
  reset() { for (const d of this.doors) { d.p = d.goal = d.broken = d.held = d.idle = 0; d.side = d.rate = 1; d.skip = null; d.skipMe = 0 } for (const q of this.panes) q.broken = 0; this.moving.clear() }
  // one tick. bodies: [{x, y, z}] with their height; a leaf waits for whoever stands in its way. rested(d): called when one has come to rest
  step(bodies, rested) {
    for (const d of this.moving) {
      const p = clamp(d.p + (d.goal ? 1 : -1) * DT * d.rate / DOOR.time, 0, 1), was = d.p
      // a sliding leaf opens beside people; closing, it waits for whoever is in the opening
      if (d.slide) { if (!d.goal && this.gap(d, bodies, true) < DOOR.hold) { d.held = 1; continue } d.p = p }
      else { const near = this.gap(d, bodies); d.p = p; const now = this.gap(d, bodies); if (now < DOOR.hold && now < near - 1e-6) { d.p = was; d.held = 1; continue } }          // it may move off somebody it touches, never closer
      d.held = 0; if (p === d.goal) { this.moving.delete(d); rested?.(d) }
    }
  }
  gap(d, bodies, shut) { const L = this.leaf(d, V2), O = shut ? [d.at[0], d.at[2]] : this.hinge(d, O2); let g = 1e9; for (const b of bodies) { if (b.y > d.at[1] + d.h || b.y + 1.6 < d.at[1]) continue; const x = b.x - O[0], z = b.z - O[1], k = clamp(x * L[0] + z * L[1], 0, d.w); g = Math.min(g, far2(x - L[0] * k, z - L[1] * k)) } return g }

  // the door somebody means: close by, in view, nothing solid between. s: movement state, base: the map alone
  pick(s, eye, yaw, pitch, base) {
    const fx = -Math.sin(yaw), fz = -Math.cos(yaw); let best = null, v = 1e9
    for (const g of this.groups) { const B = g.box; if (!g.doors.length || s.x < B[0] - 2 || s.x > B[3] + 2 || s.z < B[2] - 2 || s.z > B[5] + 2 || s.y > B[4] || s.y + 2 < B[1]) continue
      for (const d of g.doors) {
        if (d.broken || Math.abs(s.y - d.at[1]) > 1.2) continue; const L = this.leaf(d, V2)
        // the leaf as it stands, and the opening it belongs to: looking at either will do
        for (const [ux, uz, more] of [[L[0], L[1], 0], [d.dx, d.dz, 0.3]]) {
          const x = s.x - d.at[0], z = s.z - d.at[2], k = clamp(x * ux + z * uz, 0.15 * d.w, 0.85 * d.w), px = d.at[0] + ux * k - s.x, pz = d.at[2] + uz * k - s.z, l = far2(px, pz); if (l > DOOR.reach) continue
          const c = l < 0.3 ? 1 : (px * fx + pz * fz) / l; if (c < DOOR.view) continue
          const q = l + more + (1 - c) * 1.5; if (q >= v) continue
          if (l > 0.4 && base) { const m = l - 0.12; if (base.ray(s.x, d.at[1] + 1.05, s.z, px / l, 0, pz / l, m) < m) continue }
          best = d; v = q
        }
      } }
    return best && { door: best, far: v }
  }
  // nearest leaf along a ray, or max; its normal in this.n. skip: a function that lets some pass
  ray(ox, oy, oz, dx, dy, dz, max, skip) {
    let best = max; this.n = null; this.at = null
    // NET-town: a plain test of the boxes, one after the other in a list, before anything is worked out
    const X = this.flatBox, W = this.withDoors, ex = ox + dx * max, ey = oy + dy * max, ez = oz + dz * max, x0 = Math.min(ox, ex) - 1e-4, x1 = Math.max(ox, ex) + 1e-4, y0 = Math.min(oy, ey) - 1e-4, y1 = Math.max(oy, ey) + 1e-4, z0 = Math.min(oz, ez) - 1e-4, z1 = Math.max(oz, ez) + 1e-4
    for (let w = 0; w < W.length; w++) {
      const j = W[w] * 6; if (X[j] > x1 || X[j + 3] < x0 || X[j + 2] > z1 || X[j + 5] < z0 || X[j + 1] > y1 || X[j + 4] < y0) continue; const g = this.groups[W[w]]
      if (!cross(g.box, ox, oy, oz, dx, dy, dz, best)) continue
      for (const d of g.doors) {
        if (d.mat === 'glass' || d.broken || skip?.(d) || !cross(d.box, ox, oy, oz, dx, dy, dz, best)) continue; const L = this.leaf(d, V2), O = this.hinge(d, O2), nx = -L[1], nz = L[0], x = ox - O[0], y = oy - d.at[1], z = oz - O[1]
        const t = slab(x * L[0] + z * L[1], dx * L[0] + dz * L[1], 0, d.w, y, dy, 0, d.h, x * nx + z * nz, dx * nx + dz * nz, -d.t / 2, d.t / 2); if (t < 1e-4 || t >= best) continue
        best = t; this.at = d; this.n = AX === 0 ? [L[0] * SG, 0, L[1] * SG] : AX === 1 ? [0, SG, 0] : [nx * SG, 0, nz * SG]
      }
    }
    return best
  }
  // whole panes a ray goes through up to a distance, nearest first: [[pane, distance]]; glass in doors too: [door, distance]
  glass(ox, oy, oz, dx, dy, dz, max) {
    const out = []
    for (const g of this.groups) {
      if (!cross(g.box, ox, oy, oz, dx, dy, dz, max)) continue
      for (const q of g.panes) {
        if (q.broken) continue; const n = q.n, f = n[0] * dx + n[1] * dy + n[2] * dz; if (Math.abs(f) < 1e-6) continue; const wx = q.p[0] - ox, wy = q.p[1] - oy, wz = q.p[2] - oz, t = (n[0] * wx + n[1] * wy + n[2] * wz) / f; if (t < 0 || t > max) continue
        const hx = dx * t - wx, hy = dy * t - wy, hz = dz * t - wz, a = (hx * q.u[0] + hy * q.u[1] + hz * q.u[2]) / q.uu, b = (hx * q.v[0] + hy * q.v[1] + hz * q.v[2]) / q.vv; if (a >= 0 && a <= 1 && b >= 0 && b <= 1) out.push([q, t])
      }
      for (const d of g.doors) if (d.mat === 'glass' && !d.broken) { const L = this.leaf(d, V2), O = this.hinge(d, O2), nx = -L[1], nz = L[0], x = ox - O[0], y = oy - d.at[1], z = oz - O[1], t = slab(x * L[0] + z * L[1], dx * L[0] + dz * L[1], 0.08, d.w - 0.08, y, dy, 0.3, d.h - 0.08, x * nx + z * nz, dx * nx + dz * nz, -d.t / 2, d.t / 2); if (t >= 0 && t <= max) out.push([d, t]) }
    }
    return out.sort((a, b) => a[1] - b[1])
  }
  // panes a blast reaches: [[pane, distance]]
  burst(x, y, z, r) { const out = []; for (const g of this.groups) { const B = g.box; if (x < B[0] - r || x > B[3] + r || z < B[2] - r || z > B[5] + r || y < B[1] - r || y > B[4] + r) continue; for (const q of [...g.panes, ...g.doors.filter(d => d.mat === 'glass')]) { if (q.broken) continue; const b = q.box, d = far3(Math.max(b[0] - x, 0, x - b[3]), Math.max(b[1] - y, 0, y - b[4]), Math.max(b[2] - z, 0, z - b[5])); if (d < r) out.push([q, d]) } } return out }
  // a shut door between two places on the ground, for bots
  between(ax, ay, az, bx, bz) {
    const short = Math.abs(ax - bx) < 2 * NIGH && Math.abs(az - bz) < 2 * NIGH, W = short ? this.by(this.nighDoors, (ax + bx) / 2, (az + bz) / 2) : this.withDoors
    for (let w = 0; w < W.length; w++) { const g = this.groups[W[w]], B = g.box; if (Math.max(ax, bx) < B[0] || Math.min(ax, bx) > B[3] || Math.max(az, bz) < B[2] || Math.min(az, bz) > B[5]) continue
      for (const d of g.doors) { if (!this.solid(d) || Math.abs(ay - d.at[1]) > 1.2) continue; if (over(d, ax, az, bx, bz)) return d } }
    return null
  }
}
// does the way from a to b on the ground go through this doorway?
export function over(d, ax, az, bx, bz) { const s = (x, z) => (x - d.at[0]) * -d.dz + (z - d.at[2]) * d.dx, u = (x, z) => (x - d.at[0]) * d.dx + (z - d.at[2]) * d.dz, a = s(ax, az), b = s(bx, bz); if (a * b > 0 || a === b) return false; const k = a / (a - b), t = u(ax, az) + (u(bx, bz) - u(ax, az)) * k; return t > -0.1 && t < d.w + 0.1 }
const V2 = [0, 0], O2 = [0, 0]; let AX = 0, SG = 1
function cross(B, ox, oy, oz, dx, dy, dz, max) {          // asked many times a picture: nothing is made here
  let a = 0, b = max
  for (let k = 0; k < 3; k++) { const o = k === 0 ? ox : k === 1 ? oy : oz, d = k === 0 ? dx : k === 1 ? dy : dz, lo = B[k], hi = B[k + 3]; if (Math.abs(d) < 1e-9) { if (o < lo || o > hi) return false; continue } let p = (lo - o) / d, q = (hi - o) / d; if (p > q) { const t = p; p = q; q = t } if (p > a) a = p; if (q < b) b = q; if (a > b) return false }
  return true
}
// distance to a box given in its own axes, or -1. Leaves the axis and side of the face in AX, SG
function slab(o0, d0, a0, b0, o1, d1, a1, b1, o2, d2, a2, b2) {
  let a = -1e9, b = 1e9; AX = 0; SG = 1
  for (let k = 0; k < 3; k++) { const o = k === 0 ? o0 : k === 1 ? o1 : o2, d = k === 0 ? d0 : k === 1 ? d1 : d2, lo = k === 0 ? a0 : k === 1 ? a1 : a2, hi = k === 0 ? b0 : k === 1 ? b1 : b2; if (Math.abs(d) < 1e-9) { if (o < lo || o > hi) return -1; continue } let p = (lo - o) / d, q = (hi - o) / d, s = -1; if (p > q) { const t = p; p = q; q = t; s = 1 } if (p > a) { a = p; AX = k; SG = s } if (q < b) b = q; if (a > b) return -1 }
  return a < 0 ? -1 : a
}

// ---- the map with its doors and panes: everything else keeps asking the World it knows
export const ROOM = 32768                                             // most triangles all doors and panes of one map may have
// the World that owns the lists of triangles, with room for doors and panes at their end. Made once for all matches on the map, also for a match that looks at it through a world of its own (Imposter): a copy for each took 700 MB in a big town, and the doors lay on the walls of the things
// spent: told of every list that has been replaced; a list whose buffer has the room already is only made longer (maps/prepare.js: slim)
export function tailed(w, spent = null) {
  while (!Object.prototype.hasOwnProperty.call(w, 'tri')) w = Object.getPrototypeOf(w)
  if (w.tail === undefined) { const grow = (a, k) => { if (spent && a.buffer.byteLength - a.byteOffset >= (w.count + ROOM) * k * a.BYTES_PER_ELEMENT) return new a.constructor(a.buffer, a.byteOffset, (w.count + ROOM) * k); const b = new a.constructor((w.count + ROOM) * k); b.set(a); spent?.(a); return b }; w.tri = grow(w.tri, 9); w.box = grow(w.box, 6); w.walk = grow(w.walk, 1); w.tail = null }
  return w
}
export function fit(base, list) {
  if (!list || !(list.doors?.length || list.panes?.length)) return base; const F = new Fixtures(list), n = base.count
  if (F.count > ROOM) throw Error('too many doors and panes')
  const root = tailed(base)
  const w = Object.create(base); w.fix = F; w.base = base; w.near = 0; w.n = null
  const mine = () => { if (root.tail === F) return; root.tail = F; root.tri.set(F.tri, n * 9); root.box.set(F.box, n * 6); root.walk.set(F.flat, n) }          // several matches share the map: whoever asks puts its own doors at the end of the list
  w.query = (ax, ay, az, bx, by, bz) => {
    let k = base.query(ax, ay, az, bx, by, bz); const H = base.hits, B = F.box; let own = false
    const G = F.flatBox, small = bx - ax < 2 * NIGH && bz - az < 2 * NIGH, W = small ? F.by(F.nigh, (ax + bx) / 2, (az + bz) / 2) : F.every; for (let w = 0; w < W.length; w++) {
      const q = W[w], j = q * 6; if (G[j] > bx || G[j + 3] < ax || G[j + 1] > by || G[j + 4] < ay || G[j + 2] > bz || G[j + 5] < az) continue; const g = F.groups[q]
      for (const L of [g.doors, g.panes]) for (const f of L) { if (f.w ? !F.solid(f) : f.broken) continue; for (let i = f.first; i < f.last; i++) { const o = i * 6; if (B[o] > bx || B[o + 3] < ax || B[o + 1] > by || B[o + 4] < ay || B[o + 2] > bz || B[o + 5] < az || k >= H.length) continue; H[k++] = n + i; own = true } }
    }
    if (own) mine(); return k
  }
  w.gather = (x, y, z, reach, down, up) => { w.near = w.query(x - reach, y - down, z - reach, x + reach, y + up, z + reach) }
  w.ray = (ox, oy, oz, dx, dy, dz, max, skip) => { const d = base.ray(ox, oy, oz, dx, dy, dz, max); w.n = base.n; w.hit = base.hit; w.door = null; const e = F.ray(ox, oy, oz, dx, dy, dz, d, skip); if (e < d) { w.n = F.n; w.hit = -1; w.door = F.at; return e } return d }
  // a round: how far it goes, how much of its force is left behind a leaf, and what it goes through. gun: its numbers from rules.js
  w.shot = (o, d, max, gun) => {
    const through = [], strong = gun && !gun.pellets && !gun.melee && gun.dmg >= DOOR.strong, far = w.ray(o[0], o[1], o[2], d[0], d[1], d[2], max, q => strong && q.mat === 'wood'), wall = w.n
    if (strong) { let from = 0, e; const seen = new Set(); while ((e = F.ray(o[0], o[1], o[2], d[0], d[1], d[2], far, q => q.mat !== 'wood' || seen.has(q))) < far) { seen.add(F.at); through.push([F.at, e]); if (++from > 3) break } }
    w.n = wall; return { far, through, keep: at => through.reduce((k, [, e]) => e < at ? k * DOOR.wood : k, 1) }
  }
  return w
}
// invisible walls that kept people out of a painted room, without those that stand in a room one can now enter (its box: public/models/<map>.rooms.json)
export const freeBlocks = (blocks, rooms) => rooms?.length ? blocks.filter(b => { const x = (b[0] + b[3]) / 2, y = (b[1] + b[4]) / 2, z = (b[2] + b[5]) / 2; return !rooms.some(({ box: q }) => x > q[0] && x < q[3] && y > q[1] && y < q[4] && z > q[2] && z < q[5]) }) : blocks
