// What rounds, blades and blasts do to somebody who is dead already. Pure rules, read by the client and by the server.
//
// WHO SAYS WHAT HAPPENED (the network, decided before anything was built):
//  1. Movement, aim and every hit on the living stay as they were: the server's business. It knows no bodies, so a body never stops a step or a bullet there.
//  2. Bodies lie differently in every browser (each has its own ragdoll). If everybody traced a shot for himself, each would hit another limb.
//  3. So one browser finds each hit: the shooter's own. For bots it is that of the human with the lowest number, the witness.
//  4. It tells the limb, the place in the limb's own frame, the direction in that frame, the weapon, how much, and what came off, if anything: message {t: 'body'}.
//  5. The server checks it (known dead, sensible numbers, a cut only once and only when enough damage has been told before) and passes it on as EV.BODY, 14 bytes.
//  6. Everybody else shows exactly that limb hit, at that place, and takes off exactly what it names. That a cut is the same everywhere is the one thing that must agree; sums only lead to it.
//  7. The finder shows his own at once; there is nothing to wait for, since no score, damage or marker hangs on it.
//  8. Pushes with the feet are worked out by each browser alone: where a dead arm lies decides nothing.
//  9. The server lets every bullet fly on as if no body were there, so one lying in between never saves a living enemy. If a body stops the bullet, only its picture ends there; should it still meet somebody, the hit counts and is shown.
// 10. It is a new event (8) in the table, so VERSION goes up by one (24, after the bullets that fly step by step).
import { SITES } from '../gore/rules.js'
import { ORDER } from './man.js'
export const LIMBS = ORDER, CUTS = ['', ...SITES, 'hand.R', 'hand.L']          // as numbers on the wire
// a round of each: gain: damage (a forearm holds HOLD.fore), go: how far it gets, push: how hard it jerks what it strikes (1: a rifle round; how fast that makes each part: touch.js)
export const ROUND = {
  sr28: { gain: 0.20, go: 0.9, push: 1.0 }, trine: { gain: 0.21, go: 0.9, push: 1.0 }, mule: { gain: 0.24, go: 1.0, push: 1.15 }, marker: { gain: 0.40, go: 1.3, push: 1.5 }, lance: { gain: 1.45, go: 3.0, push: 2.4 },
  flick: { gain: 0.25, go: 0.5, push: 1.4 }, stub: { gain: 0.09, go: 0.3, push: 0.8 }, wasp: { gain: 0.085, go: 0.3, push: 0.75 }, slab: { gain: 0.15, go: 0.35, push: 0.5 }, fist: { gain: 0.32, go: 0, push: 1.1 }, thumper: { gain: 1, go: 0, push: 0 }, frag: { gain: 1, go: 0, push: 0 },
}
const COST = { pelvis: 1.2, chest: 1.0, head: 0.6, thigh: 0.45, shin: 0.3, upper: 0.3, fore: 0.2, hand: 0.1, boot: 0.35 }
export const kind = b => b.split('.')[0], cost = b => COST[kind(b)]
// thresholds of what is left of a limb: skin and muscle open at a third, the bone shows at two thirds, at the whole it comes off
const HOLD = { hand: 0.40, fore: 0.60, upper: 0.75, shin: 0.70, boot: 0.70, thigh: 1.00, head: 0.78, belly: 0.75, waist: 2.1 }
export const hold = key => HOLD[kind(key)] || 1.6
const RIPS = { slab: 1, lance: 1, thumper: 1, frag: 1 }
// which sum a hit adds to: the front of the lower trunk has one of its own. p: place in the limb's frame
export const keyOf = (part, p) => part === 'chest' && p[1] < 0.17 && p[2] < 0.02 ? 'belly' : kind(part) === 'boot' ? 'shin' + part.slice(4) : part
// is the limb already gone from him with a piece further in? A piece that lies loose is not cut again
const IN = { hand: ['fore', 'upper'], fore: ['upper'], shin: ['thigh'] }
export const gone = (site, off) => (IN[kind(site)] || []).some(k => off(k + site.slice(-2)))
// what counts towards losing a part: rounds in the ribs help to open the belly and to tear him in two
export const sumFor = (site, S) => site === 'waist' ? (S.belly || 0) + (S.pelvis || 0) + (S.chest || 0) * 0.4 : site === 'belly' ? (S.belly || 0) + (S.chest || 0) * 0.35 : site === 'burst' || site === 'head' || site === 'helmet' ? S.head || 0 : S[site] || 0
// what comes off now, or ''. sums: damage told so far (this hit counted), off: has(site) of what is gone
export function takes(key, sums, w, off) {
  const s = sums[key] || 0, k = kind(key)
  if (k === 'head') { if (off('head') || off('burst')) return ''; if (s >= HOLD.head) return w === 'fist' ? 'head' : 'burst'; return s >= 0.25 && !off('helmet') && w !== 'fist' ? 'helmet' : '' }
  if (key === 'belly' || key === 'chest' || key === 'pelvis') {
    if (off('waist')) return ''; if (RIPS[w] && sumFor('waist', sums) >= HOLD.waist) return 'waist'
    return key !== 'pelvis' && sumFor('belly', sums) >= HOLD.belly && !off('belly') ? 'belly' : ''
  }
  return s < hold(key) || off(key) || gone(key, off) ? '' : key
}
// a sum may be this much ahead of what the server has been told
export const NEAR = 0.8
export const falls = (w, d) => w === 'slab' ? Math.max(0.3, Math.min(1, 1 - (d - 7) / 15 * 0.7)) : 1
// ---- on the wire: which limb, place (4 mm steps), direction (two angles), damage (hundredths), what came off
export const SIZE = 14, clamp = (x, a, b) => Math.min(b, Math.max(a, x)), i8 = x => clamp(Math.round(x), -127, 127)
export function write(v, o, e) {
  v.setUint8(o, e.life); v.setUint8(o + 1, e.limb); for (let k = 0; k < 3; k++) v.setInt8(o + 2 + k, i8(e.p[k] * 250)); for (let k = 0; k < 3; k++) v.setInt8(o + 5 + k, i8(e.d[k] * 127))
  v.setUint8(o + 8, e.w); v.setUint8(o + 9, clamp(Math.round(e.n * 100), 0, 255)); v.setUint8(o + 10, e.cut)
}
export const read = (v, o) => ({ life: v.getUint8(o), limb: v.getUint8(o + 1), p: [0, 1, 2].map(k => v.getInt8(o + 2 + k) / 250), d: [0, 1, 2].map(k => v.getInt8(o + 5 + k) / 127), w: v.getUint8(o + 8), n: v.getUint8(o + 9) / 100, cut: v.getUint8(o + 10) })
