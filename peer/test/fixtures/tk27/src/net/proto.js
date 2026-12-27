// Binary wire format for everything sent every tick. Rare messages (roster, match, welcome) are JSON text.
import { FIELDS, ROYALF } from '../sim/move.js'
import { ZONES as PARTS, familyOf } from '../sim/wounds.js'
import { WF, ROYALW } from '../sim/rules.js'
import { SIZE as GORE, write as putGore, read as getGore } from '../gore/rules.js'
import { getCars, putCars, roomCars } from './cars.js'
import { SIZE as BODY, write as putBody, read as getBody } from '../body/harm.js'
import { putOwn, getOwn } from './ownpack.js'
import { getThings, putThings, roomThings } from './things.js'
export const VERSION = 58
export const PER_PACKET = 2, SNAP_EVERY = 2                         // ticks between input packets and snapshots
export const MSG = { INPUT: 1, SNAP: 2, ROYAL: 3, WAR: 4 }
export const EV = { SHOT: 1, HIT: 2, HURT: 3, KILL: 4, SHELL: 5, BOOM: 6, ASSIST: 7, BODY: 8, STRIKE: 9, GRAB: 10, PROP: 11 }          // BODY: a the shooter, b the dead one, what was hit (body/harm.js)
const size = { 1: 22, 9: 10, 2: 7, 3: 7, 4: 7 + GORE, 5: 19, 6: 13, 7: 7, 8: BODY, 10: 10, 11: 13 }, POS = { 1: 1, 5: 1, 6: 1, 11: 1 }
const Q = 256          // PARTS: the zones of a body; an event carries the exact one (zone) and reads back with the coarse word too (part)

// input: first command number, view time of the newest command (server ticks), last snapshot received on this socket, commands {b, yaw, pitch}
export function encodeInput(first, view, cmds, ack = 0) {
  const v = new DataView(new ArrayBuffer(14 + cmds.length * 12)); v.setUint32(10, ack, true)
  v.setUint8(0, MSG.INPUT); v.setUint8(1, cmds.length); v.setUint32(2, first, true); v.setFloat32(6, view, true)
  cmds.forEach((c, i) => { const o = 14 + i * 12; v.setUint32(o, c.b, true); v.setFloat32(o + 4, c.yaw, true); v.setFloat32(o + 8, c.pitch, true) })
  return v.buffer
}
// null for anything malformed
export function decodeInput(buf) {
  const v = new DataView(buf.buffer || buf, buf.byteOffset || 0, buf.byteLength)
  if (v.byteLength < 14 || v.getUint8(0) !== MSG.INPUT) return null
  const n = v.getUint8(1); if (!n || n > 32 || v.byteLength !== 14 + n * 12) return null
  const out = { first: v.getUint32(2, true), view: v.getFloat32(6, true), ack: v.getUint32(10, true), cmds: [] }
  if (!Number.isFinite(out.view)) return null
  for (let i = 0; i < n; i++) {
    const o = 14 + i * 12, yaw = v.getFloat32(o + 4, true), pitch = v.getFloat32(o + 8, true)
    if (!Number.isFinite(yaw) || !Number.isFinite(pitch) || Math.abs(yaw) > 1e4 || Math.abs(pitch) > 1.5708) return null
    out.cmds.push({ b: v.getUint32(o, true) & 0x3ffff, yaw, pitch })
  }
  return out
}

