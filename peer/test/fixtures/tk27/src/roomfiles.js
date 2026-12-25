// The files of the furnished rooms (view/rooms.js draws them): which there are, and their walls, floors and furniture. No page, no GPU: maps/prepare.js reads them in a worker.
import { parseTKM } from './tkm.js'
// upright blocks on four corners, all shops of a map in one file (TKS1, tools/lb/shoplists.py) -> the same meshes a room's own .solid.bin gives
const FACE = [[3, 2, 1, 0], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]]
export function parseSolids(buf) {
  const d = new DataView(buf); if (d.getUint32(0, true) !== 0x31534b54) throw Error('bad solids file'); const n = d.getUint32(4, true), out = []; let o = 8 + n * 16
  for (let k = 0; k < n; k++) {
    const h = 8 + k * 16, X = d.getFloat32(h, true), Y = d.getFloat32(h + 4, true), Z = d.getFloat32(h + 8, true), m = d.getUint32(h + 12, true), pos = new Float32Array(m * 24), tint = new Uint8Array(m * 32).fill(128), idx = new Uint32Array(m * 36)
    for (let i = 0; i < m; i++, o += 21) {
      const v = j => d.getUint16(o + j * 2, true) / 1000, y0 = Y + v(8), y1 = Y + v(9), id = d.getUint8(o + 20); let area = 0; for (let j = 0; j < 4; j++) { const e = (j + 1) % 4; area += v(j * 2) * v(e * 2 + 1) - v(e * 2) * v(j * 2 + 1) }
      for (let j = 0; j < 4; j++) { const e = area < 0 ? j : 3 - j, p = i * 24 + j * 3; pos[p] = pos[p + 12] = X + v(e * 2); pos[p + 2] = pos[p + 14] = Z + v(e * 2 + 1); pos[p + 1] = y0; pos[p + 13] = y1; tint[i * 32 + j * 4 + 3] = tint[i * 32 + j * 4 + 19] = id }
      FACE.forEach((f, j) => { const p = i * 36 + j * 6, b = i * 8; idx.set([b + f[0], b + f[1], b + f[2], b + f[0], b + f[2], b + f[3]], p) })
    }
    out.push({ name: 'shop' + k, atlas: 0, count: m * 8, pos, nrm: new Int8Array(m * 32), tint, luv: new Uint16Array(m * 16), idx })
  }
  return out
}
// get(file): the file as a Response, or null when it is not there
export async function roomFiles(get, map) {
  const list = await get(`models/${map}.rooms.json`).then(r => r ? r.json() : []).catch(e => { if (e.name === 'AbortError') throw e; return [] }), own = list.filter(q => !q.shop)
  const [shops, ...rest] = await Promise.all([list.length > own.length ? get(`models/${map}.solids.bin`).then(r => { if (!r) throw Error('missing the walls of the shops'); return r.arrayBuffer() }).then(parseSolids) : [], ...own.map(q => get(`models/rooms/${map}.${q.id}.solid.bin`).then(r => { if (!r) throw Error('missing room ' + q.id); return r.arrayBuffer() }).then(parseTKM))])
  return { list, solids: [...shops, ...rest.flat()] }
}
