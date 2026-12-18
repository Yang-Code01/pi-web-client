/* ============================================================
   08 · 武器系统：四把虚构枪械 / 第一人称武器层 / 动画 / 射击反馈
   ============================================================ */

/* 距离衰减：seg 为 [[距离, 倍率], ...] 分段线性 */
function falloffAt(seg, d) {
  if (d <= seg[0][0]) return seg[0][1];
  for (let i = 1; i < seg.length; i++) {
    if (d <= seg[i][0]) { const a = seg[i - 1], b = seg[i]; return lerp(a[1], b[1], (d - a[0]) / (b[0] - a[0])); }
  }
  return seg[seg.length - 1][1];
}

const AMMO_TYPES = {
  rifle: { name: '步枪弹', max: 240, pickup: 90 },
  smg: { name: '冲锋枪弹', max: 260, pickup: 100 },
  shell: { name: '霰弹', max: 56, pickup: 18 },
  dmr: { name: '精确步枪弹', max: 72, pickup: 18 },
};

/* 满配 M4A1 全息瞄具光轴参数（模型分划与开镜定位共用） */
const M4_SIGHT = { y: 0.108, z: -0.05, dist: 0.24 };

const WEAPON_DEFS = [
  {
    id: 'ar', name: 'M4A1', cls: '突击步枪', mode: '全自动', auto: true, sound: 'ar', ammo: 'rifle',
    suppressed: true, noiseRadius: 7, flashMul: 0.36,
    mag: 30, reserveStart: 150, rpm: 620, dmg: 27, headMul: 1.85, pellets: 1,
    falloff: [[0, 1], [26, 1], [62, 0.55], [115, 0.3]],
    spreadHip: 0.85, spreadAds: 0.1, spreadMove: 0.55, bloomPerShot: 0.24, bloomMax: 2.2, bloomRecover: 5.5,
    recoilPitch: 0.74, recoilYaw: 0.33, kick: 1.0, adsFov: 36, adsTime: 0.2, adsDist: M4_SIGHT.dist,
    reloadTime: 1.8, reloadEmptyTime: 2.2, switchTime: 0.5, sight: 'holo', sightY: M4_SIGHT.y, sightZ: M4_SIGHT.z,
    hip: [0.155, -0.135, -0.33, 0.015, 0.04, -0.03],
  },
  {
    id: 'smg', name: '幽蜂-9', cls: '冲锋枪', mode: '全自动', auto: true, sound: 'smg', ammo: 'smg',
    mag: 32, reserveStart: 160, rpm: 920, dmg: 19, headMul: 1.6, pellets: 1,
    falloff: [[0, 1], [16, 1], [38, 0.5], [80, 0.25]],
    spreadHip: 1.05, spreadAds: 0.22, spreadMove: 0.35, bloomPerShot: 0.17, bloomMax: 2.8, bloomRecover: 6.2,
    recoilPitch: 0.5, recoilYaw: 0.34, kick: 0.8, adsFov: 62, adsTime: 0.17, adsDist: 0.23,
    reloadTime: 1.8, reloadEmptyTime: 2.15, switchTime: 0.45, sight: 'holo', sightY: 0.098, sightZ: -0.045,
    hip: [0.152, -0.132, -0.30, 0.015, 0.045, -0.03],
  },
  {
    id: 'sg', name: '破门者-12', cls: '泵动霰弹枪', mode: '泵动 · 逐发装填', auto: false, sound: 'shotgun', ammo: 'shell',
    mag: 6, reserveStart: 30, rpm: 68, dmg: 13, headMul: 1.35, pellets: 9, pumpTime: 0.62,
    falloff: [[0, 1], [11, 1], [26, 0.45], [46, 0.14]],
    spreadHip: 3.5, spreadAds: 2.3, spreadMove: 0.4, bloomPerShot: 0.25, bloomMax: 1.2, bloomRecover: 3.0,
    recoilPitch: 3.0, recoilYaw: 0.9, kick: 2.0, adsFov: 66, adsTime: 0.22, adsDist: 0.40,
    reloadTime: 0.62, reloadEmptyTime: 0.62, switchTime: 0.62, sight: 'bead', sightY: 0.031, sightZ: -0.745,
    hip: [0.156, -0.132, -0.35, 0.015, 0.04, -0.03],
  },
  {
    id: 'dmr', name: '猎隼-M', cls: '精确射手步枪', mode: '半自动 · 开镜瞄准', auto: false, sound: 'dmr', ammo: 'dmr',
    mag: 12, reserveStart: 60, rpm: 240, dmg: 82, headMul: 2.3, pellets: 1,
    falloff: [[0, 1], [75, 1], [130, 0.72], [180, 0.55]],
    spreadHip: 2.6, spreadAds: 0.025, spreadMove: 0.9, bloomPerShot: 0.55, bloomMax: 2.0, bloomRecover: 4.2,
    recoilPitch: 2.2, recoilYaw: 0.5, kick: 1.65, adsFov: 19, adsTime: 0.28, adsDist: 0.15,
    reloadTime: 2.55, reloadEmptyTime: 2.9, switchTime: 0.7, sight: 'scope', sightY: 0.098, sightZ: 0.108,
    hip: [0.156, -0.14, -0.32, 0.015, 0.04, -0.03],
  },
];

/* ---------------- 第一人称武器模型材质 ---------------- */
const WMAT = {};
function buildWeaponMaterials() {
  const std = (o) => new THREE.MeshStandardMaterial(o);
  WMAT.metal = std({ color: 0x24272b, roughness: 0.4, metalness: 0.82 });
  WMAT.metal2 = std({ color: 0x3b3e43, roughness: 0.34, metalness: 0.88 });
  WMAT.polymer = std({ color: 0x131518, roughness: 0.66, metalness: 0.02 });
  WMAT.tan = std({ color: 0x6f5d46, roughness: 0.72, metalness: 0.04 });
  WMAT.fde = std({ color: 0x8a7355, roughness: 0.7, metalness: 0.06 });
  WMAT.lightLens = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.2, 2.0, 1.62), fog: false });
  WMAT.laserLens = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.8, 0.16, 0.1), fog: false });
  WMAT.wood = std({ color: 0x7a5638, roughness: 0.58, metalness: 0.02, map: TEX.wood.map, normalMap: TEX.wood.normalMap });
  WMAT.glove = std({ color: 0x2c2a27, roughness: 0.9, metalness: 0.0, map: TEX.burlap.map, normalMap: TEX.burlap.normalMap });
  WMAT.sleeve = std({ color: 0x5c5a45, roughness: 0.95, metalness: 0.0, map: TEX.burlap.map, normalMap: TEX.burlap.normalMap });
  WMAT.brass = std({ color: 0xb98a45, roughness: 0.3, metalness: 0.9 });
  WMAT.shellRed = std({ color: 0x9d2f25, roughness: 0.55, metalness: 0.05 });
  WMAT.black = std({ color: 0x07080a, roughness: 0.5, metalness: 0.2 });
  WMAT.lens = new THREE.MeshStandardMaterial({ color: 0x1a2a33, roughness: 0.06, metalness: 0.6, transparent: true, opacity: 0.32, depthWrite: false });
  WMAT.reticle = new THREE.MeshBasicMaterial({ color: new THREE.Color(3.2, 0.22, 0.12), fog: false });
  WMAT.holoRing = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.0, 0.14, 0.1), transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
}

function vmBox(parent, mat, w, h, d, x, y, z, o = {}) {
  const r = o.r ?? 0.004;
  const rr = Math.max(0.0008, Math.min(r, w / 2 - 0.0004, h / 2 - 0.0004, d / 2 - 0.0004));
  const g = new RoundedBoxGeometry(w, h, d, o.seg ?? 2, rr);
  const m = new THREE.Mesh(g, mat); m.position.set(x, y, z); m.rotation.set(o.rx || 0, o.ry || 0, o.rz || 0, 'YXZ');
  parent.add(m); return m;
}
function vmCyl(parent, mat, rt, rb, len, x, y, z, o = {}) {
  const g = new THREE.CylinderGeometry(rt, rb, len, o.seg || 14, 1, false);
  const m = new THREE.Mesh(g, mat); m.position.set(x, y, z);
  m.rotation.set((o.rx ?? 0) + (o.axis === 'y' ? 0 : PI / 2), o.ry || 0, o.rz || 0, 'YXZ');
  parent.add(m); return m;
}
function vmLimb(parent, mat, a, b, w, d) {
  const A = new THREE.Vector3(a[0], a[1], a[2]), B = new THREE.Vector3(b[0], b[1], b[2]);
  const len = A.distanceTo(B);
  const m = vmBox(parent, mat, w, d, len, 0, 0, 0, { r: Math.min(w, d) * 0.24, seg: 2 });
  m.position.copy(A).add(B).multiplyScalar(0.5);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), B.clone().sub(A).normalize());
  return m;
}
/* 顶部皮卡汀尼导轨（带齿） */
function vmRail(parent, mat, z0, z1, y, w = 0.024) {
  const len = Math.abs(z1 - z0), zc = (z0 + z1) / 2;
  vmBox(parent, mat, w, 0.012, len, 0, y, zc, { r: 0.002 });
  const n = Math.floor(len / 0.032);
  for (let i = 0; i < n; i++) vmBox(parent, mat, w * 0.9, 0.007, 0.014, 0, y + 0.009, z0 - (i + 0.5) * (len / n), { r: 0.0015, seg: 1 });
}
/* 朝任意方向的皮卡汀尼导轨：rotZ=0 朝上、-PI/2 朝右、PI/2 朝左、PI 朝下 */
function vmRailZ(parent, mat, z0, z1, x, y, rotZ, w = 0.024) {
  const grp = new THREE.Group(); grp.position.set(x, y, 0); grp.rotation.z = rotZ; parent.add(grp);
  vmRail(grp, mat, z0, z1, 0, w);
  return grp;
}
/* 把同材质的静态网格合并成一个：非索引、只留 position / normal / uv（子 Group 递归处理，用于减少武器层 draw call） */
function vmCompactGroup(grp) {
  const buckets = new Map(); const rest = [];
  for (const ch of grp.children.slice()) {
    if (ch.isMesh && !ch.children.length) {
      let arr = buckets.get(ch.material);
      if (!arr) { arr = []; buckets.set(ch.material, arr); }
      arr.push(ch);
    } else rest.push(ch);
  }
  for (const [mat, list] of buckets) {
    if (list.length < 2) { list[0].updateMatrix(); continue; }
    const geos = [];
    for (const m of list) {
      m.updateMatrix();
      const g2 = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
      g2.applyMatrix4(m.matrix);
      for (const name of Object.keys(g2.attributes)) if (name !== 'position' && name !== 'normal' && name !== 'uv') g2.deleteAttribute(name);
      const cnt = g2.attributes.position.count;
      if (!g2.attributes.normal) g2.computeVertexNormals();
      if (!g2.attributes.uv) g2.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(cnt * 2), 2));
      geos.push(g2);
    }
    const merged = mergeGeometries(geos, false);
    if (merged) {
      for (const m of list) { grp.remove(m); if (m.geometry.dispose) m.geometry.dispose(); }
      const mm = new THREE.Mesh(merged, mat); mm.frustumCulled = false; grp.add(mm);
    }
    for (const gg of geos) gg.dispose();
  }
  for (const ch of rest) if (ch.children.length) vmCompactGroup(ch);
}
/* 护木散热孔（两侧凹槽） */
function vmVents(parent, mat, zs, y, hw, h = 0.016, d = 0.04) {
  for (const z of zs) for (const s of [-1, 1]) vmBox(parent, mat, 0.004, h, d, s * hw, y, z, { r: 0.001, seg: 1 });
}
/* 戴手套的手：掌 + 指节 + 拇指 */
function vmHand(parent, x, y, z, o = {}) {
  const g = new THREE.Group(); g.position.set(x, y, z); g.rotation.set(o.rx || 0, o.ry || 0, o.rz || 0, 'YXZ'); parent.add(g);
  vmBox(g, WMAT.glove, 0.05, 0.062, 0.082, 0, 0, 0, { r: 0.018, seg: 2 });
  for (let i = 0; i < 4; i++) vmBox(g, WMAT.glove, 0.046, 0.021, 0.03, 0, -0.012 + i * 0.0, -0.045 - 0.002, { r: 0.009, seg: 1, rx: -0.85, rz: (i - 1.5) * 0.05 });
  vmBox(g, WMAT.glove, 0.026, 0.026, 0.045, o.thumbSide ?? -0.032, 0.022, -0.012, { r: 0.01, seg: 1, rx: 0.3, rz: 0.35 });
  vmBox(g, WMAT.black, 0.044, 0.014, 0.03, 0, 0.028, 0.012, { r: 0.006, seg: 1 });
  return g;
}
function vmArms(g, rightHand, leftHand, rightElbow, leftElbow, leftParent) {
  // 右手 + 右前臂
  vmHand(g, rightHand[0], rightHand[1], rightHand[2], { rx: -0.35, rz: 0.18 });
  const rs = rightHand, re = rightElbow;
  vmLimb(g, WMAT.glove, [rs[0] + 0.005, rs[1] - 0.035, rs[2] + 0.045], [rtx(rs, re, 0.22), rty(rs, re, 0.22), rtz(rs, re, 0.22)], 0.058, 0.052);
  vmLimb(g, WMAT.sleeve, [rtx(rs, re, 0.2), rty(rs, re, 0.2), rtz(rs, re, 0.2)], re, 0.088, 0.082);
  vmBox(g, WMAT.black, 0.093, 0.087, 0.03, rtx(rs, re, 0.27), rty(rs, re, 0.27), rtz(rs, re, 0.27), { r: 0.01, seg: 1, rx: Math.atan2(rs[1] - re[1], Math.hypot(rs[0] - re[0], rs[2] - re[2])) });
  // 左手 + 左前臂（挂在 leftParent 上，随泵动护木移动）
  const lp = leftParent || g;
  vmHand(lp, leftHand[0], leftHand[1], leftHand[2], { rx: 0.22, ry: 0.25, rz: -0.3, thumbSide: 0.03 });
  const ls = leftHand, le = leftElbow;
  vmLimb(lp, WMAT.glove, [ls[0] - 0.01, ls[1] - 0.04, ls[2] + 0.035], [ltx(ls, le, 0.2), lty(ls, le, 0.2), ltz(ls, le, 0.2)], 0.056, 0.05);
  vmLimb(lp, WMAT.sleeve, [ltx(ls, le, 0.18), lty(ls, le, 0.18), ltz(ls, le, 0.18)], le, 0.086, 0.08);
}
const rtx = (a, b, k) => a[0] + (b[0] - a[0]) * k;
const rty = (a, b, k) => a[1] + (b[1] - a[1]) * k;
const rtz = (a, b, k) => a[2] + (b[2] - a[2]) * k;
const ltx = rtx, lty = rty, ltz = rtz;

