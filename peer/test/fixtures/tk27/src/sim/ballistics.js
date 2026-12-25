// How everything that is shot or thrown flies, for server and browser alike: air drag, gravity, walls, ricochets, bodies.
// Only + - * / and square roots decide a flight (IEEE gives these the same result in every browser and in Node), and all chance comes from a seed both ends know,
// so the browser draws exactly the path the server judges.
import { DT } from './world.js'
import { matterOf, WATERS, FLESH } from './matter.js'
import { THICK, baseOf, shareOf } from './wounds.js'

// ---- the air: 15 °C at sea level (ICAO standard atmosphere), the one the published tables use
export const AIR = { rho: 1.225, sound: 340.3, g: 9.80665, wind: null }          // wind: [x, z] in m/s. Built in, never switched on
// Standard drag curves, coefficient against the speed as a multiple of the speed of sound: the jump at 1 is the sound barrier. G1: flat-based bullets; G7: long boat-tailed ones; GS: a ball
const G1 = [0, .2629, .05, .2558, .1, .2487, .15, .2413, .2, .2344, .25, .2278, .3, .2214, .35, .2155, .4, .2104, .45, .2061, .5, .2032, .55, .202, .6, .2034, .7, .2165, .725, .223, .75, .2313, .775, .2417, .8, .2546, .825, .2706, .85, .2901, .875, .3136, .9, .3415, .925, .3734, .95, .4084, .975, .4448, 1, .4805, 1.025, .5136, 1.05, .5427, 1.075, .5677, 1.1, .5883, 1.125, .6053, 1.15, .6191, 1.2, .6393, 1.25, .6518, 1.3, .6589, 1.35, .6621, 1.4, .6625, 1.45, .6607, 1.5, .6573, 1.55, .6528, 1.6, .6474, 1.65, .6413, 1.7, .6347, 1.75, .628, 1.8, .621, 1.85, .6141, 1.9, .6072, 1.95, .6003, 2, .5934, 2.05, .5867, 2.1, .5804, 2.15, .5743, 2.2, .5685, 2.25, .563, 2.3, .5577, 2.35, .5527, 2.4, .5481, 2.45, .5438, 2.5, .5397, 2.6, .5325, 2.7, .5264, 2.8, .5211, 2.9, .5168, 3, .5133, 3.2, .5084, 3.5, .504, 4, .5006, 5, .4988]
const G7 = [0, .1198, .5, .1194, .65, .1197, .7, .1202, .725, .1207, .75, .1215, .775, .1226, .8, .1242, .825, .1266, .85, .1306, .875, .1368, .9, .1464, .925, .166, .95, .2054, .975, .2993, 1, .3803, 1.025, .4015, 1.05, .4043, 1.075, .4034, 1.1, .4014, 1.125, .3987, 1.15, .3955, 1.2, .3884, 1.25, .381, 1.3, .3732, 1.35, .3657, 1.4, .358, 1.5, .344, 1.55, .3376, 1.6, .3315, 1.65, .326, 1.7, .3209, 1.75, .316, 1.8, .3117, 1.85, .3078, 1.9, .3042, 1.95, .301, 2, .298, 2.05, .2951, 2.1, .2922, 2.15, .2892, 2.2, .2864, 2.25, .2835, 2.3, .2807, 2.35, .2779, 2.4, .2752, 2.45, .2725, 2.5, .2697, 2.6, .2643, 2.7, .2588, 2.8, .2533, 2.9, .2479, 3, .2424, 3.2, .2313, 3.5, .2154, 4, .1935, 5, .1618]
const GS = [0, .4662, .2, .4772, .4, .4882, .5, .497, .55, .508, .6, .526, .65, .559, .7, .592, .75, .6258, .8, .661, .85, .6985, .9, .737, .95, .7757, 1, .814, 1.05, .8512, 1.1, .887, 1.15, .921, 1.2, .951, 1.25, .974, 1.3, .991, 1.35, .999, 1.4, 1.003, 1.5, 1.008, 1.6, 1.009, 1.8, 1.007, 2, 1.001, 2.5, .981, 3, .961, 4, .928, 5, .92]

