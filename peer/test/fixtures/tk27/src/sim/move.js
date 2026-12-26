// Player movement. One pure step function run by the client (prediction) and the server (authority) at a fixed rate.
import { DT, resolve, clear } from './world.js'
import { climbs, handOver, holds, leapOf } from './wounds.js'
import { CLIMB, CT, VAULT, kindOf, passable, timeOf, within } from './climb.js'
import { LEAN, leanStep, noLean } from './lean.js'
import { onLadder, takeLadder } from './ladders.js'
import { footing, kickStep } from './kick.js'
import { far2 } from './far.js'

export const BTN = { F: 1, B: 2, L: 4, R: 8, JUMP: 16, CROUCH: 32, FIRE: 64, AIM: 128, RELOAD: 256, SWITCH: 512, MELEE: 1024, SPRINT: 2048, SLOT1: 4096, SLOT2: 8192, SLOT3: 16384, USE: 32768, LEANL: 65536, LEANR: 131072 }
export const TUNE = {
  radius: 0.32, stand: 1.62, crouch: 1.05, eye: 1.5, eyeCrouch: 0.92, camTime: 0.09,
  run: 6.8, sprint: 10.2, sprintOut: 0.1, sprintAccel: 100, crouchRun: 3.2, aimRun: 4.8, accel: 72, counter: 0.8, stop: 56, over: 26,        // over: speed above running pace bleeds off on foot; counter: extra grip when pushing against the way you move
  airAccel: 19, airTurn: 0.7, airGain: 1.4, gravity: 22, jump: 7.3, max: 23, buffer: 0.12, coyote: 0.06, step: 0.42,
  slideMin: 4.6, slideEnd: 3.0, slideDrag: 0.9, slideRub: 0.05, slideTurn: 3.1, slideBoost: 2.6, kickBoost: 1.3, kickWait: 0.9,
  mantleTime: 0.3, mantleGround: 1.3, mantleAir: 1.6, mantleKeep: 0.95, vault: 0.45,        // climb: seconds for the full height, highest ledge from standing and from the air, speed kept, how much faster low cover is crossed at speed
  grabTime: 0.3, grabUp: 1.8, grabMore: 0.35, grabFall: -9,          // a second press of jump in the air: seconds the hands feel for an edge, how high above the feet and how much farther ahead they find one, not in a fall faster than this
  glide: 28,                                                                  // the camera over kerbs and stairs: a soft spring (1/s) without swing
  wallOut: 5.8, wallUp: 6.9, wallTime: 0.14, wallMax: 2,                        // kick off a wall: away, up, how long after touching it, how often per jump
}
const F = Math.fround
// everything the step depends on; order is also the wire order
export const FIELDS = ['x', 'y', 'z', 'vx', 'vy', 'vz', 'ground', 'duck', 'slide', 'buf', 'coy', 'air', 'arm', 'wait', 'prev', 'step', 'wnx', 'wnz', 'wt', 'reb', 'spr', 'out', 'mt', 'md', 'm0x', 'm0y', 'm0z', 'm1x', 'm1y', 'm1z', 'mv', 'pace', 'hold', 'sky', 'skt', 'mk', 'mh', 'shape', 'size', 'turn', 'lock', 'look', 'lean', 'lx', 'lz', 'lad', 'lw', 'grab', 'glide', 'inj', 'sore', 'daze', 'down', 'vo', 'ride', 'bench', 'slow', 'slot', 'kx', 'kz',          // shape to look: Prop Hunt (props.js)
  'car', 'seat', 'sit', 'leave', 'lout', 'gas', 'brk', 'hurt', 'cx', 'cy', 'cz', 'qx', 'qy', 'qz', 'qw', 'wx', 'wy', 'wz', 'str', 'rpm', 'gear', 'cut']          // cars (car.js); lean to lz: lean.js; lad, lw: the ladder one is on (number from 1), seconds until the next hold (ladders.js); grab: seconds the hands still feel for an edge; glide: speed of step; inj, sore, daze: injuries (wounds.js); down: down.js; vo, ride, bench: vehicles (traffic.js): their clock against one's own command numbers, which one is ridden, which seat; slow to kz: slowed and pushed by one's own gun (kick.js)