/* ---------------- 四把枪的模型 ---------------- */
/* ---------- 第一把：满配 M4A1 ----------
   配件：消音器 / 四面皮卡汀尼导轨护木（FDE）/ 垂直前握把 / EOTech 式全息镜 /
   侧翻倍率镜（翻到右侧不挡光路）/ PEQ-15 激光照明盒 / 左导轨激光指示器 / 右导轨战术枪灯 /
   M4 伸缩托（FDE）/ 30 发弯弹匣 + 快拔拉片 / 打开的防尘盖 + 抛壳挡板 + 辅助推机柄 + 空仓挂机 */
function buildGunM4() {
  const g = new THREE.Group(); const M = WMAT;
  const YC = M4_SIGHT.y, ZC = M4_SIGHT.z;

  /* —— 上 / 下机匣、弹匣井与操作件 —— */
  vmBox(g, M.metal, 0.052, 0.062, 0.30, 0, -0.004, -0.03, { r: 0.007, seg: 2 });
  vmBox(g, M.metal2, 0.044, 0.012, 0.295, 0, 0.028, -0.03, { r: 0.003 });
  vmBox(g, M.metal, 0.050, 0.046, 0.205, 0, -0.056, -0.045, { r: 0.006 });
  vmBox(g, M.metal, 0.052, 0.060, 0.088, 0, -0.070, -0.116, { r: 0.007 });
  vmBox(g, M.metal2, 0.057, 0.012, 0.094, 0, -0.097, -0.118, { r: 0.004 });
  for (const rx of [-0.013, 0, 0.013]) vmBox(g, M.black, 0.006, 0.034, 0.004, rx, -0.070, -0.161, { r: 0.001, seg: 1 });
  for (const s of [-1, 1]) {
    vmBox(g, M.metal2, 0.004, 0.016, 0.05, s * 0.0255, -0.056, -0.012, { r: 0.002, seg: 1 });
    vmBox(g, M.metal2, 0.004, 0.016, 0.034, s * 0.0255, -0.056, 0.052, { r: 0.002, seg: 1 });
  }
  // 前铰链销 / 后分解销
  vmCyl(g, M.metal2, 0.0065, 0.0065, 0.056, 0, -0.032, -0.168, { seg: 10, rz: PI / 2 });
  vmCyl(g, M.metal2, 0.0065, 0.0065, 0.056, 0, -0.036, 0.060, { seg: 10, rz: PI / 2 });
  // 空仓挂机（左）
  vmBox(g, M.metal2, 0.006, 0.026, 0.012, -0.0295, -0.05, -0.066, { r: 0.002 });
  vmBox(g, M.metal, 0.008, 0.022, 0.016, -0.035, -0.036, -0.07, { r: 0.003, rz: 0.25 });
  // 弹匣释放钮（右）
  vmCyl(g, M.metal2, 0.0075, 0.0075, 0.010, 0.031, -0.060, -0.078, { seg: 10, rz: PI / 2 });
  vmCyl(g, M.black, 0.0105, 0.0105, 0.004, 0.0275, -0.060, -0.078, { seg: 10, rz: PI / 2 });
  // 快慢机（左）
  vmCyl(g, M.metal2, 0.009, 0.009, 0.012, -0.028, -0.048, 0.026, { seg: 10, rz: PI / 2 });
  vmBox(g, M.black, 0.006, 0.007, 0.032, -0.036, -0.048, 0.013, { r: 0.002, rx: -0.2 });
  vmBox(g, M.metal2, 0.005, 0.009, 0.009, -0.037, -0.048, 0.030, { r: 0.0015 });
  // 扳机护圈 / 扳机
  vmBox(g, M.metal, 0.010, 0.006, 0.074, 0, -0.104, -0.004, { r: 0.002 });
  vmBox(g, M.metal, 0.010, 0.030, 0.007, 0, -0.092, -0.040, { r: 0.002 });
  vmBox(g, M.metal2, 0.007, 0.026, 0.006, 0, -0.086, -0.006, { r: 0.002, rx: 0.35 });
  // 握把（底盖 + 背部防滑纹）
  vmBox(g, M.polymer, 0.034, 0.115, 0.052, 0, -0.140, 0.062, { r: 0.012, rx: -0.32, seg: 2 });
  vmBox(g, M.polymer, 0.030, 0.024, 0.060, 0, -0.090, 0.032, { r: 0.008, rx: -0.32 });
  for (let i = 0; i < 5; i++) vmBox(g, M.black, 0.036, 0.006, 0.030, 0, -0.114 - i * 0.017, 0.042 + i * 0.0055, { r: 0.0015, seg: 1, rx: -0.32 });
  vmBox(g, M.black, 0.034, 0.010, 0.038, 0, -0.199, 0.083, { r: 0.006, rx: -0.32 });

  /* —— 枪托：锁紧螺母 + 缓冲管 + M4 伸缩托（FDE）+ 橡胶托底 —— */
  vmCyl(g, M.metal2, 0.021, 0.021, 0.018, 0, -0.012, 0.137, { seg: 10 });
  vmBox(g, M.metal2, 0.042, 0.062, 0.008, 0, -0.014, 0.126, { r: 0.004 });
  vmCyl(g, M.metal2, 0.0155, 0.0155, 0.245, 0, -0.008, 0.255, { seg: 12 });
  for (let i = 0; i < 5; i++) vmBox(g, M.black, 0.010, 0.004, 0.014, 0, -0.025, 0.19 + i * 0.034, { r: 0.0015, seg: 1 });
  vmBox(g, M.fde, 0.046, 0.086, 0.15, 0, -0.024, 0.312, { r: 0.014, seg: 2 });
  vmBox(g, M.fde, 0.040, 0.016, 0.112, 0, 0.026, 0.312, { r: 0.006 });
  vmBox(g, M.fde, 0.026, 0.036, 0.07, 0, -0.016, 0.245, { r: 0.01 });
  vmBox(g, M.fde, 0.016, 0.014, 0.074, 0, -0.072, 0.262, { r: 0.005 });
  vmBox(g, M.black, 0.050, 0.112, 0.022, 0, -0.022, 0.398, { r: 0.01, seg: 2 });
  for (let i = 0; i < 4; i++) vmBox(g, M.metal2, 0.052, 0.008, 0.006, 0, -0.060 + i * 0.024, 0.4095, { r: 0.002, seg: 1 });
  vmCyl(g, M.metal2, 0.008, 0.008, 0.010, 0.024, 0.004, 0.365, { seg: 10, rz: PI / 2 });
  vmBox(g, M.metal2, 0.010, 0.022, 0.010, -0.03, -0.01, 0.34, { r: 0.003 });

  /* —— 抛壳窗 / 打开的防尘盖 / 黄铜偏转器 / 辅助推机柄 —— */
  vmBox(g, M.metal2, 0.006, 0.030, 0.062, 0.0265, 0.006, -0.036, { r: 0.002 });
  vmBox(g, M.black, 0.005, 0.032, 0.060, 0.030, -0.014, -0.036, { r: 0.002, rz: -0.55 });
  vmCyl(g, M.metal2, 0.0025, 0.0025, 0.03, 0.036, -0.020, -0.036, { seg: 6 });
  vmBox(g, M.metal, 0.018, 0.024, 0.030, 0.031, 0.012, 0.006, { r: 0.005, rz: -0.5 });
  vmCyl(g, M.metal, 0.008, 0.008, 0.038, 0.030, 0.000, 0.050, { seg: 10 });
  vmCyl(g, M.metal2, 0.0105, 0.0105, 0.014, 0.030, 0.000, 0.070, { seg: 10 });
  for (let i = 0; i < 3; i++) vmCyl(g, M.black, 0.011, 0.011, 0.002, 0.030, 0.000, 0.064 + i * 0.005, { seg: 10 });
  // 机匣顶导轨 + 折叠后照门（BUIS）
  vmRail(g, M.metal2, 0.115, -0.192, 0.038, 0.024);
  vmBox(g, M.metal, 0.030, 0.008, 0.036, 0, 0.054, 0.086, { r: 0.003 });
  vmBox(g, M.metal2, 0.026, 0.007, 0.046, 0, 0.061, 0.090, { r: 0.003 });
  { const ap = new THREE.Mesh(new THREE.TorusGeometry(0.008, 0.002, 6, 16), M.metal2); ap.rotation.x = -PI / 2; ap.position.set(0, 0.066, 0.094); g.add(ap); }

  /* —— 拉机柄（空仓换弹时随枪机后拉）—— */
  const bolt = new THREE.Group(); bolt.position.set(0, 0.036, 0.100); g.add(bolt);
  vmBox(bolt, M.metal2, 0.050, 0.010, 0.014, 0, 0.004, 0.012, { r: 0.003 });
  for (const s of [-1, 1]) vmBox(bolt, M.metal, 0.014, 0.011, 0.024, s * 0.038, 0.004, 0.008, { r: 0.003 });
  vmBox(bolt, M.black, 0.018, 0.007, 0.018, -0.052, 0.002, 0.004, { r: 0.002 });
  vmBox(bolt, M.metal2, 0.008, 0.022, 0.052, 0.027, -0.030, -0.136, { r: 0.002 });

  /* —— 护木（FDE 主体 + 四面导轨 + 散热槽 + 螺钉）—— */
  vmBox(g, M.fde, 0.050, 0.052, 0.265, 0, 0.004, -0.332, { r: 0.008, seg: 2 });
  vmCyl(g, M.metal2, 0.028, 0.028, 0.020, 0, 0.004, -0.198, { seg: 12 });
  vmCyl(g, M.metal2, 0.026, 0.025, 0.014, 0, 0.004, -0.468, { seg: 12 });
  vmRail(g, M.metal2, -0.200, -0.470, 0.036, 0.024);
  vmRailZ(g, M.metal2, -0.212, -0.462, 0.025, 0.002, -PI / 2);
  vmRailZ(g, M.metal2, -0.212, -0.462, -0.025, 0.002, PI / 2);
  vmRailZ(g, M.metal2, -0.212, -0.462, 0, -0.022, PI);
  vmVents(g, M.black, [-0.238, -0.298, -0.358, -0.418], -0.015, 0.0245, 0.013, 0.036);
  for (const z of [-0.205, -0.462]) for (const s of [-1, 1]) vmCyl(g, M.black, 0.0035, 0.0035, 0.004, s * 0.020, -0.020, z, { seg: 8 });

  /* —— 顶部前段：PEQ-15 激光照明盒（FDE）+ 压力开关线 + 折叠前准星 —— */
  vmBox(g, M.fde, 0.036, 0.022, 0.078, 0, 0.064, -0.395, { r: 0.005, seg: 2 });
  vmBox(g, M.metal2, 0.040, 0.008, 0.084, 0, 0.051, -0.395, { r: 0.003 });
  vmBox(g, M.polymer, 0.030, 0.014, 0.036, 0, 0.050, -0.438, { r: 0.005 });
  vmCyl(g, M.lens, 0.0115, 0.0115, 0.006, -0.008, 0.066, -0.4355, { seg: 14 });
  vmCyl(g, M.black, 0.0125, 0.0125, 0.004, -0.008, 0.066, -0.4325, { seg: 14 });
  vmCyl(g, M.laserLens, 0.0055, 0.0055, 0.006, 0.009, 0.061, -0.4355, { seg: 10 });
  vmCyl(g, M.metal2, 0.008, 0.008, 0.008, 0, 0.078, -0.385, { seg: 10, axis: 'y' });
  vmBox(g, M.black, 0.014, 0.006, 0.022, -0.014, 0.076, -0.410, { r: 0.002 });
  vmBox(g, M.black, 0.005, 0.020, 0.030, -0.026, 0.052, -0.360, { r: 0.002, rz: 0.5 });
  vmBox(g, M.black, 0.006, 0.020, 0.055, -0.032, 0.020, -0.335, { r: 0.002, rx: 0.9 });
  vmBox(g, M.black, 0.008, 0.016, 0.040, -0.033, 0.000, -0.290, { r: 0.003 });
  vmBox(g, M.metal, 0.028, 0.008, 0.024, 0, 0.052, -0.455, { r: 0.003 });
  vmBox(g, M.metal2, 0.020, 0.008, 0.036, 0, 0.060, -0.450, { r: 0.003, rx: 0.06 });

  /* —— 左导轨：激光指示器（金属盒 + 红色发射窗 + 调节旋钮）—— */
  vmBox(g, M.metal, 0.026, 0.030, 0.064, -0.043, 0.002, -0.405, { r: 0.005 });
  vmBox(g, M.metal2, 0.010, 0.036, 0.072, -0.031, 0.002, -0.405, { r: 0.003 });
  vmCyl(g, M.laserLens, 0.006, 0.006, 0.006, -0.043, 0.006, -0.4385, { seg: 10 });
  vmCyl(g, M.black, 0.008, 0.008, 0.006, -0.043, -0.006, -0.4385, { seg: 10 });
  vmBox(g, M.fde, 0.012, 0.006, 0.022, -0.048, 0.019, -0.392, { r: 0.002 });

  /* —— 右导轨：战术枪灯（FDE 筒身 + 金属攻击头 + 尾盖 + 常亮暖白灯珠）—— */
  vmBox(g, M.metal2, 0.012, 0.026, 0.040, 0.031, 0.002, -0.405, { r: 0.003 });
  vmCyl(g, M.fde, 0.0155, 0.0155, 0.088, 0.050, 0.002, -0.402, { seg: 14 });
  vmCyl(g, M.metal, 0.0195, 0.0195, 0.024, 0.050, 0.002, -0.452, { seg: 14 });
  vmCyl(g, M.black, 0.0165, 0.0165, 0.016, 0.050, 0.002, -0.350, { seg: 14 });
  for (let i = 0; i < 3; i++) vmCyl(g, M.black, 0.0175, 0.0175, 0.005, 0.050, 0.002, -0.430 + i * 0.012, { seg: 14 });
  vmCyl(g, M.lightLens, 0.0165, 0.0165, 0.004, 0.050, 0.002, -0.4615, { seg: 14 });
  { const gl = new THREE.Mesh(new THREE.TorusGeometry(0.0195, 0.0016, 6, 20), M.lightLens); gl.position.set(0.050, 0.002, -0.464); g.add(gl); }

  /* —— 底部导轨：垂直前握把（FDE 主体 + 防滑环 + 底盖）—— */
  vmBox(g, M.metal2, 0.034, 0.014, 0.042, 0, -0.036, -0.315, { r: 0.004 });
  vmCyl(g, M.fde, 0.019, 0.016, 0.090, 0, -0.086, -0.315, { seg: 12, axis: 'y' });
  for (let i = 0; i < 3; i++) vmCyl(g, M.black, 0.0195, 0.0195, 0.006, 0, -0.062 - i * 0.024, -0.315, { seg: 12, axis: 'y' });
  vmCyl(g, M.black, 0.020, 0.018, 0.012, 0, -0.135, -0.315, { seg: 12, axis: 'y' });

  /* —— 枪管 / 导气箍 / 导气管 / 枪口螺纹 —— */
  vmCyl(g, M.metal2, 0.0105, 0.0105, 0.39, 0, 0.0, -0.655, { seg: 12 });
  vmBox(g, M.metal, 0.024, 0.038, 0.026, 0, 0.008, -0.565, { r: 0.004 });
  vmBox(g, M.metal2, 0.020, 0.020, 0.020, 0, -0.002, -0.565, { r: 0.005 });
  vmCyl(g, M.metal2, 0.0035, 0.0035, 0.36, 0, 0.019, -0.375, { seg: 6 });
  vmCyl(g, M.black, 0.0118, 0.0118, 0.036, 0, 0.0, -0.862, { seg: 10 });

  /* —— 消音器：锁环 + 筒身 + FDE 隔热套 + 箍带 + 挡板环 + 尾盖 —— */
  vmCyl(g, M.metal2, 0.0245, 0.0245, 0.020, 0, 0.0, -0.872, { seg: 14 });
  vmCyl(g, M.metal, 0.0225, 0.0225, 0.146, 0, 0.0, -0.951, { seg: 16 });
  vmCyl(g, M.fde, 0.0240, 0.0240, 0.056, 0, 0.0, -0.952, { seg: 14 });
  vmCyl(g, M.black, 0.0248, 0.0248, 0.007, 0, 0.0, -0.976, { seg: 14 });
  vmCyl(g, M.black, 0.0248, 0.0248, 0.007, 0, 0.0, -0.928, { seg: 14 });
  for (let i = 0; i < 3; i++) vmCyl(g, M.metal2, 0.0236, 0.0236, 0.006, 0, 0.0, -0.995 - i * 0.010, { seg: 14 });
  vmCyl(g, M.metal2, 0.0242, 0.0242, 0.012, 0, 0.0, -1.024, { seg: 16 });
  vmCyl(g, M.black, 0.009, 0.009, 0.004, 0, 0.0, -1.0315, { seg: 10 });

  /* —— 全息镜（EOTech 风格）：底座 + 护罩 + 镜片 + 环形分划（分划中心正好在 YC/ZC）—— */
  vmBox(g, M.metal, 0.046, 0.013, 0.080, 0, 0.057, -0.055, { r: 0.004 });
  for (const s of [-1, 1]) vmCyl(g, M.metal2, 0.0085, 0.0085, 0.010, s * 0.028, 0.055, -0.030, { seg: 8, rz: PI / 2 });
  vmCyl(g, M.metal2, 0.0055, 0.0055, 0.060, 0, 0.050, -0.082, { seg: 8, rz: PI / 2 });
  vmBox(g, M.metal2, 0.058, 0.012, 0.088, 0, 0.070, -0.052, { r: 0.004 });
  vmBox(g, M.metal, 0.052, 0.020, 0.028, 0, 0.070, -0.095, { r: 0.007 });
  for (const s of [-1, 1]) vmBox(g, M.metal, 0.008, 0.060, 0.070, s * 0.028, YC, -0.060, { r: 0.003 });
  vmBox(g, M.metal, 0.064, 0.009, 0.080, 0, YC + 0.031, -0.060, { r: 0.004 });
  vmBox(g, M.metal, 0.062, 0.010, 0.012, 0, YC - 0.028, -0.024, { r: 0.003 });
  for (const s of [-1, 1]) vmBox(g, M.metal, 0.008, 0.020, 0.022, s * 0.028, YC + 0.019, -0.102, { r: 0.003 });
  vmBox(g, M.metal, 0.064, 0.008, 0.020, 0, YC + 0.033, -0.101, { r: 0.003 });
  vmBox(g, M.polymer, 0.008, 0.010, 0.014, -0.034, YC - 0.018, -0.038, { r: 0.003 });
  vmBox(g, M.polymer, 0.008, 0.010, 0.014, -0.034, YC - 0.004, -0.038, { r: 0.003 });
  { const lens = new THREE.Mesh(new THREE.PlaneGeometry(0.048, 0.052), M.lens); lens.position.set(0, YC, -0.054); g.add(lens); }
  { const ring = new THREE.Mesh(new THREE.TorusGeometry(0.0135, 0.0011, 6, 32), M.reticle); ring.position.set(0, YC, ZC); g.add(ring); }
  { const dot = new THREE.Mesh(new THREE.CircleGeometry(0.0019, 12), M.reticle); dot.position.set(0, YC, ZC + 0.0005); g.add(dot); }
  for (const [dx, dy] of [[0.0135, 0], [-0.0135, 0], [0, 0.0135], [0, -0.0135]]) {
    const tk = new THREE.Mesh(new THREE.PlaneGeometry(dx ? 0.006 : 0.0015, dx ? 0.0015 : 0.006), M.reticle);
    tk.position.set(dx, YC + dy, ZC + 0.0008); g.add(tk);
  }

  /* —— 侧翻倍率镜：底座 / 铰链臂（静止）+ 镜筒组（开镜时绕铰链向右翻开，不挡全息光路）—— */
  vmBox(g, M.metal2, 0.030, 0.012, 0.070, 0.006, 0.056, 0.020, { r: 0.003 });
  vmBox(g, M.metal, 0.038, 0.020, 0.046, 0.030, 0.064, 0.022, { r: 0.006 });
  vmCyl(g, M.metal, 0.008, 0.008, 0.062, 0.026, 0.064, 0.014, { seg: 10 });
  vmCyl(g, M.black, 0.010, 0.010, 0.010, 0.062, 0.064, 0.014, { seg: 10, rz: PI / 2 });
  vmLimb(g, M.metal, [0.034, 0.068, 0.018], [0.050, 0.088, 0.036], 0.018, 0.016);
  const scope = new THREE.Group(); scope.position.set(0.050, YC, 0.022); g.add(scope);
  vmCyl(scope, M.metal2, 0.0195, 0.0195, 0.022, 0.012, 0, -0.018, { seg: 16 });          // 物镜罩（前）
  vmCyl(scope, M.fde, 0.0162, 0.0162, 0.070, 0.012, 0, 0.016, { seg: 16 });                // 筒身（FDE）
  for (let i = 0; i < 2; i++) vmCyl(scope, M.black, 0.0170, 0.0170, 0.006, 0.012, 0, 0.004 + i * 0.010, { seg: 16 }); // 防滑箍带
  vmCyl(scope, M.metal2, 0.0182, 0.0182, 0.024, 0.012, 0, 0.054, { seg: 16 });           // 目镜座
  vmCyl(scope, M.black, 0.0188, 0.0188, 0.007, 0.012, 0, 0.065, { seg: 16 });             // 橡胶目镜圈
  vmCyl(scope, M.black, 0.0062, 0.0062, 0.012, 0.012, 0.019, 0.016, { seg: 10, axis: 'y' }); // 顶部调节旋钮
  vmCyl(scope, M.black, 0.0060, 0.0060, 0.010, 0.031, 0, 0.016, { seg: 10, rz: PI / 2 });   // 右侧调节旋钮
  { const gl = new THREE.Mesh(new THREE.CircleGeometry(0.0148, 20), M.lens); gl.position.set(0.0132, 0, 0.0693); scope.add(gl); } // 目镜玻璃
  { const gl = new THREE.Mesh(new THREE.CircleGeometry(0.0158, 20), M.lens); gl.position.set(0.0132, 0, -0.0293); gl.rotation.y = PI; scope.add(gl); } // 物镜玻璃
  vmCyl(scope, M.metal2, 0.0075, 0.0075, 0.012, -0.004, 0, 0.006, { seg: 10 });            // 铰链筒

  /* —— 30 发弯弹匣（五段弧 + 侧面加强筋 + 快拔底片）—— */
  const mag = new THREE.Group(); mag.position.set(0, -0.088, -0.118); g.add(mag);
  {
    let jy = 0, jz = 0;
    for (let k = 0; k < 5; k++) {
      const a = 0.07 + k * 0.095, h = 0.034;
      const dy = -Math.cos(a) * h, dz = -Math.sin(a) * h;
      const cy = jy + dy / 2, cz = jz + dz / 2;
      vmBox(mag, M.metal2, 0.028, h + 0.004, 0.060, 0, cy, cz, { r: 0.004, rx: a, seg: 2 });
      vmBox(mag, M.metal, 0.031, 0.007, 0.050, 0, cy - Math.cos(a) * 0.007, cz - Math.sin(a) * 0.007, { r: 0.002, rx: a });
      vmBox(mag, M.black, 0.0315, 0.009, 0.020, 0, cy, cz, { r: 0.002, rx: a });
      jy += dy; jz += dz;
    }
    const aEnd = 0.07 + 5 * 0.095;
    vmBox(mag, M.black, 0.034, 0.012, 0.070, 0, jy + 0.002, jz - 0.002, { r: 0.003, rx: aEnd });
    vmBox(mag, M.fde, 0.022, 0.009, 0.026, 0, jy - 0.003, jz - 0.042, { r: 0.003, rx: aEnd });
  }

  /* —— 戴手套的双手与手臂：右手握把、左手握垂直前握把 —— */
  vmArms(g, [0.012, -0.166, 0.078], [-0.004, -0.112, -0.312], [0.2, -0.36, 0.42], [-0.24, -0.34, 0.03]);

  // 同材质静态网格合并（大幅减少 draw call；mag / bolt 保留独立以便动画）
  vmCompactGroup(g);
  const muzzle = new THREE.Object3D(); muzzle.position.set(0, 0, -1.034); g.add(muzzle);
  const eject = new THREE.Object3D(); eject.position.set(0.040, 0.016, -0.030); g.add(eject);
  return { group: g, muzzle, eject, parts: { mag, bolt, magBase: mag.position.clone(), boltBase: bolt.position.clone(), magScope: scope, magScopeBase: scope.position.clone() } };
}

