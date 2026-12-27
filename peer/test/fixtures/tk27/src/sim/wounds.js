// Where a body is hit, what that does to its health, and what stays: limping, a useless arm, a lost limb, a wound that bleeds. Pure numbers for server, client and tests; no imports.
// Everything that can be tuned is in the tables at the top. What the server decides with them: server/injury.js. How it looks: src/motion/limp.js, src/gore/alive.js, src/ui/bodymap.js.
const F = Math.fround, T = s => Math.round(s * 120), clamp = (x, a, b) => Math.min(b, Math.max(a, x))

// ---- zones. The first three are the old, coarse words (family); every zone belongs to one of them, and code that only knows those goes on working
export const ZONES = ['torso', 'head', 'limb', 'neck', 'chest', 'belly', 'arm.R', 'arm.L', 'hand.R', 'hand.L', 'thigh.R', 'thigh.L', 'shin.R', 'shin.L']
const FAMILY = { head: 'head', limb: 'limb', thigh: 'limb', shin: 'limb' }
export const baseOf = z => { const i = z.indexOf('.'); return i < 0 ? z : z.slice(0, i) }
export const familyOf = z => FAMILY[baseOf(z)] || 'torso'
export const limbOf = z => { const b = baseOf(z), s = z.slice(-1); return b === 'arm' || b === 'hand' ? 'arm' + s : b === 'thigh' || b === 'shin' ? 'leg' + s : null }          // armR armL legR legL, or null

// ---- what hits
export const KIND = { sr28: 'rifle', trine: 'rifle', mule: 'rifle', marker: 'marksman', lance: 'heavy', wasp: 'smg', flick: 'pistol', stub: 'pistol', slab: 'buckshot', fist: 'knife', knife: 'knife', thumper: 'blast', frag: 'fragments', bomb: 'blast', glass: 'shard', nails: 'shard' }
// share of the damage a hit on the chest does. The chest is 1 for everything, so the time to kill there is the weapon table's; the belly costs the same at once and bleeds after it; the head has each weapon's own factor (rules.js)
export const SHARE = {
  pistol:    { neck: 1.35, belly: 1,    arm: 0.6,  hand: 0.4,  thigh: 0.75, shin: 0.6 },
  smg:       { neck: 1.3,  belly: 1,    arm: 0.6,  hand: 0.4,  thigh: 0.75, shin: 0.6 },
  rifle:     { neck: 1.5,  belly: 1,    arm: 0.55, hand: 0.4,  thigh: 0.75, shin: 0.6 },
  marksman:  { neck: 1.55, belly: 1,    arm: 0.55, hand: 0.4,  thigh: 0.78, shin: 0.62 },
  heavy:     { neck: 1.8,  belly: 1,    arm: 0.6,  hand: 0.45, thigh: 0.8,  shin: 0.65 },
  buckshot:  { neck: 1.15, belly: 1,    arm: 0.85, hand: 0.6,  thigh: 0.85, shin: 0.75 },
  knife:     { neck: 1,    belly: 1,    arm: 0.92, hand: 0.92, thigh: 0.92, shin: 0.92 },          // two cuts still end it, wherever they land
  fragments: { neck: 1, belly: 1, arm: 1, hand: 1, thigh: 1, shin: 1 }, blast: { neck: 1, belly: 1, arm: 1, hand: 1, thigh: 1, shin: 1 },
}
export const shareOf = (w, zone) => { const z = baseOf(zone || 'torso'); return z === 'head' ? w.head : z === 'limb' ? w.limb : z === 'torso' || z === 'chest' ? 1 : (SHARE[w.kind] || SHARE.rifle)[z] ?? 1 }
// how much body a bullet has to get through, as metres of the hit shape and as flesh
export const THICK = { neck: [0.34, 0.12], chest: [0.5, 0.24], belly: [0.5, 0.24], arm: [0.2, 0.09], hand: [0.14, 0.04], thigh: [0.4, 0.15], shin: [0.4, 0.11] }
// an explosion: what is left of it on somebody who shows it their back, or their side, or who is down low
export const BLAST = { back: 0.9, side: 0.94, duck: 0.86 }