export const ROYALF = new Set(['sky', 'skt', 'car', 'seat', 'sit', 'leave', 'lout', 'gas', 'brk', 'hurt', 'cx', 'cy', 'cz', 'qx', 'qy', 'qz', 'qw', 'wx', 'wy', 'wz', 'str', 'rpm', 'gear', 'cut'])          // fields only the battle royale uses (sky.js, car.js): they travel only in its snapshots
// all of them back to 32 bits; written out, for a loop over names takes longer than the whole rest of a step
const ALLF = new Set('x y z vx vy vz ground duck slide buf coy air arm wait prev step wnx wnz wt reb spr out mt md m0x m0y m0z m1x m1y m1z mv pace hold sky skt mk mh shape size turn lock look lean lx lz lad lw grab glide inj sore daze down vo ride bench slow slot kx kz car seat sit leave lout gas brk hurt cx cy cz qx qy qz qw wx wy wz str rpm gear cut'.split(' ')), MOREF = FIELDS.filter(k => !ALLF.has(k))
function settle(s) {
  s.x = F(s.x); s.y = F(s.y); s.z = F(s.z); s.vx = F(s.vx); s.vy = F(s.vy); s.vz = F(s.vz); s.ground = F(s.ground); s.duck = F(s.duck); s.slide = F(s.slide)
  s.buf = F(s.buf); s.coy = F(s.coy); s.air = F(s.air); s.arm = F(s.arm); s.wait = F(s.wait); s.prev = F(s.prev); s.step = F(s.step); s.wnx = F(s.wnx); s.wnz = F(s.wnz)
  s.wt = F(s.wt); s.reb = F(s.reb); s.spr = F(s.spr); s.out = F(s.out); s.mt = F(s.mt); s.md = F(s.md); s.m0x = F(s.m0x); s.m0y = F(s.m0y); s.m0z = F(s.m0z)
  s.m1x = F(s.m1x); s.m1y = F(s.m1y); s.m1z = F(s.m1z); s.mv = F(s.mv); s.pace = F(s.pace); s.hold = F(s.hold); s.sky = F(s.sky); s.skt = F(s.skt); s.mk = F(s.mk)
  s.mh = F(s.mh); s.shape = F(s.shape); s.size = F(s.size); s.turn = F(s.turn); s.lock = F(s.lock); s.look = F(s.look); s.lean = F(s.lean); s.lx = F(s.lx); s.lz = F(s.lz)
  s.lad = F(s.lad); s.lw = F(s.lw); s.grab = F(s.grab); s.glide = F(s.glide); s.inj = F(s.inj); s.sore = F(s.sore); s.daze = F(s.daze); s.down = F(s.down); s.vo = F(s.vo)
  s.ride = F(s.ride); s.bench = F(s.bench); s.slow = F(s.slow); s.slot = F(s.slot); s.kx = F(s.kx); s.kz = F(s.kz); s.car = F(s.car); s.seat = F(s.seat); s.sit = F(s.sit)
  s.leave = F(s.leave); s.lout = F(s.lout); s.gas = F(s.gas); s.brk = F(s.brk); s.hurt = F(s.hurt); s.cx = F(s.cx); s.cy = F(s.cy); s.cz = F(s.cz); s.qx = F(s.qx)
  s.qy = F(s.qy); s.qz = F(s.qz); s.qw = F(s.qw); s.wx = F(s.wx); s.wy = F(s.wy); s.wz = F(s.wz); s.str = F(s.str); s.rpm = F(s.rpm); s.gear = F(s.gear)
  s.cut = F(s.cut)
  for (let i = 0; i < MOREF.length; i++) s[MOREF[i]] = F(s[MOREF[i]])
}

export function spawnState(x, y, z) {
  return { x: F(x), y: F(y), z: F(z), vx: 0, vy: 0, vz: 0, ground: 0, duck: 0, slide: 0, buf: 0, coy: 0, air: 0, arm: 0, wait: 0, prev: 0, step: 0, wnx: 0, wnz: 0, wt: 0, reb: 0, spr: 0, out: 0, mt: 0, md: 0, m0x: 0, m0y: 0, m0z: 0, m1x: 0, m1y: 0, m1z: 0, mv: 0, pace: 1, hold: 0, sky: 0, skt: 0, mk: 0, mh: 0, shape: 0, size: 0, turn: 0, lock: 0, look: 0, lean: 0, lx: 0, lz: 0, lad: 0, lw: 0, grab: 0, glide: 0, inj: 0, sore: 0, daze: 0, down: 0,
    car: 0, seat: 0, sit: 0, leave: 0, lout: 0, gas: 0, brk: 0, hurt: 0, cx: 0, cy: 0, cz: 0, qx: 0, qy: 0, qz: 0, qw: 0, wx: 0, wy: 0, wz: 0, str: 0, rpm: 0, gear: 0, cut: 0, vo: 0, ride: 0, bench: 0, slow: 0, slot: 0, kx: 0, kz: 0 }
}
export const height = s => TUNE.stand + (TUNE.crouch - TUNE.stand) * (s.duck > 0 ? 1 : 0)
const stance = s => TUNE.eye + (TUNE.eyeCrouch - TUNE.eye) * (s.duck * s.duck * (3 - 2 * s.duck)) - (s.down ? 0.36 * s.down * s.down * (3 - 2 * Math.abs(s.down)) : 0)
export const eyeOf = s => -s.step + stance(s) - LEAN.drop * Math.abs(s.lean || 0)

