/* ============================================================
   06 · 碰撞与寻路：AABB 世界求交 / 角色移动解算 / 导航网格 A*
   ============================================================ */

/* 地面高度（近似）：道路 0.03 / 场区与加油站 0.05 / 人行道与居民楼台地 0.15 */
function groundY(x, z) {
  const ax = Math.abs(x), az = Math.abs(z);
  if (ax <= 6.5 + 0.2 || az <= 6.5 + 0.2) return 0.03;                    // 主干道
  if (ax >= 6.5 && ax <= 10.3 && (az < 43 || az < 60)) return 0.15;      // 道路两侧人行道
  if (az >= 6.5 && az <= 10.3) return 0.15;
  if (x >= 22 && x <= 43.5 && z >= 30 && z <= 57.5) return 0.15;         // 居民台地（东南）
  if (x >= -44 && x <= -22 && z >= 30 && z <= 57.5) return 0.15;         // 居民台地（西南）
  if (x < -13.5 && z < -13.5) return 0.05;                               // 工厂区
  if (x > 13.5 && z < -13.5) return 0.05;                                // 堆场 / 加油站
  return 0.0;                                                            // 泥地
}
function groundSurface(x, z) {
  const ax = Math.abs(x), az = Math.abs(z);
  if (ax <= 6.5 || az <= 6.5) return 'asphalt';
  return 'dirt';
}

/* 射线 vs 单个 AABB（slab 法，返回 t 与进入面法线） */
function raySlab(ox, oy, oz, dx, dy, dz, minx, miny, minz, maxx, maxy, maxz, maxT) {
  let tmin = 0, tmax = maxT, axis = -1, sign = 0;
  // X
  if (Math.abs(dx) < 1e-9) { if (ox < minx || ox > maxx) return null; }
  else {
    const inv = 1 / dx; let t1 = (minx - ox) * inv, t2 = (maxx - ox) * inv;
    if (t1 > t2) { const tt = t1; t1 = t2; t2 = tt; }
    if (t1 > tmin) { tmin = t1; axis = 0; sign = dx > 0 ? -1 : 1; }
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return null;
  }
  // Y
  if (Math.abs(dy) < 1e-9) { if (oy < miny || oy > maxy) return null; }
  else {
    const inv = 1 / dy; let t1 = (miny - oy) * inv, t2 = (maxy - oy) * inv;
    if (t1 > t2) { const tt = t1; t1 = t2; t2 = tt; }
    if (t1 > tmin) { tmin = t1; axis = 1; sign = dy > 0 ? -1 : 1; }
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return null;
  }
  // Z
  if (Math.abs(dz) < 1e-9) { if (oz < minz || oz > maxz) return null; }
  else {
    const inv = 1 / dz; let t1 = (minz - oz) * inv, t2 = (maxz - oz) * inv;
    if (t1 > t2) { const tt = t1; t1 = t2; t2 = tt; }
    if (t1 > tmin) { tmin = t1; axis = 2; sign = dz > 0 ? -1 : 1; }
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return null;
  }
  return { t: tmin, axis, sign };
}

/* 世界射线：所有碰撞盒 + 地面。opt.ignoreTags 集合、opt.maxDist、opt.skipGround */
const _hitN = new THREE.Vector3();
function raycastAll(ox, oy, oz, dx, dy, dz, maxDist = 300, opt = {}) {
  let best = null; const cols = G.colliders, ign = opt.ignoreTags;
  for (let i = 0; i < cols.length; i++) {
    const b = cols[i];
    if (ign && ign.has(b.userData.tag)) continue;
    // 粗筛：射线起点处的包围盒距离
    const r = raySlab(ox, oy, oz, dx, dy, dz, b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z, maxDist);
    if (r && (!best || r.t < best.t)) {
      best = { t: r.t, axis: r.axis, sign: r.sign, surface: b.userData.surface, tag: b.userData.tag, box: b, ground: false };
    }
  }
  if (!opt.skipGround) {
    // 地面：分段采样高度，近似分层地面
    let gy = -1;
    if (dy < -1e-6) {
      gy = groundY(ox + dx * 0.001, oz + dz * 0.001) - 0.0;
      // 用相机/射线起点所在的地面高度（地面基本平坦，取起点附近）
      gy = groundY(ox, oz);
      if (oy > gy) {
        const t = (gy - oy) / dy;
        if (t > 0 && t < maxDist && (!best || t < best.t)) {
          best = { t, axis: 1, sign: 1, surface: groundSurface(ox, oz), tag: 'ground', box: null, ground: true };
        }
      }
    }
  }
  if (!best) return null;
  const px = ox + dx * best.t, py = oy + dy * best.t, pz = oz + dz * best.t;
  const n = _hitN.set(best.axis === 0 ? best.sign : 0, best.axis === 1 ? best.sign : 0, best.axis === 2 ? best.sign : 0).clone();
  return { t: best.t, x: px, y: py, z: pz, nx: n.x, ny: n.y, nz: n.z, surface: best.surface, tag: best.tag, box: best.box, ground: best.ground };
}

