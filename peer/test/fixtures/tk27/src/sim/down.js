// Down but not dead (team modes, `down` in modes.js): on hands and knees, no gun, slow. One pure step for both ends, like move.js. Who goes down and who gets up again the server decides (server/downs.js).
// s.down: 0 on his feet, climbing to 1 while he sinks to the ground, below zero while a team mate has got him up again, back to 0 when he stands
import { DT } from './world.js'
import { BTN, step } from './move.js'
export const DOWN = { sink: 0.9, rise: 1.3, crawl: 0.27 }          // seconds to go down and to come up; share of the walking pace
const F = Math.fround, WAYS = BTN.F | BTN.B | BTN.L | BTN.R, C = { b: 0, yaw: 0, pitch: 0 }
export function downStep(s, cmd, world, ev) {
  const up = s.down < 0; s.down = F(up ? Math.min(0, s.down + DT / DOWN.rise) : Math.min(1, s.down + DT / DOWN.sink))
  C.b = (up || s.down < 0.7 ? 0 : cmd.b & WAYS) | BTN.CROUCH; C.yaw = cmd.yaw; C.pitch = cmd.pitch; s.prev |= BTN.CROUCH | BTN.JUMP; s.slide = 0; s.buf = 0; step(s, C, world, DOWN.crawl, ev); s.slide = 0; s.prev = cmd.b
}
// nothing in his hands is going on any more
export function idle(g) { g.load = g.left = g.want = g.rq = g.mel = g.use = 0; g.ads = 0 }
