// Cars one can drive: one pure step, run by the driver's page (ahead of the news) and by the server (which decides), like the steps on foot (move.js).
// A type comes from its file public/models/veh/<type>.json (axes: x to the left of the driver, y up from the road, z forwards, origin on the road under the front axle); addType() reads it on both sides.
// The driver's own state s carries the car: place of its middle of mass (cx cy cz), attitude (qx qy qz qw), speed (vx vy vz), spin (wx wy wz), wheels' angle, engine. The same names stand in a parked car (Fleet), so step() takes either.
// s.car: number of the car, 0 on foot; s.seat: 0 behind the wheel, 1 beside, 2 behind the driver, 3 the other one; s.sit: 0 at the door .. 1 seated; s.leave: on the way out; s.lout: out of the window
import { DT, World } from './world.js'
import { BTN } from './move.js'
import { matterOf } from './matter.js'
import { far2, far3 } from './far.js'
export const POSE = ['cx', 'cy', 'cz', 'qx', 'qy', 'qz', 'qw', 'vx', 'vy', 'vz', 'wx', 'wy', 'wz', 'str', 'rpm', 'gear', 'cut']
export const CARF = ['car', 'seat', 'sit', 'leave', 'lout', 'gas', 'brk', 'hurt', 'cx', 'cy', 'cz', 'qx', 'qy', 'qz', 'qw', 'wx', 'wy', 'wz', 'str', 'rpm', 'gear', 'cut']          // what the state of a player gains (move.js, FIELDS)
export const CAR = {
  g: 10.4, in: 0.95, out: 0.7, bail: 0.22, fast: 4.5,                         // seconds to get in and out, out at speed, and what counts as speed
  steer: 0.6, quick: 2.6, back: 3.6,                                          // widest angle of the front wheels, radians per second towards it and back
  stiff: 25500, damp: 2450, rest: 0.125, bump: 0.11, stop: 150000,            // springs: newton per metre, per metre a second; how far they are pressed in at rest; free way in; rubber stop
  brake: 13500, split: 0.64, hand: 0.8, air: 0.42, roll: 0.016,               // braking force of all wheels, share in front; grip of a locked wheel; drag; rolling
  wet: 0.74, snow: 0.4, soft: 0.62, dry: 1.05,                                // grip
  ratio: [3.6, 2.05, 1.36, 1.0, 0.78], final: 4.05, reverse: 3.5, torque: 235, idle: 850, red: 6300, up: 5300, down: 2150, shift: 0.22,
  wall: 0.32, bounce: 0.14,
}
const F = Math.fround, clamp = (v, a, b) => v < a ? a : v > b ? b : v
export const TYPES = new Map(), KINDS = ['golf', 'cclass', 'a4', 'bmw3', 'octavia'], NAMES = [...KINDS, 'truck', 'armycar']          // the types one can drive (art/drivecars.py); the wire counts them in this order (src/net/cars.js), so both sides must add them in it
// hull: boxes the car is solid with against the world and other cars [x0 y0 z0 x1 y1 z1]; hold and shot as in the file
export function addType(name, J) {
  const [x0, , z0, x1, y1, z1] = J.box, belt = J.hold[0][4], L = Math.abs(J.base), mass = J.mass || 1180, com = [0, 0.56, -0.45 * L], len = z1 - z0, w = x1 - x0, h = y1 - 0.25, roof = J.hold[5] || [x0, y1 - 0.1, z0 + 0.6, x1, y1, z1 - 1.8]
  const t = { name, J, mass, com, pull: J.pull || 1, box: J.box, I: [mass * (len * len + h * h) / 13.5, mass * (len * len + w * w) / 12.5, mass * (w * w + h * h) / 10.5], base: L, wheels: J.wheels.map(q => ({ x: q.at[0] - Math.sign(q.at[0]) * 0.1, y: q.at[1], z: q.at[2], r: q.r, front: !!q.steer })),
    hull: [[x0 + 0.02, 0.24, z0 + 0.04, x1 - 0.02, belt - 0.04, z1 - 0.04], [roof[0] - 0.06, belt - 0.05, roof[2] - 0.1, roof[3] + 0.06, y1, roof[5] + 0.35]], hold: J.hold, shot: J.shot, seats: [J.drive, ...J.seats], reach: far2(len, w) / 2 + 0.2, mid: (z0 + z1) / 2, leaf: J.leaves?.[2]?.at[2] ?? -1.9 }
  if (!NAMES.includes(name)) NAMES.push(name); TYPES.set(name, t); return t
}
// the matrix of a car: columns left, up, forward, and where its origin is. M: 12 numbers
export function frame(c, t, M = new Float64Array(12)) {
  const x = c.qx, y = c.qy, z = c.qz, w = c.qw
  M[0] = 1 - 2 * (y * y + z * z); M[1] = 2 * (x * y + w * z); M[2] = 2 * (x * z - w * y); M[3] = 2 * (x * y - w * z); M[4] = 1 - 2 * (x * x + z * z); M[5] = 2 * (y * z + w * x); M[6] = 2 * (x * z + w * y); M[7] = 2 * (y * z - w * x); M[8] = 1 - 2 * (x * x + y * y)
  const o = t.com; for (let k = 0; k < 3; k++) M[9 + k] = (k === 0 ? c.cx : k === 1 ? c.cy : c.cz) - M[k] * o[0] - M[3 + k] * o[1] - M[6 + k] * o[2]; return M
}
export const at = (M, p, out = [0, 0, 0]) => { const [x, y, z] = p; for (let k = 0; k < 3; k++) out[k] = M[9 + k] + M[k] * x + M[3 + k] * y + M[6 + k] * z; return out }
export const local = (M, p, out = [0, 0, 0]) => { const x = p[0] - M[9], y = p[1] - M[10], z = p[2] - M[11]; for (let k = 0; k < 3; k++) out[k] = M[k * 3] * x + M[k * 3 + 1] * y + M[k * 3 + 2] * z; return out }
export const yawOf = c => { const x = 2 * (c.qx * c.qz + c.qw * c.qy), z = 1 - 2 * (c.qx * c.qx + c.qy * c.qy); return Math.atan2(-x, -z) }          // the way it points, as one looks: 0 is -z
// a new car standing on the road at (x, y, z), pointing along yaw
export function place(t, x, y, z, yaw) {
  const a = yaw + Math.PI, c = { cx: 0, cy: 0, cz: 0, qx: 0, qy: F(Math.sin(a / 2)), qz: 0, qw: F(Math.cos(a / 2)), vx: 0, vy: 0, vz: 0, wx: 0, wy: 0, wz: 0, str: 0, rpm: CAR.idle, gear: 1, cut: 0 }, s = Math.sin(a), k = Math.cos(a), m = t.mid - t.com[2]
  c.cx = F(x - s * m); c.cy = F(y + t.com[1] + 0.01); c.cz = F(z - k * m); return c
}
export const speed = c => far3(c.vx, c.vy, c.vz)