// ---- the rounds. v: metres per second at the muzzle; m: kilograms; d: calibre in metres; bc: ballistic coefficient (lb/in², on its curve); zero: metres at which the sights are true;
// yaw: how much a bullet that tumbles in wood, earth or flesh grows across its path. Loads and coefficients as published (reports/bullets.md names the tables)
const gr = 6.479891e-5
export const ROUNDS = {
  sr28:   { name: '5.56 x 45, 55 grain ball',        v: 884, m: 55 * gr,   d: 0.00570, curve: G1, bc: 0.247, zero: 50,  yaw: 2 },
  trine:  { name: '5.56 x 45, 77 grain match',       v: 838, m: 77 * gr,   d: 0.00570, curve: G1, bc: 0.362, zero: 50,  yaw: 2 },
  mule:   { name: '7.62 x 51, 147 grain ball',       v: 847, m: 147 * gr,  d: 0.00782, curve: G1, bc: 0.398, zero: 50,  yaw: 1.7 },
  marker: { name: '.308 Winchester, 168 grain match', v: 823, m: 168 * gr, d: 0.00782, curve: G1, bc: 0.462, zero: 100, yaw: 1.7 },
  lance:  { name: '.300 Winchester Magnum, 190 grain match', v: 869, m: 190 * gr, d: 0.00782, curve: G1, bc: 0.533, zero: 100, yaw: 1.4 },
  wasp:   { name: '9 x 19 +P, 124 grain',            v: 365, m: 124 * gr,  d: 0.00902, curve: G1, bc: 0.165, zero: 25,  yaw: 1.2 },
  flick:  { name: '10 mm Auto, 180 grain',           v: 381, m: 180 * gr,  d: 0.01016, curve: G1, bc: 0.165, zero: 25,  yaw: 1.2 },
  stub:   { name: '9 x 19, 115 grain, short barrel', v: 320, m: 115 * gr,  d: 0.00902, curve: G1, bc: 0.155, zero: 25,  yaw: 1.2 },
  slab:   { name: '12 gauge, 00 buckshot',           v: 404, m: 53.8 * gr, d: 0.00838, curve: GS, bc: 0,     zero: 20,  yaw: 1 },          // each of the balls
}
export const LIFE = 120, SLOW = 45, HEAD = 4                     // ticks a bullet lives at most: a second, which is 600 m for a rifle, 290 for a pistol, 200 for buckshot; metres per second below which it is spent; ticks of flight it gets for free, see server/rounds.js
const FINE = 64                                                  // drag is kept as a table of this many steps per Mach
for (const r of Object.values(ROUNDS)) {
  r.area = 0.7853981633974483 * r.d * r.d; const T = r.drag = new Float64Array(5 * FINE + 2), c = r.curve, k = r.curve === GS ? AIR.rho * r.area / (2 * r.m) : 0.39269908169872414 * AIR.rho / (r.bc * 703.0695796)
  for (let i = 0, j = 0; i < T.length; i++) { const M = Math.min(5, i / FINE); while (j + 4 < c.length && c[j + 2] < M) j += 2; T[i] = k * (c[j + 1] + (c[j + 3] - c[j + 1]) * (M - c[j]) / (c[j + 2] - c[j])) }          // times v² = metres per second lost per second
}
export const dragOf = (r, v) => { const x = Math.min(5 * FINE, v / AIR.sound * FINE), i = Math.floor(x), T = r.drag; return (T[i] + (T[i + 1] - T[i]) * (x - i)) * v * v }

