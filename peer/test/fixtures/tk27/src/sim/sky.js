// The way down: free fall and parachute, run by client and server like the steps on the ground (move.js). s.sky says how somebody travels, s.skt the seconds they have done so.
import { DT, resolve } from './world.js'
import { BTN, FIELDS, TUNE } from './move.js'
import { far2, far3 } from './far.js'
export const SEAT = 1, FALL = 2, CHUTE = 3                       // in the helicopter (the server carries them), falling, under the canopy
export const AIR = {
  fall: 44, dive: 76, pull: 16, along: 22, side: 15, back: 8, grip: 19,          // speeds of the fall; pull: how fast it builds up; grip: how fast the course follows the hands
  open: 90, inflate: 1.7, early: 0.9,                                          // metres above the ground at which the canopy opens by itself; seconds until it is full (at first only the lines run out: royale/opening.js); seconds after the jump before it can be opened
  glide: 10, sink: 5.4, fast: 14.5, fastSink: 9, slow: 4.2, slowSink: 3.3, turn: 1.8, flare: 7,       // canopy: forward and down, nose down, on the brakes; flare: metres above the ground where the brakes come in
}
const P = [0, 0, 0], K = {}, F = Math.fround, wrap = a => Math.atan2(Math.sin(a), Math.cos(a)), clamp = (x, a, b) => Math.min(b, Math.max(a, x))
// free height below somebody
export const below = (world, x, y, z) => world.ray(x, y + 0.6, z, 0, -1, 0, 420) - 0.6
// how far outside the border, and the way back in
export function outside(E, x, z) {
  const R = E?.ring; if (!R) return null; let inn = false, d = 1e9, qx = x, qz = z
  for (let i = 0, j = R.length - 1; i < R.length; j = i++) {
    const [ax, az] = R[j], [bx, bz] = R[i]; if ((az > z) !== (bz > z) && x < (bx - ax) * (z - az) / (bz - az) + ax) inn = !inn
    const ex = bx - ax, ez = bz - az, k = clamp(((x - ax) * ex + (z - az) * ez) / (ex * ex + ez * ez), 0, 1), cx = ax + ex * k, cz = az + ez * k, q = (x - cx) ** 2 + (z - cz) ** 2; if (q < d) { d = q; qx = cx; qz = cz }
  }
  d = Math.sqrt(d); return inn ? null : { d, x: d ? (qx - x) / d : 0, z: d ? (qz - z) / d : 0 }
}
export function skyStep(s, cmd, world, ev) {
  const A = AIR, b = cmd.b, hit = b & ~s.prev; s.prev = b; s.skt = Math.min(600, s.skt + DT); s.ground = 0; s.slide = s.spr = s.duck = 0; s.step = 0; s.air = 1
  if (s.sky === SEAT) { for (const k of FIELDS) s[k] = F(s[k]); return s }
  let { x, y, z, vx, vy, vz } = s
  const f = (b & BTN.F ? 1 : 0) - (b & BTN.B ? 1 : 0), g = (b & BTN.R ? 1 : 0) - (b & BTN.L ? 1 : 0), sy = Math.sin(cmd.yaw), cy = Math.cos(cmd.yaw), h = below(world, x, y, z)
  if (s.sky === FALL) {
    // spread out one falls slowly and can travel; looking down with the forward key held is a dive
    const dive = f > 0 ? clamp((-cmd.pitch - 0.25) / 0.85, 0, 1) : 0, go = f > 0 ? A.along * (1 - 0.6 * dive) : f * A.back, wx = -sy * go + cy * g * A.side, wz = -cy * go - sy * g * A.side, top = A.fall + (A.dive - A.fall) * dive
    let dx = wx - vx, dz = wz - vz; const l = far2(dx, dz), a = A.grip * DT, k = l > a ? a / l : 1; vx += dx * k; vz += dz * k
    vy = -vy < top ? vy - A.pull * (1 + 0.9 * dive) * (vy < 0 ? 1 - (vy / top) ** 2 : 1) * DT - 0.2 * DT : vy + (-top - vy) * Math.min(1, 1.6 * DT)
    if (s.skt > A.early && hit & (BTN.JUMP | BTN.USE) && h > 12 || h < A.open + Math.max(0, -vy - A.fall) * 0.7 || y < -20) { s.sky = CHUTE; s.skt = 0; ev?.push('chute') }
  } else {
    const k = clamp((s.skt / A.inflate - 0.22) / 0.78, 0, 1), full = k * k * (3 - 2 * k), low = clamp(1 - (h - 1.5) / A.flare, 0, 1), v = far2(vx, vz)
    let go = f > 0 ? A.fast : f < 0 ? A.slow : A.glide, down = f > 0 ? A.fastSink : f < 0 ? A.slowSink : A.sink; go += (5.2 - go) * low * 0.7; down += (2.6 - down) * low
    // the canopy flies where it points; it comes round to where one looks, and the side keys pull harder
    const at = v > 0.5 ? Math.atan2(-vx, -vz) : cmd.yaw, want = cmd.yaw - g * 0.6, turn = clamp(wrap(want - at) * 2.2, -A.turn, A.turn) * (0.25 + 0.75 * full), to = at + turn * DT, sp = v + clamp(go * full - v, -9 * DT, 6 * DT)
    vx = -Math.sin(to) * sp; vz = -Math.cos(to) * sp; vy += (-down - vy) * Math.min(1, (0.3 + 5.5 * full) * DT) - (1 - full) * 2 * DT
    if (h < 7 && s.skt > 1 && hit & (BTN.JUMP | BTN.CROUCH)) { s.sky = 0; s.skt = 0; ev?.push('cut') }           // let go for the last metres
  }
  // over the edge of the map a wind blows back in, the stronger the less time is left
  const o = outside(world.bounds, x, z); if (o) { const left = Math.max(1.2, (h > 400 ? y + 30 : h - 12) / Math.max(4, -vy)), w = Math.min(46, Math.max(6, (o.d + 5) / left)), n = vx * o.x + vz * o.z, k = Math.min(1, 3 * DT); if (n < w) { vx += o.x * (w - n) * k; vz += o.z * (w - n) * k } }
  // ---- travel in short hops, so that no roof or wire is skipped
  P[0] = x; P[1] = y; P[2] = z; let land = false
  if (h < 3 || y < 72) {
    const n = Math.max(1, Math.ceil(far3(vx, vy, vz) * DT / 0.16)); world.gather(x, y, z, TUNE.radius + 0.8, 1.2, TUNE.stand + 0.8)
    for (let i = 0; i < n; i++) { P[0] += vx * DT / n; P[1] += vy * DT / n; P[2] += vz * DT / n; resolve(world, P, TUNE.radius, TUNE.stand, K); if (K.ground) { land = true; break } if (K.wall) { const l = far2(K.wx, K.wz) || 1, q = (vx * K.wx + vz * K.wz) / l; if (q < 0) { vx -= q * K.wx / l; vz -= q * K.wz / l } } }
    if (!land && h < 1.2 && s.sky && P[1] > y - 0.002) land = true                                // caught on something steep: on one's feet, and the ground rules take over
  } else { P[0] += vx * DT; P[1] += vy * DT; P[2] += vz * DT }
  if (land) {                                                // down outside the border: in over it and onto the ground there; the rules of the ground would push sideways only, into a slope
    const q = outside(world.bounds, P[0], P[2]); if (q) { const m = q.d + 0.3, top = P[1] + 1.5 + m * 1.3; P[0] += q.x * m; P[2] += q.z * m; const d = world.ray(P[0], top, P[2], 0, -1, 0, 60); if (d < 60) P[1] = top - d + 0.02 }
  }
  if (land) { const sp = far2(vx, vz), k = sp > 5 ? 5 / sp : 1; vx *= k; vz *= k; vy = 0; s.sky = 0; s.skt = 0; s.ground = K.ground ? 1 : 0; s.air = 0; s.coy = 0; s.buf = -1; ev?.push('touch') }
  s.x = P[0]; s.y = P[1]; s.z = P[2]; s.vx = vx; s.vy = vy; s.vz = vz
  for (const k of FIELDS) s[k] = F(s[k])
  return s
}
// ---- the helicopters: a straight line over the town, the same for everybody who knows the tick. flight: {t0, t1 (ticks), x, z (start), dx, dz (direction), v, y, n (how many)}
export const HELI = { seats: 15, side: 13, behind: 17, up: 3.4, door: [1.33, 0.1, 0] }
export function heliAt(fl, tick, i = 0, out = {}) {
  const t = (tick - fl.t0) / 120, d = fl.v * t - HELI.behind * i, s = i ? (i % 2 ? 1 : -1) * HELI.side : 0, yaw = Math.atan2(-fl.dx, -fl.dz)
  out.x = fl.x + fl.dx * d - fl.dz * s; out.z = fl.z + fl.dz * d + fl.dx * s; out.y = fl.y + HELI.up * i + 0.5 * Math.sin(t * 0.9 + i * 2.1) + 0.2 * Math.sin(t * 2.3 + i)
  out.yaw = yaw + 0.012 * Math.sin(t * 0.7 + i); out.pitch = -0.075 + 0.008 * Math.sin(t * 1.3 + i); out.roll = 0.03 * Math.sin(t * 0.8 + 1.7 * i); return out
}