// ---- what a wound takes. trouble = the weapon's damage on that limb, summed over a life
export const HURT = {
  rifle: 1, marksman: 1.1, heavy: 1.2, smg: 0.9, pistol: 0.9, buckshot: 1, knife: 0.7, fragments: 0.55, blast: 0.6, shard: 0.5,          // how much trouble each point of damage makes there
  hurt: 11, bad: 36,                                                // from here it limps or shakes; from here it is hardly any use
  // coming off alive: only these, only this much in a single blow, and then only by this chance. At most one arm and one leg
  loss: { heavy: [44, 0.4], buckshot: [62, 0.55], fragments: [62, 0.45], blast: [52, 0.45] },
}
// what it costs, by level: 0 nothing, 1 hurt, 2 bad, 3 lost
export const LEG = { speed: [1, 0.86, 0.64, 0.34], crouch: [1, 0.95, 0.85, 0.62], leap: [1, 0.9, 0.76, 0.52], rungs: [1, 0.85, 0.62, 0.62], sore: [0, T(5), T(12), T(20)] }          // sore: ticks without a sprint after the hit; with a bad leg there is none at all
export const ARM = { sway: [0, 0.0035, 0.009, 0.016], wide: [0, 0.003, 0.009, 0.05], kick: [1, 1.18, 1.42, 1.9], settle: [1, 0.85, 0.65, 0.5], load: [1, 0.86, 0.68, 0.5], ads: [1, 0.85, 0.65, 0.6] }          // sway: radians the sight wanders; wide: radians more off the line; load, ads: pace of the hands
export const SOFT = 0.6                                             // light wounds (quick modes) weigh this much of level 1
export const LIGHT = { sore: T(2.6) }                               // and are gone after this
// belly and stumps: health lost in all, seconds per point, never below `floor`
export const BLEED = { belly: 16, stump: 24, neck: 14, limb: 5, every: [0, 1.6, 0.9, 0.5], floor: 8 }
export const DAZE = { graze: T(3), blast: T(4.2), from: 0.35 }      // a head shot survived; an explosion of at least this strength
// what each mode wants (modes.js, `wounds`): full, light or nothing
// ---- the state: one number of 16 bits (field inj), readable as bits
export const BIT = { legR: 0, legL: 2, armR: 4, armL: 6, highLeg: 256, highArm: 512, bleed: 10, belly: 4096, light: 8192, deaf: 16384 }          // two bits a limb; high*: the lost one is gone from above the knee, the elbow; two bits of bleeding
export const FIELDS = ['inj', 'sore', 'daze']                       // sore, daze: ticks left
export const levelOf = (inj, limb) => inj >> BIT[limb] & 3
export const setLevel = (inj, limb, n) => inj & ~(3 << BIT[limb]) | n << BIT[limb]
export const bleeding = inj => inj >> BIT.bleed & 3
export const setBleed = (inj, n) => inj & ~(3 << BIT.bleed) | n << BIT.bleed
export const legOf = inj => Math.max(inj & 3, inj >> 2 & 3), armOf = inj => Math.max(inj >> 4 & 3, inj >> 6 & 3)
export const lostLeg = inj => (inj & 3) === 3 ? 'R' : (inj >> 2 & 3) === 3 ? 'L' : ''
export const lostArm = inj => (inj >> 6 & 3) === 3 ? 'L' : ''       // only the hand that holds the gun up in front comes off alive; the other one keeps the grip, however bad it is
// the pieces that are gone, by the names the gore uses (src/gore/rules.js)
export const missing = inj => { const out = [], l = lostLeg(inj), a = lostArm(inj); if (l) out.push((inj & BIT.highLeg ? 'thigh.' : 'shin.') + l); if (a) out.push((inj & BIT.highArm ? 'upper.' : 'fore.') + a); return out }