// ---- the driver's keys. Besides the four ways, the bits a driver does not need carry how far stick and triggers are pressed (0: all the way): 5 steering, 3 gas, 2 brake
export const pressed = (gas, brake, steer, hand, use) => {
  const g = Math.round(clamp(gas, 0, 1) * 7), b = Math.round(clamp(brake, 0, 1) * 3), s = Math.round(clamp(Math.abs(steer), 0, 1) * 31)
  return (g ? BTN.F | (g % 7) << 10 : 0) | (b ? BTN.B | (b % 3) << 13 : 0) | (s ? (steer < 0 ? BTN.L : BTN.R) | (s % 31) << 5 : 0) | (hand ? BTN.JUMP : 0) | (use ? BTN.USE : 0)
}
const ctl = { gas: 0, brake: 0, steer: 0, hand: 0 }
export function control(b, out = ctl) { const g = b >> 10 & 7, k = b >> 13 & 3, s = b >> 5 & 31; out.gas = b & BTN.F ? g ? g / 7 : 1 : 0; out.brake = b & BTN.B ? k ? k / 3 : 1 : 0; out.steer = ((b & BTN.L ? 1 : 0) - (b & BTN.R ? 1 : 0)) * (s ? s / 31 : 1); out.hand = b & BTN.JUMP ? 1 : 0; return out }
const NONE = { gas: 0, brake: 0, steer: 0, hand: 0 }, HOLD = { gas: 0, brake: 0.5, steer: 0, hand: 1 }
export { NONE, HOLD }

// ---- the step
const M = new Float64Array(12), CON = Array.from({ length: 28 }, () => ({ x: 0, y: 0, z: 0, nx: 0, ny: 0, nz: 0, pen: 0, jn: 0, k: 0, want: 0, o: null })), LV = [0, 0, 0]
let nc = 0
// a push J (newton seconds) at (rx, ry, rz) from the middle of mass
function kick(c, t, rx, ry, rz, jx, jy, jz) {
  c.vx += jx / t.mass; c.vy += jy / t.mass; c.vz += jz / t.mass; const ax = ry * jz - rz * jy, ay = rz * jx - rx * jz, az = rx * jy - ry * jx
  for (let k = 0; k < 3; k++) LV[k] = (M_(c)[k * 3] * ax + MC[k * 3 + 1] * ay + MC[k * 3 + 2] * az) / t.I[k]
  c.wx += MC[0] * LV[0] + MC[3] * LV[1] + MC[6] * LV[2]; c.wy += MC[1] * LV[0] + MC[4] * LV[1] + MC[7] * LV[2]; c.wz += MC[2] * LV[0] + MC[5] * LV[1] + MC[8] * LV[2]
}
let MC = M; const M_ = c => MC = c.M || M
// how easily that point gives way along n: 1 / effective mass
function give(c, t, rx, ry, rz, nx, ny, nz) { const m = M_(c), ax = ry * nz - rz * ny, ay = rz * nx - rx * nz, az = rx * ny - ry * nx; let s = 1 / t.mass; for (let k = 0; k < 3; k++) { const u = m[k * 3] * ax + m[k * 3 + 1] * ay + m[k * 3 + 2] * az; s += u * u / t.I[k] } return s }
const grab = (dry, s) => { const a = Math.abs(s); return dry * (a < 0.16 ? Math.sin(a / 0.16 * 1.5708) : Math.max(0.8, 1 - (a - 0.16) * 0.45)) }          // side grip over the slip angle: full at nine degrees, a little less beyond
const torque = rpm => { const u = rpm / CAR.red; return CAR.torque * clamp(0.62 + 1.25 * u - 1.05 * u * u, 0.2, 1) }

