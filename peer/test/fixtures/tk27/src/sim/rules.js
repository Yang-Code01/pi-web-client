// Combat rules shared by client (prediction, effects) and server (authority).
import { skip, launchWord } from './bounce.js'
import { propStep } from './props.js'
import { kicked, paceOf } from './kick.js'
import { CT, VAULT } from './climb.js'
import { DT, stride } from './world.js'
import { BTN, TUNE, eyeOf, step } from './move.js'
import { skyStep } from './sky.js'
import { downStep } from './down.js'
import { carTick } from './car.js'
import { matterOf } from './matter.js'
import { KIND, THICK, adsOf, aims, armHit, baseOf, familyOf, heal, kickOf, loadOf, runs, settleOf, shareOf, speedOf, treat, wideOf, zoneAt } from './wounds.js'
import { ROUNDS, AIR, energyAt, harm, packYaw, packPitch, packWide } from './ballistics.js'
import { far2, far3 } from './far.js'
const F = Math.fround, secs = s => Math.round(s / DT)

// every: ticks between shots. hip/aim/run/air: radians off the line when hip-fired, aimed, running, airborne. kick/sway: size of the recoil path.
// first: share of the hip spread a first shot has (it opens up over four rounds). rate: how fast the recoil swings from side to side. hold: how fast it settles again (1 = normal). draw: ticks to bring the gun up.
// move: walking weight. ads: seconds to raise the sight. zoom: how much the view closes in. Sliding never costs accuracy.
// slow: share of the walking speed it takes away while it fires. shove: how hard it pushes back, m/s at the shoulder (kick.js; the body: src/motion/recoil.js).
export const WEAPONS = {
  sr28:    { name: 'SR-28',   mode: 'auto',  mag: 28, every: 10,  load: secs(1.7), dmg: 24, head: 1.75, limb: 0.85, near: 35, far: 75,  low: 0.7,  hip: 0.008, aim: 0,     run: 0.004, air: 0.004, kick: 1,    sway: 1,    move: 1,    ads: 0.14, zoom: 0.2, slow: 0.09, shove: 0.08, draw: secs(0.26), rate: 0.42, first: 0.4 },
  lance:   { scope: 6, name: 'Lance',   mode: 'semi',  mag: 5,  every: 132, load: secs(2.3), dmg: 80, head: 1.9,  limb: 0.85, near: 250, far: 251, low: 1,   hip: 0.07,  aim: 0,     run: 0,     air: 0,     kick: 2.2,  sway: 0,    move: 0.97, ads: 0.22, zoom: 0.62, slow: 0.24, shove: 1.45, draw: secs(0.3) },
  wasp:    { name: 'Wasp',    mode: 'auto',  mag: 32, every: 7,   load: secs(1.4), dmg: 18, head: 1.5,  limb: 0.9,  near: 13, far: 34,  low: 0.5,  hip: 0.018, aim: 0.008, run: 0,     air: 0,     kick: 0.75, sway: 1.5,  move: 1,    ads: 0.1,  zoom: 0.12, slow: 0.04, shove: 0.03, draw: secs(0.22), rate: 0.5, first: 0.5 },
  mule:    { name: 'Mule',    mode: 'auto',  mag: 65, every: 11,  load: secs(3.4), dmg: 22, head: 1.6,  limb: 0.9,  near: 40, far: 80,  low: 0.75, hip: 0.03,  aim: 0.01,  run: 0.03,  air: 0.03,  kick: 0.9,  sway: 1.2,  move: 1,    ads: 0.26, zoom: 0.2, settle: 0.7, slow: 0.18, shove: 0.22, draw: secs(0.32), rate: 0.3, hold: 0.5 },
  slab:    { name: 'Slab',    mode: 'semi',  mag: 6,  every: 92,  load: secs(2.2), dmg: 13, head: 1.25, limb: 1,    near: 7,  far: 22,  low: 0.3,  hip: 0.05,  aim: 0.038, run: 0,     air: 0,     kick: 2,    sway: 0,    move: 1,    ads: 0.16, zoom: 0.1, pellets: 10, slow: 0.2, shove: 1.3, draw: secs(0.26) },
  marker:  { scope: 3.5, name: 'Marker',  mode: 'semi',  mag: 14, every: 20,  load: secs(1.6), dmg: 38, head: 1.75, limb: 0.85, near: 55, far: 110, low: 0.8,  hip: 0.02,  aim: 0,     run: 0.012, air: 0.006, kick: 1.5,  sway: 0.8,  move: 1,    ads: 0.16, zoom: 0.36, slow: 0.15, shove: 0.45, draw: secs(0.26), first: 0.4 },
  trine:   { name: 'Trine',   mode: 'burst', mag: 18, every: 34,  load: secs(1.6), dmg: 28, head: 1.6,  limb: 0.85, near: 40, far: 85,  low: 0.7,  hip: 0.01,  aim: 0,     run: 0.006, air: 0.004, kick: 1.1,  sway: 0.8,  move: 1,    ads: 0.14, zoom: 0.26, burst: 3, gap: 6, slow: 0.1, shove: 0.1, draw: secs(0.26), rate: 0.45, first: 0.4 },
  flick:   { name: 'Flick',   mode: 'semi',  mag: 12, every: 22,  load: secs(1.2), dmg: 36, head: 1.6,  limb: 0.9,  near: 18, far: 45,  low: 0.6,  hip: 0.01,  aim: 0,     run: 0,     air: 0,     kick: 1.3,  sway: 0.6,  move: 1,    ads: 0.1,  zoom: 0.12, slow: 0.08, shove: 0.16, draw: secs(0.2), first: 0.4 },
  stub:    { name: 'Stub',    mode: 'semi',  mag: 12, every: 17,  load: secs(1.1), dmg: 22, head: 1.75, limb: 0.9,  near: 18, far: 45,  low: 0.6,  hip: 0.012, aim: 0,     run: 0,     air: 0,     kick: 1.1,  sway: 0.6,  move: 1.06, ads: 0.1,  zoom: 0.1, slow: 0.05, shove: 0.07, draw: secs(0.18), first: 0.4 },
  thumper: { name: 'Thumper', mode: 'semi',  mag: 2,  every: 150, load: secs(2.2), dmg: 95, head: 1,    limb: 1,    near: 1,  far: 2,   low: 1,    hip: 0,     aim: 0,     run: 0,     air: 0,     kick: 2,    sway: 0,    move: 1,    ads: 0.16, zoom: 0.1, shell: true, slow: 0.2, shove: 0.95, draw: secs(0.26) },
}
// Hold's rocket launcher, carried in place of the sidearm while g.rk is above 0 (1 + the rockets on the back; the one in the tube is g.ammo). Outside the list like the soldier below: menus, gunsmith and battle royale do not meet it. What flies: src/hold/war/rocket.js
Object.defineProperty(WEAPONS, 'rocket', { value: { id: 'rocket', name: 'Ramrod', mode: 'semi', rocket: true, mag: 1, every: 90, load: secs(3.6), dmg: 100, head: 1, limb: 1, near: 1, far: 2, low: 1, hip: 0.03, aim: 0, run: 0.03, air: 0.05, kick: 2.6, sway: 0, move: 0.92, ads: 0.34, zoom: 0.3, slow: 0.3, shove: 0.5, draw: secs(0.55), range: 250, kind: KIND.thumper } })
for (const [id, w] of Object.entries(WEAPONS)) { w.range = 250; w.kind = KIND[id]; if (ROUNDS[id]) w.round = ROUNDS[id] }
export const FIST = { name: 'Knife', dmg: 55, reach: 2.1, every: secs(0.65), at: secs(0.08), busy: secs(0.35) }
// the knife as a held item (slot 2): every field a gun has, so the rest of the code needs no special case
export const KNIFE = { name: 'Knife', id: 'knife', melee: true, mode: 'melee', mag: 0, kind: 'knife', every: FIST.every, load: 1, dmg: FIST.dmg, head: 1, limb: 1, near: 1, far: 2, low: 1, hip: 0, aim: 0, run: 0, air: 0, kick: 0, sway: 0, move: 1.08, ads: 0.1, zoom: 0, range: FIST.reach }
export const KDRAW = secs(0.2)
export const SHELL = { speed: 25, gravity: AIR.g, drag: 8.4e-4, fuse: secs(1.2), radius: 4.4, push: 13, self: 0.3, carry: 0.2 }          // carry: share of the shooter's own speed the shell takes along; drag: 0.5 rho Cd area / mass of a 40 mm grenade, per metre
export const drawOf = id => id === 'knife' ? KDRAW : WEAPONS[id].draw
export const WLIST = [...Object.keys(WEAPONS), 'fist', 'fall', 'bomb', 'frag', 'zone', 'car', 'glass', 'nails', 'shell', 'airbomb', 'missile', 'buster', 'rocket', 'fieldgun', 'crash'], wname = i => WEAPONS[WLIST[i]]?.name ?? ({ fist: 'Knife', bomb: 'Bomb', frag: 'Frag grenade', zone: 'The zone', car: 'Car', glass: 'Broken glass', nails: 'Thumper nails', shell: 'Artillery', airbomb: 'Air strike', missile: 'Guided missile', buster: 'Bunker buster', fieldgun: 'Field gun', crash: 'Helicopter crash' }[WLIST[i]] || 'Fall')
export const CLASSES = {
  vanguard: { name: 'Vanguard', hp: 100, speed: 1,    guns: ['sr28', 'stub'],    text: 'Versatile automatic rifle' },
  needle:   { name: 'Needle',   hp: 85,  speed: 1.12, guns: ['lance', 'stub'],   text: 'One precise long-range shot at a time' },
  rush:     { name: 'Rush',     hp: 95,  speed: 1.15, guns: ['wasp', 'stub'],    text: 'Fast close-range tracking, kicks off walls', rebound: true },
  bulwark:  { name: 'Bulwark',  hp: 125, speed: 0.82, guns: ['mule', 'thumper'], text: 'Sustained fire that tightens as it runs' },
  breacher: { name: 'Breacher', hp: 110, speed: 0.95, guns: ['slab', 'thumper'], text: 'Ten pellets up close' },
  talon:    { name: 'Talon',    hp: 100, speed: 1.05, guns: ['marker', 'stub'],  text: 'Semi-automatic precision' },
  pulse:    { name: 'Pulse',    hp: 100, speed: 1.02, guns: ['trine', 'thumper'], text: 'Controlled three-round bursts' },
  drift:    { name: 'Drift',    hp: 85,  speed: 1.22, guns: ['flick', 'stub'],   text: 'Fastest on foot, kicks off walls', rebound: true },
}
export const CLIST = Object.keys(CLASSES); CLIST.forEach((id, i) => { CLASSES[id].id = id; CLASSES[id].index = i })
// the battle royale's soldier stands outside the list, so menus and loops over the classes do not meet it. Guns, pockets and what the hands do come from src/royale/gear.js (royal)
Object.defineProperty(CLASSES, 'soldier', { value: { name: 'Soldier', id: 'soldier', index: 8, hp: 100, top: 200, speed: 1.04, guns: ['sr28', 'stub'], text: 'Everything has to be found', royal: null } })
export const classAt = i => CLASSES[CLIST[i]] || (i >= 8 ? CLASSES.soldier : undefined)
export const ASSIST = { dmg: 25, secs: 8 }                      // damage done to somebody within the last seconds, and not healed since, that makes their death an assist
export const RULES = { respawn: 1.8, shield: 1.0, limit: 30, time: 240, pause: 10, max: 10, rewind: 0.35, calm: 4, regen: 25 }      // calm: seconds without damage before health comes back at regen per second
export { BOUNDS, BLOCKS, WATER } from './maps.js'

