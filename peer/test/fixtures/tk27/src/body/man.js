// The belly (last box of the chest) is thinner than it is drawn: it gives way when he folds over his thighs.
// The soldier as a set of solid parts: masses, volumes and joints of a man of about 95 kg with his kit. Measured from the drawn meshes (tools/rag/fit.mjs compares them).
// All frames are those of the drawn bones in the resting pose: x to the right, y up, z to the back; a limb runs along -y from its joint. Metres, kilograms, radians.
const D = Math.PI / 180
// box: [x0, y0, z0, x1, y1, z1, rounding]; rod: [ax, ay, az, bx, by, bz, radius]
export const PARTS = {
  pelvis: { kg: 15.5, box: [[-0.215, -0.075, -0.145, 0.215, 0.105, 0.155, 0.045]] },
  chest: { kg: 33, box: [[-0.200, 0.075, -0.158, 0.200, 0.315, 0.120, 0.045], [-0.135, 0.085, -0.192, 0.135, 0.170, -0.060, 0.020], [-0.165, -0.010, 0.060, 0.165, 0.305, 0.255, 0.030], [-0.110, 0.290, -0.085, 0.110, 0.385, 0.090, 0.030], [-0.190, -0.010, -0.105, 0.190, 0.120, 0.120, 0.045]] },
  head: { kg: 6.2, box: [[-0.118, 0.015, -0.128, 0.118, 0.245, 0.136, 0.060], [-0.060, -0.040, -0.120, 0.060, 0.060, 0.075, 0.030]] },
  upper: { kg: 2.5, rod: [[0, 0.000, 0, 0, -0.262, 0, 0.064]] }, fore: { kg: 1.6, rod: [[0, -0.010, 0.004, 0, -0.245, 0, 0.050]] }, hand: { kg: 0.65, rod: [[0, -0.012, 0, 0, -0.082, 0, 0.041]] },
  thigh: { kg: 9.2, rod: [[0, -0.010, 0, 0, -0.330, 0, 0.087]] }, shin: { kg: 4.0, rod: [[0, 0.000, -0.012, 0, -0.300, 0, 0.069]] },
  boot: { kg: 1.9, box: [[-0.054, -0.083, -0.172, 0.054, 0.030, 0.085, 0.030]] },
}
export const ORDER = ['pelvis', 'chest', 'head', 'upper.R', 'fore.R', 'hand.R', 'upper.L', 'fore.L', 'hand.L', 'thigh.R', 'shin.R', 'boot.R', 'thigh.L', 'shin.L', 'boot.L']
// the gloves are modelled around the gun: where the wrist is in their frame, which way the fist points from it, and how far the glove is turned about that line
export const HAND = { R: { at: [0.016, -0.092, 0.104], to: [-0.011, 0.037, -0.104], turn: 50 * D }, L: { at: [-0.070, -0.056, -0.148], to: [0.070, 0.061, -0.074], turn: -15 * D } }
const BARE = { at: [0.070, -0.056, -0.148], to: [-0.070, 0.061, -0.074], turn: 15 * D }          // an empty right hand is the left glove mirrored (royale/poses.js: skyGear); M.bare says so
// Joints. dir: middle of the reach as a direction in the parent's frame (right side; the left one is mirrored); swing: how far from there to the front, back, outside, inside (for trunk and head: back, front, sides); twist: about its own length, [in, out].
// hinge: one axis only, from straight to fully bent. slack: torque of the lifeless joint (N m), pull: of a living one
export const JOINTS = {
  chest: { of: 'pelvis', at: [0, 0.12, 0], up: true, dir: [0, 1, -0.10], swing: [18 * D, 40 * D, 26 * D, 26 * D], twist: [-38 * D, 38 * D], slack: 9, pull: 260 },
  head: { of: 'chest', at: [0, 0.365, -0.005], up: true, dir: [0, 1, -0.08], swing: [44 * D, 42 * D, 34 * D, 34 * D], twist: [-68 * D, 68 * D], slack: 1.8, pull: 45 },
  upper: { of: 'chest', at: [0.208, 0.295, 0], dir: [0.55, -0.35, -0.76], swing: [100 * D, 88 * D, 78 * D, 92 * D], twist: [-95 * D, 80 * D], slack: 1.3, pull: 75 },
  fore: { of: 'upper', at: [0, -0.271, 0], hinge: [2 * D, 142 * D], slack: 0.7, pull: 60 },
  hand: { of: 'fore', at: [0, -0.260, 0], dir: [0, -1, 0], swing: [62 * D, 58 * D, 46 * D, 34 * D], twist: [-85 * D, 85 * D], slack: 0.35, pull: 9 },
  thigh: { of: 'pelvis', at: [0.108, -0.025, 0], dir: [0.16, -0.80, -0.58], swing: [92 * D, 56 * D, 38 * D, 34 * D], twist: [-34 * D, 42 * D], slack: 5, pull: 240 },
  shin: { of: 'thigh', at: [0, -0.350, 0], hinge: [-148 * D, -1 * D], slack: 2.6, pull: 230 },
  boot: { of: 'shin', at: [0, -0.340, 0], dir: [0, -0.94, -0.34], swing: [13 * D, 76 * D, 24 * D, 24 * D], twist: [-26 * D, 26 * D], slack: 1.2, pull: 130 },
}
export const kindOf = b => b.split('.')[0], sideOf = b => b.endsWith('.L') ? -1 : 1
const norm = a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l] }, cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
export const place = (m, p) => [m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12], m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13], m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14]], turn = (m, p) => [m[0] * p[0] + m[4] * p[1] + m[8] * p[2], m[1] * p[0] + m[5] * p[1] + m[9] * p[2], m[2] * p[0] + m[6] * p[1] + m[10] * p[2]]
const frame = (x, y, at) => { x = norm(sub(x, y.map(v => v * dot(x, y)))); const z = cross(x, y); return [...x, 0, ...y, 0, ...z, 0, ...at, 1] }
// The frames the joints work in, from the drawn pose. Elbows and knees bend about the axis their pose really has,
// so a limb drawn with a twist keeps its look and still bends the right way; a knee drawn bent forwards counts as overstretched and goes back through straight
export function frames(M, armF = 0.26) {
  const F = {}, org = b => [M[b][12], M[b][13], M[b][14]], rigid = m => frame([m[0], m[1], m[2]], norm([m[4], m[5], m[6]]), [m[12], m[13], m[14]])
  for (const b of ['pelvis', 'chest', 'head', 'boot.R', 'boot.L']) F[b] = rigid(M[b])
  for (const d of 'RL') for (const [a, b, bend, end] of [['upper.' + d, 'fore.' + d, 1, place(M['fore.' + d], [0, -armF, 0])], ['thigh.' + d, 'shin.' + d, -1, org('boot.' + d)]]) {
    const p = org(a), q = org(b), u = norm(sub(p, q)), v = norm(sub(q, end)), c = cross(u, v).map(t => t * bend), l = Math.hypot(...c), own = [M[a][0], M[a][1], M[a][2]], leg = bend < 0, right = leg ? [M.pelvis[0], M.pelvis[1], M.pelvis[2]] : l > 0.015 ? c : own, sg = dot(right, own) < 0 ? -1 : 1, drawn = own.map(t => t * sg), k = Math.min(1, Math.max(0, (l - 0.06) / 0.10)), sn = leg && dot(right, c) < 0 ? -1 : 1, n = l > 1e-6 ? c.map(t => t / l * sn) : drawn, x = [0, 1, 2].map(i => n[i] * k + drawn[i] * (1 - k))
    F[a] = frame(x, u, p); F[b] = frame(x, v, q)
  }
  for (const d of 'RL') { const m = M['hand.' + d], h = d === 'R' && M.bare ? BARE : HAND[d], y = norm(turn(m, h.to)).map(v => -v), g = frame([m[0], m[1], m[2]], y, place(m, h.at)), c = Math.cos(h.turn), s = Math.sin(h.turn); F['hand.' + d] = frame([0, 1, 2].map(i => g[i] * c - g[8 + i] * s), y, place(m, h.at)) }
  return F
}