// c: the car (or its driver), k: keys as control() gives them, grip: weather 1 dry .. , near: other cars [{c fields, type, M}], out: {hit, x, y, z, who, air, slip, skid}
export function drive(c, t, k, world, grip = 1, near = null, out = null, health = 1) {
  MC = M; const own = c.M; c.M = null; frame(c, t, M); const lx = M[0], ly = M[1], lz = M[2], ux = M[3], uy = M[4], uz = M[5], fx = M[6], fy = M[7], fz = M[8], C = CAR
  if (out) { out.hit = 0; out.who = null; out.slip = 0; out.on = 0; out.lock = 0 }
  const vf = c.vx * fx + c.vy * fy + c.vz * fz, vs = c.vx * lx + c.vy * ly + c.vz * lz, av = Math.abs(vf), slide = av > 3 ? Math.atan2(vs, av) : 0
  // ---- steering: the faster, the less; in a slide the wheels come round into it by themselves a little
  const most = Math.min(C.steer, t.base * C.g * grip * 1.3 / Math.max(1, vf * vf) + 0.085), aid = vf > 3 && Math.abs(slide) > 0.09 ? clamp(slide * 0.7, -0.4, 0.4) : 0, want = clamp(k.steer * most + aid, -C.steer, C.steer), d = want - c.str, q = (Math.abs(want) < Math.abs(c.str) || want * c.str < 0 ? C.back : C.quick) * DT * (0.55 + 0.45 / (1 + av / 12)); c.str += clamp(d, -q, q)
  // ---- engine and gears. Back while rolling on is the brake, standing it is reverse
  let gas = k.gas, brake = k.brake; const rear = c.gear < 0; if (c.cut > 0) c.cut = Math.max(0, c.cut - DT)
  if (!rear && brake > 0 && vf < 0.6 && !gas) { c.gear = -1; c.cut = 0 } else if (rear && (gas > 0 && vf > -0.6)) { c.gear = 1; c.cut = 0 }
  if (c.gear < 0) { const g = gas; gas = brake; brake = g } const back = c.gear < 0, wheel = Math.abs(vf) / t.wheels[0].r, of = g => (back ? C.reverse : C.ratio[g - 1]) * C.final
  if (!back) { const r = wheel * of(c.gear) * 9.549; if (!c.cut && r > C.up && c.gear < C.ratio.length && out?.on !== -1) { c.gear++; c.cut = C.shift } else if (!c.cut && c.gear > 1 && r < C.down) { c.gear--; c.cut = C.shift * 0.6 } }
  const turn = wheel * of(c.gear) * 9.549, slip = clamp(1 - turn / 2300, 0, 1), aim = Math.max(C.idle + gas * slip * 1700, turn, health > 0 ? 0 : 0); c.rpm += clamp((c.cut > 0 ? Math.min(aim, c.rpm) : Math.min(aim, C.red + 200)) - c.rpm, -9000 * DT, (6500 + 4000 * gas) * DT); if (health <= 0) { gas = 0; c.rpm = Math.max(0, c.rpm - 2500 * DT) }
  const pull = c.cut > 0 || turn > C.red ? 0 : gas * torque(Math.max(c.rpm, 1200)) * of(c.gear) / t.wheels[0].r * 0.9 * t.pull * (back ? -1 : 1) * (0.55 + 0.45 * health), drag = gas ? 0 : 260 + 0.09 * turn
  // ---- wheels: springs along the car's own up, three looks at the ground under each
  c.vy -= C.g * DT; const cs = Math.cos(c.str), sn = Math.sin(c.str); let on = 0
  for (let i = 0; i < 4; i++) {
    const W = t.wheels[i], flat = c.flat >> i & 1, R = flat ? W.r - 0.07 : W.r, hx = W.x - t.com[0], hy = W.y - t.com[1], hz = W.z - t.com[2], top = 0.34; let best = -1e9, nx = 0, ny = 1, nz = 0, gx = 0, gy = 0, gz = 0, stuff = 0
    for (let j = -1; j < 2; j++) {
      const dz = j * 0.2, ox = c.cx + lx * hx + ux * (hy + top) + fx * (hz + dz), oy = c.cy + ly * hx + uy * (hy + top) + fy * (hz + dz), oz = c.cz + lz * hx + uz * (hy + top) + fz * (hz + dz), deep = Math.sqrt(R * R - dz * dz), far = top + deep + C.rest, l = world.ray(ox, oy, oz, -ux, -uy, -uz, far, 1)
      if (l >= far) continue; const up = top + deep - l + C.rest; if (up > best) { best = up; const n = world.n; nx = n[0]; ny = n[1]; nz = n[2]; gx = ox - ux * l; gy = oy - uy * l; gz = oz - uz * l; stuff = world.hit >= 0 && world.mat ? world.mat[world.hit] : 0 }
    }
    if (c.way) c.way[i] = best > 0 ? best - C.rest : -C.rest
    if (best <= 0 || nx * ux + ny * uy + nz * uz < 0.35) continue; on++
    const rx = gx - c.cx, ry = gy - c.cy, rz = gz - c.cz, px = c.vx + c.wy * rz - c.wz * ry, py = c.vy + c.wz * rx - c.wx * rz, pz = c.vz + c.wx * ry - c.wy * rx, vu = px * ux + py * uy + pz * uz
    let N = C.stiff * best - C.damp * vu; if (best > C.rest + C.bump) N += C.stop * (best - C.rest - C.bump); N = clamp(N, 0, 30000); if (!N) continue
    // along and across the wheel, on the ground
    const c1 = W.front ? cs : 1, s1 = W.front ? sn : 0; let ax = fx * c1 + lx * s1, ay = fy * c1 + ly * s1, az = fz * c1 + lz * s1; const an = ax * nx + ay * ny + az * nz; ax -= nx * an; ay -= ny * an; az -= nz * an; const al = Math.sqrt(ax * ax + ay * ay + az * az) || 1; ax /= al; ay /= al; az /= al
    const bx = ay * nz - az * ny, by = az * nx - ax * nz, bz = ax * ny - ay * nx, va = px * ax + py * ay + pz * az, vb = px * bx + py * by + pz * bz, q = matterOf(stuff), mu = C.dry * (q.soft ? C.soft * (grip < 0.95 ? 0.85 : 1) : grip) * (flat ? 0.55 : 1), full = mu * N, own = t.mass / 4 / DT * 0.6
    let fa = 0, fb = 0; const lock = k.hand && !W.front
    if (lock || (flat && brake > 0.9 && av > 4)) { const v = Math.sqrt(va * va + vb * vb); if (v > 1e-4) { const f = Math.min(full * C.hand, own * v); fa = -va / v * f; fb = -vb / v * f } if (out && v > 2.5) out.lock = Math.max(out.lock, v) }
    else {
      if (W.front) fa += pull / 2; const stop = brake * C.brake * (W.front ? C.split : 1 - C.split) / 2 + (W.front ? drag / 2 : 0) + C.roll * N + (flat ? 900 : 0); fa -= Math.sign(va) * Math.min(stop, own * Math.abs(va)); fa = clamp(fa, -full * 0.94, full * 0.94)
      const side = Math.sqrt(Math.max(0, full * full - fa * fa)), sa = Math.atan2(vb, Math.max(1.2, Math.abs(va))); fb = -Math.sign(vb) * Math.min(grab(side, sa), own * Math.abs(vb))
      if (out && Math.abs(va) + Math.abs(vb) > 4) out.slip = Math.max(out.slip, Math.abs(sa) - 0.12, Math.abs(fa) > full * 0.93 && !gas ? 0.2 : 0)
    }
    const jx = (ux * N + ax * fa + bx * fb) * DT, jy = (uy * N + ay * fa + by * fb) * DT, jz = (uz * N + az * fa + bz * fb) * DT; kick(c, t, rx, ry, rz, jx, jy, jz)
  }
  const v = Math.sqrt(c.vx * c.vx + c.vy * c.vy + c.vz * c.vz), w = 1 - C.air * v / t.mass * DT; c.vx *= w; c.vy *= w; c.vz *= w; const sp = 1 - (on ? 0.35 : 0.12) * DT; c.wx *= sp; c.wy *= sp; c.wz *= sp
  // on its side or roof one can rock it back with the steering
  if (uy < 0.45 && v < 4 && k.steer) { const a = -k.steer * 5.2 * DT; if (Math.abs(c.wx * fx + c.wy * fy + c.wz * fz) < 2.6) { c.wx += fx * a; c.wy += fy * a; c.wz += fz * a; c.vy += 2.2 * DT } }
  // ---- walls, posts, other cars: both hull boxes against every face near
  nc = 0; const r = t.reach; touch(c, t, world, r); if (near) for (const o of near) { const dx = o.cx - c.cx, dz = o.cz - c.cz; if (o !== c && dx * dx + dz * dz < (r + o.t.reach) ** 2 && Math.abs(o.cy - c.cy) < 3) bump(c, t, o) }
  if (nc) { const g = near?.ghost && nc; if (g) for (let i = 0; i < nc; i++) { const o = CON[i].o; if (o && !o.was) o.was = [o.vx, o.vy, o.vz, o.wx, o.wy, o.wz] } solve(c, t, out); if (g) for (let i = 0; i < nc; i++) { const o = CON[i].o; if (o?.was) { [o.vx, o.vy, o.vz, o.wx, o.wy, o.wz] = o.was; o.was = null } } }          // ghost: the page only knows what the server says of the others, so they stay as they are
  // ---- on
  c.cx += c.vx * DT; c.cy += c.vy * DT; c.cz += c.vz * DT; const h = DT / 2, { qx, qy, qz, qw, wx, wy, wz } = c; c.qx += h * (wx * qw + wy * qz - wz * qy); c.qy += h * (wy * qw + wz * qx - wx * qz); c.qz += h * (wz * qw + wx * qy - wy * qx); c.qw -= h * (wx * qx + wy * qy + wz * qz)
  const l = 1 / Math.sqrt(c.qx * c.qx + c.qy * c.qy + c.qz * c.qz + c.qw * c.qw); c.qx *= l; c.qy *= l; c.qz *= l; c.qw *= l; c.M = own
  for (const k of POSE) c[k] = F(c[k]); if (out) out.on = on; return on
}
const PA = new Float64Array(60), PB = new Float64Array(60), TV = new Float64Array(9)
// a triangle (nine numbers of the world) against one box of the car; o: the other car it belongs to
function face(c, t, B, T, i, o) {
  for (let k = 0; k < 3; k++) { const x = T[i + k * 3] - M[9], y = T[i + k * 3 + 1] - M[10], z = T[i + k * 3 + 2] - M[11]; for (let a = 0; a < 3; a++) TV[k * 3 + a] = M[a * 3] * x + M[a * 3 + 1] * y + M[a * 3 + 2] * z }
  for (let a = 0; a < 3; a++) { const p = TV[a], q = TV[3 + a], r = TV[6 + a]; if (Math.max(p, q, r) < B[a] || Math.min(p, q, r) > B[a + 3]) return }
  let P = PA, Q = PB, n = 3; for (let k = 0; k < 9; k++) P[k] = TV[k]
  for (let a = 0; a < 3; a++) for (let s = -1; s < 2; s += 2) {                                 // what of it lies in the box
    const e = s < 0 ? -B[a] : B[a + 3]; let m = 0; for (let k = 0; k < n; k++) { const u = k * 3, v = (k + 1) % n * 3, du = P[u + a] * s - e, dv = P[v + a] * s - e; if (du <= 0) { Q[m++] = P[u]; Q[m++] = P[u + 1]; Q[m++] = P[u + 2] } if (du < 0 && dv > 0 || du > 0 && dv < 0) { const f = du / (du - dv); for (let b = 0; b < 3; b++) Q[m++] = P[u + b] + (P[v + b] - P[u + b]) * f } }
    n = m / 3; const z = P; P = Q; Q = z; if (n < 1) return
  }
  let mx = 0, my = 0, mz = 0; for (let k = 0; k < n; k++) { mx += P[k * 3]; my += P[k * 3 + 1]; mz += P[k * 3 + 2] } mx /= n; my /= n; mz /= n
  const ax = TV[3] - TV[0], ay = TV[4] - TV[1], az = TV[5] - TV[2], bx = TV[6] - TV[0], by = TV[7] - TV[1], bz = TV[8] - TV[2]; let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx; const l = Math.sqrt(nx * nx + ny * ny + nz * nz); if (l < 1e-9) return; nx /= l; ny /= l; nz /= l
  const qx = (B[0] + B[3]) / 2, qy = (B[1] + B[4]) / 2, qz = (B[2] + B[5]) / 2; let e = nx * (qx - TV[0]) + ny * (qy - TV[1]) + nz * (qz - TV[2]); if (o ? false : e < 0) { nx = -nx; ny = -ny; nz = -nz; e = -e }
  let pen = Math.abs(nx) * (B[3] - B[0]) / 2 + Math.abs(ny) * (B[4] - B[1]) / 2 + Math.abs(nz) * (B[5] - B[2]) / 2 - e; if (pen <= 0) return
  for (let a = 0; a < 3; a++) { let lo = 1e9, hi = -1e9; for (let k = 0; k < n; k++) { lo = Math.min(lo, P[k * 3 + a]); hi = Math.max(hi, P[k * 3 + a]) } const p = B[a + 3] - lo, q = hi - B[a]; if (p < pen - 0.01) { pen = p; nx = a === 0 ? -1 : 0; ny = a === 1 ? -1 : 0; nz = a === 2 ? -1 : 0 } if (q < pen - 0.01) { pen = q; nx = a === 0 ? 1 : 0; ny = a === 1 ? 1 : 0; nz = a === 2 ? 1 : 0 } }
  let k = nc; if (nc < CON.length) nc++; else { let low = pen; k = -1; for (let j = 0; j < nc; j++) if (CON[j].pen < low) { low = CON[j].pen; k = j } if (k < 0) return }
  const K = CON[k]; K.pen = pen; K.o = o; K.jn = 0; K.nx = M[0] * nx + M[3] * ny + M[6] * nz; K.ny = M[1] * nx + M[4] * ny + M[7] * nz; K.nz = M[2] * nx + M[5] * ny + M[8] * nz
  K.x = M[9] + M[0] * mx + M[3] * my + M[6] * mz - c.cx; K.y = M[10] + M[1] * mx + M[4] * my + M[7] * mz - c.cy; K.z = M[11] + M[2] * mx + M[5] * my + M[8] * mz - c.cz
}
const span = [0, 0, 0, 0, 0, 0]
function bounds(M, B) { for (let k = 0; k < 3; k++) { const m = M[9 + k] + M[k] * (B[0] + B[3]) / 2 + M[3 + k] * (B[1] + B[4]) / 2 + M[6 + k] * (B[2] + B[5]) / 2, h = Math.abs(M[k]) * (B[3] - B[0]) / 2 + Math.abs(M[3 + k]) * (B[4] - B[1]) / 2 + Math.abs(M[6 + k]) * (B[5] - B[2]) / 2; span[k] = m - h; span[3 + k] = m + h } return span }
function touch(c, t, world) {
  for (const B of t.hull) { const [a, b, d, e, f, g] = bounds(M, B), n = (world.town || world).query(a, b, d, e, f, g), H = world.hits, T = world.tri; for (let k = 0; k < n; k++) face(c, t, B, T, H[k] * 9, null) }
}
const BOX = new Float64Array(108), QUADS = [[0, 1, 2, 3], [7, 6, 5, 4], [0, 4, 5, 1], [1, 5, 6, 2], [2, 6, 7, 3], [3, 7, 4, 0]], V8 = new Float64Array(24)
// the twelve faces of a box in the world, outward
export function sides(M, B, out = BOX, o = 0) {
  for (let i = 0; i < 8; i++) { const x = B[(i + 1 & 2) ? 3 : 0], y = B[i & 4 ? 4 : 1], z = B[i & 2 ? 5 : 2]; for (let k = 0; k < 3; k++) V8[i * 3 + k] = M[9 + k] + M[k] * x + M[3 + k] * y + M[6 + k] * z }
  for (const q of QUADS) for (const i of [q[0], q[1], q[2], q[0], q[2], q[3]]) for (let k = 0; k < 3; k++) out[o++] = V8[i * 3 + k]; return o
}
function bump(c, t, o) {
  const m = o.M || (o.M = frame(o, o.t)); for (const B of t.hull) { const [a, b, d, e, f, g] = bounds(M, B); for (const Q of o.t.hull) { const q = bounds(m, Q); if (q[0] > e || q[3] < a || q[1] > f || q[4] < b || q[2] > g || q[5] < d) continue; sides(m, Q); for (let i = 0; i < 108; i += 9) face(c, t, B, BOX, i, o) } }
}
const rel = (c, K) => { let x = c.vx + c.wy * K.z - c.wz * K.y, y = c.vy + c.wz * K.x - c.wx * K.z, z = c.vz + c.wx * K.y - c.wy * K.x; const o = K.o; if (o) { const rx = c.cx + K.x - o.cx, ry = c.cy + K.y - o.cy, rz = c.cz + K.z - o.cz; x -= o.vx + o.wy * rz - o.wz * ry; y -= o.vy + o.wz * rx - o.wx * rz; z -= o.vz + o.wx * ry - o.wy * rx } LV3[0] = x; LV3[1] = y; LV3[2] = z }
const LV3 = [0, 0, 0]
function push(c, t, K, x, y, z) { kick(c, t, K.x, K.y, K.z, x, y, z); const o = K.o; if (o) { kick(o, o.t, c.cx + K.x - o.cx, c.cy + K.y - o.cy, c.cz + K.z - o.cz, -x, -y, -z); MC = M; o.woken = true } }
function solve(c, t, out) {
  for (let i = 0; i < nc; i++) { const K = CON[i], o = K.o; K.k = give(c, t, K.x, K.y, K.z, K.nx, K.ny, K.nz); if (o) K.k += give(o, o.t, c.cx + K.x - o.cx, c.cy + K.y - o.cy, c.cz + K.z - o.cz, K.nx, K.ny, K.nz); rel(c, K); const v = LV3[0] * K.nx + LV3[1] * K.ny + LV3[2] * K.nz; K.want = v < -2 ? -v * CAR.bounce : 0; K.first = v }
  for (let n = 0; n < 6; n++) for (let i = 0; i < nc; i++) {
    const K = CON[i]; rel(c, K); const v = LV3[0] * K.nx + LV3[1] * K.ny + LV3[2] * K.nz, was = K.jn; K.jn = Math.max(0, was + (K.want - v) / K.k); let j = K.jn - was; push(c, t, K, K.nx * j, K.ny * j, K.nz * j)
    rel(c, K); const w = LV3[0] * K.nx + LV3[1] * K.ny + LV3[2] * K.nz, x = LV3[0] - w * K.nx, y = LV3[1] - w * K.ny, z = LV3[2] - w * K.nz, l = Math.sqrt(x * x + y * y + z * z); if (l > 1e-4 && K.jn > 0) { j = Math.min(CAR.wall * K.jn / 3, l / K.k * 0.5); push(c, t, K, -x / l * j, -y / l * j, -z / l * j) }
  }
  let px = 0, py = 0, pz = 0; for (let i = 0; i < nc; i++) { const K = CON[i], more = K.pen - 0.008 - (px * K.nx + py * K.ny + pz * K.nz); if (more > 0) { const m = Math.min(0.12, more * 0.5); px += K.nx * m; py += K.ny * m; pz += K.nz * m } if (out && K.jn / t.mass > out.hit) { out.hit = K.jn / t.mass; out.x = c.cx + K.x; out.y = c.cy + K.y; out.z = c.cz + K.z; out.who = K.o; out.nx = K.nx; out.ny = K.ny; out.nz = K.nz } }
  c.cx += px; c.cy += py; c.cz += pz
}