// ---- what it does, the same on both ends
const weigh = (inj, L, n) => inj & BIT.light && n ? 1 + (L[1] - 1) * SOFT : L[n]
export const speedOf = (inj, duck) => inj ? weigh(inj, duck ? LEG.crouch : LEG.speed, legOf(inj)) * (inj & BIT.belly ? 0.93 : 1) : 1
export const leapOf = inj => inj ? weigh(inj, LEG.leap, legOf(inj)) : 1
export const climbs = inj => !lostLeg(inj)
export const holds = inj => !lostLeg(inj) && !lostArm(inj)          // a ladder, or an edge the hands feel for in the air (ladders.js, move.js)
export const handOver = inj => inj ? weigh(inj, LEG.rungs, legOf(inj)) : 1          // and how fast
export const runs = s => !(s.sore > 0 && legOf(s.inj)) && (s.inj & BIT.light || legOf(s.inj) < 2)
export const needsTwo = w => w.kind !== 'pistol' && !w.melee        // a gun for two hands
const armAt = (inj, L, w) => { const n = armOf(inj); return !n ? L[0] : inj & BIT.light ? L[0] + (L[1] - L[0]) * SOFT : n === 3 && !needsTwo(w) ? (L[1] + L[2]) / 2 : L[n] }
export const swayOf = (inj, w) => inj ? armAt(inj, ARM.sway, w) : 0
export const wideOf = (inj, w) => inj ? armAt(inj, ARM.wide, w) : 0
export const kickOf = (inj, w) => inj ? armAt(inj, ARM.kick, w) : 1
export const settleOf = (inj, w) => inj ? armAt(inj, ARM.settle, w) : 1
export const loadOf = (inj, w) => inj ? armAt(inj, ARM.load, w) : 1
export const adsOf = (inj, w) => inj ? armAt(inj, ARM.ads, w) : 1
export const aims = (inj, w) => !(lostArm(inj) && needsTwo(w))      // one hand cannot bring a rifle to the shoulder
// one tick of time
export function heal(s) {
  if (s.sore > 0 && --s.sore <= 0 && s.inj & BIT.light) s.inj &= BIT.deaf          // a light wound is over with the pain
  if (s.daze > 0 && --s.daze <= 0) s.inj &= ~BIT.deaf
}
// 1 bandage, 2 medkit (battle royale). They ease it, they do not undo it: what is lost stays lost
export function treat(s, k) {
  if (!s.inj || k !== 1 && k !== 2) return; s.inj = setBleed(s.inj, 0); if (k === 1) { s.sore = Math.round(s.sore / 2); return }
  for (const l of ['legR', 'legL', 'armR', 'armL']) { const n = levelOf(s.inj, l); if (n && n < 3) s.inj = setLevel(s.inj, l, n - 1) } s.inj &= ~BIT.belly; s.sore = 0
}
export const treatable = inj => !!(bleeding(inj) || inj & BIT.belly || ['legR', 'legL', 'armR', 'armL'].some(l => { const n = levelOf(inj, l); return n > 0 && n < 3 }))