/* 两点之间是否没有遮挡（eye 高度） */
function hasLOS(ax, ay, az, bx, by, bz, maxDist = 140) {
  const dx = bx - ax, dy = by - ay, dz = bz - az;
  const len = Math.hypot(dx, dy, dz);
  if (len < 0.01) return true;
  if (len > maxDist) return false;
  const hit = raycastAll(ax, ay, az, dx / len, dy / len, dz / len, len - 0.05, { skipGround: true });
  return !hit;
}

/* ---------------- 角色移动解算 ---------------- */
const _nearBoxes = [];
function gatherNear(x, z, r, out) {
  out.length = 0; const cols = G.colliders;
  for (let i = 0; i < cols.length; i++) {
    const b = cols[i];
    if (x + r > b.min.x && x - r < b.max.x && z + r > b.min.z && z - r < b.max.z) out.push(b);
  }
  return out;
}
/* 在 (x,y,z)（y 为脚底）位置是否被挡住（垂直区间 [y+step, y+height]） */
function blockedAt(x, y, z, r, height, step) {
  const cols = G.colliders;
  for (let i = 0; i < cols.length; i++) {
    const b = cols[i];
    if (x + r <= b.min.x || x - r >= b.max.x || z + r <= b.min.z || z - r >= b.max.z) continue;
    if (y + height <= b.min.y + 0.02 || y + step >= b.max.y - 0.001) continue;
    return true;
  }
  return false;
}
/* 脚下支撑面高度 */
function supportAt(x, y, z, r, step) {
  let sup = groundY(x, z);
  const cols = G.colliders;
  for (let i = 0; i < cols.length; i++) {
    const b = cols[i];
    if (x + r <= b.min.x || x - r >= b.max.x || z + r <= b.min.z || z - r >= b.max.z) continue;
    const top = b.max.y;
    if (top <= y + step + 0.04 && top > sup) sup = top;
  }
  return sup;
}

/* 玩家 / 敌人水平位移求解：分轴滑动 + 自动上台阶 */
function moveCharacter(pos, vel, dt, r, height, step) {
  // X 轴
  const nx = pos.x + vel.x * dt;
  if (!blockedAt(nx, pos.y, pos.z, r, height, step)) pos.x = nx; else vel.x = 0;
  // Z 轴
  const nz = pos.z + vel.z * dt;
  if (!blockedAt(pos.x, pos.y, nz, r, height, step)) pos.z = nz; else vel.z = 0;
  // 世界边界（内缩）
  pos.x = clamp(pos.x, -72.2, 72.2); pos.z = clamp(pos.z, -72.2, 72.2);
  // 垂直：支撑 + 重力
  const sup = supportAt(pos.x, pos.y, pos.z, r, step);
  if (vel._grounded) {
    if (sup < pos.y - 0.32) { vel._grounded = false; vel.y = Math.min(vel.y, 0); }
    else { pos.y = damp(pos.y, sup, 22, dt); if (Math.abs(pos.y - sup) < 0.015) pos.y = sup; vel.y = 0; }
  }
  if (!vel._grounded) {
    vel.y -= 22 * dt;
    let ny = pos.y + vel.y * dt;
    const sup2 = supportAt(pos.x, Math.max(pos.y, ny), pos.z, r, Math.max(step, 0.2));
    if (vel.y <= 0 && ny <= sup2) { ny = sup2; vel.y = 0; vel._grounded = true; }
    pos.y = ny;
  }
  return sup;
}

/* ---------------- 导航网格 + A* ---------------- */
const NAV_N = 150, NAV_CS = 1.0, NAV_ORIGIN = -75;
const NAV_BLOCK_TAGS = new Set(['building', 'wall', 'tank', 'chimney', 'container', 'car', 'cover', 'crate', 'pallet', 'pillar', 'island', 'pump', 'bus']);
G.nav = { blocked: null, built: false };

