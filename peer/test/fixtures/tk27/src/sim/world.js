// Collision world shared by client and server: the map's own triangles in a 1 m column grid.
import { far3 } from './far.js'
export const FOLIAGE = 19                        // soft material (trees): no collision. Index into public/three/scene.json materials; a test checks the name
export let DT = 1 / 120
export const stride = k => { DT = k / 120 }          // Hold, server only: a far bot's step of k ticks in one go (rules.js playTick); set back at once
// invisible walls [x0, y0, z0, x1, y1, z1] as a mesh the World takes like any other
export function blockMesh(list) {
  const P = []
  for (const [a, b, c, d, e, f] of list) {
    const v = [[a, b, c], [d, b, c], [d, b, f], [a, b, f], [a, e, c], [d, e, c], [d, e, f], [a, e, f]]
    for (const q of [[0, 1, 2, 3], [4, 7, 6, 5], [0, 4, 5, 1], [1, 5, 6, 2], [2, 6, 7, 3], [3, 7, 4, 0]]) for (const i of [q[0], q[1], q[2], q[0], q[2], q[3]]) P.push(...v[i])
  }
  const pos = new Float32Array(P); return { name: 'blocks', matter: 255, pos, idx: Uint32Array.from({ length: pos.length / 3 }, (_, i) => i) }
}

