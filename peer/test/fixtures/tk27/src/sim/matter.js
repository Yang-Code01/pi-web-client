// What things are made of, for bullets. Every face of a map carries the number of its material (public/three/scene.json, order checked by a test); world.js keeps it as World.mat.
// R: strength in pascal; rho: density; C: share of the ram pressure that brakes; soft: a bullet tumbles in it; skip: sine of the steepest angle to the surface at which it glances off
// span(t, flat): metres of the matter a bullet crosses in a thing t thick along its way (flat: sine of the angle to the surface). Infinity: nothing gets through
const solid = most => t => t > most ? Infinity : Math.max(t, 0.004)
// a hollow thing of sheet metal: in through one skin and out through the other. Thicker ones are full: engines, goods, ballast
const skins = (s, most) => (t, flat) => t > most ? Infinity : t < 2.2 * s ? s / Math.max(0.2, flat) : Math.min(t, 2 * s / Math.max(0.2, flat))
const pane = most => (t, flat) => t > most ? Infinity : 0.005 / Math.max(0.2, flat)
const M = (name, dust, R, rho, C, skip, span, o) => ({ name, dust, R, rho, C, skip, span, soft: false, gentle: false, ...o })
const CONCRETE = M('concrete', 'stone', 9e8, 2400, 0.5, 0.17, t => t < 1e-3 ? Infinity : solid(0.3)(t)), BRICK = M('brick', 'brick', 6e8, 1800, 0.5, 0.15, t => t < 1e-3 ? Infinity : solid(0.3)(t)), STONE = { ...CONCRETE, name: 'stone' }
const SHEET = M('sheet metal', 'metal', 4e9, 7850, 1, 0.26, skins(0.0006, 0.25)), STEEL = M('steel', 'metal', 4e9, 7850, 1, 0.26, skins(0.002, 0.2))
const WOOD = M('wood', 'wood', 1.5e7, 450, 0.5, 0.07, solid(0.6), { soft: true, gentle: true }), GLASS = M('glass', 'glass', 2.5e8, 2500, 0.3, 0.1, pane(0.35), { gentle: true }), EARTH = M('earth', 'earth', 2e7, 1600, 0.8, 0.09, solid(0.6), { soft: true })
// thin walls in plaster are boards on a frame; thick ones are masonry with a coat of it
const BOARD = M('plaster board', 'plaster', 2.5e7, 800, 0.4, 0, t => t < 1e-3 ? 0.025 : t > 0.09 ? Infinity : Math.min(t, 0.025), { gentle: true }), PLASTER = { ...BRICK, name: 'plaster', dust: 'plaster', span: (t, flat) => t > 0.09 || t < 1e-3 ? BRICK.span(t) : 0 }
const TILE = M('tiles', 'brick', 3e8, 2000, 0.5, 0.15, t => t < 1e-3 ? 0.012 : solid(0.2)(t)), CLOTH = M('cloth', 'cloth', 4e6, 300, 0.4, 0, solid(0.4), { soft: true, gentle: true }), RUBBER = M('rubber', 'cloth', 3e7, 1150, 0.4, 0.05, solid(0.3), { soft: true, gentle: true }), PLASTIC = M('plastic', 'cloth', 8e7, 1100, 0.4, 0.06, skins(0.003, 0.3), { gentle: true })
const LAMP = { ...GLASS, name: 'lamp', span: pane(0.12) }, NOTHING = M('edge', '', 1e12, 1, 1, 0, () => Infinity), WATER = M('water', 'water', 0, 1000, 0.3, 0.12, () => 0, { soft: true, gentle: true })
const BY = [CONCRETE, SHEET, STONE, WOOD, PLASTER, EARTH, { ...CONCRETE, name: 'asphalt', dust: 'earth' }, RUBBER, TILE, STEEL, GLASS, { ...SHEET, name: 'warning sign' }, STEEL, LAMP, STEEL, CLOTH, PLASTIC, GLASS, BRICK, CLOTH, { ...TILE, name: 'slate' },
  STONE, STONE, WOOD, WOOD, CLOTH, TILE, WOOD, STONE, WOOD, STONE, STONE, SHEET]          // pavers, blocks, wood, standing wood, fabric, wall tiles, parquet, slabs, bark, setts, ashlar, clad (sheet cladding): the towns and their rooms
export const NAMES = ['concrete', 'paint', 'stone', 'timber', 'plaster', 'sand', 'asphalt', 'rubber', 'ceramic', 'steel', 'glass', 'hazard', 'grate', 'emissive', 'armor', 'suit', 'polymer', 'visor', 'brick', 'foliage', 'slate',
  'pavers', 'blocks', 'wood', 'woodv', 'fabric', 'walltile', 'parquet', 'slabs', 'bark', 'setts', 'ashlar', 'clad']
export const EDGE = 255                                           // the invisible walls round a map
export const matterOf = i => i === EDGE ? NOTHING : i === 254 ? WATER : BY[i] || CONCRETE
export { BOARD }
export const FLESH = { R: 1.5e6, rho: 1050, C: 0.35, soft: true, deep: { torso: 0.24, head: 0.16, limb: 0.13 } }
// the pools of the maps (map.json, 'water'): their surface
const disc = (x, y, z, r) => ({ x, y, z, r }), rect = (x0, x1, z0, z1, y) => ({ x0, x1, z0, z1, y })
export const WATERS = {
  switchyard: [disc(0, -0.85, 0, 9), rect(44, 56, -48, 48, -0.85)],
  piazza: [disc(1.076, 0.82, -3.4, 2.18), disc(-1.2328, -2.35, 26.6, 0.74)],
  stadt: [rect(-760, -170, -560, -268, -34.62)],
}