function navIdx(ix, iz) { return iz * NAV_N + ix; }
function navCellOf(x, z) { return [clamp(Math.floor((x - NAV_ORIGIN) / NAV_CS), 0, NAV_N - 1), clamp(Math.floor((z - NAV_ORIGIN) / NAV_CS), 0, NAV_N - 1)]; }
function navCellCenter(ix, iz) { return [NAV_ORIGIN + (ix + 0.5) * NAV_CS, NAV_ORIGIN + (iz + 0.5) * NAV_CS]; }
function navFree(ix, iz) { return ix >= 0 && iz >= 0 && ix < NAV_N && iz < NAV_N && !G.nav.blocked[navIdx(ix, iz)]; }
function navWorldFree(x, z) { const [ix, iz] = navCellOf(x, z); return navFree(ix, iz); }

function buildNavGrid() {
  const blocked = new Uint8Array(NAV_N * NAV_N);
  const cols = G.colliders;
  for (let iz = 0; iz < NAV_N; iz++) {
    for (let ix = 0; ix < NAV_N; ix++) {
      const cx = NAV_ORIGIN + (ix + 0.5) * NAV_CS, cz = NAV_ORIGIN + (iz + 0.5) * NAV_CS;
      if (Math.abs(cx) > 71.8 || Math.abs(cz) > 71.8) { blocked[navIdx(ix, iz)] = 1; continue; }
      for (let i = 0; i < cols.length; i++) {
        const b = cols[i];
        if (!NAV_BLOCK_TAGS.has(b.userData.tag)) continue;
        if (b.max.y < 0.35 || b.min.y > 1.7) continue;
        if (cx + 0.42 > b.min.x && cx - 0.42 < b.max.x && cz + 0.42 > b.min.z && cz - 0.42 < b.max.z) { blocked[navIdx(ix, iz)] = 1; break; }
      }
    }
  }
  // 道路上的车辆残骸/路障已经通过碰撞体加入；小物件（灯杆、垃圾桶、消防栓）忽略
  G.nav.blocked = blocked; G.nav.built = true;
}

/* 最近的可通行格（螺旋搜索） */
function navNearestFree(ix, iz, maxR = 7) {
  if (navFree(ix, iz)) return [ix, iz];
  for (let r = 1; r <= maxR; r++) {
    let best = null, bd = 1e9;
    for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
      if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
      if (!navFree(ix + dx, iz + dz)) continue;
      const d = dx * dx + dz * dz; if (d < bd) { bd = d; best = [ix + dx, iz + dz]; }
    }
    if (best) return best;
  }
  return null;
}

/* 线段在导航网格上是否畅通（用于路径平滑） */
function navLineFree(x1, z1, x2, z2) {
  const d = dist2D(x1, z1, x2, z2); const n = Math.max(1, Math.ceil(d / 0.4));
  for (let i = 0; i <= n; i++) {
    const t = i / n; const x = lerp(x1, x2, t), z = lerp(z1, z2, t);
    const [ix, iz] = navCellOf(x, z);
    if (!navFree(ix, iz)) {
      // 允许起点 / 终点所在格本身被阻塞一点（贴墙）
      if (i === 0 || i === n) continue;
      return false;
    }
  }
  return true;
}