// ---- sums the same everywhere: Math.sin, cos and hypot may differ in the last digit from browser to browser
const PI = 3.141592653589793
export function sincos(a, out) {
  a -= Math.floor(a / (2 * PI) + 0.5) * 2 * PI; let s = 1; if (a > PI / 2) { a = PI - a; s = -1 } else if (a < -PI / 2) { a = -PI - a; s = -1 } const q = a * a
  out[0] = a * (1 + q * (-1 / 6 + q * (1 / 120 + q * (-1 / 5040 + q * (1 / 362880 + q * (-1 / 39916800 + q / 6227020800))))))
  out[1] = s * (1 + q * (-1 / 2 + q * (1 / 24 + q * (-1 / 720 + q * (1 / 40320 + q * (-1 / 3628800 + q * (1 / 479001600 - q / 87178291200))))))); return out
}
function dice(b) { b.r = b.r + 0x6D2B79F5 | 0; let t = Math.imul(b.r ^ b.r >>> 15, 1 | b.r); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 }

// ---- one free flight straight ahead, for the tables: speed and time at every metre, and the lift that makes the sights true
const tables = new Map()
export function flight(r) {
  let F = tables.get(r); if (F) return F; const N = 1201, V = new Float64Array(N), T = new Float64Array(N), Y = new Float64Array(N), h = 1 / 960; let x = 0, y = 0, vx = r.v, vy = 0, t = 0, i = 1; V[0] = r.v
  while (i < N && t < 12) { const x0 = x, y0 = y, v = Math.sqrt(vx * vx + vy * vy), a = dragOf(r, v) / v, mx = vx - a * vx * h / 2, my = vy - (a * vy + AIR.g) * h / 2, w = Math.sqrt(mx * mx + my * my), b = dragOf(r, w) / w; x += mx * h; y += my * h; vx -= b * mx * h; vy -= (b * my + AIR.g) * h; t += h; while (i < N && x >= i) { const k = (i - x0) / (x - x0); V[i] = Math.sqrt(vx * vx + vy * vy) + (1 - k) * h * dragOf(r, vx); T[i] = t - (1 - k) * h; Y[i] = y0 + (y - y0) * k; i++ } }
  for (; i < N; i++) { V[i] = V[i - 1]; T[i] = T[i - 1] + 1 / Math.max(1, V[i]); Y[i] = Y[i - 1] }
  F = { V, T, Y, lift: -Y[r.zero] / r.zero }; tables.set(r, F); return F
}
const at = (A, d) => { d = Math.max(0, Math.min(1199, d)); const i = Math.floor(d); return A[i] + (A[i + 1] - A[i]) * (d - i) }
export const speedAt = (r, d) => at(flight(r).V, d), timeAt = (r, d) => at(flight(r).T, d)
// how far the bullet is above (+) or under (-) the point aimed at
export const pathAt = (r, d) => at(flight(r).Y, d) + flight(r).lift * d

// ---- what a hit does: by the energy that is left. A bullet opens fully down to the energy it has at the gun's near distance, less and less down to that at its far one,
// and after that the wound shrinks with the energy (to the power 3/4: a slow bullet is weak, not harmless). Whatever takes speed, air, a fence or somebody else, takes harm in the same way
export function force(w, energy) {
  const r = w.round; let c = r.curveOf?.get(w.near * 1000 + w.far); if (!c) { const e = d => 0.5 * r.m * speedAt(r, d) ** 2, far = Math.min(w.far, 1000); (r.curveOf ||= new Map()).set(w.near * 1000 + w.far, c = [e(w.near), e(far)]) }
  return energy >= c[0] ? 1 : energy > c[1] ? w.low + (1 - w.low) * (energy - c[1]) / (c[0] - c[1]) : w.low * Math.sqrt(energy / c[1]) * Math.sqrt(Math.sqrt(energy / c[1]))
}
export const harm = (w, part, energy) => Math.max(1, Math.round(w.dmg * force(w, energy) * shareOf(w, part)))
export const energyAt = (w, d) => 0.5 * w.round.m * speedAt(w.round, d) ** 2