// top: recoil when the last round left; from there the gun swings straight back to the middle.
// slot/spare/stow: which gun is out, rounds and cooldown of the other one. n*: the one shell a player can have in flight (nt = ticks left).
export const WF = ['ammo', 'cool', 'load', 'spray', 'idle', 'shots', 'slot', 'draw', 'spare', 'stow', 'left', 'want', 'mel', 'ads', 'last', 'rq', 'nx', 'ny', 'nz', 'ux', 'uy', 'uz', 'nt', 'nb', 'top', 'ga', 'gb', 'a0', 'a1', 'a2', 'a3', 'a4', 'bd', 'md', 'pl', 'gr', 'ar', 'use', 'ut', 'nk', 'lx', 'lz', 'rk']
export const ROYALW = new Set(['ga', 'gb', 'a0', 'a1', 'a2', 'a3', 'a4', 'bd', 'md', 'pl', 'gr', 'ar', 'use', 'ut', 'nk', 'lx', 'lz', 'rk'])          // battle royale only: guns by code, ammunition, pockets, armour, what is being used, kind of shell
export const wheelSlot = (slot, steps) => slot > 1 ? (steps > 0 ? 0 : 1) : Math.abs(slot + steps) % 2          // the mouse wheel changes between main gun and sidearm; the knife only comes with its own key
// built: the two guns as their owner fitted them (src/gunsmith/data.js fitted()); without it the stock ones
export const slotGun = (cls, g, i) => i === 1 && g.rk > 0 && !cls.royal ? WEAPONS.rocket : cls.royal ? cls.royal.guns[i ? g.gb : g.ga] : cls.built?.[i] || WEAPONS[cls.guns[i]]
export const gunOf = (cls, g) => g.slot === 2 ? KNIFE : slotGun(cls, g, g.slot) || KNIFE
export const heldId = (cls, g) => g.slot === 2 ? 'knife' : cls.royal ? slotGun(cls, g, g.slot)?.id || 'knife' : g.slot === 1 && g.rk > 0 ? 'rocket' : cls.guns[g.slot]
// every name of WF, in its order, written out: an object filled name by name in a loop becomes a hash table for the engine, and every g.x in every step a look-up in it (a test compares the two lists)
export function newGun(cls) { const g = { ammo: 0, cool: 0, load: 0, spray: 0, idle: 0, shots: 0, slot: 0, draw: 0, spare: 0, stow: 0, left: 0, want: 0, mel: 0, ads: 0, last: 0, rq: 0, nx: 0, ny: 0, nz: 0, ux: 0, uy: 0, uz: 0, nt: 0, nb: 0, top: 0, ga: 0, gb: 0, a0: 0, a1: 0, a2: 0, a3: 0, a4: 0, bd: 0, md: 0, pl: 0, gr: 0, ar: 0, use: 0, ut: 0, nk: 0, lx: 0, lz: 0, rk: 0 }; if (cls.royal) { g.slot = 2; return g } g.ammo = slotGun(cls, g, 0).mag; g.spare = slotGun(cls, g, 1).mag; return g }

