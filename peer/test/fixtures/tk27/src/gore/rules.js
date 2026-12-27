// What a death does to the body. Decided once, on the server, and sent with the kill; everything a client draws follows from these few numbers,
// so the same death looks the same everywhere. Nothing here touches damage, hitboxes or living players.
// gore: {mask: SITE bits, dir: heading of the push (radians, 0 = -z, like yaw), seed 0..255, h: height of the hit above the feet (m), lat: how far to the victim's right (m), force 0..1}
export const SITE = { head: 1, burst: 2, helmet: 4, 'upper.R': 8, 'fore.R': 16, 'upper.L': 32, 'fore.L': 64, 'thigh.R': 128, 'shin.R': 256, 'thigh.L': 512, 'shin.L': 1024, waist: 2048, belly: 4096 }
export const SITES = Object.keys(SITE), LIMBS = SITES.slice(3, 11)
// chance that a killing round at full strength takes: an arm or leg it met, the head whole, the head to pieces, the helmet. Heavy ones do, light ones hardly ever
const TAKES = {
  lance: { limb: 0.92, head: 0.10, burst: 0.72, helmet: 1 }, slab: { limb: 0.88, head: 0.16, burst: 0.52, helmet: 1 }, marker: { limb: 0.30, head: 0, burst: 0.14, helmet: 0.75 }, mule: { limb: 0.22, head: 0, burst: 0.08, helmet: 0.6 },
  sr28: { limb: 0.09, head: 0, burst: 0.04, helmet: 0.45 }, trine: { limb: 0.10, head: 0, burst: 0.04, helmet: 0.45 }, flick: { limb: 0.12, head: 0, burst: 0.06, helmet: 0.5 }, wasp: { limb: 0.03, head: 0, burst: 0, helmet: 0.3 }, stub: { limb: 0.02, head: 0, burst: 0, helmet: 0.3 },
  fist: { limb: 0.03, head: 0.04, burst: 0, helmet: 0.12 },
}
const FULL = { slab: 95 }                                            // damage in one go at which a scattering gun counts as full strength
// numbers from a seed, the same on both ends
export function dice(seed) { let a = (seed + 1) * 2654435761 >>> 0; return () => { a = a + 0x6D2B79F5 >>> 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 } }
const clamp = (x, a, b) => Math.min(b, Math.max(a, x))
// w: weapon id; part: head | torso | limb; dmg: this blow; left: health before it; h, lat: where it met the body; blast 0..1: strength of an explosion there
export function decide({ w, part, dmg = 0, left = 0, h = 1, lat = 0, blast = 0, dir = 0, seed = 0, duck = false, cut = false }) {
  const R = dice(seed), over = clamp((dmg - left) / 80, 0, 1); let mask = 0; const add = k => { mask |= SITE[k] }
  if (cut) return { mask: SITE.head, dir, seed, h, lat, force: 0.12 }          // the knife from behind (server/knife.js)
  if (blast > 0) {
    // an explosion tears what is nearest first: legs when it went off low, one side before the other
    const side = lat >= 0 ? ['R', 'L'] : ['L', 'R'], low = h < 0.75, n = blast > 0.86 ? 3 + (R() < 0.5) : blast > 0.7 ? 2 : blast > 0.5 ? 1 : R() < 0.35 ? 1 : 0
    const order = low ? [`${R() < 0.6 ? 'thigh' : 'shin'}.${side[0]}`, `${R() < 0.4 ? 'thigh' : 'shin'}.${side[1]}`, `${R() < 0.5 ? 'upper' : 'fore'}.${side[0]}`, `fore.${side[1]}`] : [`${R() < 0.6 ? 'upper' : 'fore'}.${side[0]}`, `${R() < 0.5 ? 'thigh' : 'shin'}.${side[0]}`, `${R() < 0.4 ? 'upper' : 'fore'}.${side[1]}`, `shin.${side[1]}`]
    order.slice(0, n).forEach(add); if (blast > 0.9 && R() < 0.75) add('waist'); if (blast > 0.86 && R() < 0.35) add(R() < 0.5 ? 'head' : 'burst'); if (blast > 0.4 && R() < 0.8) add('helmet'); if (blast > 0.62 && !(mask & SITE.waist) && R() < 0.55) add('belly')
  } else {
    const t = TAKES[w]; if (t) {
      const k = clamp((FULL[w] ? dmg / FULL[w] : 1) * (0.8 + 0.6 * over), 0, 1.15), s = lat >= 0 ? 'R' : 'L'
      if (part === 'head') { const x = R(); if (x < t.burst * k) mask |= SITE.burst | SITE.helmet; else if (x < (t.burst + t.head) * k) add('head'); if (R() < t.helmet * k) add('helmet') }
      else if (part === 'limb') { if (R() < t.limb * k) add(`${h > (duck ? 0.3 : 0.44) ? 'thigh' : 'shin'}.${s}`) }
      else if (Math.abs(lat) > 0.125) { if (R() < t.limb * k) add(`${h > (duck ? 0.78 : 0.98) ? 'upper' : 'fore'}.${s}`) }          // an arm lies over that side of the body
      else if (w === 'fist' && R() < (h > 1.30 && !duck ? 0.35 : t.head)) add('head')          // a blade that ends it in the neck may take the head
      else if (w === 'slab' && part === 'torso' && h < 1.22 && R() < 1.5 * (k - 0.55)) add('belly')          // a full load of shot from close by opens the trunk
    }
  }
  if (mask & SITE.burst) mask = mask & ~SITE.head | SITE.helmet
  return { mask, dir, seed, h, lat, force: clamp(blast || dmg / 95, 0.1, 1) }
}
// the hit in the victim's own terms: p {x, y, z, yaw}, o + d * t the point it was met at
export function place(p, o, d, t) {
  const x = o[0] + d[0] * t - p.x, z = o[2] + d[2] * t - p.z, c = Math.cos(p.yaw), s = Math.sin(p.yaw)
  return { h: o[1] + d[1] * t - p.y, lat: x * c - z * s, dir: Math.atan2(-d[0], -d[2]) }
}
// the same for an explosion at `at`, strength k at the body of player e (heights and side say where it went off)
export function blown(e, at, k) {
  const x = e.s.x - at[0], z = e.s.z - at[2], c = Math.cos(e.yaw), s = Math.sin(e.yaw)
  return { h: clamp(at[1] - e.s.y, 0, 1.9), lat: clamp(-(x * c - z * s) * 0.3, -0.25, 0.25), dir: Math.atan2(-x, -z), blast: Math.max(0.01, k) }
}
export const cutsOf = mask => LIMBS.filter(k => mask & SITE[k])
// ---- seven bytes on the wire
const TAU = Math.PI * 2
export const SIZE = 7
export function write(v, o, g) {
  v.setUint16(o, g ? g.mask : 0, true); v.setUint8(o + 2, g ? Math.round(((g.dir / TAU) % 1 + 1) % 1 * 256) & 255 : 0); v.setUint8(o + 3, g ? g.seed & 255 : 0)
  v.setUint8(o + 4, g ? clamp(Math.round(g.h * 128), 0, 255) : 128); v.setInt8(o + 5, g ? clamp(Math.round(g.lat * 256), -127, 127) : 0); v.setUint8(o + 6, g ? Math.round(clamp(g.force, 0, 1) * 255) : 0)
}
export const read = (v, o) => ({ mask: v.getUint16(o, true), dir: v.getUint8(o + 2) / 256 * TAU, seed: v.getUint8(o + 3), h: v.getUint8(o + 4) / 128, lat: v.getInt8(o + 5) / 256, force: v.getUint8(o + 6) / 255 })