// a height in the steps of World.tight; beyond its range it lets everything through that the exact test may want
const sieve = v => { const q = v * 50; return q > 32760 ? 32767 : q < -32760 ? -32768 : q }
// is the face with this normal (of any length) too steep to stand on? Math.hypot, slow and exact, only where the plain sum is too close to call
const steep = (a, b, c) => { const l = 0.4624 * (a * a + b * b + c * c), q = b * b; return q > l * 1.000001 && l > 1e-290 ? false : q < l * 0.999999 ? true : !(Math.abs(b) > 0.68 * Math.hypot(a, b, c)) }
// the faces of all meshes a body or a round can meet, one after another
// spare: this many more faces fit behind them in the same buffer, and nothing is copied at the end (maps/prepare.js: slim)
export function faces(meshes, skip = ['far'], spare = 0) {
  let room = 0, len = 0, f = 0; for (const m of meshes) if (!skip.includes(m.name)) room += m.idx.length * 3; const T = new Float32Array(room + spare * 9), Q = new Uint8Array(room / 9)
  for (const m of meshes) {
    if (skip.includes(m.name)) continue
    const P = m.pos, I = m.idx, C = m.tint, one = m.matter
    for (let t = 0; t < I.length; t += 3) {
      const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3, mat = C ? C[I[t] * 4 + 3] : 0; if (mat === FOLIAGE) continue
      const ax = P[a], ay = P[a + 1], az = P[a + 2], bx = P[b], by = P[b + 1], bz = P[b + 2], cx = P[c], cy = P[c + 1], cz = P[c + 2], ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, l = nx * nx + ny * ny + nz * nz; if (l < 1.0001e-14 && Math.hypot(nx, ny, nz) < 1e-7) continue
      T[len] = ax; T[len + 1] = ay; T[len + 2] = az; T[len + 3] = bx; T[len + 4] = by; T[len + 5] = bz; T[len + 6] = cx; T[len + 7] = cy; T[len + 8] = cz; Q[f++] = one ?? mat; len += 9
    }
  }
  const out = { T: spare ? T.subarray(0, len) : T.slice(0, len), Q: Q.slice(0, f) }; if (!spare) T.buffer.transfer?.(0); Q.buffer.transfer?.(0); return out          // the roomy first lists go at once: hundreds of megabytes on a town, while it loads
}
export class World {
  constructor(meshes, skip = ['far']) { this.fill(faces(meshes, skip)) }
  static of(f) { const w = Object.create(World.prototype); w.fill(f); return w }
  // T: nine numbers a face, Q: what each is made of (faces below). A part of its own, so that maps/prepare.js can have it done beside its other work
  fill({ T, Q }) {
    this.tri = T; const n = this.count = T.length / 9; this.mat = Q; const B = this.box = new Float32Array(n * 6), W = this.walk = new Uint8Array(n)                  // walk: faces flat enough to stand on
    let x0 = 1e9, z0 = 1e9, x1 = -1e9, z1 = -1e9
    for (let i = 0, o = 0, e = 0; i < n; i++, o += 9, e += 6) {
      const ax = T[o], ay = T[o + 1], az = T[o + 2], bx = T[o + 3], by = T[o + 4], bz = T[o + 5], cx = T[o + 6], cy = T[o + 7], cz = T[o + 8]
      const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az, a = uy * vz - uz * vy, b = uz * vx - ux * vz, c = ux * vy - uy * vx; W[i] = steep(a, b, c) ? 0 : 1
      const lx = Math.min(ax, bx, cx), lz = Math.min(az, bz, cz), hx = Math.max(ax, bx, cx), hz = Math.max(az, bz, cz); B[e] = lx; B[e + 1] = Math.min(ay, by, cy); B[e + 2] = lz; B[e + 3] = hx; B[e + 4] = Math.max(ay, by, cy); B[e + 5] = hz
      if (lx < x0) x0 = lx; if (lz < z0) z0 = lz; if (hx > x1) x1 = hx; if (hz > z1) z1 = hz
    }
    this.x0 = Math.floor(x0) - 1; this.z0 = Math.floor(z0) - 1
    this.nx = Math.ceil(x1) + 1 - this.x0; this.nz = Math.ceil(z1) + 1 - this.z0
    // compressed cell lists: start[cell] .. start[cell + 1] into items. First how many each cell gets, then which
    const { nx, nz, x0: X, z0: Z } = this, start = this.start = new Uint32Array(nx * nz + 1); let at = null, items = null, yes = new Uint8Array(1 << 20), q = 0          // yes: what _touches said in the first round
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0, e = 0; i < n; i++, e += 6) {
        const ax = Math.floor(B[e]) - X, bx = Math.floor(B[e + 3]) - X, az = Math.floor(B[e + 2]) - Z, bz = Math.floor(B[e + 5]) - Z
        if (bx - ax < 2 || bz - az < 2) { if (pass === 0) { for (let x = ax; x <= bx; x++) for (let c = x * nz + az, z = x * nz + bz; c <= z; c++) start[c + 1]++ } else for (let x = ax; x <= bx; x++) for (let c = x * nz + az, z = x * nz + bz; c <= z; c++) items[at[c]++] = i; continue }
        if (pass === 0) { const more = q + (bx - ax + 1) * (bz - az + 1); if (more > yes.length) { const y = new Uint8Array(Math.max(more, yes.length * 2)); y.set(yes); yes = y } for (let x = ax; x <= bx; x++) for (let z = az; z <= bz; z++) if (this._touches(i, x + X, z + Z)) { yes[q++] = 1; start[x * nz + z + 1]++ } else yes[q++] = 0 }
        else for (let x = ax; x <= bx; x++) for (let z = az; z <= bz; z++) if (yes[q++] === 1) items[at[x * nz + z]++] = i
      }
      if (pass === 0) { q = 0; for (let c = 0; c < nx * nz; c++) start[c + 1] += start[c]; at = start.slice(); items = this.items = new Uint32Array(start[start.length - 1]) }
    }
    this.mark = new Uint32Array(n); this.stamp = 0
    this.hits = new Uint32Array(16384); this.near = 0
    this.bounds = null                             // {x0, x1, z0, z1}: playable area
  }

  // plan-view triangle against a unit cell, so long diagonals do not fill their whole bounding box
  _touches(i, x, z) {
    const T = this.tri, o = i * 9
    for (let k = 0; k < 3; k++) {
      const p = o + k * 3, q = o + (k + 1) % 3 * 3, r = o + (k + 2) % 3 * 3; let nx = T[q + 2] - T[p + 2], nz = T[p] - T[q]
      if ((T[r] - T[p]) * nx + (T[r + 2] - T[p + 2]) * nz > 0) { nx = -nx; nz = -nz }       // n points away from the triangle
      if (((nx > 0 ? x : x + 1) - T[p]) * nx + ((nz > 0 ? z : z + 1) - T[p + 2]) * nz > 1e-6) return false
    }
    return true
  }

  // NET-town: the heights of every face of a cell list, in steps of 2 cm, rounded outwards; only a sieve before the exact test. Server, Hold: about 4 bytes a list entry
  tight() {
    if (this.sift) return; const I = this.items, B = this.box, n = I.length, L = new Int16Array(n * 2), c = v => Math.max(-32768, Math.min(32767, v))          // lowest and highest of each entry side by side
    for (let k = 0; k < n; k++) { const o = I[k] * 6; L[k * 2] = c(Math.floor(B[o + 1] * 50) - 1); L[k * 2 + 1] = c(Math.ceil(B[o + 4] * 50) + 1) }
    // and of each cell as a whole: most cells a look passes over are left after this one question
    const S = this.start, m = S.length - 1, F = this.span = new Int16Array(m * 2); for (let k = 0; k < m; k++) { let a = 32767, b = -32768; for (let i = S[k] * 2, e = S[k + 1] * 2; i < e; i += 2) { if (L[i] < a) a = L[i]; if (L[i + 1] > b) b = L[i + 1] } F[k * 2] = a; F[k * 2 + 1] = b } this.sift = L
  }

  // indices of triangles whose boxes meet the given box
  query(ax, ay, az, bx, by, bz) {
    const s = ++this.stamp, B = this.box, H = this.hits, L = this.sift, qa = sieve(ay), qb = sieve(by); let n = 0
    const cx0 = Math.max(0, Math.floor(ax) - this.x0), cx1 = Math.min(this.nx - 1, Math.floor(bx) - this.x0)
    const cz0 = Math.max(0, Math.floor(az) - this.z0), cz1 = Math.min(this.nz - 1, Math.floor(bz) - this.z0)
    for (let x = cx0; x <= cx1; x++) for (let z = cz0; z <= cz1; z++) {
      const c = x * this.nz + z
      for (let k = this.start[c], e = this.start[c + 1]; k < e; k++) {
        if (L && (L[k * 2] > qb || L[k * 2 + 1] < qa)) continue; const i = this.items[k]; if (this.mark[i] === s) continue
        this.mark[i] = s; const o = i * 6
        if (B[o] > bx || B[o + 3] < ax || B[o + 1] > by || B[o + 4] < ay || B[o + 2] > bz || B[o + 5] < az) continue
        if (n < H.length) H[n++] = i
      }
    }
    return n
  }

  // collect everything a step could touch once; resolve() and clear() then only look at that list
  gather(x, y, z, reach, down, up) { this.near = this.query(x - reach, y - down, z - reach, x + reach, y + up, z + reach) }

  // nearest wall along a ray: distance, or max if clear. Normal left in this.n
  ray(ox, oy, oz, dx, dy, dz, max) {
    const T = this.tri, B = this.box, s = ++this.stamp, L = this.sift, F = this.span; let best = max; this.n = null
    let cx = Math.floor(ox), cz = Math.floor(oz)
    const sx = dx > 0 ? 1 : -1, sz = dz > 0 ? 1 : -1, tdx = Math.abs(1 / dx), tdz = Math.abs(1 / dz)
    let tx = dx === 0 ? Infinity : ((dx > 0 ? cx + 1 - ox : ox - cx) * tdx), tz = dz === 0 ? Infinity : ((dz > 0 ? cz + 1 - oz : oz - cz) * tdz), t = 0
    while (t <= best) {
      const gx = cx - this.x0, gz = cz - this.z0
      if (gx >= 0 && gz >= 0 && gx < this.nx && gz < this.nz) {
        const c = gx * this.nz + gz, ya = oy + dy * t, yb = oy + dy * Math.min(best, tx, tz), lo = Math.min(ya, yb) - 2e-3, hi = Math.max(ya, yb) + 2e-3, qa = sieve(lo), qb = sieve(hi)          // the heights the ray has over this cell
        if (!F || F[c * 2] <= qb && F[c * 2 + 1] >= qa) for (let k = this.start[c], e = this.start[c + 1]; k < e; k++) {
          if (L && (L[k * 2] > qb || L[k * 2 + 1] < qa)) continue; const i = this.items[k]; if (B[i * 6 + 1] > hi || B[i * 6 + 4] < lo || this.mark[i] === s) continue
          this.mark[i] = s; const o = i * 9
          const e1x = T[o + 3] - T[o], e1y = T[o + 4] - T[o + 1], e1z = T[o + 5] - T[o + 2], e2x = T[o + 6] - T[o], e2y = T[o + 7] - T[o + 1], e2z = T[o + 8] - T[o + 2]
          const hx = dy * e2z - dz * e2y, hy = dz * e2x - dx * e2z, hz = dx * e2y - dy * e2x, det = e1x * hx + e1y * hy + e1z * hz
          if (det > -1e-10 && det < 1e-10) continue
          const f = 1 / det, qx = ox - T[o], qy = oy - T[o + 1], qz = oz - T[o + 2], u = f * (qx * hx + qy * hy + qz * hz)
          if (u < 0 || u > 1) continue
          const rx = qy * e1z - qz * e1y, ry = qz * e1x - qx * e1z, rz = qx * e1y - qy * e1x, v = f * (dx * rx + dy * ry + dz * rz)
          if (v < 0 || u + v > 1) continue
          const d = f * (e2x * rx + e2y * ry + e2z * rz)
          if (d > 1e-4 && d < best) {
            best = d; this.hit = i; let a = e1y * e2z - e1z * e2y, b = e1z * e2x - e1x * e2z, c2 = e1x * e2y - e1y * e2x; const l = far3(a, b, c2) * (a * dx + b * dy + c2 * dz > 0 ? -1 : 1)
            this.n = [a / l, b / l, c2 / l]
          }
        }
      } else if (t > 400) break
      if (tx < tz) { t = tx; tx += tdx; cx += sx } else { t = tz; tz += tdz; cz += sz }
      if (t === Infinity) break
    }
    return best
  }
}