// One tick of the weapons. Returns 1 when a round leaves the barrel, 2 when a melee swing lands, else 0.
export function stepGun(g, b, prev, cls, ev, s) {
  const hit = b & ~prev
  if (g.cool > 0) g.cool--; if (g.stow > 0) g.stow--; if (g.draw > 0) g.draw--; if (g.want > 0) g.want--; if (g.rq > 0) g.rq--
  if (hit & BTN.RELOAD) g.rq = 60                                        // a reload press is kept half a second, so one made while the gun cycles still counts
  if (g.mel > 0 && --g.mel === FIST.every - FIST.at) return 2
  const busy = g.mel > FIST.every - FIST.busy
  // 1, 2, 3 pick main gun, sidearm, knife; switch swaps the two guns (from the knife: back to the last gun)
  let sel = hit & BTN.SLOT1 ? 0 : hit & BTN.SLOT2 ? 1 : hit & BTN.SLOT3 ? 2 : hit & BTN.SWITCH ? (g.slot === 2 ? g.last : g.slot ^ 1) : -1; const R = cls.royal
  if (R && (sel === 0 || sel === 1) && !slotGun(cls, g, sel)) sel = hit & BTN.SWITCH && g.slot === 2 && slotGun(cls, g, sel ^ 1) ? sel ^ 1 : -1          // an empty holster
  if (sel >= 0 && sel !== g.slot && !busy) {
    if (sel === 2) { g.last = g.slot; g.slot = 2 }
    else { if (sel !== (g.slot === 2 ? g.last : g.slot)) { [g.ammo, g.spare] = [g.spare, g.ammo]; [g.cool, g.stow] = [g.stow, g.cool] } g.slot = sel }
    g.load = g.left = g.want = g.spray = g.top = g.ads = 0; g.draw = sel === 2 ? KDRAW : gunOf(cls, g).draw; ev?.push('switch')
  }
  if ((hit & BTN.MELEE || (g.slot === 2 && hit & BTN.FIRE && !g.draw)) && !g.mel) { g.mel = FIST.every; g.load = g.left = g.want = 0; ev?.push('melee'); return 0 }
  if (g.slot === 2) { g.ads = 0; return 0 }                               // the knife only swings
  if (g.slot === 1 && g.rk > 0 && !g.ammo && !g.cool && !g.load && g.rk < 2) { g.rk = 0; const q = slotGun(cls, g, 1); g.ammo = q.mag; g.draw = q.draw; g.ads = g.spray = g.top = 0; ev?.push('switch') }          // the last rocket is gone: the tube is dropped, the sidearm comes back
  const w = gunOf(cls, g), free = !busy && !g.draw && !(s && (s.spr || s.out > 0 || s.mt > 0))      // a sprinting player has the gun lowered
  const inj = s ? s.inj : 0          // hurt arms (wounds.js)
  if (g.load > 0) { if ((g.load = F(Math.max(0, g.load - loadOf(inj, w)))) === 0) { const n = R ? Math.min(Math.max(0, w.mag - g.ammo), g['a' + w.feed]) : 0; if (w.rocket) { g.ammo = 1; g.rk-- } else if (R) { g.ammo += n; g['a' + w.feed] -= n } else g.ammo = w.mag; ev?.push('loaded') } }
  const d = DT / w.ads * adsOf(inj, w); g.ads = F(b & BTN.AIM && aims(inj, w) && !g.load && !busy && !g.draw && !(s && (s.spr || s.mt > 0 || s.mk > 0)) ? Math.min(1, g.ads + d) : Math.max(0, g.ads - d))
  g.idle = Math.min(255, g.idle + 1)
  if (g.idle > Math.max(14, w.every * 0.6) && g.spray > 0) g.spray = F(Math.max(0, g.spray - (8 + 9 * g.spray) * (w.hold || 1) * settleOf(inj, w) * DT))        // settles quickly at first, then eases in
  if (hit & BTN.FIRE) g.want = 14 + (s ? Math.ceil((s.out + s.mt + (s.mt > 0 ? CT.ready[s.mk] : 0)) / DT) : 0)          // a click a moment too early still counts, also one made while the gun comes up from a sprint or a climb
  const hands = !busy && !g.draw && !(s && s.mt > 0)                     // reloading works at a sprint too
  if (hands && !g.load && !g.left && g.ammo < w.mag && (!w.rocket || g.rk > 1) && (!R || g['a' + w.feed] > 0 && !g.use) && (g.ammo === 0 && free || g.rq > 0) && g.cool === 0) { g.load = w.load; g.rq = 0; ev?.push('reload') }
  if (!free || g.load || g.cool || g.ammo < 1) { if (g.ammo < 1) g.left = 0; return 0 }
  if (!(g.left > 0 || (w.mode === 'auto' && b & BTN.FIRE) || g.want > 0)) return 0
  g.ammo--; g.want = 0; g.idle = 0; g.shots = (g.shots + 1) & 255; g.top = g.spray = F(Math.min(60, g.spray + kickOf(inj, w)))
  if (w.burst) { g.left = g.left > 0 ? g.left - 1 : w.burst - 1; g.cool = g.left ? w.gap : w.every } else g.cool = w.every
  return 1
}