/* A* 寻路（8 邻域，二叉堆），返回世界坐标路点数组 [[x,z],...]；失败返回 null */
function findPath(sx, sz, tx, tz) {
  if (!G.nav.built) return null;
  const s0 = navCellOf(sx, sz), t0 = navCellOf(tx, tz);
  const s = navNearestFree(s0[0], s0[1], 5), t = navNearestFree(t0[0], t0[1], 8);
  if (!s || !t) return null;
  const start = navIdx(s[0], s[1]), goal = navIdx(t[0], t[1]);
  if (start === goal) return [[tx, tz]];
  const total = NAV_N * NAV_N;
  if (!_astarG) { _astarG = new Float32Array(total); _astarF = new Float32Array(total); _astarCame = new Int32Array(total); _astarState = new Uint8Array(total); _astarHeap = new Int32Array(total * 2 + 8); }
  const gS = _astarG, fS = _astarF, came = _astarCame, stS = _astarState, heap = _astarHeap;
  // 只清理用过的节点
  const touched = [];
  let heapN = 0;
  const push = (idx, f) => { let i = heapN++; heap[i] = idx; fS[idx] = f; while (i > 0) { const p = (i - 1) >> 1; if (fS[heap[p]] <= fS[heap[i]]) break; const tmp = heap[p]; heap[p] = heap[i]; heap[i] = tmp; i = p; } };
  const pop = () => {
    const top = heap[0]; heapN--; if (heapN > 0) { heap[0] = heap[heapN]; let i = 0; for (;;) { const l = i * 2 + 1, r = l + 1; let m = i; if (l < heapN && fS[heap[l]] < fS[heap[m]]) m = l; if (r < heapN && fS[heap[r]] < fS[heap[m]]) m = r; if (m === i) break; const tmp = heap[m]; heap[m] = heap[i]; heap[i] = tmp; i = m; } }
    return top;
  };
  const gx = t[0], gz = t[1];
  const heur = (ix, iz) => { const dx = Math.abs(ix - gx), dz = Math.abs(iz - gz); return (dx + dz) + (Math.SQRT2 - 2) * Math.min(dx, dz); };
  gS[start] = 0; came[start] = -1; stS[start] = 1; touched.push(start); push(start, heur(s[0], s[1]));
  let found = false, iter = 0;
  const dirs = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, 1.4142], [1, -1, 1.4142], [-1, 1, 1.4142], [-1, -1, 1.4142]];
  while (heapN > 0 && iter++ < 9000) {
    const cur = pop(); if (stS[cur] === 2) continue; stS[cur] = 2;
    if (cur === goal) { found = true; break; }
    const cx = cur % NAV_N, cz = (cur / NAV_N) | 0;
    for (let d = 0; d < 8; d++) {
      const nx = cx + dirs[d][0], nz = cz + dirs[d][1];
      if (nx < 0 || nz < 0 || nx >= NAV_N || nz >= NAV_N) continue;
      if (!navFree(nx, nz)) continue;
      if (d >= 4) { // 禁止贴角穿越
        if (!navFree(cx + dirs[d][0], cz) || !navFree(cx, cz + dirs[d][1])) continue;
      }
      const ni = navIdx(nx, nz), ng = gS[cur] + dirs[d][2];
      if (stS[ni] === 0) { came[ni] = cur; stS[ni] = 1; gS[ni] = ng; touched.push(ni); push(ni, ng + heur(nx, nz)); }
      else if (stS[ni] === 1 && ng < gS[ni]) { came[ni] = cur; gS[ni] = ng; push(ni, ng + heur(nx, nz)); }
    }
  }
  // 还原路径
  let path = null;
  if (found) {
    const cells = []; let c = goal, guard = 0;
    while (c !== -1 && guard++ < total) { cells.push(c); if (c === start) break; c = came[c]; }
    cells.reverse();
    path = cells.map((ci) => navCellCenter(ci % NAV_N, (ci / NAV_N) | 0));
  }
  for (let i = 0; i < touched.length; i++) { stS[touched[i]] = 0; gS[touched[i]] = 0; fS[touched[i]] = 0; came[touched[i]] = -1; }
  if (!path) return null;
  // 路径平滑（视线跳点）
  const out = []; let i = 0;
  while (i < path.length - 1) {
    let j = path.length - 1;
    for (; j > i + 1; j--) { if (navLineFree(path[i][0], path[i][1], path[j][0], path[j][1])) break; }
    out.push(path[j]); i = j;
  }
  if (out.length === 0) out.push(path[path.length - 1]);
  // 末端修正为实际目标点（若目标格通畅）
  if (navFree(t0[0], t0[1]) && navLineFree(out[out.length - 1][0], out[out.length - 1][1], tx, tz)) out[out.length - 1] = [tx, tz];
  return out;
}
let _astarG = null, _astarF = null, _astarCame = null, _astarState = null, _astarHeap = null;

/* 找一个离 (x,z) 半径 r 范围内的随机可通行点（用于侧闪 / 找掩体） */
function navRandomPointNear(x, z, rMin, rMax, tries = 14) {
  for (let i = 0; i < tries; i++) {
    const a = Math.random() * TAU, d = rand(rMin, rMax);
    const px = clamp(x + Math.cos(a) * d, -70, 70), pz = clamp(z + Math.sin(a) * d, -70, 70);
    if (navWorldFree(px, pz) && navLineFree(x, z, px, pz)) return [px, pz];
  }
  return null;
}
