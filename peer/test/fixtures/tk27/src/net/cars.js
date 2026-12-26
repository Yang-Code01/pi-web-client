// The cars in the battle royale's snapshots: only what changed since the last one on that line (proto.js calls putCars and getCars, w is its wire()). A car nobody touches costs nothing.
// The numbers are whole on the wire; a car that comes to rest takes exactly these values on the server too (settle), so that feet are held by the same faces on both sides.
import { NAMES, TYPES } from '../sim/car.js'
const F = Math.fround, Q = 256, lim = (v, m) => Math.max(-m, Math.min(m, Math.round(v))), NONE = new Array(32).fill(NaN)
// a car as whole numbers: 0-2 place, 3-6 attitude (which part is left out, the other three), 7-9 speed, 10-12 spin, 13-15 wheels, engine, pedals, 16-21 health, tyres, glass, state, doors, type, 22-25 who sits where
export function pack(c) {
  const q = [c.qx, c.qy, c.qz, c.qw]; let k = 0; for (let i = 1; i < 4; i++) if (Math.abs(q[i]) > Math.abs(q[k])) k = i; const s = q[k] < 0 ? -1 : 1, r = q.filter((_, i) => i !== k).map(v => lim(v * s * 46000, 32767))
  return [Math.round(c.cx * Q), Math.round(c.cy * Q), Math.round(c.cz * Q), k, ...r, lim(c.vx * 200, 32767), lim(c.vy * 200, 32767), lim(c.vz * 200, 32767), lim(c.wx * 14, 127), lim(c.wy * 14, 127), lim(c.wz * 14, 127), lim(c.str * 180, 127), Math.min(255, Math.round(c.rpm / 28)), (c.gas > 0 ? 1 : 0) | (c.brk > 0 ? 2 : 0) | (c.gear < 0 ? 4 : 0) | (c.skid ? 8 : 0) | Math.max(1, c.gear) << 4,
    Math.max(0, Math.min(100, Math.ceil(c.hp))), c.flat, c.glass, (c.dead ? 1 : 0) | (c.burn > 0 ? 2 : 0) | (c.asleep ? 4 : 0), c.doors, NAMES.indexOf(c.type), ...c.who]
}
export function unpack(q, id) {
  const r = [q[4] / 46000, q[5] / 46000, q[6] / 46000], m = Math.sqrt(Math.max(0, 1 - r[0] * r[0] - r[1] * r[1] - r[2] * r[2])); r.splice(q[3], 0, m)
  return { id, cx: F(q[0] / Q), cy: F(q[1] / Q), cz: F(q[2] / Q), qx: F(r[0]), qy: F(r[1]), qz: F(r[2]), qw: F(r[3]), vx: q[7] / 200, vy: q[8] / 200, vz: q[9] / 200, wx: q[10] / 14, wy: q[11] / 14, wz: q[12] / 14, str: q[13] / 180, rpm: q[14] * 28, gas: q[15] & 1, brk: q[15] >> 1 & 1, gear: q[15] & 4 ? -1 : q[15] >> 4, skid: q[15] >> 3 & 1,
    hp: q[16], flat: q[17], glass: q[18], dead: q[19] & 1, burn: q[19] >> 1 & 1, asleep: !!(q[19] & 4), doors: q[20], type: NAMES[q[21]], who: q.slice(22, 26) }
}
export function settle(c) { const u = unpack(pack(c), c.id); for (const k of ['cx', 'cy', 'cz', 'qx', 'qy', 'qz', 'qw']) c[k] = u[k]; c.vx = c.vy = c.vz = c.wx = c.wy = c.wz = 0 }
const PARTS = [[1, 0, 7], [2, 7, 13], [4, 13, 16], [8, 16, 22], [16, 22, 26]], SIZE = 1 + 1 + 19 + 9 + 3 + 6 + 4
const same = (a, b, i, j) => { for (; i < j; i++) if (a[i] !== b[i]) return false; return true }
// writes at o into the snapshot (v) and returns the new offset; list: [{id, q: pack()}] as this player is told of them. room(): bytes that may take
export const roomCars = list => 1 + (list ? list.length * SIZE : 0)
export function putCars(v, o, list = [], w) {
  const at = o++, was = w.cars ||= new Map(); let n = 0
  const i8 = x => v.setInt8(o++, x), u8 = x => v.setUint8(o++, x), i16 = x => { v.setInt16(o, x, true); o += 2 }, i32 = x => { v.setInt32(o, x, true); o += 4 }
  for (const { id, q } of list) {
    const b = was.get(id) || NONE; if (b === q) continue; let m = 0; for (const [bit, i, j] of PARTS) if (!same(q, b, i, j)) m |= bit; was.set(id, q); if (!m) continue; n++; u8(id); u8(m)
    if (m & 1) { i32(q[0]); i32(q[1]); i32(q[2]); u8(q[3]); i16(q[4]); i16(q[5]); i16(q[6]) } if (m & 2) { i16(q[7]); i16(q[8]); i16(q[9]); i8(q[10]); i8(q[11]); i8(q[12]) } if (m & 4) { i8(q[13]); u8(q[14]); u8(q[15]) } if (m & 8) for (let k = 16; k < 22; k++) u8(q[k]); if (m & 16) for (let k = 22; k < 26; k++) u8(q[k])
  }
  v.setUint8(at, n); return o
}
export function getCars(v, o, w) {
  const was = w.cars ||= new Map(); if (o >= v.byteLength) return [...was].map(([id, q]) => unpack(q, id)); const u8 = () => v.getUint8(o++), i8 = () => v.getInt8(o++), i16 = () => (o += 2, v.getInt16(o - 2, true)), i32 = () => (o += 4, v.getInt32(o - 4, true))
  for (let n = u8(); n--;) {
    const id = u8(), m = u8(), q = (was.get(id) || new Array(26).fill(0)).slice()
    if (m & 1) { for (let k = 0; k < 3; k++) q[k] = i32(); q[3] = u8(); for (let k = 4; k < 7; k++) q[k] = i16() } if (m & 2) { for (let k = 7; k < 10; k++) q[k] = i16(); for (let k = 10; k < 13; k++) q[k] = i8() } if (m & 4) { q[13] = i8(); q[14] = u8(); q[15] = u8() } if (m & 8) for (let k = 16; k < 22; k++) q[k] = u8(); if (m & 16) for (let k = 22; k < 26; k++) q[k] = u8(); was.set(id, q)
  }
  w.end = o; return [...was].map(([id, q]) => unpack(q, id))
}
export { TYPES }