// ---- the shot as it goes over the wire: two angles, how wide the pellets go, a number that is the seed. Both ends work with these rounded values
const YAW = 65536 / (2 * PI), PITCH = 32767 / 1.5708, WIDE = 2000, SC = [0, 0]
export const packYaw = y => ((Math.round(y * YAW) % 65536) + 65536) % 65536, packPitch = p => Math.max(-32767, Math.min(32767, Math.round(p * PITCH))), packWide = o => Math.max(0, Math.min(255, Math.round(o * WIDE)))
// shot: {x, y, z, yaw, pitch, wide (all packed), n: number of the shot, by: who}. Returns the bullets, not yet moving
export function launch(w, shot) {
  const r = w.round, count = w.pellets || 1, L = [], Y = shot.yaw / YAW, P = shot.pitch / PITCH, wide = shot.wide / WIDE
  for (let i = 0; i < count; i++) {
    let y = Y, p = P; if (count > 1) { const o = wide * Math.sqrt((i + 0.4) / count); sincos((shot.n * 3 + i) * 2.399963, SC); const s = SC[0], c = SC[1]; sincos(P, SC); y += c * o / Math.max(0.3, SC[1]); p = Math.min(1.55, P + s * o) }
    sincos(p, SC); const sp = SC[0], cp = SC[1]; sincos(y, SC); const dx = -SC[0] * cp, dz = -SC[1] * cp, k = flight(r).lift * r.v
    // the barrel points a little above the sight, square to the line of aim
    L.push({ on: true, i, w, x: shot.x, y: shot.y, z: shot.z, vx: dx * r.v - -SC[0] * sp * k, vy: sp * r.v + cp * k, vz: dz * r.v - -SC[1] * sp * k, m: 1, drag: 1, n: 0, way: 0, turns: 0, walls: 0, free: 0, hop: 0, round: r, r: Math.imul(shot.n + 1, 73856093) ^ Math.imul(shot.by + 1, 19349663) ^ Math.imul(i + 1, 83492791) | 0 })
  }
  return L
}
export const energyOf = b => 0.5 * b.round.m * b.m * (b.vx * b.vx + b.vy * b.vy + b.vz * b.vz)