function buildGunSMG() {
  const g = new THREE.Group(); const M = WMAT;
  vmBox(g, M.metal, 0.05, 0.07, 0.27, 0, -0.012, -0.015, { r: 0.008 });
  vmBox(g, M.metal2, 0.054, 0.018, 0.16, 0, 0.018, -0.05, { r: 0.004 });
  vmBox(g, M.metal, 0.046, 0.045, 0.17, 0, -0.06, -0.04, { r: 0.008 });
  vmBox(g, M.polymer, 0.05, 0.05, 0.14, 0, -0.002, -0.24, { r: 0.012 });
  for (const z of [-0.2, -0.235, -0.27]) for (const s of [-1, 1]) vmCyl(g, M.black, 0.007, 0.007, 0.004, s * 0.025, 0.0, z, { seg: 8, rz: PI / 2 });
  // 垂直前握把
  vmBox(g, M.polymer, 0.032, 0.085, 0.036, 0, -0.068, -0.245, { r: 0.011, rx: 0.12 });
  for (let i = 0; i < 3; i++) vmBox(g, M.black, 0.034, 0.006, 0.038, 0, -0.045 - i * 0.02, -0.243 + i * 0.0024, { r: 0.002, seg: 1, rx: 0.12 });
  vmRail(g, M.metal2, 0.1, -0.33, 0.036);
  // 枪管 + 螺纹帽
  vmCyl(g, M.metal2, 0.01, 0.01, 0.16, 0, 0, -0.39, { seg: 12 });
  vmCyl(g, M.metal, 0.017, 0.016, 0.06, 0, 0, -0.47, { seg: 10 });
  vmBox(g, M.metal, 0.026, 0.036, 0.028, 0, 0, -0.335, { r: 0.005 });
  // 直弹匣
  const mag = new THREE.Group(); mag.position.set(0, -0.085, -0.05); g.add(mag);
  vmBox(mag, M.metal2, 0.027, 0.2, 0.048, 0, -0.098, 0, { r: 0.005, rx: 0.05 });
  vmBox(mag, M.black, 0.03, 0.012, 0.052, 0, -0.198, -0.005, { r: 0.003, rx: 0.05 });
  for (let i = 0; i < 3; i++) vmBox(mag, M.metal, 0.03, 0.007, 0.04, 0, -0.06 - i * 0.045, 0.001 + i * 0.002, { r: 0.001, seg: 1, rx: 0.05 });
  // 扳机 + 握把
  vmBox(g, M.metal, 0.011, 0.007, 0.075, 0, -0.1, -0.0, { r: 0.002 });
  vmBox(g, M.metal2, 0.011, 0.024, 0.008, 0, -0.088, 0.004, { r: 0.002, rx: 0.3 });
  vmBox(g, M.polymer, 0.033, 0.105, 0.05, 0, -0.135, 0.07, { r: 0.012, rx: -0.3 });
  for (let i = 0; i < 4; i++) vmBox(g, M.black, 0.035, 0.006, 0.034, 0, -0.108 - i * 0.018, 0.05 + i * 0.0055, { r: 0.0015, seg: 1, rx: -0.3 });
  // 折叠钢丝枪托
  for (const s of [-1, 1]) vmCyl(g, M.metal2, 0.008, 0.008, 0.3, s * 0.02, -0.022, 0.24, { seg: 8 });
  vmBox(g, M.polymer, 0.05, 0.095, 0.026, 0, -0.022, 0.39, { r: 0.01 });
  vmBox(g, M.metal, 0.04, 0.05, 0.02, 0, -0.022, 0.1, { r: 0.005 });
  vmBox(g, M.black, 0.04, 0.022, 0.05, 0.03, 0.004, -0.01, { r: 0.004 });
  const bolt = new THREE.Group(); bolt.position.set(0.033, 0.01, 0.03); g.add(bolt);
  vmBox(bolt, M.metal2, 0.018, 0.014, 0.028, 0, 0, 0, { r: 0.004 });
  // 全息镜：方形护罩 + 镜片 + 环形分划
  vmBox(g, M.metal, 0.042, 0.02, 0.11, 0, 0.052, -0.05, { r: 0.005 });
  vmBox(g, M.polymer, 0.05, 0.012, 0.07, 0, 0.066, -0.06, { r: 0.004 });
  const hd = new THREE.Group(); hd.position.set(0, 0.098, -0.06); g.add(hd);
  vmBox(hd, M.metal2, 0.05, 0.008, 0.075, 0, 0.026, 0, { r: 0.003 });
  vmBox(hd, M.metal2, 0.008, 0.06, 0.075, -0.024, 0, 0, { r: 0.003 });
  vmBox(hd, M.metal2, 0.008, 0.06, 0.075, 0.024, 0, 0, { r: 0.003 });
  vmBox(hd, M.metal2, 0.05, 0.008, 0.05, 0, -0.022, -0.01, { r: 0.003 });
  const hl = new THREE.Mesh(new THREE.PlaneGeometry(0.04, 0.05), M.lens); hl.position.set(0, 0, 0.034); hd.add(hl);
  const ringH = new THREE.Mesh(new THREE.TorusGeometry(0.0125, 0.0012, 6, 24), M.reticle); ringH.position.set(0, 0, 0.036); hd.add(ringH);
  const dotH = new THREE.Mesh(new THREE.CircleGeometry(0.0018, 10), M.reticle); dotH.position.set(0, 0, 0.0365); hd.add(dotH);
  for (const [dx, dy] of [[0.0125, 0], [-0.0125, 0], [0, 0.0125], [0, -0.0125]]) { const tick = new THREE.Mesh(new THREE.PlaneGeometry(dx ? 0.007 : 0.0016, dx ? 0.0016 : 0.007), M.reticle); tick.position.set(dx, dy, 0.0362); hd.add(tick); }
  vmArms(g, [0.012, -0.17, 0.075], [-0.004, -0.095, -0.245], [0.2, -0.36, 0.4], [-0.22, -0.32, 0.0]);
  const muzzle = new THREE.Object3D(); muzzle.position.set(0, 0, -0.51); g.add(muzzle);
  const eject = new THREE.Object3D(); eject.position.set(0.045, 0.01, -0.01); g.add(eject);
  return { group: g, muzzle, eject, parts: { mag, bolt, magBase: mag.position.clone(), boltBase: bolt.position.clone() } };
}