// ---- people in it: where the feet of a seat are, and by the door
export function seatAt(c, t, seat, sit = 1, lean = 0, out = [0, 0, 0]) {
  const S = t.seats[seat] || t.seats[0], M2 = frame(c, t, MS), u = sit * sit * (3 - 2 * sit), sd = Math.sign(S.at[0]), door = S.out[0], h = Math.sin(Math.PI * u) * 0.05
  Q3[0] = door[0] + (S.at[0] + sd * 0.4 * lean - door[0]) * u; Q3[1] = 0.02 + (S.at[1] + 0.16 * lean - 0.02) * Math.min(1, u * 1.3) + h; Q3[2] = door[2] + (S.at[2] - door[2]) * u; if (S.stand && lean) for (let k = 0; k < 3; k++) Q3[k] += (S.stand[k] - S.at[k] - (k === 0 ? sd * 0.4 : k === 1 ? 0.16 : 0)) * lean; return at(M2, Q3, out)
}
const MS = new Float64Array(12), Q3 = [0, 0, 0], P3 = [0, 0, 0]
// one tick of somebody in a car. world.fleet knows the cars; the driver's own state is the car's. Returns true while the keys belong to the gun as well (passengers)
export function carTick(s, cmd, world, ev, out) {
  const L = world.fleet, c = L?.get(s.car), t = c && c.t, hit = cmd.b & ~s.prev; s.prev = cmd.b
  if (!t) { for (const k of CARF) s[k] = F(s[k]); return false }
  if (hit & BTN.USE && s.sit >= 1 && !s.leave) { s.leave = 1; ev?.push('carout') }
  if (s.leave) s.sit = Math.max(0, s.sit - DT / (far2(s.vx, s.vz) > CAR.fast ? CAR.bail : CAR.out)); else if (s.sit < 1) { s.sit = Math.min(1, s.sit + DT / CAR.in); if (s.sit >= 1) ev?.push('seated') }
  s.ground = 1; s.slide = s.spr = s.mt = s.step = s.air = s.wt = 0; s.duck = s.sit; s.hold = 0
  let P
  if (!s.seat) {
    const k = s.sit < 1 ? s.leave ? NONE : HOLD : control(cmd.b); s.gas = k.gas; s.brk = k.brake || (k.hand ? 0.01 : 0); s.flat = c.flat; s.t = t; s.way = c.way
    const o = out || OUT; drive(s, t, k, world, L.grip, L.near(s, c), o, c.dead ? 0 : Math.min(1, 0.35 + Math.ceil(c.hp) / 60)); delete s.t; delete s.flat; delete s.way; P = seatAt(s, t, 0, s.sit, 0, P3)
  } else {
    const out = s.sit >= 1 && !s.leave && cmd.b & (BTN.AIM | BTN.FIRE); s.lout = clamp(s.lout + (out ? DT / 0.22 : -DT / 0.5), 0, 1); P = seatAt(L.seen ? L.seen(c) : c, t, s.seat, s.sit, s.lout, P3); s.vx = c.vx; s.vy = c.vy; s.vz = c.vz
  }
  s.x = P[0]; s.y = P[1]; s.z = P[2]; for (const k of ['x', 'y', 'z', 'vx', 'vy', 'vz', 'duck', ...CARF]) s[k] = F(s[k]); return !!s.seat && s.sit >= 1
}
export const OUT = { hit: 0, x: 0, y: 0, z: 0, who: null, slip: 0, on: 4, lock: 0 }
export function sitDown(s, car, seat) { s.car = car.id; s.seat = seat; s.sit = 0; s.leave = 0; s.lout = 0; s.gas = s.brk = 0; if (!seat) for (const k of POSE) s[k] = car[k]; s.prev |= BTN.USE }
export function standUp(s) { for (const k of CARF) s[k] = 0; s.duck = 0 }