// ---- where a line meets the body. The joints of the posed model in metres from the feet (x right, y up, z back), measured with tools/hitbox.mjs' way of posing it: shoulder, elbow, wrist, hip, knee, ankle
const J = {
  idle:   { R: [[0.15, 1.17, 0.04], [0.34, 1.03, -0.09], [0.23, 0.96, -0.32], [0.1, 0.7, 0.03], [0.15, 0.37, 0.12], [0.1, 0.1, 0.37]], L: [[-0.18, 1.09, -0.21], [-0.07, 0.96, -0.43], [0.14, 1, -0.57], [-0.1, 0.7, -0.03], [-0.14, 0.43, -0.26], [-0.17, 0.1, -0.21]] },
  run:    { R: [[0.16, 1.13, 0.02], [0.35, 0.98, -0.11], [0.24, 0.91, -0.33], [0.1, 0.66, 0.02], [0.1, 0.39, -0.04], [0.09, 0.17, 0.08]], L: [[-0.16, 1.05, -0.23], [-0.05, 0.91, -0.44], [0.16, 0.94, -0.58], [-0.11, 0.66, -0.02], [-0.11, 0.39, -0.08], [-0.12, 0.17, 0.04]] },
  jump:   { R: [[0.17, 1.08, 0.07], [0.37, 0.94, -0.05], [0.27, 0.87, -0.28], [0.11, 0.65, 0.03], [0.19, 0.59, -0.3], [0.2, 0.27, -0.18]], L: [[-0.12, 1.05, -0.23], [-0.05, 0.86, -0.41], [0.18, 0.89, -0.53], [-0.1, 0.62, -0.03], [-0.12, 0.28, 0.03], [-0.14, 0.2, 0.36]] },
  slide:  { R: [[0.11, 0.55, 0.2], [0.29, 0.44, 0.03], [0.16, 0.44, -0.2], [0.11, 0.13, 0.02], [0.28, 0.12, -0.29], [0.47, 0.11, 0]], L: [[-0.23, 0.54, -0.03], [-0.09, 0.49, -0.25], [0.08, 0.49, -0.45], [-0.1, 0.11, -0.03], [-0.14, 0.16, -0.37], [-0.16, 0.13, -0.71]] },
  crouch: { R: [[0.14, 1, 0.04], [0.33, 0.85, -0.09], [0.22, 0.78, -0.31], [0.1, 0.53, 0.03], [0.21, 0.2, -0.03], [0.03, 0.16, 0.26]], L: [[-0.18, 0.9, -0.21], [-0.07, 0.78, -0.42], [0.14, 0.82, -0.57], [-0.1, 0.52, -0.03], [-0.15, 0.47, -0.37], [-0.15, 0.13, -0.35]] },
}
const THIN = { arm: 0.062, fore: 0.055, hand: 0.065 }, CORE = 0.165          // radii of the arms; a line that passes this close to the spine goes into the trunk, whatever it met on the way
// how near a line comes to a piece of bone: [distance, way along the line, place on the bone 0..1]
const N = [0, 0, 0]
function near(o, d, a, b) {
  const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], wx = a[0] - o[0], wy = a[1] - o[1], wz = a[2] - o[2], uu = ux * ux + uy * uy + uz * uz, ud = ux * d[0] + uy * d[1] + uz * d[2], uw = ux * wx + uy * wy + uz * wz, dw = d[0] * wx + d[1] * wy + d[2] * wz, q = uu - ud * ud
  const k = clamp(q > 1e-9 ? (ud * dw - uw) / q : 0, 0, 1), t = dw + ud * k; N[0] = Math.hypot(wx + ux * k - d[0] * t, wy + uy * k - d[1] * t, wz + uz * k - d[2] * t); N[1] = t; N[2] = k; return N
}
const at = (v, p, c, s) => [p.x + v[0] * c + v[2] * s, p.y + v[1], p.z - v[0] * s + v[2] * c]
// does the line meet an arm? {t, zone} or null. gait: its name; bodies on an edge have none of their own (their shape is another one)
// tilt: [sideways, up] of a full lean at the shoulders (rules.js, HITLEAN)
export function armHit(o, d, p, gait, max, tilt = null) {
  const Q = J[gait]; if (!Q || p.hit) return null; const c = Math.cos(p.yaw), s = Math.sin(p.yaw); let best = null
  for (const e of 'RL') {
    const n = p.lean || 0, [a, b, w] = Q[e].map(v => at(n && tilt ? [v[0] + tilt[0] * n, v[1] + tilt[1] * Math.abs(n), v[2]] : v, p, c, s)), h = [w[0] * 1.32 - b[0] * 0.32, w[1] * 1.32 - b[1] * 0.32, w[2] * 1.32 - b[2] * 0.32]
    for (const [x, y, r, z] of [[a, b, THIN.arm, 'arm.'], [b, w, THIN.fore, 'arm.'], [w, h, THIN.hand, 'hand.']]) { const n = near(o, d, x, y); if (n[0] < r) { const t = n[1] - Math.sqrt(r * r - n[0] * n[0]); if (t >= 0 && t <= max && (!best || t < best.t)) best = { t, zone: z + e } } }
  }
  return best
}
// t: where the line entered the outer shape, part: its coarse word; head, chest, pel, legs: the middles of that shape in the world. Says which zone that is
export function zoneAt(o, d, p, gait, t, part, head, chest, pel, legs, arm) {
  if (part === 'head') return o[1] + d[1] * near(o, d, head, head)[1] < head[1] - 0.105 && !p.hit ? 'neck' : 'head'
  if (part === 'torso') {
    const n = near(o, d, pel, chest), off = n[0], k = n[2]; if (arm && off > CORE) return arm.zone
    if (k > 0.02 || p.hit) return k > 0.46 ? 'chest' : 'belly'
    const y = o[1] + d[1] * n[1]; if (y > pel[1] - 0.12) return 'belly'          // below the belt it is a leg
  }
  const Q = J[gait]; if (!Q || p.hit) { const x = o[0] + d[0] * t - pel[0], z = o[2] + d[2] * t - pel[2], y = o[1] + d[1] * t; return (y > (pel[1] + legs[1]) / 2 ? 'thigh.' : 'shin.') + (x * Math.cos(p.yaw) - z * Math.sin(p.yaw) >= 0 ? 'R' : 'L') }
  const c = Math.cos(p.yaw), s = Math.sin(p.yaw); let best = 9, zone = 'thigh.R'
  for (const e of 'RL') { const [h, k, a] = Q[e].slice(3).map(v => at(v, p, c, s)); for (const [x, y, z] of [[h, k, 'thigh.'], [k, a, 'shin.']]) { const n = near(o, d, x, y), q = Math.max(0, n[0] - 0.07) + 0.02 * n[1]; if (q < best) { best = q; zone = z + e } } }          // the one it goes through; of two in line the first
  return zone
}