export const GRAB = { ...TUNE, mantleAir: TUNE.grabUp }           // what the hands reach on a second press of jump
const SEEK = [0, 0.35, -0.35, 0.7, -0.7]                           // where they feel for it, beside the view
const P = [0, 0, 0], Q = [0, 0, 0], K = {}, K2 = {}

// A ledge in front that the player can climb onto: {x, y, z} of the spot on top, or null
// more: looks this much farther ahead (low cover met at a sprint)
export function ledge(world, s, fx, fz, t = TUNE, more = 0) {
  const top = s.ground ? t.mantleGround : t.mantleAir, reach = t.radius + 0.45 + more
  const grab = t === GRAB, f0 = world.ray(s.x, s.y + 0.4, s.z, fx, 0, fz, reach), f1 = world.ray(s.x, s.y + 1.0, s.z, fx, 0, fz, reach), f2 = grab ? world.ray(s.x, s.y + 1.4, s.z, fx, 0, fz, reach) : reach, f3 = grab ? world.ray(s.x, s.y + 1.75, s.z, fx, 0, fz, reach) : reach          // hands that feel for an edge also find what only sticks out above
  const near = Math.min(f0, f1, f2, f3); if (near >= reach) return null      // nothing in the way
  for (const [d, face] of grab ? [[near + t.radius + 0.12, 0], [f0 + 0.035, f0], [f1 + 0.035, f1], [f2 + 0.035, f2], [f3 + 0.035, f3]] : [[reach, 0], [reach + 0.25, 0], [f0 + 0.035, f0], [f1 + 0.035, f1]]) {           // well onto the top, else the top of whatever thin thing (wall, sill, rail) the face belongs to
    if (face >= reach) continue
    const px = s.x + fx * d, pz = s.z + fz * d, from = s.y + top + 0.05, h = world.ray(px, from, pz, 0, -1, 0, top - 0.4)
    if (h >= top - 0.4 || !world.n || Math.abs(world.n[1]) < 0.7) continue
    const ly = from - h; if (ly - s.y < 0.45) continue                                 // low enough to simply step or jump
    if (face) { const q = face - 0.06, g = world.ray(s.x + fx * q, from, s.z + fz * q, 0, -1, 0, top); if (g < top && ly - from + g < t.step + 0.02) continue }          // the next step of a stair, not a wall
    if (world.ray(s.x, ly + 0.3, s.z, fx, 0, fz, d) < d - 0.05 || world.ray(s.x, s.y + 0.1, s.z, 0, 1, 0, ly - s.y + t.crouch) < ly - s.y + 0.4) continue   // over the edge, and room above the head
    // headroom on top for at least a crouching body, under beams and gantries too
    const room = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]].every(([a, c]) => world.ray(px + a * t.radius * 0.8, ly + 0.05, pz + c * t.radius * 0.8, 0, 1, 0, t.crouch + 0.1) >= t.crouch + 0.05)
    if (!room) continue
    world.gather(px, ly, pz, t.radius + 0.3, 0.2, t.stand + 0.3); const ok = clear(world, px, ly + 0.03, pz, t.radius, t.crouch)
    const to = { x: px, y: ly + 0.02, z: pz, hang: ly + 0.02 - s.y > CT.tall ? Math.max(0, near - t.radius - 0.03) : 0 }, fits = ok && within(world.bounds, px, pz) && passable(world, s.x, s.y, s.z, fx, fz, to.hang, to)
    world.gather(s.x, s.y, s.z, t.radius + 0.3, 0.75, t.stand + t.step + 0.3)
    if (fits) return to
  }
  return null
}

// 0 -> 1 over k 0..1 with the given slopes at both ends (kept low enough that it never overshoots)
const curve = (k, a, b) => { a = Math.min(2.1, a); b = Math.min(2.1, b); return k * (1 - k) * (1 - k) * a + k * k * (3 - 2 * k) - k * k * (1 - k) * b }