// Fixed recoil path: climbs fast, levels off, then swings slowly, first to the left. A raised sight takes a fifth off, about what its zoom adds on screen.
// Settling (spray below top) goes straight back instead of retracing the swings.
export const kickPitch = (s, w = WEAPONS.sr28, ads = 0) => 0.058 * w.kick * (1 - 0.2 * ads) * (1 - Math.exp(-s / 7))
export const kickYaw = (s, w = WEAPONS.sr28, ads = 0, top = s) => { const p = Math.max(s, top); return p > 0 ? 0.019 * w.sway * (1 - 0.2 * ads) * Math.sin(p * (w.rate || 0.55)) * Math.min(1, p / 6) * s / p : 0 }
export function shotDir(out, yaw, pitch, spray, w, ads = 0, top = spray) {
  const y = yaw + kickYaw(spray, w, ads, top), p = Math.min(1.55, pitch + kickPitch(spray, w, ads)), c = Math.cos(p)
  out[0] = -Math.sin(y) * c; out[1] = Math.sin(p); out[2] = -Math.cos(y) * c
  return out
}
// How far from the line a round may go right now. Where it lands inside that circle is a fixed sequence, not chance.
export function spreadOf(w, s, g, spray = g.spray) {
  const hip = w.hip * (w.first ? w.first + (1 - w.first) * Math.min(1, spray / 4) : 1), a = hip + (w.aim - hip) * g.ads, loose = 1 - 0.7 * g.ads
  const v = s.slide ? 0 : s.ground ? w.run * Math.min(1, far2(s.vx, s.vz) / TUNE.run) : w.air
  return (a + v * loose) * (w.settle ? 1 - w.settle * Math.min(1, spray / 14) : 1) + wideOf(s.inj, w)
}
// directions of everything one trigger pull sends out; spray, top = recoil before this shot, g.shots already counts it
export function rays(w, s, g, yaw, pitch, spray, top = spray) {
  const n = w.pellets || 1, off = spreadOf(w, s, g, spray), out = []
  for (let i = 0; i < n; i++) {
    const k = g.shots * (n > 1 ? 3 : 1) + i, r = off * Math.sqrt(n > 1 ? (i + 0.4) / n : (k * 0.618034) % 1), a = k * 2.399963
    out.push(shotDir([0, 0, 0], yaw + Math.cos(a) * r / Math.max(0.3, Math.cos(pitch)), pitch + Math.sin(a) * r, spray, w, g.ads, top))
  }
  return out
}