// ---- snapshots, version 5 on: each one carries only what changed since the previous one sent on the same connection.
// The socket is reliable and ordered, so both ends hold the same baseline (a wire()); values decode exactly as a full send would.
// snap: {tick, ack, me: {s, g, hp, alive, life, cls}, players: [{id, x, y, z, vx, vz, yaw, pitch, hp, gait, alive, aim, load, slot, mel, shots, life, cls, shield, spr, knife}], events}
const OWN = [...FIELDS.filter(k => !ROYALF.has(k)).map(k => ['s', k]), ...WF.filter(k => !ROYALW.has(k)).map(k => ['g', k])]
// The battle royale's snapshots (kind 3, sent when s.royal is set) carry its own fields as well, heights beyond 128 m, and only those players of whom something is new:
// whoever is not mentioned is as before, an empty record means gone. Hold's (kind 4, s.war as well) are the same, with the moving things of the war behind the cars (things.js).
const MORE = [...FIELDS.filter(k => ROYALF.has(k)).map(k => ['s', k]), ...WF.filter(k => ROYALW.has(k)).map(k => ['g', k])], ALL = [...OWN, ...MORE], ROYAL = ALL.filter(([, k]) => k !== 'rk')          // rk: Hold's launcher, unknown to the battle royale
export const wire = () => ({ me: null, players: new Map(), ids: [], recs: [] })          // players: the reading side; ids, recs: the writing side, in the order told last
// quantised record of a remote player: these exact integers are what goes on the wire
const far = v => Math.max(-8388608, Math.min(8388607, Math.round(v * Q)))
export const quant = p => [far(p.x), p.high ? far(p.y) : Math.max(-32768, Math.min(32767, Math.round(p.y * Q))), far(p.z),
  Math.max(-127, Math.min(127, Math.round(p.vx * 5))), Math.max(-127, Math.min(127, Math.round(p.vz * 5))), Math.round(((p.yaw / (2 * Math.PI)) % 1 + 1) % 1 * 65535), Math.max(-127, Math.min(127, Math.round(p.pitch * 80))),
  p.hp, p.gait & 7 | (p.alive ? 8 : 0) | (p.aim ? 16 : 0) | (p.load ? 32 : 0) | (p.slot ? 64 : 0) | (p.mel ? 128 : 0), (p.shield ? 1 : 0) | (p.spr ? 2 : 0) | (p.knife ? 4 : 0) | (p.sky || 0) << 3 | (p.busy || 0) << 5 | p.gait >> 3 << 6 | (p.rk ? 128 : 0), p.shots & 255, p.life & 255, p.cls, Math.round((p.lean || 0) * 127), p.inj || 0]