// horizontal travel in short hops so thin walls and rails can never be skipped
function travel(world, p, dx, dz, r, h, out) {
  const n = Math.max(1, Math.ceil(far2(dx, dz) / 0.14)); let wall = false, wx = 0, wz = 0
  for (let i = 0; i < n; i++) {
    p[0] += dx / n; p[2] += dz / n
    resolve(world, p, r, h, out)
    if (out.wall) {
      wall = true; wx = out.wx; wz = out.wz
      const l = far2(wx, wz); if (l > 1e-4) { const into = (dx * wx + dz * wz) / l; if (into < 0) { dx -= into * wx / l; dz -= into * wz / l } }
    }
  }
  out.wall = wall; out.wx = wx; out.wz = wz
}

const roomy = (world, s) => { world.gather(s.x, s.y, s.z, TUNE.radius + 0.1, 0.1, TUNE.crouch + 0.2); return clear(world, s.x, s.y + 0.02, s.z, TUNE.radius, TUNE.crouch) }
// hands on an edge: from here on climbing() moves the body. to: what ledge() found
function grasp(s, to, vx, vy, vz) {
  const t = TUNE, { x, y, z } = s, h = to.y - y, v = far2(vx, vz), quick = Math.max(0, Math.min(1, (v - 3) / 4)) * Math.max(0, Math.min(1, (1.5 - h) / 0.6))          // low cover taken at speed is a vault
  s.mk = kindOf(h, quick); s.mh = to.hang; s.md = s.mt = Math.max(timeOf(s.mk, h, quick, t), s.mk === VAULT ? far2(to.x - x, to.z - z) / Math.max(5, v) : 0); s.vy = s.mk === CLIMB ? Math.max(0.3, Math.min(1.1, vy)) : Math.max(3.5, vy); s.m0x = x; s.m0y = y; s.m0z = z; s.m1x = to.x; s.m1y = to.y; s.m1z = to.z
  s.mv = s.mk === CLIMB ? CT.exit : Math.min(t.sprint, Math.max(t.run * 0.75, v * t.mantleKeep)); s.buf = s.grab = 0; s.slide = 0; s.spr = 0
}
// the camera comes after the feet on kerbs and stairs: a spring without swing, so its speed never jumps
function glide(s) { const w = TUNE.glide, e = Math.exp(-w * DT), c = s.glide + w * s.step; s.step = (s.step + c * DT) * e; s.glide = (s.glide - c * w * DT) * e }
// one tick of a climb
function climbing(s, b, pressed, sy, cy, world, ev) {
  const t = TUNE, crouch = b & BTN.CROUCH
  // up well before over: the eye must clear the edge before the body crosses it.
  // the path starts with the speed of the approach (vx, vy, vz stay as they were) and ends at the speed of the run-off (mv), so a vault flows
  s.mt = Math.max(0, s.mt - DT); const k = 1 - s.mt / s.md, u = Math.min(1, k * 1.6), ax = s.m1x - s.m0x, az = s.m1z - s.m0z, D = far2(ax, az) || 1, H = Math.max(0.1, s.m1y - s.m0y)
  if (s.mk === CLIMB) {                              // both hands on the edge: in to the wall, up beside it, then over
    if (k < CT.over && (pressed & BTN.CROUCH || b & BTN.B && !(b & BTN.F)) && roomy(world, s)) {        // let go: back into the air on the near side
      s.mt = 0; s.vx = -ax / D * 1.2; s.vz = -az / D * 1.2; s.vy = 0; s.ground = 0; s.air = 0.2; s.slide = s.arm = s.spr = 0; s.out = CT.ready[CLIMB]; s.buf = b & BTN.JUMP ? -1 : 0; s.prev = b; ev?.push('letgo')
      settle(s); return s
    }
    const c = Math.min(1, k / 0.7), o = Math.max(0, (k - CT.over) / (1 - CT.over)), i = Math.min(1, k / 0.2), at = s.mh / D * i * i * (3 - 2 * i), go = at + (1 - at) * curve(o, 0, s.mv * s.md * (1 - CT.over) / D)
    s.x = s.m0x + ax * go; s.z = s.m0z + az * go; s.y = s.m0y + (s.m1y - s.m0y) * curve(c, s.vy * s.md * 0.7 / H, 0)
  } else {
  const up = curve(u, s.vy * s.md / 1.6 / H, 0), over = curve(k, Math.min(0.8, Math.max(0, (s.vx * ax + s.vz * az) / D) * s.md / D), s.mv * s.md / D)
  s.x = s.m0x + ax * over; s.y = s.m0y + (s.m1y - s.m0y) * up; s.z = s.m0z + az * over
  }
  s.ground = 0; s.slide = 0; s.spr = 0
  s.buf = pressed & BTN.JUMP ? t.buffer : Math.max(0, s.buf - DT)
  world.gather(s.m1x, s.m1y, s.m1z, t.radius + 0.1, 0.1, t.stand + 0.2)            // duck on the way up when the top only has room for that (a window)
  s.duck = crouch || !clear(world, s.m1x, s.m1y + 0.02, s.m1z, t.radius, t.stand) ? Math.min(1, s.duck + DT / t.camTime) : Math.max(0, s.duck - DT / t.camTime)
  if (s.mt === 0) {
    s.vx = -sy * s.mv; s.vz = -cy * s.mv; if (s.mk === CLIMB) { s.vx = ax / D * s.mv; s.vz = az / D * s.mv } s.out = CT.ready[s.mk] || 0; s.vy = 0; s.ground = 1; s.coy = t.coyote; s.air = 0; s.reb = 0; ev?.push('land')
    if (!clear(world, s.x, s.y + 0.02, s.z, t.radius, t.stand)) s.duck = 1
    if (crouch && s.mv > t.slideMin) { s.slide = 1; ev?.push('slide') }              // crouch held over the edge: off the top in a slide
    if (b & BTN.JUMP && s.buf <= 0) s.buf = -1                                      // the jump key that did the climb is used up until it is let go
  }
  s.prev = b; settle(s); return s
}

