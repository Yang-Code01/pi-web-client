// The moving things of a war (trucks, guns, helicopters, rockets) in Hold's snapshots: as compact as the fighters, only what changed since the last one on that line (proto.js calls these, w is its wire()).
// On the server a thing is { kind, id, team, x, y, z, yaw, pitch?, roll?, ...whatever else }. Place, attitude and speed go as whole numbers; everything else as one text, only when it changes: keep it coarse.
const Q = 64, lim = (v, m) => Math.max(-m, Math.min(m, Math.round(v))) || 0, TURN = 2 * Math.PI, enc = new TextEncoder(), dec = new TextDecoder(), HARD = 8388607
export const intsOf = (e, vx = 0, vy = 0, vz = 0) => [lim(e.x * Q, HARD), lim(e.y * Q, HARD), lim(e.z * Q, HARD), Math.round((((e.yaw || 0) / TURN) % 1 + 1) % 1 * 65535), lim((e.pitch || 0) * 80, 127), lim((e.roll || 0) * 40, 127), lim(vx * 4, 32767), lim(vy * 4, 32767), lim(vz * 4, 32767)]
export const wordsOf = e => { const { x, y, z, yaw, pitch, roll, ...rest } = e; return JSON.stringify(rest) }, bytesOf = s => enc.encode(s), restOf = e => bytesOf(wordsOf(e))
// mask: 1 a small step, 2 an absolute place, 4 yaw, 8 pitch and roll, 16 speed, 32 the text; 0 gone
// list: [{ h (a number for this thing, two bytes), q: intsOf(), rest: restOf() }]; a record that is the same object as last time costs nothing
// writes at o into the snapshot (a: its bytes, v: the same as numbers) and returns the new offset; roomThings: bytes that may take
export function roomThings(list, w) { let n = 1 + (w.things ? w.things.size * 3 : 0); for (const r of list) n += 30 + r.rest.length; return n }
export function putThings(a, v, o, list, w) {
  const was = w.things ||= new Map(), now = new Map(), at = o++; let n = 0
  for (const r of list) {
    if (now.size > 250) break; const b = was.get(r.h), q = r.q, p = b?.q; now.set(r.h, r); if (b === r) continue
    let m = 0; const dx = p ? q[0] - p[0] : 999, dy = p ? q[1] - p[1] : 0, dz = p ? q[2] - p[2] : 0
    if (Math.abs(dx) > 127 || Math.abs(dy) > 127 || Math.abs(dz) > 127) m |= 2; else if (dx || dy || dz) m |= 1
    if (!p || q[3] !== p[3]) m |= 4; if (!p || q[4] !== p[4] || q[5] !== p[5]) m |= 8; if (!p || q[6] !== p[6] || q[7] !== p[7] || q[8] !== p[8]) m |= 16; if (!p || b.rest !== r.rest && !same(b.rest, r.rest)) m |= 32
    if (!m) continue; n++; v.setUint16(o, r.h, true); v.setUint8(o + 2, m); o += 3
    if (m & 1) { v.setInt8(o, dx); v.setInt8(o + 1, dy); v.setInt8(o + 2, dz); o += 3 } else if (m & 2) for (let i = 0; i < 3; i++) { v.setInt32(o, q[i], true); o += 4 }
    if (m & 4) { v.setUint16(o, q[3], true); o += 2 } if (m & 8) { v.setInt8(o, q[4]); v.setInt8(o + 1, q[5]); o += 2 } if (m & 16) for (let i = 6; i < 9; i++) { v.setInt16(o, q[i], true); o += 2 }
    if (m & 32) { v.setUint16(o, r.rest.length, true); a.set(r.rest, o + 2); o += 2 + r.rest.length }
  }
  for (const h of was.keys()) if (!now.has(h) && n < 255) { n++; v.setUint16(o, h, true); v.setUint8(o + 2, 0); o += 3 } else if (!now.has(h)) now.set(h, was.get(h))          // no room to say so: next time
  w.things = now; v.setUint8(at, n); return o
}
const same = (a, b) => { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true }
export function getThings(v, o, w) {
  const was = w.things ||= new Map()
  for (let n = v.getUint8(o++); n--;) {
    const h = v.getUint16(o, true), m = v.getUint8(o + 2); o += 3; if (!m) { was.delete(h); continue }
    const b = was.get(h), q = b ? b.q.slice() : new Array(9).fill(0); let rest = b?.rest || {}
    if (m & 1) { for (let i = 0; i < 3; i++) q[i] += v.getInt8(o++) } else if (m & 2) for (let i = 0; i < 3; i++) { q[i] = v.getInt32(o, true); o += 4 }
    if (m & 4) { q[3] = v.getUint16(o, true); o += 2 } if (m & 8) { q[4] = v.getInt8(o++); q[5] = v.getInt8(o++) } if (m & 16) for (let i = 6; i < 9; i++) { q[i] = v.getInt16(o, true); o += 2 }
    if (m & 32) { const l = v.getUint16(o, true); rest = JSON.parse(dec.decode(new Uint8Array(v.buffer, v.byteOffset + o + 2, l))); o += 2 + l }
    was.set(h, { q, rest })
  }
  w.end = o; return [...was].map(([h, { q, rest }]) => ({ ...rest, h, x: q[0] / Q, y: q[1] / Q, z: q[2] / Q, yaw: q[3] / 65535 * TURN, pitch: q[4] / 80, roll: q[5] / 40, vx: q[6] / 4, vy: q[7] / 4, vz: q[8] / 4 }))
}