// ---- all cars of a match (or of what the page knows of it). They stand in the way of feet, rounds and looks through the world of the match
const near3 = (c, a, b, d, e, f, g) => { const r = c.t.tough ? 5.4 : 3; return c.cx > a - r && c.cx < e + r && c.cy > b - 2.5 && c.cy < f + 2.5 && c.cz > d - r && c.cz < g + r }
export class Fleet {
  constructor(ghost = false) { this.ghost = ghost; this.list = []; this.grip = 1; this.when = null; this.skip = 0; this.at = null; this.n = null; this.near_ = []; this.near_.ghost = ghost; this.broke = [] }
  get(id) { for (const c of this.list) if (c.id === id) return c; return null }
  add(id, type, pose) { const t = TYPES.get(type); if (!t) return null; const c = { id, type, t, M: null, tri: null, flat: 0, hp: 100, dead: 0, burn: 0, glass: 0, doors: 0, who: [0, 0, 0, 0], gas: 0, brk: 0, asleep: false, still: 0, way: [0, 0, 0, 0], ...pose }; this.list.push(c); return c }
  moved(c) { c.M = frame(c, c.t, c.M || new Float64Array(12)); c.tri = null }
  near(s, own) { const L = this.near_; L.length = 0; for (const c of this.list) if (c !== own && (c.cx - s.cx) ** 2 + (c.cz - s.cz) ** 2 < 100) L.push(c); return L }
  // the page: what the last snapshot said (net/cars.js, unpack). mine: the car one sits in, which one's own state moves
  news(list, mine = 0) {
    const L = this.list; for (let i = L.length - 1; i >= 0; i--) if (!list.some(q => q.id === L[i].id && q.type === L[i].type)) L.splice(i, 1)
    for (const q of list) { const c = this.get(q.id) || this.add(q.id, q.type, {}); if (!c) continue; const go = !c.M || c.cx !== q.cx || c.cy !== q.cy || c.cz !== q.cz || c.qx !== q.qx || c.qy !== q.qy || c.qz !== q.qz; Object.assign(c, q); if (go) this.moved(c) }
  }
  weather(sky) { const q = sky?.sound || {}; this.grip = q.snow > 0.05 ? CAR.snow : q.rain > 0.05 || q.wet > 0.3 ? CAR.wet : 1 }          // sky: src/weather/sky.js, skyOf()
  // nearest thing of a car along a ray; pose(c): where it was at the moment asked for
  ray(ox, oy, oz, dx, dy, dz, max) {
    let best = max; this.n = null; this.at = null
    for (const c of this.list) {
      if (c.id === this.skip || c.gone) continue; const m = this.pose ? this.pose(c) : c.M || (this.moved(c), c.M), X = c.cx - ox, Y = c.cy - oy, Z = c.cz - oz, on = clamp(X * dx + Y * dy + Z * dz, 0, best); if ((X - dx * on) ** 2 + (Y - dy * on) ** 2 + (Z - dz * on) ** 2 > (this.pose ? 36 : c.t.tough ? c.t.reach * c.t.reach + 4 : 6.5)) continue
      const px = ox - m[9], py = oy - m[10], pz = oz - m[11], lx = m[0] * px + m[1] * py + m[2] * pz, ly = m[3] * px + m[4] * py + m[5] * pz, lz = m[6] * px + m[7] * py + m[8] * pz, ex = m[0] * dx + m[1] * dy + m[2] * dz, ey = m[3] * dx + m[4] * dy + m[5] * dz, ez = m[6] * dx + m[7] * dy + m[8] * dz
      for (let i = 0; i < c.t.shot.length; i++) { const d = slab(c.t.shot[i], lx, ly, lz, ex, ey, ez); if (d < 1e-4 || d >= best) continue; best = d; this.at = c; this.box = i; const a = AX * 3; this.n = [m[a] * SG, m[a + 1] * SG, m[a + 2] * SG] }
      if (this.pose && c.glass !== 63) { const G = c.t.hold[6], d = G ? slab(G, lx, ly, lz, ex, ey, ez) : -1; if (d > 0 && d < best && AX !== 1) { const z = lz + ez * d, bit = AX === 2 ? SG > 0 ? 1 : 2 : (SG > 0 ? 4 : 16) << (z < c.t.leaf ? 1 : 0); if (!(c.glass & bit)) this.broke.push([c, bit]) } }          // a pane on the way: 1 front, 2 back, 4 8 left, 16 32 right
    }
    return best
  }
}
let AX = 0, SG = 1
function slab(B, ox, oy, oz, dx, dy, dz) {
  let a = -1e9, b = 1e9; for (let k = 0; k < 3; k++) { const o = k === 0 ? ox : k === 1 ? oy : oz, d = k === 0 ? dx : k === 1 ? dy : dz; if (d < 1e-9 && d > -1e-9) { if (o < B[k] || o > B[k + 3]) return -1; continue } let p = (B[k] - o) / d, q = (B[k + 3] - o) / d, s = -1; if (p > q) { const t = p; p = q; q = t; s = 1 } if (p > a) { a = p; AX = k; SG = s } if (q < b) b = q; if (a > b) return -1 } return a
}
// what a round meets in a box of a car: bonnet and boot are full, doors and roof are two skins of sheet, seats are soft
const thick = (t, i) => { const B = t.shot[i]; return Math.min(B[3] - B[0], B[4] - B[1], B[5] - B[2]) }
export const leafOf = (c, i) => { const w = thick(c.t, i); return { car: c, box: i, mat: i >= 6 ? 'wood' : 'steel', t: i === 0 || i === 3 ? 0.6 : w } }
// ---- into the world of a match: feet are held by cars that stand (a moving one runs people over instead, server/cars.js), looks and rounds meet all of them
export const PARK = 1.6, ROOM = 1200
export function park(world, fleet, room = 16384) {
  const base = world.base || world, n = base.count; let w = world
  if (base.tail === undefined) { const grow = (a, k) => { const b = new a.constructor((n + room) * k); b.set(a); return b }; base.tri = grow(base.tri, 9); base.box = grow(base.box, 6); base.walk = grow(base.walk, 1); base.tail = null }
  if (w === base) { w = Object.create(base); w.base = base; w.near = 0; w.n = null } if (w.fix && w.fix.count > room - ROOM) throw Error('no room for cars')
  const query = w === world ? world.query : (...a) => base.query(...a), ray = w === world ? world.ray : (...a) => { const d = base.ray(...a); w.n = base.n; w.hit = base.hit; w.door = null; return d }, first = n + room - ROOM; w.fleet = fleet; w.town = { query }
  const faces = c => { if (c.tri) return c.tri; const H = c.t.hold, T = c.tri = new Float32Array(H.length * 108), M = c.M || (fleet.moved(c), c.M); let o = 0; for (const B of H) o = sides(M, B, T, o); const N = o / 9, X = c.bb = new Float32Array(N * 6), W = c.lie = new Uint8Array(N); for (let i = 0; i < N; i++) { const p = i * 9; for (let k = 0; k < 3; k++) { X[i * 6 + k] = Math.min(T[p + k], T[p + 3 + k], T[p + 6 + k]); X[i * 6 + 3 + k] = Math.max(T[p + k], T[p + 3 + k], T[p + 6 + k]) } const ax = T[p + 3] - T[p], ay = T[p + 4] - T[p + 1], az = T[p + 5] - T[p + 2], bx = T[p + 6] - T[p], by = T[p + 7] - T[p + 1], bz = T[p + 8] - T[p + 2], u = ay * bz - az * by, v = az * bx - ax * bz, q = ax * by - ay * bx; W[i] = Math.abs(v) > 0.68 * far3(u, v, q) ? 1 : 0 } return T }
  w.query = (ax, ay, az, bx, by, bz) => {
    let k = query(ax, ay, az, bx, by, bz), at = first; const H = base.hits
    for (const c of fleet.list) {
      if (c.gone || c.id === fleet.skip || !near3(c, ax, ay, az, bx, by, bz) || c.vx * c.vx + c.vz * c.vz > PARK * PARK) continue; const T = faces(c), N = T.length / 9, X = c.bb; if (at + N > n + room) break; let any = false
      for (let i = 0; i < N; i++) { const o = i * 6; if (X[o] > bx || X[o + 3] < ax || X[o + 1] > by || X[o + 4] < ay || X[o + 2] > bz || X[o + 5] < az || k >= H.length) continue; H[k++] = at + i; any = true }
      if (any) { base.tri.set(T, at * 9); base.box.set(X, at * 6); base.walk.set(c.lie, at); at += N }
    }
    return k
  }
  w.gather = (x, y, z, reach, down, up) => { w.near = w.query(x - reach, y - down, z - reach, x + reach, y + up, z + reach) }
  // skip === 1: the ground alone (wheels)
  w.ray = (ox, oy, oz, dx, dy, dz, max, skip) => { const d = ray(ox, oy, oz, dx, dy, dz, max, skip === 1 ? undefined : skip); if (skip === 1 || !fleet.list.length) return d; const e = fleet.ray(ox, oy, oz, dx, dy, dz, d); if (e < d) { w.n = fleet.n; w.hit = -1; w.door = leafOf(fleet.at, fleet.box); return e } return d }
  return w
}