function buildGunShotgun() {
  const g = new THREE.Group(); const M = WMAT;
  vmBox(g, M.metal, 0.052, 0.078, 0.27, 0, -0.012, 0.0, { r: 0.009 });
  vmBox(g, M.metal2, 0.046, 0.02, 0.1, 0, 0.026, -0.02, { r: 0.005 });
  vmBox(g, M.black, 0.006, 0.024, 0.07, 0.027, 0.006, -0.01, { r: 0.001, seg: 1 });
  // 枪管 + 弹仓管 + 箍
  vmCyl(g, M.metal2, 0.0145, 0.0145, 0.66, 0, 0.012, -0.46, { seg: 14 });
  vmCyl(g, M.metal, 0.0125, 0.0125, 0.54, 0, -0.022, -0.4, { seg: 12 });
  vmCyl(g, M.metal, 0.0165, 0.0165, 0.028, 0, -0.022, -0.66, { seg: 12 });
  vmBox(g, M.metal, 0.036, 0.054, 0.026, 0, -0.004, -0.6, { r: 0.006 });
  // 散热护板（带孔）
  vmBox(g, M.metal2, 0.036, 0.008, 0.4, 0, 0.033, -0.4, { r: 0.003 });
  for (let i = 0; i < 8; i++) vmBox(g, M.black, 0.024, 0.004, 0.012, 0, 0.0375, -0.24 - i * 0.045, { r: 0.001, seg: 1 });
  // 准星珠
  vmCyl(g, M.brass, 0.003, 0.003, 0.01, 0, 0.034, -0.77, { seg: 8, axis: 'y' });
  vmBox(g, M.metal, 0.012, 0.012, 0.02, 0, 0.022, -0.77, { r: 0.003 });
  // 护木（泵动握把）
  const pump = new THREE.Group(); pump.position.set(0, -0.024, -0.36); g.add(pump);
  vmBox(pump, M.wood, 0.056, 0.052, 0.18, 0, 0, 0, { r: 0.014 });
  for (let i = 0; i < 7; i++) vmBox(pump, M.black, 0.058, 0.045, 0.006, 0, 0, -0.075 + i * 0.025, { r: 0.002, seg: 1 });
  vmBox(pump, M.metal2, 0.044, 0.014, 0.06, 0, -0.032, 0, { r: 0.004 });
  const pumpBase = pump.position.clone();
  // 扳机 + 握把 + 枪托
  vmBox(g, M.metal, 0.012, 0.007, 0.085, 0, -0.108, -0.01, { r: 0.002 });
  vmBox(g, M.metal2, 0.012, 0.024, 0.008, 0, -0.096, -0.002, { r: 0.002, rx: 0.3 });
  vmBox(g, M.wood, 0.034, 0.085, 0.052, 0, -0.115, 0.065, { r: 0.012, rx: -0.42 });
  vmBox(g, M.wood, 0.042, 0.088, 0.27, 0, -0.05, 0.24, { r: 0.014, rx: -0.1 });
  vmBox(g, M.polymer, 0.048, 0.118, 0.026, 0, -0.07, 0.385, { r: 0.012, rx: -0.1 });
  // 侧挂弹壳座（5 发）
  vmBox(g, M.polymer, 0.016, 0.06, 0.12, -0.033, -0.028, 0.02, { r: 0.004 });
  for (let i = 0; i < 4; i++) {
    vmCyl(g, M.shellRed, 0.008, 0.008, 0.045, -0.043, -0.038, -0.02 + i * 0.028, { seg: 8, axis: 'y' });
    vmCyl(g, M.brass, 0.0082, 0.0082, 0.012, -0.043, -0.064, -0.02 + i * 0.028, { seg: 8, axis: 'y' });
  }
  // 泵动拉杆
  for (const s of [-1, 1]) vmCyl(g, M.metal2, 0.0055, 0.0055, 0.36, s * 0.015, -0.034, -0.3, { seg: 6 });
  // 左臂：手挂在 pump 上（随护木滑动），前臂在 g 上（固定）
  vmHand(pump, 0, -0.045, 0.0, { rx: 0.15, ry: 0.3, rz: -0.35, thumbSide: 0.03 });
  vmArms(g, [0.012, -0.15, 0.075], [-0.004, -0.088, -0.345], [0.2, -0.35, 0.4], [-0.24, -0.31, -0.08]);
  const muzzle = new THREE.Object3D(); muzzle.position.set(0, 0.012, -0.8); g.add(muzzle);
  const eject = new THREE.Object3D(); eject.position.set(0.04, 0.01, 0.0); g.add(eject);
  return { group: g, muzzle, eject, parts: { pump, pumpBase } };
}