// mask bits per player: 1 position (offset, three bytes), 128 the same with six bytes (farther than half a metre: those told seldom), 1 and 128 position is absolute, 2 velocity, 4 yaw, 8 pitch, 16 health and injuries (wounds.js), 32 flags, 64 shots/life/class
// every snapshot is written into the same piece of memory and leaves it as a copy of just its own length
let desk = new DataView(new ArrayBuffer(32768)), bytes = new Uint8Array(desk.buffer)
const deskFor = n => { if (n > desk.byteLength) { desk = new DataView(new ArrayBuffer(n * 2)); bytes = new Uint8Array(desk.buffer) } return desk }
export function encodeSnap(s, w = wire()) {
  const R = !!s.royal, L = s.war ? ALL : R ? ROYAL : OWN, NM = Math.ceil(L.length / 8); let need = 16 + 3 + NM + L.length * 5 + 4 + (s.players.length + (R ? w.ids.length : 0)) * 31 + (R ? roomCars(s.cars) : 0) + (s.war ? roomThings(s.things || [], w) : 0); for (const e of s.events) need += size[e.k]
  const v = deskFor(need); let o = 0
  const u8 = x => v.setUint8(o++, x), u16 = x => { v.setUint16(o, x, true); o += 2 }, i16 = x => { v.setInt16(o, x, true); o += 2 }, i8 = x => v.setInt8(o++, x), i32 = x => { v.setInt32(o, x, true); o += 4 }
  const u32 = x => { v.setUint32(o, x, true); o += 4 }, f32 = x => { v.setFloat32(o, x, true); o += 4 }
  u8(s.war ? MSG.WAR : R ? MSG.ROYAL : MSG.SNAP); u8(s.players.length); u8(s.events.length); u32(s.tick); u32(s.ack)
  // own state: changed fields only, compared as the 32-bit floats they are sent as
  const cur = new Float32Array(L.length); for (let i = 0; i < L.length; i++) cur[i] = s.me[L[i][0]][L[i][1]]
  o = putOwn(v, o, cur, w.me?.length === L.length ? w.me : null); w.me = cur
  u8(s.me.hp); u8(s.me.alive ? 1 : 0); u8(s.me.life & 255); u8(s.me.cls)
  // mostly the same people in the same order as last time: then nothing is looked up, and the lists are only made anew when somebody has come or gone
  const P = s.players, ids = w.ids; let told = 0, same = ids.length === P.length, was = null; for (let i = 0; same && i < P.length; i++) same = ids[i] === P[i].id
  if (!same) { was = new Map(); for (let i = 0; i < ids.length; i++) was.set(ids[i], w.recs[i]); w.ids = P.map(p => p.id); w.recs = [...w.recs]; w.recs.length = P.length }
  const recs = w.recs
  for (let i = 0; i < P.length; i++) {
    const p = P[i]
    const q = p.pk || quant(p), b = same ? recs[i] : was.get(p.id); if (R && b === q) { recs[i] = q; continue } recs[i] = q          // pk: quantised once for everybody (server/holdnet.js)
    let m = 0; const dx = b ? q[0] - b[0] : 0, dy = b ? q[1] - b[1] : 0, dz = b ? q[2] - b[2] : 0
    if (!b || dx < -32767 || dx > 32767 || dy < -32767 || dy > 32767 || dz < -32767 || dz > 32767) m |= 129; else if (dx < -127 || dx > 127 || dy < -127 || dy > 127 || dz < -127 || dz > 127) m |= 128; else if (dx || dy || dz) m |= 1
    if (!b || q[3] !== b[3] || q[4] !== b[4]) m |= 2; if (!b || q[5] !== b[5]) m |= 4; if (!b || q[6] !== b[6]) m |= 8; if (!b || q[7] !== b[7] || q[14] !== b[14]) m |= 16
    if (!b || q[8] !== b[8] || q[9] !== b[9] || q[13] !== b[13]) m |= 32; if (!b || q[10] !== b[10] || q[11] !== b[11] || q[12] !== b[12]) m |= 64
    if (R && !m) continue
    told++; u8(p.id); u8(m)
    if (m & 128 && !(m & 1)) { i16(dx); i16(dy); i16(dz) } else if (m & 128) { i32(q[0]); if (R) i32(q[1]); else i16(q[1]); i32(q[2]) } else if (m & 1) { i8(dx); i8(dy); i8(dz) }
    if (m & 2) { i8(q[3]); i8(q[4]) } if (m & 4) u16(q[5]); if (m & 8) i8(q[6]); if (m & 16) { u8(q[7]); u16(q[14]) } if (m & 32) { u8(q[8]); u8(q[9]); i8(q[13]) } if (m & 64) { u8(q[10]); u8(q[11]); u8(q[12]) }
  }
  if (R) { if (!same) { const now = new Set(w.ids); for (const id of was.keys()) if (!now.has(id)) { told++; u8(id); u8(0) } } v.setUint8(1, told) }
  for (const e of s.events) {
    u8(e.k); u8(e.a); u8(e.b)
    if (e.k === EV.BODY) { putBody(v, o, e); o += BODY - 3 }
    else if (e.k === EV.SHOT) { i32(e.x * Q); i32(e.y * Q); i32(e.z * Q); u16(e.yaw); i16(e.pitch); u8(e.wide); u8(e.n); u8(Math.min(255, e.late || 0)) }          // b: the weapon. The eye it came from and the packed direction: ballistics.js flies the same path from it
    else if (e.k === EV.STRIKE) { u8(e.n); u8(e.i); u8(PARTS.indexOf(e.zone || e.part) | (e.stay ? 16 : 0)); i8(e.x); i8(e.y); i8(e.z); u8(e.deep) }          // one bullet of that shot met b: where on them (1/64 m from 0.8 m above the feet), how deep the way through (cm), and whether it stays in
    else if (e.k === EV.GRAB) { u8(e.on); u16(Math.round(((e.yaw / (2 * Math.PI)) % 1 + 1) % 1 * 65535)); u32(e.tick) }          // a takes hold of b from behind (server/knife.js), or it was broken off
    else if (POS[e.k]) { i32(e.x * Q); i16(e.y * Q); i32(e.z * Q); if (e.k === EV.SHELL) { i16(e.ux * Q); i16(e.uy * Q); i16(e.uz * Q) } } else { u8(PARTS.indexOf(e.zone || e.part)); u8(Math.min(255, e.dmg)); u8(e.dead ? 1 : 0); u8(e.w); if (e.k === EV.KILL) { putGore(v, o, e.gore); o += GORE } }
  }
  if (R) o = putCars(v, o, s.cars, w); if (s.war) o = putThings(bytes, v, o, s.things || [], w); return v.buffer.slice(0, o)
}
export function decodeSnap(buf, w = wire()) {
  const v = new DataView(buf); let o = 0
  const u8 = () => v.getUint8(o++), u16 = () => (o += 2, v.getUint16(o - 2, true)), i16 = () => (o += 2, v.getInt16(o - 2, true)), i8 = () => v.getInt8(o++), i32 = () => (o += 4, v.getInt32(o - 4, true))
  const u32 = () => (o += 4, v.getUint32(o - 4, true)), f32 = () => (o += 4, v.getFloat32(o - 4, true))
  const kind = u8(), W = kind === MSG.WAR, R = W || kind === MSG.ROYAL, L = W ? ALL : R ? ROYAL : OWN; if (kind !== MSG.SNAP && !R) return null
  const np = u8(), ne = u8(), out = { tick: u32(), ack: u32(), me: { s: {}, g: {} }, players: [], events: [] }
  const cur = w.me?.length === L.length ? Float32Array.from(w.me) : new Float32Array(L.length)
  o = getOwn(v, o, cur)
  w.me = cur; L.forEach(([a, k], i) => { out.me[a][k] = cur[i] }); if (!R) { for (const [a, k] of MORE) out.me[a][k] = 0 } else if (!W) out.me.g.rk = 0
  out.me.hp = u8(); out.me.alive = !!u8(); out.me.life = u8(); out.me.cls = u8()
  const seen = R ? new Map(w.players) : new Map()
  for (let i = 0; i < np; i++) {
    const id = u8(), m = u8(); if (R && !m) { seen.delete(id); continue } const q = (w.players.get(id) || new Array(14).fill(0)).slice()
    if (m & 128 && !(m & 1)) { q[0] += i16(); q[1] += i16(); q[2] += i16() } else if (m & 128) { q[0] = i32(); q[1] = R ? i32() : i16(); q[2] = i32() } else if (m & 1) { q[0] += i8(); q[1] += i8(); q[2] += i8() }
    if (m & 2) { q[3] = i8(); q[4] = i8() } if (m & 4) q[5] = u16(); if (m & 8) q[6] = i8(); if (m & 16) { q[7] = u8(); q[14] = u16() } if (m & 32) { q[8] = u8(); q[9] = u8(); q[13] = i8() } if (m & 64) { q[10] = u8(); q[11] = u8(); q[12] = u8() }
    seen.set(id, q)
  }
  for (const [id, q] of seen) {
    const f = q[8], f2 = q[9]
    out.players.push({ id, x: q[0] / Q, y: q[1] / Q, z: q[2] / Q, vx: q[3] / 5, vz: q[4] / 5, yaw: q[5] / 65535 * 2 * Math.PI, pitch: q[6] / 80, hp: q[7],
      gait: f & 7 | (f2 >> 6 & 1) << 3, alive: !!(f & 8), aim: !!(f & 16), load: !!(f & 32), slot: f >> 6 & 1, mel: !!(f & 128), shots: q[10], life: q[11], cls: q[12], inj: q[14], shield: !!(f2 & 1), spr: !!(f2 & 2), knife: !!(f2 & 4), sky: f2 >> 3 & 3, busy: f2 >> 5 & 1, rk: !!(f2 & 128), lean: q[13] / 127 })
  }
  w.players = seen
  for (let i = 0; i < ne; i++) {
    const e = { k: u8(), a: u8(), b: u8() }
    if (e.k === EV.BODY) { Object.assign(e, getBody(v, o)); o += BODY - 3 }
    else if (e.k === EV.SHOT) { e.x = i32() / Q; e.y = i32() / Q; e.z = i32() / Q; e.yaw = u16(); e.pitch = i16(); e.wide = u8(); e.n = u8(); e.late = u8() }
    else if (e.k === EV.STRIKE) { e.n = u8(); e.i = u8(); const f = u8(); e.zone = PARTS[f & 15]; e.part = familyOf(e.zone); e.stay = !!(f & 16); e.x = i8() / 64; e.y = i8() / 64 + 0.8; e.z = i8() / 64; e.deep = u8() / 100 }
    else if (e.k === EV.GRAB) { e.on = u8(); e.yaw = u16() / 65535 * 2 * Math.PI; e.tick = u32() }
    else if (POS[e.k]) { e.x = i32() / Q; e.y = i16() / Q; e.z = i32() / Q; if (e.k === EV.SHELL) { e.ux = i16() / Q; e.uy = i16() / Q; e.uz = i16() / Q } } else { e.zone = PARTS[u8()]; e.part = familyOf(e.zone); e.dmg = u8(); e.dead = !!u8(); e.w = u8(); if (e.k === EV.KILL) { e.gore = getGore(v, o); o += GORE } }
    out.events.push(e)
  }
  if (R) out.cars = getCars(v, o, w)
  if (W) { out.war = true; out.ents = getThings(v, w.end, w) }
  return out
}