// ---- walls: every face a line meets within a short stretch, in order, with its side; from that how thick the thing is and what it is made of
const FACES = []
function faces(W, ox, oy, oz, dx, dy, dz, max) {
  const base = W.base || W, T = base.tri, B = base.box, s = ++base.stamp; let n = 0, cx = Math.floor(ox), cz = Math.floor(oz), t = 0; const sx = dx > 0 ? 1 : -1, sz = dz > 0 ? 1 : -1, tdx = Math.abs(1 / dx), tdz = Math.abs(1 / dz); let tx = dx === 0 ? Infinity : (dx > 0 ? cx + 1 - ox : ox - cx) * tdx, tz = dz === 0 ? Infinity : (dz > 0 ? cz + 1 - oz : oz - cz) * tdz
  while (t <= max) {
    const gx = cx - base.x0, gz = cz - base.z0, ya = oy + dy * t, yb = oy + dy * Math.min(max, tx, tz), lo = Math.min(ya, yb) - 2e-3, hi = Math.max(ya, yb) + 2e-3
    if (gx >= 0 && gz >= 0 && gx < base.nx && gz < base.nz) for (let c = gx * base.nz + gz, k = base.start[c], e = base.start[c + 1]; k < e; k++) {
      const i = base.items[k]; if (B[i * 6 + 1] > hi || B[i * 6 + 4] < lo || base.mark[i] === s) continue; base.mark[i] = s; const o = i * 9
      const ax = T[o + 3] - T[o], ay = T[o + 4] - T[o + 1], az = T[o + 5] - T[o + 2], bx = T[o + 6] - T[o], by = T[o + 7] - T[o + 1], bz = T[o + 8] - T[o + 2], hx = dy * bz - dz * by, hy = dz * bx - dx * bz, hz = dx * by - dy * bx, det = ax * hx + ay * hy + az * hz; if (det > -1e-10 && det < 1e-10) continue
      const f = 1 / det, qx = ox - T[o], qy = oy - T[o + 1], qz = oz - T[o + 2], u = f * (qx * hx + qy * hy + qz * hz); if (u < 0 || u > 1) continue; const rx = qy * az - qz * ay, ry = qz * ax - qx * az, rz = qx * ay - qy * ax, v = f * (dx * rx + dy * ry + dz * rz); if (v < 0 || u + v > 1) continue
      const d = f * (bx * rx + by * ry + bz * rz); if (d < 0 || d > max) continue; const F = FACES[n] ||= { d: 0, i: 0, front: false }; F.d = d; F.i = i; F.front = det > 0; n++
    }
    if (tx < tz) { t = tx; tx += tdx; cx += sx } else { t = tz; tz += tdz; cz += sz } if (t === Infinity) break
  }
  for (let i = 1; i < n; i++) { const f = FACES[i]; let j = i - 1; while (j >= 0 && (FACES[j].d > f.d || FACES[j].d === f.d && FACES[j].i > f.i)) { FACES[j + 1] = FACES[j]; j-- } FACES[j + 1] = f }          // few of them; ties by number, so the order never depends on the engine
  return n
}
export const DEEP = 0.62                                          // metres: nothing that thick lets anything through, so nobody looks further
const FRONT = 1e-3
// the thing behind the face just met at (x, y, z): [matter, thickness], thickness Infinity when it has no other side within reach
export function thing(W, x, y, z, dx, dy, dz) {
  const base = W.base || W, n = faces(W, x - dx * FRONT, y - dy * FRONT, z - dz * FRONT, dx, dy, dz, DEEP + FRONT); let deep = 0, kind = 0, first = -1, best = null
  for (let i = 0; i < n; i++) {
    const f = FACES[i], k = base.mat ? base.mat[f.i] : 0; if (first < 0) { first = f.d; kind = k; best = matterOf(k); if (!f.front) { let j = i + 1; while (j < n && FACES[j].d < f.d + 2e-3) if (FACES[j++].front) break; return [best, 0] } }          // met from behind: a sheet without thickness
    if (f.front) { deep++; const q = matterOf(k); if (q.R > best.R) best = q } else if (--deep <= 0) { let more = false; for (let j = i + 1; j < n && FACES[j].d < f.d + 2e-3; j++) if (FACES[j].front) more = true; if (more) { deep = 0; continue } return [best, f.d - first] }          // two things that touch are one
  }
  return best ? [best, Infinity] : [matterOf(0), Infinity]
}

// speed squared left after so much of a matter; at: how much wider than its calibre the bullet lies in it. F = area (R + C rho v²)
export function through(r, mass, v2, q, len) {
  const N = 12, h = len / N, A = r.area * (q.soft ? r.yaw : 1), m = r.m * mass
  for (let i = 0; i < N; i++) { const a = 2 * A * (q.R + q.C * q.rho * v2) / m, mid = v2 - a * h / 2; if (mid <= 0) return 0; v2 -= 2 * A * (q.R + q.C * q.rho * mid) / m * h; if (v2 <= 0) return 0 }
  return v2
}

