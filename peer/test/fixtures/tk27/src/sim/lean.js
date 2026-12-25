// Leaning round an edge. Shared by client and server: the same ticks give the same head, so what looks out can be hit and what stays behind the wall cannot.
// s.lean: -1 (left) .. 1 (right), already cut down to what the walls leave room for. s.lx, s.lz: how far that puts the eyes beside the feet.
import { DT } from './world.js'
export const LEAN = { reach: 0.42, drop: 0.07, room: 0.22, rate: 0.055 }          // reach: the eyes go this far sideways; drop: and this much lower; room: kept between them and a wall (the camera's near plane, the head)

// share (0..1) of a full lean there is room for on side d (1 right, -1 left) of the feet, with the eyes eye metres up
export function leanRoom(world, x, y, z, eye, yaw, d) {
  const sy = Math.sin(yaw), cy = Math.cos(yaw), rx = cy * d, rz = -sy * d; let free = LEAN.reach + LEAN.room
  for (let i = 0; i < 5; i++) {                  // at the eyes, a little ahead and behind, above, and at the shoulder
    const f = i === 1 ? 0.2 : i === 2 ? -0.2 : 0, h = i === 3 ? 0.14 : i === 4 ? -0.3 : 0
    const l = world.ray(x - sy * f, y + eye + h, z - cy * f, rx, 0, rz, free); if (l < free) free = l
  }
  return Math.max(0, Math.min(1, (free - LEAN.room) / LEAN.reach))
}
// one tick. eye: height of the unleaned eyes above the feet. want: -1, 0, 1
export function leanStep(s, want, eye, yaw, world) {
  if (!s.ground || s.slide || s.spr) want = 0
  let l = s.lean + (want - s.lean) * (1 - Math.exp(-DT / LEAN.rate)); if (Math.abs(want - l) < 0.01) l = want
  if (l) { const d = Math.sign(l), max = leanRoom(world, s.x, s.y, s.z, eye - LEAN.drop * Math.abs(l), yaw, d); if (Math.abs(l) > max) l = d * max }          // out: eased; a wall: at once
  s.lean = l; s.lx = Math.cos(yaw) * LEAN.reach * l; s.lz = -Math.sin(yaw) * LEAN.reach * l
}
export const noLean = s => { s.lean = s.lx = s.lz = 0 }