// closest point on triangle o to (px, py, pz), written to C[0..2]
const C = new Float64Array(3)
export { C as NEAREST }
export function closest(T, o, px, py, pz) {
  const ax = T[o], ay = T[o + 1], az = T[o + 2], bx = T[o + 3], by = T[o + 4], bz = T[o + 5], cx = T[o + 6], cy = T[o + 7], cz = T[o + 8]
  const abx = bx - ax, aby = by - ay, abz = bz - az, acx = cx - ax, acy = cy - ay, acz = cz - az, apx = px - ax, apy = py - ay, apz = pz - az
  const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz
  if (d1 <= 0 && d2 <= 0) { C[0] = ax; C[1] = ay; C[2] = az; return }
  const bpx = px - bx, bpy = py - by, bpz = pz - bz, d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz
  if (d3 >= 0 && d4 <= d3) { C[0] = bx; C[1] = by; C[2] = bz; return }
  const vc = d1 * d4 - d3 * d2
  if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3); C[0] = ax + v * abx; C[1] = ay + v * aby; C[2] = az + v * abz; return }
  const cpx = px - cx, cpy = py - cy, cpz = pz - cz, d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz
  if (d6 >= 0 && d5 <= d6) { C[0] = cx; C[1] = cy; C[2] = cz; return }
  const vb = d5 * d2 - d1 * d6
  if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6); C[0] = ax + w * acx; C[1] = ay + w * acy; C[2] = az + w * acz; return }
  const va = d3 * d6 - d5 * d4
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const w = (d4 - d3) / (d4 - d3 + d5 - d6); C[0] = bx + w * (cx - bx); C[1] = by + w * (cy - by); C[2] = bz + w * (cz - bz); return }
  const q = 1 / (va + vb + vc), v = vb * q, w = vc * q
  C[0] = ax + abx * v + acx * w; C[1] = ay + aby * v + acy * w; C[2] = az + abz * v + acz * w
}