// turn a direction by up to so many radians, by the bullet's own dice
function bend(b, most) {
  const v = Math.sqrt(b.vx * b.vx + b.vy * b.vy + b.vz * b.vz); if (!v || !most) return; let x = b.vx / v, y = b.vy / v, z = b.vz / v; sincos(dice(b) * 2 * PI, SC); const c = SC[1], s = SC[0], k = most * dice(b); let ux, uy, uz
  if (Math.abs(y) < 0.9) { const l = Math.sqrt(x * x + z * z); ux = z / l; uy = 0; uz = -x / l } else { const l = Math.sqrt(x * x + y * y); ux = -y / l; uy = x / l; uz = 0 }
  const wx = y * uz - z * uy, wy = z * ux - x * uz, wz = x * uy - y * ux; x += (ux * c + wx * s) * k; y += (uy * c + wy * s) * k; z += (uz * c + wz * s) * k; const l = v / Math.sqrt(x * x + y * y + z * z); b.vx = x * l; b.vy = y * l; b.vz = z * l
}
const stop = b => { b.on = false; b.vx = b.vy = b.vz = 0; return false }
// a wall at the bullet's place, its outward normal n. tell(what, b, info) hears about it: 'in' a hole, 'out' where it leaves, flat the sine of the angle to the surface, 'off' a ricochet, 'end' the last one. False when the bullet stays in it
function wall(b, W, n, tell) {
  const v = Math.sqrt(b.vx * b.vx + b.vy * b.vy + b.vz * b.vz), dx = b.vx / v, dy = b.vy / v, dz = b.vz / v, flat = Math.abs(dx * n[0] + dy * n[1] + dz * n[2]), door = W.door; let q, t
  if (door) { q = matterOf(door.mat === 'steel' ? 9 : 3); t = (door.t || 0.045) / Math.max(0.15, flat) } else [q, t] = thing(W, b.x, b.y, b.z, dx, dy, dz)
  // so flat that it skips off: always under half the angle, never above it. It keeps the way along the wall and loses most of the way into it
  if (q.skip && flat < q.skip && b.turns < 3 && dice(b) < 2 - 2 * flat / q.skip) {
    const keep = Math.max(0.3, 0.88 - 1.5 * flat), up = flat * (0.35 + 0.5 * dice(b)), a = dx * n[0] + dy * n[1] + dz * n[2]; let x = dx - n[0] * a, y = dy - n[1] * a, z = dz - n[2] * a; const l = Math.sqrt(x * x + y * y + z * z) || 1, c = Math.sqrt(1 - up * up)
    b.vx = (x / l * c + n[0] * up) * v * keep; b.vy = (y / l * c + n[1] * up) * v * keep; b.vz = (z / l * c + n[2] * up) * v * keep; b.turns++; b.x += n[0] * 0.004; b.y += n[1] * 0.004; b.z += n[2] * 0.004; rough(b, 0.75)
    tell?.('off', b, { n, q, v, flat, door }); return true
  }
  const len = q.span(t, flat), v2 = len === Infinity || ++b.walls > 5 ? 0 : through(b.round, b.m, v * v, q, len), left = Math.sqrt(v2); if (left < SLOW) { tell?.('end', b, { n, q, v, flat, door }); return stop(b) }
  tell?.('in', b, { n, q, v, flat, door }); const k = left / v; b.vx *= k; b.vy *= k; b.vz *= k; const go = (door ? t : Math.min(t, DEEP)) + 2e-3; b.x += dx * go; b.y += dy * go; b.z += dz * go; b.way += go
  if (!q.gentle && k < 0.8) rough(b, 0.8); bend(b, (1 - k * k) * 0.14); tell?.('out', b, { n: [-n[0], -n[1], -n[2]], q, v: left, door, from: [b.x, b.y, b.z] }); return true
}
// a bent or broken bullet: lighter, and the air stops it much sooner
function rough(b, mass) { b.m *= mass; b.drag = Math.min(12, b.drag * 3) }
// through somebody: chord is how much of the full depth of that part it crosses. False when it stays in
export function flesh(b, part, chord) {
  const v2 = b.vx * b.vx + b.vy * b.vy + b.vz * b.vz, k = Math.sqrt(through(b.round, b.m, v2, FLESH, (THICK[baseOf(part)]?.[1] ?? FLESH.deep[part]) * Math.min(1, Math.max(0.35, chord))) / v2)
  if (!(k * Math.sqrt(v2) > SLOW * 2)) return stop(b); b.vx *= k; b.vy *= k; b.vz *= k; b.drag = Math.min(12, b.drag * 2.5); bend(b, (1 - k * k) * 0.16); return true
}