function buildGunDMR() {
  const g = new THREE.Group(); const M = WMAT;
  vmBox(g, M.metal, 0.052, 0.08, 0.36, 0, -0.012, -0.02, { r: 0.009 });
  vmBox(g, M.metal2, 0.056, 0.022, 0.24, 0, 0.022, -0.08, { r: 0.005 });
  vmBox(g, M.metal, 0.046, 0.045, 0.22, 0, -0.066, -0.06, { r: 0.008 });
  vmBox(g, M.black, 0.006, 0.022, 0.06, 0.031, 0.008, -0.01, { r: 0.001, seg: 1 });
  // 护木 + 散热槽 + 下导轨
  vmBox(g, M.tan, 0.056, 0.064, 0.34, 0, -0.004, -0.37, { r: 0.013 });
  vmVents(g, M.black, [-0.25, -0.31, -0.37, -0.43, -0.49], 0.008, 0.0292, 0.02, 0.052);
  vmVents(g, M.black, [-0.28, -0.34, -0.4, -0.46], -0.022, 0.0292, 0.012, 0.03);
  vmBox(g, M.metal2, 0.03, 0.012, 0.34, 0, -0.04, -0.37, { r: 0.003 });
  vmRail(g, M.metal2, 0.14, -0.52, 0.04);
  // 枪管 + 大型制退器 + 导气箍
  vmCyl(g, M.metal2, 0.0125, 0.0125, 0.52, 0, 0, -0.8, { seg: 14 });
  vmBox(g, M.metal, 0.032, 0.042, 0.04, 0, -0.004, -0.58, { r: 0.006 });
  vmCyl(g, M.metal, 0.022, 0.022, 0.1, 0, 0, -1.085, { seg: 12 });
  for (const z of [-1.06, -1.09, -1.12]) vmBox(g, M.black, 0.047, 0.016, 0.014, 0, 0, z, { r: 0.002, seg: 1 });
  // 折叠两脚架
  for (const s of [-1, 1]) {
    vmCyl(g, M.metal2, 0.006, 0.006, 0.24, s * 0.022, -0.062, -0.47, { seg: 7 });
    vmCyl(g, M.black, 0.009, 0.009, 0.028, s * 0.022, -0.062, -0.595, { seg: 8 });
  }
  vmBox(g, M.metal, 0.05, 0.02, 0.03, 0, -0.044, -0.565, { r: 0.005 });
  // 弹匣 + 扳机 + 握把
  const mag = new THREE.Group(); mag.position.set(0, -0.09, -0.075); g.add(mag);
  vmBox(mag, M.metal2, 0.032, 0.14, 0.088, 0, -0.06, 0, { r: 0.006, rx: 0.08 });
  vmBox(mag, M.black, 0.034, 0.012, 0.09, 0, -0.132, -0.004, { r: 0.003, rx: 0.08 });
  vmBox(mag, M.metal, 0.033, 0.008, 0.07, 0, -0.04, 0.002, { r: 0.001, seg: 1, rx: 0.08 });
  vmBox(g, M.metal, 0.012, 0.007, 0.085, 0, -0.11, -0.012, { r: 0.002 });
  vmBox(g, M.metal2, 0.012, 0.024, 0.008, 0, -0.098, -0.004, { r: 0.002, rx: 0.3 });
  vmBox(g, M.tan, 0.034, 0.108, 0.054, 0, -0.142, 0.07, { r: 0.013, rx: -0.33 });
  // 精确枪托：贴腮板 + 可调托底 + 减重孔
  vmBox(g, M.tan, 0.044, 0.06, 0.3, 0, -0.02, 0.26, { r: 0.013 });
  vmBox(g, M.tan, 0.046, 0.032, 0.16, 0, 0.028, 0.25, { r: 0.012 });
  vmBox(g, M.polymer, 0.05, 0.125, 0.028, 0, -0.045, 0.41, { r: 0.012 });
  vmBox(g, M.metal, 0.03, 0.05, 0.06, 0, -0.04, 0.12, { r: 0.006 });
  for (let i = 0; i < 3; i++) vmBox(g, M.black, 0.046, 0.02, 0.035, 0, -0.016, 0.19 + i * 0.05, { r: 0.008, seg: 1 });
  // 拉机柄
  const bolt = new THREE.Group(); bolt.position.set(0.034, 0.012, 0.035); g.add(bolt);
  vmBox(bolt, M.metal2, 0.02, 0.018, 0.032, 0, 0, 0, { r: 0.004 });
  vmCyl(bolt, M.metal, 0.007, 0.007, 0.03, 0.014, 0, 0, { seg: 8, rz: PI / 2 });
  // 瞄准镜：镜环 + 镜身 + 物镜 + 目镜 + 调节钮 + 镜片
  for (const z of [-0.15, -0.01]) {
    vmBox(g, M.metal, 0.034, 0.05, 0.022, 0, 0.072, z, { r: 0.006 });
    vmCyl(g, M.metal, 0.025, 0.025, 0.022, 0, 0.098, z, { seg: 14 });
  }
  vmCyl(g, M.metal, 0.021, 0.021, 0.3, 0, 0.098, -0.075, { seg: 16 });
  vmCyl(g, M.metal, 0.031, 0.021, 0.075, 0, 0.098, -0.245, { seg: 16 });     // 物镜喇叭口（前大后小：r1 在 +Z 端）
  vmCyl(g, M.metal, 0.027, 0.019, 0.075, 0, 0.098, 0.075, { seg: 16 });       // 目镜（后大）
  vmCyl(g, M.metal, 0.0212, 0.0212, 0.016, 0, 0.098, -0.285, { seg: 16 });    // 物镜圈
  vmCyl(g, M.metal, 0.007, 0.007, 0.02, 0, 0.098 - 0.085, -0.075, { seg: 8 }); // 归零钮（上）
  vmBox(g, M.metal, 0.008, 0.008, 0.008, 0, 0.065, -0.075, { r: 0.002 });
  vmCyl(g, M.black, 0.012, 0.012, 0.03, -0.008, 0.098, -0.075, { seg: 10, rz: PI / 2 });
  vmCyl(g, M.metal2, 0.014, 0.014, 0.02, 0.012, 0.098, -0.075, { seg: 10, rz: PI / 2 });
  const lensF = new THREE.Mesh(new THREE.CircleGeometry(0.028, 22), M.lens); lensF.position.set(0, 0.098, -0.299); lensF.rotation.y = PI; g.add(lensF);
  const lensR = new THREE.Mesh(new THREE.CircleGeometry(0.025, 22), M.lens); lensR.position.set(0, 0.098, 0.113); g.add(lensR);
  vmArms(g, [0.012, -0.172, 0.078], [-0.004, -0.058, -0.36], [0.2, -0.36, 0.4], [-0.22, -0.31, -0.02]);
  const muzzle = new THREE.Object3D(); muzzle.position.set(0, 0, -1.15); g.add(muzzle);
  const eject = new THREE.Object3D(); eject.position.set(0.045, 0.012, -0.01); g.add(eject);
  return { group: g, muzzle, eject, parts: { mag, bolt, magBase: mag.position.clone(), boltBase: bolt.position.clone() } };
}

/* ============================================================
   WeaponSystem
   ============================================================ */