// Height on the vertical axis (x, z, y0..y1) nearest to triangle o; the nearest triangle point ends in C.
function axisTri(T, o, x, z, y0, y1) {
  let best = 1e18, by = y0, bx = 0, cy = 0, bz = 0
  const take = y => { const d = (C[0] - x) ** 2 + (C[1] - y) ** 2 + (C[2] - z) ** 2; if (d < best) { best = d; by = y; bx = C[0]; cy = C[1]; bz = C[2] } }
  closest(T, o, x, y0, z); take(y0)
  if (y1 > y0) {
    closest(T, o, x, y1, z); take(y1)
    // edges against the vertical axis: nearest in plan view, then clamped in height
    for (let e = 0; e < 3; e++) {
      const i = o + e * 3, j = o + ((e + 1) % 3) * 3, ex = T[j] - T[i], ey = T[j + 1] - T[i + 1], ez = T[j + 2] - T[i + 2], l = ex * ex + ez * ez
      if (l < 1e-12) continue
      const s = Math.min(1, Math.max(0, ((x - T[i]) * ex + (z - T[i + 2]) * ez) / l)), y = T[i + 1] + ey * s
      if (y > y0 && y < y1) { C[0] = T[i] + ex * s; C[1] = y; C[2] = T[i + 2] + ez * s; take(y) }
    }
    // vertical faces and edges: any shared height is as near as it gets
    const lo = Math.max(y0, Math.min(T[o + 1], T[o + 4], T[o + 7])), hi = Math.min(y1, Math.max(T[o + 1], T[o + 4], T[o + 7]))
    if (hi > lo) { const m = (lo + hi) / 2; closest(T, o, x, m, z); take(m) }
  }
  C[0] = bx; C[1] = cy; C[2] = bz
  return by
}

