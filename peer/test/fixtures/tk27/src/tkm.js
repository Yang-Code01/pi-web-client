// Our own compact mesh files (TKM1): position, normal, colour + material, light-map coordinates, triangles.
// Second influence of a character vertex, packed in the unused light UV: u = bone / 64, v = weight
export function skinOf(m, i, boneNames) {
  if (!m.luv || !boneNames.length) return null
  const w = m.luv[i * 2 + 1] / 65535
  return w > 0.002 ? [boneNames[Math.round(m.luv[i * 2] / 65535 * 64)], w] : null
}
export function parseTKM(buf) {
  const dv = new DataView(buf)
  const magic = String.fromCharCode(...new Uint8Array(buf, 0, 4))
  if (magic === 'TKM2') return unpack(buf, dv)
  if (magic !== 'TKM1') throw Error('bad mesh file ' + magic)
  let o = 4
  const count = dv.getUint32(o, true); o += 4
  const out = []
  for (let i = 0; i < count; i++) {
    const nl = dv.getUint16(o, true); o += 2
    const name = new TextDecoder().decode(new Uint8Array(buf, o, nl)); o += nl
    const atlas = dv.getInt32(o, true), vc = dv.getUint32(o + 4, true), ic = dv.getUint32(o + 8, true); o += 12
    const take = (Type, n) => { const a = new Type(buf.slice(o, o + n * Type.BYTES_PER_ELEMENT)); o += n * Type.BYTES_PER_ELEMENT; return a }
    const pos = take(Float32Array, vc * 3)
    const nrm = take(Int8Array, vc * 4)
    const tint = take(Uint8Array, vc * 4)
    const luv = take(Uint16Array, vc * 2)
    const idx = take(Uint32Array, ic)
    out.push({ name, atlas, count: vc, pos, nrm, tint, luv, idx })
  }
  return out
}

// The same meshes for the journey (TKM2, tools/squeeze.mjs): positions in half millimetres, every number as the difference to the one before, sorted by byte, so Brotli leaves an eighth of it
export const GRID = 2000
// k-th number of every group of w: n numbers out of S runs of bytes that begin at A in u, each the difference to the one before
function column(u, A, a, k, n, w) {
  const S = a.BYTES_PER_ELEMENT, B = A + n, C = B + n, D = C + n; let last = 0, i = 0, j = k                        // one loop per width: this runs over tens of millions of numbers while the player waits
  if (S === 1) for (; i < n; i++, j += w) a[j] = last = last + u[A + i] | 0
  else if (S === 2) for (; i < n; i++, j += w) a[j] = last = last + (u[A + i] | u[B + i] << 8) | 0
  else if (a instanceof Float32Array) for (; i < n; i++, j += w) { last = last + (u[A + i] | u[B + i] << 8 | u[C + i] << 16 | u[D + i] << 24) | 0; a[j] = last / GRID }
  else for (; i < n; i++, j += w) a[j] = last = last + (u[A + i] | u[B + i] << 8 | u[C + i] << 16 | u[D + i] << 24) | 0
}
// what a mesh holds: name, kind of number, numbers in a group, groups per corner (or per triangle)
const PARTS = [['pos', Float32Array, 3], ['nrm', Int8Array, 4], ['tint', Uint8Array, 4], ['luv', Uint16Array, 2], ['idx', Uint32Array, 3]]
function unpack(buf, dv) {
  const count = dv.getUint32(4, true), out = [], u = new Uint8Array(buf); let o = 8
  for (let i = 0; i < count; i++) {
    const nl = dv.getUint16(o, true); o += 2; const name = new TextDecoder().decode(new Uint8Array(buf, o, nl)); o += nl
    const m = { name, atlas: dv.getInt32(o, true), count: dv.getUint32(o + 4, true) }, ic = dv.getUint32(o + 8, true); o += 12
    for (const [k, T, w] of PARTS) { const n = k === 'idx' ? ic / 3 : m.count, a = m[k] = new T(n * w); for (let c = 0; c < w; c++) { column(u, o, a, c, n, w); o += n * T.BYTES_PER_ELEMENT } }
    out.push(m)
  }
  return out
}
// The same out of an answer that is still arriving: every row of numbers is unpacked as soon as it is there and its packed bytes are let go. A town's file is up to 800 MB unpacked by the browser,
// and taking it whole first means holding it two or three times over (the pieces, the file, the numbers)
export async function streamTKM(res) {
  if (!res.body) return parseTKM(await res.arrayBuffer())
  const r = res.body.getReader(); let have = new Uint8Array(0), at = 0, spare = new Uint8Array(0)
  const next = async () => { const { done, value } = await r.read(); if (done) throw Error('mesh file cut short'); have = value; at = 0 }
  // the next n bytes, in one piece: valid until the next call
  const take = async n => {
    while (at === have.length && n) await next(); if (have.length - at >= n) { at += n; return have.subarray(at - n, at) }
    if (spare.length < n) spare = new Uint8Array(n); let o = 0
    for (;;) { const m = Math.min(n - o, have.length - at); spare.set(have.subarray(at, at + m), o); o += m; at += m; if (o === n) return spare.subarray(0, n); await next() }
  }
  const view = b => new DataView(b.buffer, b.byteOffset, b.length), head = (await take(8)).slice(), magic = String.fromCharCode(...head.subarray(0, 4))
  if (magic !== 'TKM2') { const all = [head, have.slice(at)]; for (;;) { const { done, value } = await r.read(); if (done) break; all.push(value) } const b = new Uint8Array(all.reduce((n, a) => n + a.length, 0)); let o = 0; for (const a of all) { b.set(a, o); o += a.length } return parseTKM(b.buffer) }          // the older kind comes in small files only
  const count = view(head).getUint32(4, true), out = []
  for (let i = 0; i < count; i++) {
    const nl = view(await take(2)).getUint16(0, true), name = new TextDecoder().decode(await take(nl)), h = view(await take(12)), m = { name, atlas: h.getInt32(0, true), count: h.getUint32(4, true) }, ic = h.getUint32(8, true)
    for (const [k, T, w] of PARTS) { const n = k === 'idx' ? ic / 3 : m.count, a = m[k] = new T(n * w), S = T.BYTES_PER_ELEMENT; for (let c = 0; c < w; c++) { const u = await take(n * S); column(u, 0, a, c, n, w) } }
    out.push(m)
  }
  return out
}

// Foliage records (tools/trees.mjs)
export const BYTES = 24                                           // x, y, z (float), radius and height (mm, 16 bit), red, green, blue, kind (0 plain, 1 with leaves, 2 stand-in for several, seen from afar), light tile (32 bit)
export function readTufts(buf) { const n = buf.byteLength / BYTES, v = new DataView(buf); return Array.from({ length: n }, (_, i) => { const o = i * BYTES; return { x: v.getFloat32(o, true), y: v.getFloat32(o + 4, true), z: v.getFloat32(o + 8, true), r: v.getUint16(o + 12, true) / 1000, h: v.getUint16(o + 14, true) / 1000, c: [v.getUint8(o + 16), v.getUint8(o + 17), v.getUint8(o + 18)], kind: v.getUint8(o + 19), tile: v.getUint32(o + 20, true) } }) }