class WeaponSystem {
  constructor(player) {
    this.p = player;
    buildWeaponMaterials();
    this.scene = new THREE.Scene();
    this.scene.environment = G.scene.environment || null;
    this.scene.environmentIntensity = 0.55;
    this.camera = new THREE.PerspectiveCamera(50, 1, 0.01, 12);
    this.hemi = new THREE.HemisphereLight(0xffe0bd, 0x2b2a28, 1.25); this.scene.add(this.hemi);
    this.key = new THREE.DirectionalLight(0xffc58f, 2.1); this.key.position.set(-0.7, 1.0, 0.55); this.scene.add(this.key);
    this.fill = new THREE.DirectionalLight(0x7fa0d8, 0.95); this.fill.position.set(0.9, -0.4, 0.3); this.scene.add(this.fill);
    this.rig = new THREE.Group(); this.scene.add(this.rig);
    const builders = [buildGunM4, buildGunSMG, buildGunShotgun, buildGunDMR];
    this.models = WEAPON_DEFS.map((def, i) => {
      const m = builders[i](); m.group.visible = false; this.rig.add(m.group);
      return m;
    });
    // 世界侧：抛壳物理池
    this.casings = [];
    const brassMat = new THREE.MeshStandardMaterial({ color: 0xc79a55, roughness: 0.32, metalness: 0.88 });
    const sgMat = new THREE.MeshStandardMaterial({ color: 0xa03528, roughness: 0.5, metalness: 0.08 });
    const caseG = new THREE.CylinderGeometry(0.011, 0.012, 0.046, 7); caseG.rotateX(PI / 2);
    for (let i = 0; i < 14; i++) {
      const mesh = new THREE.Mesh(caseG, brassMat); mesh.visible = false; mesh.castShadow = false; G.scene.add(mesh);
      this.casings.push({ mesh, active: false, vel: new THREE.Vector3(), ang: new THREE.Vector3(), life: 0, brassMat, sgMat, rest: false });
    }
    // 状态
    this.slots = WEAPON_DEFS.map((d) => ({ def: d, mag: d.mag, reserve: d.reserveStart }));
    this.cur = 0; this.pendingIdx = -1;
    this.state = 'ready'; this.stateT = 0; this.stateDur = 0;
    this.fireCD = 0; this.bloom = 0; this.lastShotT = -10; this.shotsFired = 0;
    this.trigger = false; this.triggerEdge = false; this.adsHeld = false; this.adsT = 0;
    this.sprintT = 0; this.reloadHeld = false; this.reloadStage = 0;
    this.pumpT = -1; this.pumped = true; this.reloadQueued = false;
    this.swayX = 0; this.swayY = 0; this.bobPhase = 0; this.bobAmp = 0; this.breath = 0;
    this.kick = { z: 0, rx: 0, rz: 0, y: 0, vz: 0, vrx: 0, vrz: 0, vy: 0 };
    this.landT = 0; this.landK = 0;
    this.throwT = -1; this.throwReleased = false;
    this.aiming = false; this.adsZone = 0;
    this.onThrow = null;
    this.hudDirty = true;
    this.models[0].group.visible = true;
    this._initAttachments();
    this._v = new THREE.Vector3(); this._v2 = new THREE.Vector3(); this._q = new THREE.Quaternion(); this._e = new THREE.Euler();
    this._fwd = new THREE.Vector3(); this._right = new THREE.Vector3(); this._up = new THREE.Vector3(); this._mz = new THREE.Vector3();
  }

  get def() { return WEAPON_DEFS[this.cur]; }
  get slot() { return this.slots[this.cur]; }
  isScoped() { return this.def.sight === 'scope' && this.adsT > 0.82; }
  curSpreadDeg() {
    const d = this.def, p = this.p;
    const ads = smoothstep(0, 1, this.adsT);
    let s = lerp(d.spreadHip, d.spreadAds, ads);
    const spd = Math.hypot(p.vel.x, p.vel.z);
    s += d.spreadMove * clamp01(spd / 6.8) * (1 - ads * 0.55);
    if (!p.vel._grounded) s += d.spreadHip * 0.9 + 1.0;
    if (p.crouching) s *= 0.82;
    s += this.bloom * (1 - ads * 0.35);
    return s;
  }
  setTrigger(v) { if (v && !this.trigger) this.triggerEdge = true; this.trigger = v; }
  setADS(v) { this.adsHeld = v; }
  setReloadHeld(v) { this.reloadHeld = v; }

  /* 切换武器 */
  switchTo(idx) {
    if (idx === this.cur || idx < 0 || idx >= this.slots.length) return;
    if (this.state === 'switching') { this.pendingIdx = idx; return; }
    this.startSwitch(idx);
  }
  startSwitch(idx) {
    this.state = 'switching'; this.stateT = 0; this.stateDur = Math.max(this.def.switchTime, WEAPON_DEFS[idx].switchTime) * 0.95;
    this.pendingIdx = idx; this.swapDone = false; this.pumpT = -1; this.pumped = true; this.throwT = -1; this.reloadQueued = false;
    this.bloom = 0; this.hudDirty = true;
  }
  next(dir) { const n = this.slots.length; this.switchTo((this.cur + dir + n) % n); }

  /* 换弹开始 */
  startReload() {
    if (this.state !== 'ready') return false;
    if (this.pumpT >= 0) { this.reloadQueued = true; return false; } // 泵动中按下换弹：拉完护木再开始
    this.reloadQueued = false;
    const d = this.def, sl = this.slot;
    if (sl.mag >= d.mag || sl.reserve <= 0) return false;
    this.state = 'reloading'; this.stateT = 0;
    if (d.id === 'sg') { this.stateDur = 0.62; this.reloadStage = 0; this.shellsToLoad = Math.min(sl.reserve, d.mag - sl.mag); }
    else {
      const empty = sl.mag === 0;
      this.stateDur = empty ? d.reloadEmptyTime : d.reloadTime; this.reloadEmpty = empty; this.reloadStage = 0; this.adsHeld = false;
    }
    this.hudDirty = true;
    return true;
  }
  finishReload() {
    const d = this.def, sl = this.slot;
    if (d.id !== 'sg') {
      const need = d.mag - sl.mag, take = Math.min(need, sl.reserve);
      sl.mag += take; sl.reserve -= take;
    }
    this.state = 'ready'; this.stateT = 0; this.bloom = 0; this.hudDirty = true;
  }
  cancelReload() {
    if (this.state === 'reloading') { this.state = 'ready'; this.stateT = 0; this.hudDirty = true; }
  }

  /* 收枪 / 拔枪辅助 */
  addShakeKick(k) { this.kick.vrx += k; }

  startThrow() {
    if (this.state === 'throwing' || this.state === 'switching') return false;
    if (this.state === 'reloading') { this.cancelReload(); }
    if (this.pumpT >= 0) { this.pumpT = -1; this.pumped = true; }
    this.state = 'throwing'; this.stateT = 0; this.stateDur = 0.6; this.throwReleased = false; this.adsHeld = false;
    return true;
  }

  onLand(strength) { this.landT = 1; this.landK = clamp(strength, 0.2, 1.4); }

  /* ---------- 每帧更新 ---------- */
  update(dt) {
    const p = this.p, d = this.def, sl = this.slot;
    this.fireCD = Math.max(0, this.fireCD - dt);
    // 连射扩散恢复
    if (G.time - this.lastShotT > 0.07) this.bloom = Math.max(0, this.bloom - d.bloomRecover * dt);

    // ADS 过渡
    const canAds = this.adsHeld && this.state === 'ready' && !p.sprinting && this.pumpT < 0 && !p.dead;
    this.adsT = clamp01(this.adsT + (canAds ? dt / d.adsTime : -dt / (d.adsTime * 0.8)));
    this.aiming = this.adsT > 0.5;
    p.adsT = this.adsT; p.adsFov = d.adsFov;
    // 奔跑姿态
    const sprinting = p.sprinting && !this.adsHeld && this.trigger === false;
    this.sprintT = damp(this.sprintT, sprinting ? 1 : 0, 9, dt);
    if (this.sprintT > 0.35 && this.state === 'reloading') this.cancelReload();

    /* --- 状态机 --- */
    if (this.state === 'switching') {
      this.stateT += dt;
      const u = this.stateT / this.stateDur;
      if (u >= 0.5 && !this.swapDone) {
        this.swapDone = true;
        if (this.pendingIdx >= 0) {
          this.models[this.cur].group.visible = false;
          this.cur = this.pendingIdx; this.pendingIdx = -1;
          this.models[this.cur].group.visible = true;
          this.bloom = 0; this.pumpT = -1; this.pumped = true; this.hudDirty = true;
          G.audio.reload('magIn');
        }
      }
      if (u >= 1) { this.state = 'ready'; this.stateT = 0; }
    } else if (this.state === 'reloading') {
      this.stateT += dt;
      const u = this.stateT / this.stateDur;
      if (d.id === 'sg') {
        // 逐发装填：0.25 时塞入一发；打满或松开 R 后在当前循环结束时收枪
        if (this.reloadStage === 0 && u >= 0.42) {
          if (sl.mag < d.mag && sl.reserve > 0) { sl.mag++; sl.reserve--; G.audio.reload('magIn'); this.hudDirty = true; }
          this.reloadStage = 1;
        }
        if (u >= 1) {
          this.stateT = 0;
          const wantMore = sl.mag < d.mag && sl.reserve > 0 && (this.reloadHeld || this.trigger);
          if (wantMore) { this.reloadStage = 0; this.stateDur = 0.62; }
          else { this.state = 'ready'; this.stateT = 0; this.bloom = 0; this.hudDirty = true; }
        }
      } else {
        // 阶段：0 拔弹匣(0.14-0.34) → 1 插弹匣(0.56-0.76) → 2 拉机柄(0.82-0.93)
        if (this.reloadStage === 0 && u >= 0.13) { this.reloadStage = 1; G.audio.reload('magOut'); }
        if (this.reloadStage === 1 && u >= 0.68) {
          this.reloadStage = 2; G.audio.reload('magIn');
          const need = d.mag - sl.mag, take = Math.min(need, sl.reserve); sl.mag += take; sl.reserve -= take; this.hudDirty = true;
        }
        if (this.reloadStage === 2 && u >= 0.84) { this.reloadStage = 3; if (this.reloadEmpty) G.audio.reload('bolt'); }
        if (u >= 1) this.finishReload();
      }
    } else if (this.state === 'throwing') {
      this.stateT += dt;
      const u = this.stateT / this.stateDur;
      if (u >= 0.44 && !this.throwReleased) { this.throwReleased = true; if (this.onThrow) this.onThrow(); }
      if (u >= 1) { this.state = 'ready'; this.throwT = -1; }
    }

    /* --- 泵动 --- */
    if (this.pumpT >= 0) {
      this.pumpT += dt;
      if (this.pumpT >= 1) { this.pumpT = -1; this.pumped = true; }
    }
    if (this.reloadQueued && this.state === 'ready' && this.pumpT < 0) { this.reloadQueued = false; this.startReload(); }

    /* --- 开火 --- */
    const ready = this.state === 'ready';
    if (ready && this.trigger && this.fireCD <= 0 && this.sprintT < 0.45) {
      if (sl.mag > 0) {
        if (d.id === 'sg') {
          if (this.pumped) this.shoot();
        } else if (d.auto) this.shoot();
        else if (this.triggerEdge) this.shoot();
      } else if (d.id !== 'sg' || this.pumped) {
        // 空仓：自动换弹
        if (sl.reserve > 0) this.startReload();
        else { this.fireCD = 0.25; G.audio.reload('bolt'); }
      }
    }
    if (!this.trigger) this.triggerEdge = false;
    // 半自动扣一次只打一发
    if (this._justFiredSemi) { this._justFiredSemi = false; this.triggerEdge = false; }

    this.updateCasings(dt);
    this.animate(dt);
    this.updateAttachments();
  }