// Push an upright capsule (feet at p) out of the world. Contacts: {ground, nx, ny, nz (best ground), wall: [nx, nz] | null, ceil}
export function resolve(world, p, r, h, out) {
  out.ground = false; out.ny = 0; out.ceil = false; out.wall = false; out.wx = out.wz = 0
  const T = world.tri
  for (let it = 0; it < 5; it++) {
    const n = world.near, B = world.box, H = world.hits, ax = p[0] - r, bx = p[0] + r, ay = p[1], by = p[1] + h, az = p[2] - r, bz = p[2] + r
    let deep = 0, dx = 0, dy = 0, dz = 0, lift = 0
    for (let k = 0; k < n; k++) {
      const c = H[k] * 6; if (B[c] > bx || B[c + 3] < ax || B[c + 1] > by || B[c + 4] < ay || B[c + 2] > bz || B[c + 5] < az) continue
      const o = H[k] * 9, y = axisTri(T, o, p[0], p[2], p[1] + r, p[1] + h - r)
      let nx = p[0] - C[0], ny = y - C[1], nz = p[2] - C[2]; const d2 = nx * nx + ny * ny + nz * nz
      if (d2 >= r * r) continue
      const d = Math.sqrt(d2), pen = r - d
      if (d < 1e-6) { nx = 0; ny = 1; nz = 0 } else { nx /= d; ny /= d; nz /= d }
      if (ny > 0.16 && (world.walk[H[k]] || ny > 0.68)) {
        // a walkable surface or its edge: rise straight up onto it, like a foot on a kerb
        const flat = ny > 0.68, m = flat ? ny : 0.72
        if (m > out.ny) { out.ground = true; out.ny = m; out.nx = flat ? nx : 0; out.nz = flat ? nz : 0 }
        const dh2 = (p[0] - C[0]) ** 2 + (p[2] - C[2]) ** 2, up = C[1] + Math.sqrt(Math.max(0, r * r - dh2)) - y
        if (up > lift) lift = up
        continue
      }
      if (pen > deep) { deep = pen; dx = nx; dy = ny; dz = nz }
    }
    if (lift > 1e-5) { p[1] += lift; continue }
    if (deep < 1e-5) return
    if (dy < -0.5) out.ceil = true; else if (deep > 1e-4) { out.wall = true; out.wx = dx; out.wz = dz }
    p[0] += dx * deep; p[1] += dy * deep; p[2] += dz * deep
  }
}

// is there room for a capsule here? (within the gathered list)
export function clear(world, x, y, z, r, h) {
  const n = world.near, B = world.box
  for (let k = 0; k < n; k++) {
    const c = world.hits[k] * 6; if (B[c] > x + r || B[c + 3] < x - r || B[c + 1] > y + h || B[c + 4] < y || B[c + 2] > z + r || B[c + 5] < z - r) continue
    const yy = axisTri(world.tri, world.hits[k] * 9, x, z, y + r, y + h - r)
    if ((x - C[0]) ** 2 + (yy - C[1]) ** 2 + (z - C[2]) ** 2 < (r - 0.01) ** 2) return false
  }
  return true
}