// the same as numbers for the wire and for the flight (ballistics.js, launch): pellets are laid out there from the middle, how wide and the shot's number
export function shotOf(w, s, g, yaw, pitch, spray, top, by, eye) {
  const off = spreadOf(w, s, g, spray), n = g.shots; let y = yaw + kickYaw(spray, w, g.ads, top), p = pitch; if (!w.pellets) { const r = off * Math.sqrt((n * 0.618034) % 1), a = n * 2.399963; y += Math.cos(a) * r / Math.max(0.3, Math.cos(pitch)); p += Math.sin(a) * r }
  return { x: Math.round(eye[0] * 256) / 256, y: Math.round(eye[1] * 256) / 256, z: Math.round(eye[2] * 256) / 256, yaw: packYaw(y), pitch: packPitch(Math.min(1.55, p + kickPitch(spray, w, g.ads))), wide: w.pellets ? packWide(off) : 0, n, by }
}

// One whole tick of a living player, identical on both ends. Result object is reused.
const OUT = { fired: false, melee: false, boom: null, spray: 0, top: 0, gun: null, used: 0 }, CMD = { b: 0, yaw: 0, pitch: 0 }
// s.hold, set by the server: below zero so many ticks to go before one may leave the base; 1 a bomb can be planted here, 2 it can be defused, 3 a team mate who is down can be helped up: the use key then keeps feet and hands busy, on one knee
const RIDE = BTN.FIRE | BTN.AIM | BTN.RELOAD | BTN.SWITCH | BTN.SLOT1 | BTN.SLOT2 | BTN.SLOT3 | BTN.L | BTN.R          // what a passenger may press; left and right only count together (gear.js)
const WAIT = BTN.CROUCH | BTN.AIM | BTN.RELOAD | BTN.SWITCH | BTN.SLOT1 | BTN.SLOT2 | BTN.SLOT3 | BTN.USE | BTN.LEANL | BTN.LEANR, WORK = BTN.CROUCH | BTN.USE
export function playTick(s, g, cmd, cls, world, ev, touch, who = 0, snow = 0, k = 1) {          // who, snow: go with a launched round (bounce.js)
  const was = s.prev; let keys = s.hold < 0 ? cmd.b & WAIT : s.hold > 0 && cmd.b & BTN.USE && s.ground ? cmd.b & WORK | (far2(s.vx, s.vz) < 3 ? BTN.CROUCH : 0) : cls.royal ? cls.royal.keys(cmd.b) : cmd.b; OUT.boom = null; OUT.used = 0; if (s.hold < 0 && !s.shape) s.hold++
  if (s.shape > 0) { OUT.fired = OUT.melee = false; OUT.gun = KNIFE; OUT.spray = OUT.top = 0; propStep(s, cmd, world, ev); return OUT }          // Prop Hunt: no person but an object (props.js)
  if (s.sky > 0) { skyStep(s, cmd, world, ev); if (s.sky !== 1 || cls.royal) { OUT.fired = OUT.melee = false; OUT.gun = KNIFE; OUT.spray = OUT.top = 0; return OUT } keys &= RIDE }
  if (s.down) { if (k > 1) { stride(k); try { downStep(s, cmd, world, ev) } finally { stride(1) } } else downStep(s, cmd, world, ev); OUT.fired = OUT.melee = false; OUT.gun = KNIFE; OUT.spray = OUT.top = 0; if (g.nt > 0) OUT.boom = stepShell(g, world, touch); return OUT }          // hit, and not dead (down.js)
  heal(s); for (let i = 1; i < k; i++) heal(s); if (s.car > 0) { const own = carTick(s, cmd, world, ev); OUT.fired = OUT.melee = false; OUT.gun = KNIFE; OUT.spray = OUT.top = 0; if (!own) return OUT; keys &= RIDE; if (cls.royal && (OUT.used = cls.royal.tick(s, g, { b: cmd.b & RIDE, yaw: cmd.yaw, pitch: cmd.pitch }, was, cls, ev))) treat(s, OUT.used) }          // in a car (car.js): passengers have their hands free
  else if (cls.royal) { OUT.used = cls.royal.tick(s, g, cmd, was, cls, ev); if (OUT.used) treat(s, OUT.used) } const locked = cls.royal && g.use === cls.royal.lock; if (locked) keys = BTN.CROUCH          // on one knee before a lock box
  // a shot still waiting for the gun to come up (or the rest of a burst) keeps the sprint off, else a quick click would be swallowed by it
  CMD.b = g.want > 0 || g.left > 0 || !runs(s) ? keys & ~BTN.SPRINT : keys; CMD.yaw = cmd.yaw; CMD.pitch = cmd.pitch
  const T = world.traffic; if (!s.car && !s.sky && !T?.before(s, CMD, world, ev)) { if (k > 1) stride(k); try { step(s, CMD, world, cls.speed * s.pace * gunOf(cls, g).move * (g.use ? cls.royal.slow : 1) * speedOf(s.inj, s.duck > 0) * paceOf(s), ev, cls.rebound) } finally { if (k > 1) stride(1) } T?.after(s, world) } if (locked) s.prev = cmd.b
  OUT.spray = g.spray; OUT.top = g.top
  let r = stepGun(g, keys, was, cls, ev, s); for (let i = 1; i < k; i++) { const q = stepGun(g, keys, keys, cls, ev, s); r ||= q } OUT.fired = r === 1; OUT.melee = r === 2
  const w = OUT.gun = gunOf(cls, g)
  if (g.nt > 0) OUT.boom = stepShell(g, world, touch)
  if (OUT.fired && w.shell) {
    const d = shotDir([0, 0, 0], cmd.yaw, cmd.pitch, 0, w), e = eyePos([0, 0, 0], s)
    // in steps of 1/256, as the wire sends them: others fly exactly the same path
    g.nx = wired(e[0]); g.ny = wired(e[1] - 0.06); g.nz = wired(e[2]); g.ux = wired(d[0] * SHELL.speed + s.vx * SHELL.carry); g.uy = wired(d[1] * SHELL.speed + 1.2); g.uz = wired(d[2] * SHELL.speed + s.vz * SHELL.carry); g.nt = SHELL.fuse; g.nk = 0; g.nb = launchWord(who, g.shots, snow)
  }
  if (OUT.fired) kicked(s, w, cmd.yaw, cmd.pitch)
  if (OUT.boom) push(s, OUT.boom)
  return OUT
}
const wired = v => F(Math.round(v * 256) / 256)
const air = (g, q) => { const k = q.drag * Math.sqrt(g.ux * g.ux + g.uy * g.uy + g.uz * g.uz) * DT; g.ux = F(g.ux - g.ux * k); g.uy = F(g.uy - g.uy * k - q.gravity * DT); g.uz = F(g.uz - g.uz * k) }
// moves the shell; returns the point where it goes off, or null. touch(from, dir, length) -> true when it meets somebody
export function stepShell(g, world, touch) {
  if (g.nk) return stepFrag(g, world)
  g.nt--; air(g, SHELL)
  const v = far3(g.ux, g.uy, g.uz), l = v * DT, x = g.ux / (v || 1), y = g.uy / (v || 1), z = g.uz / (v || 1), d = world.ray(g.nx, g.ny, g.nz, x, y, z, l + 0.05)
  const stop = d < l + 0.05, m = stop ? Math.max(0, d - 0.06) : l, n = world.n, hit = world.hit, met = touch?.([g.nx, g.ny, g.nz], [x, y, z], m)
  g.nx = F(g.nx + x * m); g.ny = F(g.ny + y * m); g.nz = F(g.nz + z * m)
  // somebody met: it always goes off; a wall or floor: it may skip off first
  if (!met && (!stop || skip(g, world, n, hit, v, DT)) && g.nt > 0) return null
  g.nt = 0; return [g.nx, g.nb & 3 ? g.ny + 0.1 : g.ny, g.nz]
}
// a thrown grenade bounces and rolls until its fuse is through; at[3] marks its blast as the larger one
// drag as above, for 400 g and 64 mm; grip: friction against the ground; roll: metres per second lost per second once it rolls
export const FRAG = { speed: 15, lift: 3, gravity: AIR.g, drag: 2.5e-3, fuse: secs(2.3), radius: 7, dmg: 130, grip: 0.45, roll: 3.5 }
function stepFrag(g, world) {
  g.nt--; air(g, FRAG); const v = far3(g.ux, g.uy, g.uz)
  if (v > 0.05) {
    const l = v * DT, x = g.ux / v, y = g.uy / v, z = g.uz / v, d = world.ray(g.nx, g.ny, g.nz, x, y, z, l + 0.06), stop = d < l + 0.06, n = world.n, m = stop ? Math.max(0, d - 0.06) : l
    g.nx = F(g.nx + x * m); g.ny = F(g.ny + y * m); g.nz = F(g.nz + z * m)
    if (stop) {
      // along the wall and into it. A hard floor gives back two fifths, earth a fifth, less the harder it lands. The ground's grip takes at most two sevenths of the way along: by then it spins as fast as it goes (nk 2) and only rolls
      const into = -(g.ux * n[0] + g.uy * n[1] + g.uz * n[2]), q = matterOf(world.mat?.[world.hit] ?? 0), back = into < 0.6 ? 0 : into * (q.soft ? 0.2 : 0.42) / (1 + 0.02 * into); let x = g.ux + n[0] * into, y = g.uy + n[1] * into, z = g.uz + n[2] * into; const v = Math.sqrt(x * x + y * y + z * z)
      if (v > 1e-4) { const k = Math.max(0, 1 - (back ? g.nk > 1 ? 0.03 * v : Math.min(v * 2 / 7, FRAG.grip * (into + back)) : FRAG.roll * (q.soft ? 3 : 1) * DT) / v); x *= k; y *= k; z *= k } g.nk = 2
      g.ux = F(x + n[0] * back); g.uy = F(y + n[1] * back); g.uz = F(z + n[2] * back)
    }
  }
  if (g.nt > 0) return null
  g.nt = 0; return [g.nx, g.ny + 0.1, g.nz, 1]
}
// strength of a blast at a body, 0..1
export const blast = (at, s) => Math.max(0, 1 - Math.max(0, far3(s.x - at[0], s.y + 0.8 - at[1], s.z - at[2]) - 0.4) / (at[3] ? FRAG.radius : SHELL.radius))
// the shooter rides their own blast
function push(s, at) {
  const k = blast(at, s); if (!k || s.mt > 0) return                       // holding on to a ledge
  const x = s.x - at[0], y = s.y + 0.8 - at[1], z = s.z - at[2], l = far3(x, y, z) || 1
  s.vx = F(s.vx + x / l * k * SHELL.push); s.vz = F(s.vz + z / l * k * SHELL.push); s.vy = F(Math.max(0, s.vy) + Math.max(0.25, y / l) * k * SHELL.push)
  s.ground = 0; s.slide = 0; s.coy = 0; s.air = F(Math.max(s.air, 0.13))
}
export const eyePos = (out, s) => { out[0] = s.x + (s.lx || 0); out[1] = s.y + eyeOf(s); out[2] = s.z + (s.lz || 0); return out }
// at a distance, straight from the muzzle: what is left of the bullet's energy decides (ballistics.js)
export const damage = (w, part, d) => {
  if (w.round) return harm(w, part, energyAt(w, d))
  const k = d <= w.near ? 1 : d >= w.far ? w.low : 1 - (1 - w.low) * (d - w.near) / (w.far - w.near)
  return Math.round(w.dmg * k * shareOf(w, part))
}