  /* ---------- 开火 ---------- */
  shoot() {
    const d = this.def, sl = this.slot, p = this.p, fx = G.fx;
    sl.mag--; this.shotsFired++;
    this.lastShotT = G.time;
    this.fireCD = 60 / d.rpm;
    if (!d.auto) this._justFiredSemi = true;
    if (d.id === 'sg') { this.pumpT = 0; this.pumped = false; this._pumpSfx = 0; this.fireCD = d.pumpTime; }
    this.bloom = Math.min(d.bloomMax, this.bloom + d.bloomPerShot);
    this.hudDirty = true;

    // 摄像机基向量
    const cam = G.camera;
    cam.getWorldQuaternion(this._q);
    this._fwd.set(0, 0, -1).applyQuaternion(this._q); this._right.set(1, 0, 0).applyQuaternion(this._q); this._up.set(0, 1, 0).applyQuaternion(this._q);
    const ex = cam.position.x, ey = cam.position.y, ez = cam.position.z;
    // 枪口世界位置（近似）
    const adsK = smoothstep(0, 1, this.adsT);
    const mf = lerp(0.72, 0.95, adsK), mr = lerp(0.16, 0.035, adsK), mu = lerp(-0.15, -0.06, adsK);
    const mx = ex + this._fwd.x * mf + this._right.x * mr + this._up.x * mu;
    const my = ey + this._fwd.y * mf + this._right.y * mr + this._up.y * mu;
    const mz = ez + this._fwd.z * mf + this._right.z * mr + this._up.z * mu;

    // 枪口火光 / 声音 / 点光源
    // 枪口火光 / 声音 / 点光源（消音器：火光缩到 36%，枪声走闷声分支）
    const sup = !!d.suppressed;
    const flashScale = (d.id === 'sg' ? 1.5 : d.id === 'dmr' ? 1.25 : d.id === 'smg' ? 0.85 : 1.0) * (d.flashMul ?? 1);
    fx.muzzleFlash(mx, my, mz, this._fwd.x, this._fwd.y, this._fwd.z, flashScale, true);
    G.audio.shot(d.sound, null, true, sup);
    // 后坐力（视角上跳 + 随机水平偏移）
    const adsMul = lerp(1.0, 0.72, adsK);
    p.addRecoilKick(d.recoilPitch * adsMul * rand(0.85, 1.15), d.recoilYaw * rand(-1, 1) * adsMul);
    // 武器层后坐冲量
    this.kick.vz += 1.6 * d.kick; this.kick.vrx += 5.5 * d.kick; this.kick.vrz += rand(-1.6, 1.6) * d.kick;
    p.addShake(d.kick * 0.006 * (1 - adsK * 0.4));
    // 枪口烟（消音器只隔一发留一缕淡烟）
    if (!sup) {
      fx.pSmoke.spawn({ x: mx, y: my, z: mz, vx: this._fwd.x * 1.6 + rand(-0.2, 0.2), vy: 0.5 + rand(0, 0.3), vz: this._fwd.z * 1.6 + rand(-0.2, 0.2), life: 0.55, s0: 0.12, s1: 0.72, c0: [0.5, 0.48, 0.45, 0.2], c1: [0.5, 0.48, 0.46, 0], drag: 1.6, grav: 0.4, wind: 0.8, ease: 0.6 });
    } else if ((this.shotsFired & 1) === 0) {
      fx.pSmoke.spawn({ x: mx, y: my, z: mz, vx: this._fwd.x * 1.1 + rand(-0.1, 0.1), vy: 0.45 + rand(0, 0.15), vz: this._fwd.z * 1.1 + rand(-0.1, 0.1), life: 0.38, s0: 0.04, s1: 0.3, c0: [0.46, 0.45, 0.43, 0.11], c1: [0.46, 0.45, 0.44, 0], drag: 1.9, grav: 0.3, wind: 0.8, ease: 0.6 });
    }
    this.ejectCasing(mx, my, mz);

    // 逐弹丸计算扩散与命中
    const baseSpread = this.curSpreadDeg();
    const spreadRad = (baseSpread * PI) / 180;
    const startX = ex + this._fwd.x * 0.05, startY = ey + this._fwd.y * 0.05, startZ = ez + this._fwd.z * 0.05;
    let anyHitMarker = false;
    for (let pi = 0; pi < d.pellets; pi++) {
      // 圆盘内高斯近似随机方向
      const a = Math.random() * TAU, r = Math.sqrt(Math.random()) * Math.tan(spreadRad);
      const dx0 = this._fwd.x + (this._right.x * Math.cos(a) + this._up.x * Math.sin(a)) * r;
      const dy0 = this._fwd.y + (this._right.y * Math.cos(a) + this._up.y * Math.sin(a)) * r;
      const dz0 = this._fwd.z + (this._right.z * Math.cos(a) + this._up.z * Math.sin(a)) * r;
      const dl = Math.hypot(dx0, dy0, dz0), dx = dx0 / dl, dy = dy0 / dl, dz = dz0 / dl;
      this.fireRay(startX, startY, startZ, dx, dy, dz, d, mx, my, mz, pi === 0);
    }
    if (d.id === 'sg') this._pumpSfx = 0;
  }

  /* 单发弹道：先测敌人，再测世界 */
  fireRay(ox, oy, oz, dx, dy, dz, d, mx, my, mz, tracer) {
    const maxDist = 180;
    const eh = G.enemies ? G.enemies.raycast(ox, oy, oz, dx, dy, dz, maxDist) : null;
    const wh = raycastAll(ox, oy, oz, dx, dy, dz, eh ? eh.t : maxDist, {});
    let endT = maxDist, hitEnemy = false, head = false;
    if (eh && (!wh || eh.t <= wh.t + 0.05)) { endT = eh.t; hitEnemy = true; head = eh.head; }
    else if (wh) endT = wh.t;
    const tx = ox + dx * endT, ty = oy + dy * endT, tz = oz + dz * endT;
    // 曳光弹：从枪口前方几米开始（避免贴近摄像机变成光柱）
    if (tracer || d.id === 'sg') {
      const skip = 3.0;
      if (endT > skip + 1) {
        G.fx.spawnTracer(ox + dx * skip, oy + dy * skip, oz + dz * skip, tx, ty, tz, { color: [1.6, 1.15, 0.62], trail: d.id === 'sg' ? 3.2 : 6.5, width: d.id === 'dmr' ? 0.045 : 0.03, speed: 340 });
      }
    }
    if (hitEnemy) {
      const dist = endT;
      const mult = falloffAt(d.falloff, dist);
      const dmg = d.dmg * mult * (head ? d.headMul : 1);
      G.game.onEnemyHit(eh.enemy, dmg, head, tx, ty, tz, dx, dy, dz, d, dist);
      G.fx.hitEffect('flesh', tx, ty, tz, -dx, -dy, -dz, dx, dy, dz);
    } else if (wh) {
      const surface = wh.surface;
      const drum = wh.box && wh.box.userData && wh.box.userData.drum;
      if (drum && drum.alive) {
        G.fx.hitEffect('metal', tx, ty, tz, wh.nx, wh.ny, wh.nz, dx, dy, dz, { noDecal: true });
        G.audio.ricochet(tx, ty, tz);
        G.game.damageDrum(drum, d.dmg);
      } else {
        G.fx.hitEffect(surface, tx, ty, tz, wh.nx, wh.ny, wh.nz, dx, dy, dz, {});
        if (surface === 'metal') G.audio.ricochet(tx, ty, tz);
      }
      G.enemies && G.enemies.notifyNoise(tx, ty, tz, d.noiseRadius ?? 16, 'shot');
    }
  }

  ejectCasing(mx, my, mz) {
    const c = this.casings.find((c) => !c.active); if (!c) return;
    c.active = true; c.rest = false; c.life = 0; c.mesh.visible = true;
    c.mesh.material = this.def.id === 'sg' ? c.sgMat : c.brassMat;
    c.mesh.position.set(mx - this._right.x * 0.12, my + this._up.y * 0.02, mz - this._right.z * 0.12);
    const pv = this.p.vel;
    c.vel.set(this._right.x * rand(1.6, 2.8) + this._up.x * rand(1.1, 1.9) + pv.x, this._right.y * rand(1.6, 2.8) + rand(1.1, 1.9) + pv.y, this._right.z * rand(1.6, 2.8) + rand(1.1, 1.9) + pv.z);
    c.ang.set(rand(-18, 18), rand(-12, 12), rand(-18, 18));
    c.mesh.rotation.set(Math.random() * TAU, Math.random() * TAU, Math.random() * TAU);
    G.audio.shell(0.35);
  }
  updateCasings(dt) {
    for (const c of this.casings) {
      if (!c.active) continue;
      c.life += dt;
      if (c.life > 6) { c.active = false; c.mesh.visible = false; continue; }
      if (c.rest) continue;
      c.vel.y -= 16 * dt;
      c.mesh.position.addScaledVector(c.vel, dt);
      c.mesh.rotation.x += c.ang.x * dt; c.mesh.rotation.y += c.ang.y * dt; c.mesh.rotation.z += c.ang.z * dt;
      // 简单落点：脚下地面（或碰撞盒顶）
      const p = c.mesh.position;
      const gy = supportAt(p.x, p.y - 0.02, p.z, 0.02, 0.05) + 0.012;
      if (p.y <= gy && c.vel.y < 0) {
        p.y = gy;
        const impact = Math.abs(c.vel.y);
        c.vel.y = -c.vel.y * 0.38; c.vel.x *= 0.55; c.vel.z *= 0.55; c.ang.multiplyScalar(0.6);
        if (impact > 0.9) G.audio.shell(clamp01(impact / 7) * 0.6 + 0.1);
        if (impact < 1.0) { c.rest = true; c.vel.set(0, 0, 0); c.mesh.rotation.set(PI / 2, Math.random() * TAU, 0); }
      }
      if (c.life > 5.5) { c.mesh.visible = false; }
    }
  }