// free flight for the next ticks, walls left out: is the straight line to where it ends open? Then b.free says for how many ticks nobody needs to look, this one included
const AHEAD = 8, NEAR = 1e-3, H = DT / 2                          // NEAR: every look starts a millimetre back, so a face right at the end of the last stretch is not lost
function clear(b, W, vx, vy, vz) {
  if (AIR.wind) return false; let x = b.x, y = b.y, z = b.z; const r = b.round
  for (let i = 0; i < AHEAD; i++) { const v = Math.sqrt(vx * vx + vy * vy + vz * vz); if (v < SLOW) return false; const a = dragOf(r, v) * b.drag / v, mx = vx - a * vx * H, my = vy - (a * vy + AIR.g) * H, mz = vz - a * vz * H, u = Math.sqrt(mx * mx + my * my + mz * mz), c = dragOf(r, u) * b.drag / u; vx -= c * mx * DT; vy -= (c * my + AIR.g) * DT; vz -= c * mz * DT; x += mx * DT; y += my * DT; z += mz * DT }
  x -= b.x; y -= b.y; z -= b.z; const l = Math.sqrt(x * x + y * y + z * z), dx = x / l, dy = y / l, dz = z / l; if (W.ray(b.x - dx * NEAR, b.y - dy * NEAR, b.z - dz * NEAR, dx, dy, dz, l + 2 * NEAR) < l + 2 * NEAR) return false
  b.free = AHEAD; return true
}
// ---- one tick of a bullet. meet(o, d, far, b): the nearest body on this stretch as {t, pass()} or null, pass() deals with it and says whether the bullet flies on. No stretch is ever left out, whatever the speed
export function fly(b, W, meet, tell) {
  if (!b.on) return false; const r = b.round, v = Math.sqrt(b.vx * b.vx + b.vy * b.vy + b.vz * b.vz); if (v < SLOW || ++b.n > LIFE) return stop(b)
  const w = AIR.wind, wx = w ? w[0] : 0, wz = w ? w[1] : 0, ax = b.vx - wx, az = b.vz - wz, va = w ? Math.sqrt(ax * ax + b.vy * b.vy + az * az) : v, a = dragOf(r, va) * b.drag / va, h = DT / 2
  const mx = b.vx - a * ax * h, my = b.vy - (a * b.vy + AIR.g) * h, mz = b.vz - a * az * h, bx = mx - wx, bz = mz - wz, vb = Math.sqrt(bx * bx + my * my + bz * bz), c = dragOf(r, vb) * b.drag / vb
  const ox = b.vx, oy = b.vy, oz = b.vz; b.vx -= c * bx * DT; b.vy -= (c * my + AIR.g) * DT; b.vz -= c * bz * DT
  // on a long flight the walls are looked up for eight ticks at once: the path bends less than six millimetres from the straight line between its ends
  if (b.free > 0) b.free--; if (!b.free && b.n > 6 && b.n > b.hop && !clear(b, W, ox, oy, oz)) b.hop = b.n + AHEAD - 1
  let left = Math.sqrt(mx * mx + my * my + mz * mz) * DT, dx = mx * DT / left, dy = my * DT / left, dz = mz * DT / left, hops = 0, all = left; const slower = v / Math.sqrt(b.vx * b.vx + b.vy * b.vy + b.vz * b.vz) - 1; const low = (W.bounds?.low ?? -12) - 3
  while (left > 1e-7) {
    let far = left, hit = false, n = null; if (!b.free) { const d = W.ray(b.x - dx * NEAR, b.y - dy * NEAR, b.z - dz * NEAR, dx, dy, dz, left + NEAR); if (d < left + NEAR) { hit = true; n = W.n; far = Math.min(left, Math.max(0, d - NEAR)) } } const pool = splash(b, W, dy, far)
    if (pool >= 0) { far = pool; hit = false; n = null } O[0] = b.x; O[1] = b.y; O[2] = b.z; D[0] = dx; D[1] = dy; D[2] = dz
    const m = meet?.(O, D, far, b); if (m) far = m.t; if (W.fix && !panes(b, W, far, tell)) return false
    b.x += dx * far; b.y += dy * far; b.z += dz * far; b.way += far; left -= far; if (!m && !hit && pool < 0) break
    const e = 1 + slower * left / all; b.vx *= e; b.vy *= e; b.vz *= e          // it meets this at the speed it has here, not at the one it has at the end of the tick
    const was = Math.sqrt(b.vx * b.vx + b.vy * b.vy + b.vz * b.vz); b.free = 0; if (m ? !m.pass() : pool >= 0 ? !dive(b, tell) : !wall(b, W, n, tell)) { b.on = false; return false } if (++hops > 7) return stop(b)
    const now = Math.sqrt(b.vx * b.vx + b.vy * b.vy + b.vz * b.vz); left *= now / was; all *= now / was; dx = b.vx / now; dy = b.vy / now; dz = b.vz / now; b.vx /= e; b.vy /= e; b.vz /= e
  }
  if (b.y < low || b.y > top(W) && b.vy > 0) return stop(b); return true
}
const O = [0, 0, 0], D = [0, 0, 0], HIGH = new WeakMap()
const top = W => { const base = W.base || W; let h = HIGH.get(base); if (h === undefined) { h = -1e9; const B = base.box; for (let i = 4; i < B.length; i += 6) if (B[i] > h) h = B[i]; HIGH.set(base, h += 3) } return h }
// the surface of a pool on this stretch, or -1
function splash(b, W, dy, far) {
  const L = WATERS[W.map]; if (!L || dy >= 0 || b.wet) return -1; let best = -1
  for (const q of L) { if (b.y <= q.y) continue; const t = (q.y - b.y) / dy; if (t >= far || best >= 0 && t > best) continue; const v = Math.sqrt(b.vx * b.vx + b.vy * b.vy + b.vz * b.vz), x = b.x + b.vx / v * t, z = b.z + b.vz / v * t; if (q.r ? (x - q.x) ** 2 + (z - q.z) ** 2 < q.r * q.r : x > q.x0 && x < q.x1 && z > q.z0 && z < q.z1) best = t } return best
}
const UP = [0, 1, 0]
// into the water: at a flat angle it skips like a stone, else it is slow within a hand's breadth
function dive(b, tell) {
  const v = Math.sqrt(b.vx * b.vx + b.vy * b.vy + b.vz * b.vz), flat = -b.vy / v, q = matterOf(255 - 1)
  if (flat < 0.12 && b.turns < 3 && dice(b) < 2 - flat / 0.06) { b.vx *= 0.72; b.vy *= -0.5; b.vz *= 0.72; b.turns++; b.y += 0.003; rough(b, 0.9); tell?.('off', b, { n: UP, q, v, flat }); return true }
  tell?.('in', b, { n: UP, q, v, flat }); b.wet = 1; b.vx *= 0.3; b.vy *= 0.3; b.vz *= 0.3; b.drag = 40; return true
}
// panes that stand by themselves (src/sim/fixtures.js): the bullet goes on, a little slower
function panes(b, W, far, tell) {
  for (const [p, t] of W.fix.glass(b.x, b.y, b.z, D[0], D[1], D[2], far)) { const q = matterOf(10), v2 = b.vx * b.vx + b.vy * b.vy + b.vz * b.vz, k = Math.sqrt(through(b.round, b.m, v2, q, 0.005) / v2); tell?.('pane', b, { pane: p, at: [b.x + D[0] * t, b.y + D[1] * t, b.z + D[2] * t], d: [D[0], D[1], D[2]], q }); if (!(k > 0.1)) return stop(b); b.vx *= k; b.vy *= k; b.vz *= k }
  return true
}