export const GAITS = ['idle', 'run', 'jump', 'slide', 'crouch', 'vault', 'climb', 'ladder', 'down']                 // four bits on the wire (proto.js: three beside the flags, the fourth in the second flags)
export function gaitIndex(s) {
  if (s.down) return 8
  if (s.mt > 0) return s.mk === VAULT ? 5 : 6
  if (s.lad > 0) return 7
  if (!s.ground && s.air > 0.04) return 2
  if (s.slide) return 3
  if (s.duck > 0.5) return 4
  return s.vx * s.vx + s.vz * s.vz > 1 ? 1 : 0
}
// Measured from the posed model by tools/hitbox.mjs: x right, y up, z back, metres from the feet.
export const HITBOX = {
  idle: { head: [0, 1.29, -0.12], chest: [-0.03, 1.04, -0.02], pelvis: [0, 0.74, -0.01], legs: [-0.01, 0.27, -0.02] },
  run: { head: [0.02, 1.25, -0.14], chest: [-0.02, 1.01, -0.03], pelvis: [0, 0.71, -0.01], legs: [-0.01, 0.31, -0.02] },
  jump: { head: [0.06, 1.23, -0.11], chest: [-0.03, 0.99, -0.02], pelvis: [-0.01, 0.69, -0.01], legs: [0.03, 0.34, -0.05] },
  slide: { head: [-0.06, 0.71, 0.1], chest: [-0.05, 0.41, 0.08], pelvis: [-0.01, 0.17, 0.01], legs: [0.11, 0.15, -0.34] },
  crouch: { head: [0, 1.12, -0.12], chest: [-0.03, 0.87, -0.01], pelvis: [-0.01, 0.57, 0], legs: [-0.01, 0.25, -0.14] },
  vault: { head: [-0.15, 0.9, -0.26], chest: [-0.04, 0.73, -0.08], pelvis: [0.04, 0.53, 0.02], legs: [0.14, 0.3, -0.13] },
  down: { head: [0.08, 0.63, -0.51], chest: [0.03, 0.54, -0.24], pelvis: [0, 0.43, -0.03], legs: [-0.03, 0.12, 0.22] },
  climb: { head: [0, 1.12, -0.31], chest: [0, 0.9, -0.17], pelvis: [0, 0.62, -0.13], legs: [0.03, 0.22, -0.15] },
  ladder: { head: [0, 1.43, -0.07], chest: [0, 1.18, -0.03], pelvis: [0, 0.87, -0.05], legs: [0, 0.53, -0.23] },
}
// what a full lean to the right adds to them: [sideways, up] (the drawn body, src/motion/lean.js)
export const HITLEAN = { head: [0.4, -0.09], chest: [0.27, -0.09], pelvis: [0.14, -0.01], legs: [0.035, 0] }
const leant = (H, k) => { const o = {}; for (const n in HITLEAN) o[n] = [H[n][0] + HITLEAN[n][0] * k, H[n][1] + HITLEAN[n][1] * Math.abs(k), H[n][2]]; return o }
const R = { head: 0.17, torso: 0.25, limb: 0.2 }
export const DEPTH = { head: 0.34, torso: 0.5, limb: 0.4 }, depthOf = z => THICK[baseOf(z)]?.[0] ?? DEPTH[z]