  /* ---------- 第一人称动画 ---------- */
  animate(dt) {
    const d = this.def, m = this.models[this.cur], p = this.p;
    const g = m.group, parts = m.parts;
    // 呼吸 / 移动摆动 / 鼠标惯性
    const spd = Math.hypot(p.vel.x, p.vel.z);
    const moveK = clamp01(spd / 6.8) * (p.vel._grounded ? 1 : 0.2);
    this.bobPhase += dt * (4.2 + spd * 1.25) * (moveK > 0.05 ? 1 : 0);
    this.bobAmp = damp(this.bobAmp, moveK * (this.adsT > 0.5 ? 0.0022 : 0.0075), 8, dt);
    const mdx = clamp(p.mouseAccX || 0, -0.08, 0.08), mdy = clamp(p.mouseAccY || 0, -0.05, 0.05);
    this.swayX = damp(this.swayX, -mdx * 1.6, 12, dt);
    this.swayY = damp(this.swayY, mdy * 1.4, 12, dt);
    p.mouseAccX = 0; p.mouseAccY = 0;
    const bobX = Math.sin(this.bobPhase) * this.bobAmp * 1.2;
    const bobY = -Math.abs(Math.cos(this.bobPhase)) * this.bobAmp;
    this.breath += dt;
    const breathX = Math.sin(this.breath * 0.9) * 0.0012, breathY = Math.sin(this.breath * 1.35 + 0.4) * 0.0016;

    // 弹簧后坐力
    const k = this.kick; const K = 190, C = 19;
    k.vz += (-K * k.z - C * k.vz) * dt; k.z += k.vz * dt;
    k.vrx += (-K * k.rx - C * k.vrx) * dt; k.rx += k.vrx * dt;
    k.vrz += (-K * k.rz - C * k.vrz) * dt; k.rz += k.vrz * dt;

    // 落地下沉
    this.landT = Math.max(0, this.landT - dt * 4.2);
    const landDip = Math.sin(clamp01(this.landT) * PI) * 0.035 * this.landK;

    const hip = d.hip;
    const adsA = smoothstep(0, 1, this.adsT);
    let px = hip[0], py = hip[1], pz = hip[2], rx = hip[3], ry = hip[4], rz = hip[5];
    // ADS 位置：瞄具中心精确落到屏幕中心（相机沿 -Z 看）
    const adsX = 0, adsY = -d.sightY, adsZ = -d.adsDist - d.sightZ;
    px = lerp(px, adsX, adsA); py = lerp(py, adsY, adsA); pz = lerp(pz, adsZ, adsA);
    rx = lerp(rx, 0, adsA); ry = lerp(ry, 0, adsA); rz = lerp(rz, 0, adsA);
    // 侧翻倍率镜：开镜时绕铰链向右翻开并外移（全息视野里不再挡右半屏）
    if (parts.magScope) {
      const fl = smoothstep(0.2, 0.85, this.adsT), b = parts.magScopeBase;
      parts.magScope.rotation.y = fl * 0.85;
      parts.magScope.position.set(b.x + fl * 0.085, b.y - fl * 0.012, b.z + fl * 0.006);
    }
    // 腰射时枪口上跳
    rx += k.rx * 0.05; rz += k.rz * 0.04; pz += k.z * 0.022; py += -Math.abs(k.rx) * 0.004;
    // 呼吸 / 摆动（开镜时大幅衰减）
    const sm = 1 - adsA * 0.86;
    px += (this.swayX * 0.55 + bobX * 1.1 + breathX) * sm;
    py += (this.swayY * 0.4 + bobY * 1.0 + breathY - landDip) * (1 - adsA * 0.7);
    rz += (this.swayX * 0.5 + bobX * 1.5) * sm;
    rx += (this.swayY * 0.35 + bobY * 1.2) * sm;
    ry += -this.swayX * 0.25 * sm;
    // 奔跑持枪姿态
    const sp = smoothstep(0, 1, this.sprintT);
    px += 0.035 * sp; py -= 0.05 * sp; pz += 0.02 * sp; rx += 0.12 * sp; ry += 0.36 * sp; rz += 0.3 * sp;
    // 换弹姿态 & 部件动画
    let magY = 0, magVis = true, boltOff = 0, gunTilt = 0;
    if (this.state === 'reloading') {
      const dur = this.stateDur, u = clamp01(this.stateT / dur);
      const bend = Math.sin(clamp01(u * 1.08) * PI);
      gunTilt = bend;
      rz -= 0.46 * bend; rx += 0.24 * bend; py -= 0.055 * bend; px -= 0.02 * bend; pz += 0.035 * bend; ry += 0.14 * bend;
      if (d.id === 'sg') {
        // 逐发：左臂（泵动组）往复送弹
        const cu = (this.stateT % 0.62) / 0.62;
        const dip = Math.sin(clamp01(cu * 1.1) * PI);
        if (parts.pump) { parts.pump.position.z = parts.pumpBase.z + 0.055 * dip + 0.02 * bend; parts.pump.position.y = parts.pumpBase.y - 0.02 * dip; }
      } else {
        // 弹匣拔出 / 插入
        if (u < 0.13) { magY = 0; }
        else if (u < 0.36) { const t = (u - 0.13) / 0.23; magY = -(t * t) * 0.42; if (t > 0.85) magVis = false; }
        else if (u < 0.56) { magVis = false; magY = -0.42; }
        else if (u < 0.78) { const t = (u - 0.56) / 0.22; magY = -(1 - t) * 0.42; magVis = true; }
        else { magY = 0; magVis = true; }
        // 拉机柄（空仓时）
        if (u > 0.84 && u < 0.94) { const t = Math.sin(((u - 0.84) / 0.1) * PI); boltOff = 0.055 * t; }
        if (parts.bolt) parts.bolt.position.z = parts.boltBase.z + boltOff;
        if (parts.bolt) parts.bolt.position.x = parts.boltBase.x + boltOff * 0.25;
      }
    }
    if (parts.mag) {
      parts.mag.position.y = parts.magBase.y + magY;
      parts.mag.visible = magVis;
      parts.mag.rotation.x = magY < -0.02 ? -magY * 0.9 : 0;
    }
    if (parts.pump && this.state !== 'reloading') {
      // 泵动护木
      let po = 0, ph = 0;
      if (this.pumpT >= 0) {
        const t = this.pumpT;
        if (t < 0.28) po = smoothstep(0, 0.28, t);
        else if (t < 0.55) po = 1;
        else po = 1 - smoothstep(0.55, 0.82, t);
        ph = Math.sin(po * PI) * 0.012;
        if (this.pumpT < 0.12 && this._pumpSfx === 0) { this._pumpSfx = 1; G.audio.reload('pumpBack'); }
        if (this.pumpT < 0.55 && this.pumpT >= 0.4 && this._pumpSfx === 1) { this._pumpSfx = 2; G.audio.reload('pumpFwd'); }
      }
      parts.pump.position.z = parts.pumpBase.z + 0.085 * po;
      parts.pump.position.y = parts.pumpBase.y - ph;
    }
    // 投雷动作
    if (this.state === 'throwing') {
      const u = clamp01(this.stateT / this.stateDur);
      const k2 = Math.sin(clamp01(u * 1.05) * PI);
      py -= 0.13 * k2; pz += 0.06 * k2; rz += 0.42 * k2; rx += 0.2 * k2; ry += 0.2 * k2;
    }
    // 切枪：放下再抬起
    let lower = 0;
    if (this.state === 'switching') {
      const u = clamp01(this.stateT / this.stateDur);
      lower = u < 0.5 ? smoothstep(0, 0.5, u) : 1 - smoothstep(0.5, 1, u);
    }
    py -= 0.5 * lower; rz += 0.24 * lower; rx -= 0.42 * lower; px += 0.02 * lower;
    // 跳跃时轻微下垂
    if (!p.vel._grounded) { py -= clamp(-p.vel.y * 0.004, -0.02, 0.025); rx += clamp(p.vel.y * 0.012, -0.05, 0.05); }

    g.position.set(px, py, pz);
    g.rotation.set(rx, ry, rz, 'YXZ');
    // 狙击镜开镜时隐藏第一人称模型（由 2D 瞄准镜遮罩接管）
    g.visible = !(d.sight === 'scope' && this.adsT > 0.9) && lower < 0.98;
    // 相机 FOV 由玩家根据 adsT / adsFov 设置
  }

  /* ---------- 满配 M4A1 的常亮战术配件：枪灯（真实 SpotLight + 体积光锥）与激光指示器 ---------- */
  _initAttachments() {
    const sc = G.scene;
    this._av = new THREE.Vector3(); this._aq = new THREE.Vector3();
    // 枪灯点光：场景构造时就常驻（强度为 0 也参与着色器编译），切到 M4A1 才点亮 —— 运行中不增删灯光
    const fl = this.flashlight = new THREE.SpotLight(0xfff0d2, 0, 36, 0.56, 0.58, 1.45);
    fl.position.set(0, -50, 0); fl.castShadow = false;
    fl.target.position.set(0, -50, -1); sc.add(fl); sc.add(fl.target);
    // 体积光锥（加性透明，GTAO 因材质透明自动排除；细弱固定，Bloom 下不过曝）
    const coneGeo = new THREE.ConeGeometry(1, 1, 24, 1, true);
    coneGeo.translate(0, -0.5, 0); coneGeo.rotateX(PI / 2);
    const coneMat = new THREE.ShaderMaterial({
      uniforms: { uColor: { value: new THREE.Color(1.0, 0.9, 0.74) }, uAlpha: { value: 0.075 } },
      vertexShader: 'varying float vT; varying float vRim; void main(){ vT = clamp(-position.z, 0.0, 1.0); vec4 mv = modelViewMatrix * vec4(position, 1.0); vec3 n = normalize(normalMatrix * normal); vec3 v = normalize(-mv.xyz); vRim = 1.0 - abs(dot(n, v)); gl_Position = projectionMatrix * mv; }',
      fragmentShader: 'uniform vec3 uColor; uniform float uAlpha; varying float vT; varying float vRim; void main(){ float along = smoothstep(0.0, 0.06, vT) * pow(1.0 - vT, 2.0); float a = along * (0.32 + pow(clamp(vRim, 0.0, 1.0), 1.6) * 0.68) * uAlpha; gl_FragColor = vec4(uColor * a, a); }',
      transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, fog: false,
    });
    const cone = this.lightCone = new THREE.Mesh(coneGeo, coneMat);
    cone.visible = false; cone.frustumCulled = false; cone.renderOrder = 6; cone.userData.gtaoIgnore = true; sc.add(cone);
    // 激光束（加性红束，从枪口前方开始画，避免贴脸变粗）
    const beamMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.2, 0.1, 0.06), transparent: true, opacity: 0.62, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
    const beam = this.laserBeam = new THREE.Mesh(new THREE.CylinderGeometry(0.0024, 0.0024, 1, 6, 1, true), beamMat);
    beam.visible = false; beam.frustumCulled = false; beam.renderOrder = 5; sc.add(beam);
    // 激光落点光斑
    const dotMat = new THREE.MeshBasicMaterial({ map: G.fx ? G.fx.tex.soft : null, color: new THREE.Color(2.4, 0.12, 0.07), transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
    const dot = this.laserDot = new THREE.Mesh(new THREE.PlaneGeometry(0.085, 0.085), dotMat);
    dot.visible = false; dot.frustumCulled = false; dot.renderOrder = 5; sc.add(dot);
  }

  updateAttachments() {
    const on = this.def.id === 'ar' && this.p.alive && G.game && G.game.state === 'playing';
    const fl = this.flashlight, cone = this.lightCone, beam = this.laserBeam, dot = this.laserDot;
    if (!on) { fl.intensity = 0; cone.visible = false; beam.visible = false; dot.visible = false; return; }
    const cam = G.camera; cam.getWorldQuaternion(this._q);
    const f = this._fwd.set(0, 0, -1).applyQuaternion(this._q);
    const r = this._right.set(1, 0, 0).applyQuaternion(this._q);
    const u = this._up.set(0, 1, 0).applyQuaternion(this._q);
    const cx = cam.position.x, cy = cam.position.y, cz = cam.position.z;
    // 枪灯：枪管右前下方 → 沿视线方向投射（真实照亮世界）
    const fx = cx + f.x * 0.46 + r.x * 0.086 - u.x * 0.086;
    const fy = cy + f.y * 0.46 + r.y * 0.086 - u.y * 0.086;
    const fz = cz + f.z * 0.46 + r.z * 0.086 - u.z * 0.086;
    fl.position.set(fx, fy, fz);
    fl.target.position.set(fx + f.x * 14, fy + f.y * 14, fz + f.z * 14);
    fl.intensity = 150;
    cone.position.set(fx, fy, fz); cone.quaternion.copy(this._q);
    cone.scale.set(3.1, 3.1, 7.6); cone.visible = true;
    // 激光：左前 PEQ 发射窗 → 沿视线打到最近表面
    const lx = cx + f.x * 0.52 - r.x * 0.045 - u.x * 0.04;
    const ly = cy + f.y * 0.52 - r.y * 0.045 - u.y * 0.04;
    const lz = cz + f.z * 0.52 - r.z * 0.045 - u.z * 0.04;
    const hit = raycastAll(lx, ly, lz, f.x, f.y, f.z, 75, {});
    const hd = hit ? hit.t : 75;
    if (hd > 0.45) {
      const len = hd - 0.3;
      beam.position.set(lx + f.x * (0.3 + len / 2), ly + f.y * (0.3 + len / 2), lz + f.z * (0.3 + len / 2));
      beam.quaternion.setFromUnitVectors(this._aq.set(0, 1, 0), this._av.set(f.x, f.y, f.z));
      beam.scale.set(1, len, 1); beam.visible = true;
    } else beam.visible = false;
    if (hit) {
      dot.position.set(hit.x + hit.nx * 0.012, hit.y + hit.ny * 0.012, hit.z + hit.nz * 0.012);
      dot.quaternion.setFromUnitVectors(this._aq.set(0, 0, 1), this._av.set(hit.nx, hit.ny, hit.nz));
      dot.visible = true;
    } else dot.visible = false;
  }

  /* HUD 数据 */
  hudData() {
    const d = this.def, sl = this.slot;
    return { name: d.name, cls: d.cls, mode: d.mode, mag: sl.mag, magCap: d.mag, reserve: sl.reserve, ammoName: AMMO_TYPES[d.ammo].name, reloading: this.state === 'reloading', empty: sl.mag === 0 && sl.reserve === 0, low: sl.mag <= Math.max(2, Math.ceil(d.mag * 0.25)) };
  }
  /* 补给接口：ratio=1 补满弹匣；优先补备弹 */
  resupply(mode = 'reserve', ratio = 0.5) {
    for (const s of this.slots) {
      const am = AMMO_TYPES[s.def.ammo];
      if (mode === 'all') { s.reserve = am.max; s.mag = s.def.mag; continue; }
      if (mode === 'reserveAll') { s.reserve = am.max; continue; }
      s.reserve = Math.min(am.max, s.reserve + Math.ceil(am.max * ratio));
    }
    this.hudDirty = true;
  }
}