// cmd: {b: buttons, yaw, pitch}; cls: {speed}. Events are appended to ev when given.
export function step(s, cmd, world, speedK = 1, ev, rebound = false) {
  const t = TUNE, b = cmd.b, sy = Math.sin(cmd.yaw), cy = Math.cos(cmd.yaw)
  const pressed = b & ~s.prev, crouch = b & BTN.CROUCH
  kickStep(s)
  if (s.mt > 0) { noLean(s); return climbing(s, b, pressed, sy, cy, world, ev) }
  s.lw = Math.max(0, s.lw - DT)
  if (s.lad > 0 || takeLadder(s, b, sy, cy, world, ev)) {             // on a ladder: ladders.js
    noLean(s); if (s.lad > 0) onLadder(s, b, pressed, sy, cy, world, ev); s.duck = Math.max(0, s.duck - DT / t.camTime); glide(s); s.prev = b; settle(s); return s
  }
  let f = (b & BTN.F ? 1 : 0) - (b & BTN.B ? 1 : 0), g = (b & BTN.R ? 1 : 0) - (b & BTN.L ? 1 : 0)
  const l = f && g ? Math.SQRT1_2 : 1; f *= l; g *= l
  const wx = -sy * f + cy * g, wz = -cy * f - sy * g, wish = f || g
  let { x, y, z, vx, vy, vz } = s
  world.gather(x, y, z, t.radius + 0.3, 0.75, t.stand + t.step + 0.3)
  s.buf = pressed & BTN.JUMP ? t.buffer : s.buf < 0 && b & BTN.JUMP ? -1 : Math.max(0, s.buf - DT)
  s.wait = Math.max(0, s.wait - DT)
  if (!s.ground && pressed & BTN.CROUCH) s.arm = 1           // a slide prepared in the air
  if (!crouch) s.arm = 0
  // ---- sprint: forward only, the gun is lowered; firing or aiming ends it and the gun needs sprintOut to come up
  const sprint = b & BTN.SPRINT && f > 0.5 && !crouch && !(b & (BTN.AIM | BTN.FIRE)) && !s.slide && (s.ground || s.spr)
  if (s.spr && !sprint) s.out = Math.max(s.out, t.sprintOut)
  s.spr = sprint ? 1 : 0; s.out = Math.max(0, s.out - DT); if (s.mk && !s.out) s.mk = 0             // mk outlives the climb until the gun is up

  // ---- stance: the capsule shrinks at once, the camera follows over camTime
  if (crouch) s.duck = Math.min(1, s.duck + DT / t.camTime)
  else if (s.duck > 0) {
    if (clear(world, x, y + 0.02, z, t.radius, t.stand)) s.duck = Math.max(0, s.duck - DT / t.camTime)
    else s.duck = Math.max(s.duck, 0.999)
  }
  const h = height(s), run = t.run * speedK
  let sp = far2(vx, vz)

  // ---- slide start and end
  if (s.ground && !s.slide && pressed & BTN.CROUCH && sp > t.slideMin) {
    s.slide = 1
    if (s.wait <= 0) { const k = t.kickBoost * Math.max(0, 1 - sp / t.max); vx += vx / sp * k; vz += vz / sp * k; s.wait = t.kickWait }
    ev?.push('slide')
  }
  if (s.slide && (!crouch || sp < t.slideEnd || (!s.ground && s.air > 0.12))) s.slide = 0

  // ---- climb: jump while moving into something low enough
  let climb = null; const able = climbs(s.inj), early = able && s.ground && s.spr && f > 0.5 && pressed & BTN.JUMP ? Math.max(0, Math.min(CT.ahead, (sp - 6) * 0.2)) : 0
  if (early) { climb = ledge(world, s, -sy, -cy, t, early); if (climb && climb.y - y > CT.low) climb = null }                       // at a sprint low cover is vaulted from a stride away
  if (able && f > 0.5 && (pressed & BTN.JUMP || (!s.ground && s.buf > 0) || (!s.ground && b & BTN.JUMP && s.buf >= 0)) && (climb ||= ledge(world, s, -sy, -cy, t))
    && (s.vy < 2 || pressed & BTN.JUMP || s.buf > 0 || climb.y - y > s.vy * s.vy / (2 * t.gravity) + 0.45)) {          // on the way up a held jump grabs only what it would not clear by itself
    grasp(s, climb, vx, vy, vz); return climbing(s, b, 0, sy, cy, world, ev, ev?.push('mantle'))
  }
  // a second press in the air: for a moment the hands feel for anything they could reach, a little higher, farther and to the side. Nothing there, nothing happens
  if (s.ground) s.grab = 0; else if (pressed & BTN.JUMP && s.coy <= 0 && s.air > 0.05) s.grab = t.grabTime; else s.grab = Math.max(0, s.grab - DT)
  if (s.grab > 0 && vy > t.grabFall && !s.shape && holds(s.inj)) for (const a of SEEK) {
    const to = ledge(world, s, -Math.sin(cmd.yaw + a), -Math.cos(cmd.yaw + a), GRAB, t.grabMore); if (!to) continue
    grasp(s, to, vx, vy, vz); s.md = s.mt = (s.md + 0.22 * Math.max(0, s.mh - 0.2)) / handOver(s.inj); if (f <= 0) s.mv = Math.min(s.mv, 1.6); return climbing(s, b, 0, sy, cy, world, ev, ev?.push('mantle'))
  }
  // ---- jump: buffered press, or held; a held jump waits for crouch to be released
  const may = s.ground || s.coy > 0
  if (may && (s.buf > 0 || (b & BTN.JUMP && s.buf >= 0 && !crouch && s.ground)) && (!s.duck || !crouch || s.slide || clear(world, x, y + 0.02, z, t.radius, t.crouch))) {
    vy = t.jump * leapOf(s.inj); s.ground = 0; s.coy = 0; s.buf = 0; s.slide = 0; s.air = DT; s.wt = 0; ev?.push('jump')
  } else if (rebound && !s.ground && s.air > 0.1 && s.buf > 0 && s.wt > 0 && s.reb < t.wallMax) {          // light classes kick off a wall they just touched
    const i = vx * s.wnx + vz * s.wnz; vx += s.wnx * (t.wallOut - i); vz += s.wnz * (t.wallOut - i); vy = t.wallUp; s.buf = 0; s.wt = 0; s.reb++; ev?.push('rebound')
  }

  // ---- horizontal velocity
  sp = far2(vx, vz)
  if (s.ground && s.slide) {
    sp = Math.max(0, sp - (t.slideDrag + t.slideRub * sp) * DT)
    if (wish && sp > 0.1) {
      const a0 = Math.atan2(vx, vz); let d = Math.atan2(wx, wz) - a0; d = Math.atan2(Math.sin(d), Math.cos(d))
      const rate = t.slideTurn * Math.sqrt(10 / Math.max(10, sp)) * DT, turn = Math.max(-rate, Math.min(rate, d))
      sp *= 1 - 1.5 * Math.max(0, Math.abs(d) - 0.5) * DT                  // gentle turns are free, sharp ones cost speed
      vx = Math.sin(a0 + turn) * sp; vz = Math.cos(a0 + turn) * sp
    } else { const o = far2(vx, vz) || 1; vx *= sp / o; vz *= sp / o }
  } else if (s.ground) {
    const top = run * (s.duck > 0 ? t.crouchRun / t.run : b & BTN.AIM || s.lean ? t.aimRun / t.run : s.spr ? t.sprint / t.run : 1)
    if (wish) {
      // above the top speed the surplus bleeds off; below it velocity goes straight to the wish
      const want = Math.max(top, sp - t.over * DT), against = sp > 0.5 ? Math.max(0, -(wx * vx + wz * vz) / sp) : 0
      let tx = wx * want, tz = wz * want
      const n = s.wt > t.wallTime - 1.5 * DT ? wx * s.wnx + wz * s.wnz : 0                 // touching a wall and pushing into it at an angle: run along it instead of grinding on it
      if (n < 0) { const ax = wx - n * s.wnx, az = wz - n * s.wnz, c = far2(ax, az), g = want * (2 - c), i = want * n * (1 - 0.88 * Math.min(1, 1.5 * c)); tx = ax * g + i * s.wnx; tz = az * g + i * s.wnz }
      const dx = tx - vx, dz = tz - vz, d = far2(dx, dz), a = (s.spr ? t.sprintAccel : t.accel) * (1 + t.counter * against) * DT, k = d > a ? a / d : 1; vx += dx * k; vz += dz * k
    } else { const k = sp > 0 ? Math.max(0, sp - t.stop * DT) / sp : 0; vx *= k; vz *= k }
  } else if (wish) {
    // air control: steer freely, and gain a little by curving into the turn
    const limit = Math.max(sp + (sp < t.max ? t.airGain * DT * Math.abs(sp > 0 ? (vx * wz - vz * wx) / sp : 0) : 0), s.spr ? run * t.sprint / t.run : run)
    const a = t.airAccel * (1 + t.airTurn * Math.min(1, sp / t.run) * (1 - Math.max(0, sp > 0 ? (vx * wx + vz * wz) / sp : 0))) * DT          // turning grips more than speeding up, so reach stays the same
    vx += wx * a; vz += wz * a
    const o = far2(vx, vz); if (o > limit) { vx *= limit / o; vz *= limit / o }
  }
  sp = far2(vx, vz); if (sp > t.max) { vx *= t.max / sp; vz *= t.max / sp }

  // ---- travel
  P[0] = x; P[1] = y; P[2] = z
  const was = s.ground
  if (s.kx || s.kz) {                                        // the push of one's own gun, a small step before the others: stops at walls, and on foot at an edge
    travel(world, P, s.kx * DT, s.kz * DT, t.radius, h, K)
    if (K.wall || was && !footing(world, P[0], P[1], P[2])) { s.kx = s.kz = 0; if (!K.wall) { P[0] = x; P[1] = y; P[2] = z } }
  }
  travel(world, P, vx * DT, vz * DT, t.radius, h, K)
  if (K.wall && was) {                                       // blocked on foot: try the same move one step higher
    const o = far2(K.wx, K.wz) || 1, ix = -K.wx / o, iz = -K.wz / o, px = P[0], pz = P[2], far = a => (a[0] - x) * vx + (a[2] - z) * vz
    // a step met with only its first millimetres gives no footing, so the second try reaches 5 cm farther into the obstacle (against a real wall that gains nothing)
    if (clear(world, x, y + t.step, z, t.radius, h)) for (const more of [0, 0.05]) {
      if (more && world.ray(px + ix * (t.radius + 0.05), y + 1, pz + iz * (t.radius + 0.05), 0, -1, 0, 1) < 1 - t.step - 0.03) break          // too high to be a step
      Q[0] = x; Q[1] = y + t.step; Q[2] = z
      travel(world, Q, vx * DT + ix * more, vz * DT + iz * more, t.radius, h, K2)
      if (more ? (Q[0] - px) * ix + (Q[2] - pz) * iz < 0.03 : far(Q) <= far(P) + 1e-5) continue
      let down = false
      for (let i = 0; i < 6 && !down; i++) { Q[1] -= t.step / 5; resolve(world, Q, t.radius, h, K2); down = K2.ground }
      if (down && Q[1] > y + 0.03 && Q[1] < y + t.step + 0.03) { P[0] = Q[0]; P[1] = Q[1]; P[2] = Q[2]; K.wall = false; break }
    }
  }
  const E = world.bounds
  if (E) {                                                   // edge of the arena
    if (P[0] < E.x0) { P[0] = E.x0; vx = Math.max(0, vx) } else if (P[0] > E.x1) { P[0] = E.x1; vx = Math.min(0, vx) }
    if (P[2] < E.z0) { P[2] = E.z0; vz = Math.max(0, vz) } else if (P[2] > E.z1) { P[2] = E.z1; vz = Math.min(0, vz) }
    if (E.ring) {                                            // a border that follows the streets: back to the nearest point on it, speed along it only
      const R = E.ring, x = P[0], z = P[2]; let inn = false, d = 1e9, qx = x, qz = z
      for (let i = 0, j = R.length - 1; i < R.length; j = i++) {
        const [ax, az] = R[j], [bx, bz] = R[i]; if ((az > z) !== (bz > z) && x < (bx - ax) * (z - az) / (bz - az) + ax) inn = !inn
        const ex = bx - ax, ez = bz - az, k = Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / (ex * ex + ez * ez))), cx = ax + ex * k, cz = az + ez * k, q = (x - cx) ** 2 + (z - cz) ** 2; if (q < d) { d = q; qx = cx; qz = cz }
      }
      if (!inn) { P[0] = qx; P[2] = qz; const l = Math.sqrt(d); if (l > 1e-6) { const nx = (x - qx) / l, nz = (z - qz) / l, o = vx * nx + vz * nz; if (o > 0) { vx -= o * nx; vz -= o * nz } } }
    }
  }
  s.wt = Math.max(0, s.wt - DT)
  const touch = K.wall; if (touch) { const o = far2(K.wx, K.wz); if (o > 1e-4) { s.wnx = K.wx / o; s.wnz = K.wz / o; s.wt = t.wallTime } }
  if (K.wall) {                                              // lose only the part of the speed that points into the wall
    const o = far2(K.wx, K.wz); if (o > 1e-4) { const i = (vx * K.wx + vz * K.wz) / o; if (i < 0) { vx -= i * K.wx / o; vz -= i * K.wz / o } }
  }
  vy -= t.gravity * DT
  let landed = false
  if (was && vy <= 0) {                                      // stick to slopes and steps down
    Q[0] = P[0]; Q[1] = P[1]; Q[2] = P[2]
    for (let i = 0; i < 5 && !landed; i++) { Q[1] -= i ? 0.1 : 0.03;                 // down to a full step (0.43)
      resolve(world, Q, t.radius, h, K2); landed = K2.ground }
    if (landed && P[1] - Q[1] > 0.3 && s.step < -0.35) landed = false                    // too steep to be stairs: fall, instead of dropping a step height every tick
    if (landed) {
      if (s.slide && K2.ny < 0.999) { vx += K2.nx * t.gravity * 0.8 * DT; vz += K2.nz * t.gravity * 0.8 * DT }   // slopes feed a slide
      P[0] = Q[0]; P[1] = Q[1]; P[2] = Q[2]; vy = 0
    }
  }
  if (!landed) {
    const dy = (vy + (was ? 0 : t.gravity * DT / 2)) * DT, n = Math.max(1, Math.ceil(Math.abs(dy) / 0.14))
    for (let i = 0; i < n; i++) {
      P[1] += dy / n; resolve(world, P, t.radius, h, K)
      if (K.ground && vy <= 0) { landed = true; break }
      if (K.ceil && vy > 0) { vy = 0; break }
    }
  }
  if (landed) {
    if (!was) {
      ev?.push(vy < -9 ? 'land!' : 'land')
      sp = far2(vx, vz)
      if (s.arm && s.air > 0.2 && sp > t.slideMin) {          // timed slide landing: a push that fades towards the speed cap
        const k = t.slideBoost * Math.max(0, 1 - sp / t.max); vx += vx / sp * k; vz += vz / sp * k
        s.slide = 1; s.wait = t.kickWait; ev?.push('slide')
      } else if (crouch && sp > t.slideMin) s.slide = 1
      s.arm = 0
    }
    s.ground = 1; s.reb = 0; if (!touch) s.wt = 0; s.coy = t.coyote; s.air = 0; vy = 0
  } else {
    if (was && vy <= 0) s.coy = t.coyote
    s.ground = 0; s.coy = Math.max(0, s.coy - DT); s.air += DT
  }
  // never end a step wedged under a beam: a spot without room for a crouching body is refused (if the start had room)
  if ((P[0] !== x || P[2] !== z || P[1] !== y) && !clear(world, P[0], P[1] + 0.02, P[2], t.radius, t.crouch) && clear(world, x, y + 0.02, z, t.radius, t.crouch)) {
    P[0] = x; P[1] = y; P[2] = z; vx = 0; vz = 0; if (vy > 0) vy = 0
  }
  // nor can one step on foot carry the body higher than a kerb: that is the collision pushing a head through the deck above it (stadt, under the river bank)
  if (was && vy <= 0 && P[1] - y > t.step + 0.05) { P[0] = x; P[1] = y; P[2] = z; vx = 0; vz = 0; s.ground = 1 }
  const rise = P[1] - y                                      // the camera glides over kerbs and stairs
  if (was && s.ground) s.step = Math.max(-0.8, Math.min(0.8, s.step + rise))
  else if (!was && s.ground && rise - s.vy * DT > 0.05) s.step = Math.min(0.8, s.step + rise - s.vy * DT)          // landing on an edge lifts the feet, not the view
  glide(s)
  s.x = P[0]; s.y = P[1]; s.z = P[2]; s.vx = vx; s.vy = vy; s.vz = vz; s.prev = b
  const side = (b & BTN.LEANR ? 1 : 0) - (b & BTN.LEANL ? 1 : 0); if (side || s.lean) leanStep(s, side, stance(s), cmd.yaw, world)
  settle(s)                     // both ends keep the same 32-bit state
  return s
}
