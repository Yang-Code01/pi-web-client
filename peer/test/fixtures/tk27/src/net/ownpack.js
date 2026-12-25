// One's own state in a snapshot, packed without loss: the values are 32-bit floats and arrive bit for bit (the prediction compares them exactly).
// Mask: three bytes say which of the mask's bytes follow (the top bit: a fresh start, forget what came before; the sender does that after a line was full). Each changed value: 1 byte for a small step of a whole number (counters, timers),
// 2 or 3 bytes when only the low bits moved (position and speed from one snapshot to the next), else 5.
const F = new Float32Array(1), U = new Uint32Array(F.buffer)
const bits = x => (F[0] = x, U[0])
// cur, base: Float32Array (base null: all zeros, everything that is not sent stays so). Writes at o, returns the new offset
export function putOwn(v, o, cur, base) {
  const nm = Math.ceil(cur.length / 8), mask = new Uint8Array(nm)
  for (let i = 0; i < cur.length; i++) if (!base || !Object.is(base[i], cur[i])) mask[i >> 3] |= 1 << (i & 7)
  let map = base ? 0 : 0x800000; for (let i = 0; i < nm; i++) if (mask[i]) map |= 1 << i
  v.setUint16(o, map & 65535, true); v.setUint8(o + 2, map >> 16); o += 3; for (let i = 0; i < nm; i++) if (mask[i]) v.setUint8(o++, mask[i])
  for (let i = 0; i < cur.length; i++) {
    if (!(mask[i >> 3] >> (i & 7) & 1)) continue
    const a = base ? base[i] : 0, b = cur[i], d = b - a
    if (Number.isInteger(a) && Number.isInteger(b) && d >= -64 && d <= 63 && Object.is(Math.fround(a + d), b)) { v.setUint8(o++, d >= 0 ? d * 2 : -d * 2 - 1); continue }
    const x = (bits(a) ^ bits(b)) >>> 0
    if (x < 0x3f00) { v.setUint8(o++, 0xc0 | x >>> 8); v.setUint8(o++, x & 255) }
    else if (x < 0x400000) { v.setUint8(o++, 0x80 | x >>> 16); v.setUint16(o, x & 65535, true); o += 2 }
    else { v.setUint8(o++, 0xff); v.setUint32(o, bits(b), true); o += 4 }
  }
  return o
}
// cur holds the values before (zeros at first) and is brought up to date; returns the new offset
export function getOwn(v, o, cur) {
  const map = v.getUint16(o, true) | v.getUint8(o + 2) << 16, mask = []; o += 3
  if (map & 0x800000) cur.fill(0)
  for (let i = 0; i < Math.ceil(cur.length / 8); i++) mask.push(map >> i & 1 ? v.getUint8(o++) : 0)
  for (let i = 0; i < cur.length; i++) {
    if (!(mask[i >> 3] >> (i & 7) & 1)) continue
    const t = v.getUint8(o++)
    if (t < 0x80) { cur[i] += t & 1 ? -(t + 1) / 2 : t / 2; continue }
    if (t === 0xff) { U[0] = v.getUint32(o, true); o += 4 }
    else { let x; if (t >= 0xc0) x = (t & 63) << 8 | v.getUint8(o++); else { x = (t & 63) << 16 | v.getUint16(o, true); o += 2 } U[0] = bits(cur[i]) ^ x }
    cur[i] = F[0]
  }
  return o
}