// nearest distance along the ray at which it enters a capsule a-b of radius r; Infinity on a miss
function rayCapsule(o, d, a, b, r) {
  const bx = b[0] - a[0], by = b[1] - a[1], bz = b[2] - a[2], ox = o[0] - a[0], oy = o[1] - a[1], oz = o[2] - a[2]
  const bb = bx * bx + by * by + bz * bz, bd = bx * d[0] + by * d[1] + bz * d[2], bo = bx * ox + by * oy + bz * oz
  const od = ox * d[0] + oy * d[1] + oz * d[2], oo = ox * ox + oy * oy + oz * oz
  const A = bb - bd * bd, B = bb * od - bo * bd, C = bb * oo - bo * bo - r * r * bb
  if (A > 1e-9) {
    const h = B * B - A * C; if (h < 0) return Infinity
    const t = (-B - Math.sqrt(h)) / A, y = bo + t * bd
    if (y > 0 && y < bb) return t >= 0 ? t : Infinity
  }
  let best = Infinity
  for (const p of [a, b]) {
    const x = o[0] - p[0], y = o[1] - p[1], z = o[2] - p[2], q = x * d[0] + y * d[1] + z * d[2], h = q * q - (x * x + y * y + z * z - r * r)
    if (h >= 0) { const t = -q - Math.sqrt(h); if (t >= 0 && t < best) best = t }
  }
  return best
}
const at = (v, p, c, s) => [p.x + v[0] * c + v[2] * s, p.y + v[1], p.z - v[0] * s + v[2] * c]
// p: {x, y, z, yaw, gait index, hit?}. Returns {t, part: the coarse word, zone: the exact one (wounds.js), arm} or null; the head wins when it is not clearly behind.
export function hitPlayer(o, d, p, max) {
  if (p.prop) return p.prop(o, d, max)          // Prop Hunt: an object is hit where one sees it
  const q = (p.x - o[0]) * d[0] + (p.y + 0.7 - o[1]) * d[1] + (p.z - o[2]) * d[2]
  const mx = o[0] + d[0] * q - p.x, my = o[1] + d[1] * q - p.y - 0.7, mz = o[2] + d[2] * q - p.z
  if (q < -1.2 || q > max + 1.2 || mx * mx + my * my + mz * mz > 1.5) return null
  const H = p.hit || (p.lean ? leant(HITBOX[GAITS[p.gait]], p.lean) : HITBOX[GAITS[p.gait]]), c = p.hit ? 1 : Math.cos(p.yaw), s = p.hit ? 0 : Math.sin(p.yaw)          // hit: the shape of a body on an edge (src/motion/climbhit.js)
  const head = at(H.head, p, c, s), chest = at(H.chest, p, c, s), pel = at(H.pelvis, p, c, s), legs = at(H.legs, p, c, s)
  const th = rayCapsule(o, d, head, head, R.head), tt = rayCapsule(o, d, chest, pel, R.torso), tl = rayCapsule(o, d, pel, legs, R.limb)
  const t = Math.min(th, tt, tl), arm = armHit(o, d, p, GAITS[p.gait], max, HITLEAN.chest); if (t > max) return arm && { t: arm.t, part: 'torso', zone: arm.zone }          // past the trunk, but not past the arm
  const part = th <= t + 0.12 ? 'head' : tt <= t + 0.02 ? 'torso' : 'limb', zone = zoneAt(o, d, p, GAITS[p.gait], t, part, head, chest, pel, legs, arm)
  return { t, part: familyOf(zone), zone, arm: arm && arm.zone !== zone ? arm.zone : null }          // arm: the one it went through on its way
}
