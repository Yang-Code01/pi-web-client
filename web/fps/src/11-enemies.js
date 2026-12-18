/* ============================================================
   10 · 敌人：模型 / 程序化动画（双骨 IK）/ 感知 / 状态机 / A* 寻路
   ============================================================ */

const ENEMY_TYPES = {
  rifle: {
    key: 'rifle', name: '步枪兵', hp: 100, walk: 3.05, run: 4.65, scale: 1.0, dmg: 8, acc: 0.44,
    burst: [2, 4], shotGap: 0.115, burstGap: [0.7, 1.25], pref: [11, 22], viewDis: 48, react: [0.42, 0.8],
    score: 100, sound: 'ar', thrower: true, helm: true, cloth: 0x4d4c3a, vest: 0x2f3230, helmet: 0x363b2d, gun: 'std',
  },
  assault: {
    key: 'assault', name: '突击手', hp: 80, walk: 4.0, run: 6.15, scale: 0.95, dmg: 6, acc: 0.36,
    burst: [3, 5], shotGap: 0.07, burstGap: [0.5, 0.88], pref: [3, 8], viewDis: 42, react: [0.25, 0.5],
    score: 120, sound: 'smg', thrower: true, helm: false, cloth: 0x3c332d, vest: 0x3b2a24, helmet: 0, gun: 'short',
  },
  heavy: {
    key: 'heavy', name: '重装兵', hp: 290, walk: 1.9, run: 3.3, scale: 1.13, dmg: 7, acc: 0.42,
    burst: [8, 14], shotGap: 0.08, burstGap: [1.1, 1.7], pref: [9, 20], viewDis: 46, react: [0.55, 0.9],
    score: 250, sound: 'ar', thrower: false, helm: true, cloth: 0x2e3036, vest: 0x1f2228, helmet: 0x24272c, gun: 'heavy',
  },
};

/* ---------------- 共享几何（带关节枢轴偏移） ---------------- */
const EGEO = {};
function egeo(key, make) { return EGEO[key] || (EGEO[key] = make()); }
const rbg = (w, h, d, seg, r) => new RoundedBoxGeometry(w, h, d, seg, r);

function buildEnemyGeos() {
  egeo('torso', () => rbg(0.40, 0.52, 0.245, 3, 0.09).translate(0, 0.26, 0));
  egeo('vest', () => rbg(0.44, 0.42, 0.30, 2, 0.07).translate(0, 0.28, 0));
  egeo('pouch', () => rbg(0.085, 0.115, 0.05, 2, 0.018));
  egeo('belt', () => rbg(0.385, 0.085, 0.265, 2, 0.03));
  egeo('pelvis', () => rbg(0.36, 0.22, 0.24, 2, 0.075));
  egeo('pack', () => rbg(0.30, 0.34, 0.15, 2, 0.05).translate(0, 0.28, 0.19));
  egeo('pad', () => rbg(0.2, 0.13, 0.25, 2, 0.055));
  egeo('plate', () => rbg(0.30, 0.26, 0.05, 2, 0.02));
  egeo('neck', () => new THREE.CylinderGeometry(0.055, 0.07, 0.12, 8));
  egeo('head', () => rbg(0.185, 0.23, 0.205, 3, 0.075));
  egeo('helmet', () => { const g = new THREE.SphereGeometry(0.155, 16, 10, 0, TAU, 0, Math.PI * 0.64); g.scale(1.0, 0.98, 1.1); g.translate(0, 0.045, 0.005); return g; });
  egeo('visor', () => rbg(0.17, 0.05, 0.06, 2, 0.02));
  egeo('hood', () => { const g = new THREE.SphereGeometry(0.16, 14, 10, 0, TAU, 0, Math.PI * 0.72); g.scale(1.04, 1.03, 1.14); g.translate(0, 0.035, 0.01); return g; });
  egeo('mask', () => rbg(0.165, 0.105, 0.075, 2, 0.03));
  egeo('limbUpper', () => rbg(0.108, 0.30, 0.108, 2, 0.042).translate(0, -0.15, 0));
  egeo('limbFore', () => rbg(0.09, 0.29, 0.09, 2, 0.036).translate(0, -0.145, 0));
  egeo('hand', () => rbg(0.082, 0.1, 0.09, 2, 0.03).translate(0, -0.045, 0));
  egeo('thigh', () => rbg(0.155, 0.46, 0.175, 2, 0.06).translate(0, -0.23, 0));
  egeo('shin', () => rbg(0.125, 0.46, 0.14, 2, 0.05).translate(0, -0.23, 0));
  egeo('boot', () => rbg(0.125, 0.115, 0.27, 2, 0.04).translate(0, -0.44, -0.055));
  egeo('kneePad', () => rbg(0.135, 0.15, 0.075, 2, 0.03).translate(0, -0.03, -0.085));
  // 敌人步枪部件
  egeo('gRecv', () => rbg(0.05, 0.095, 0.36, 2, 0.014));
  egeo('gHand', () => rbg(0.058, 0.064, 0.22, 2, 0.018));
  egeo('gBarrel', () => new THREE.CylinderGeometry(0.013, 0.013, 0.32, 8).rotateX(PI / 2));
  egeo('gStock', () => rbg(0.042, 0.1, 0.22, 2, 0.016));
  egeo('gMag', () => rbg(0.034, 0.17, 0.062, 2, 0.012));
  egeo('gGrip', () => rbg(0.032, 0.1, 0.052, 2, 0.012));
  egeo('gBrake', () => new THREE.CylinderGeometry(0.021, 0.019, 0.07, 8).rotateX(PI / 2));
  egeo('gSight', () => rbg(0.032, 0.04, 0.06, 1, 0.008));
}

const EMAT = { ready: false };
function buildEnemyMaterials() {
  if (EMAT.ready) return; EMAT.ready = true;
  const mk = (color, o = {}) => new THREE.MeshStandardMaterial({
    color, roughness: o.rough ?? 0.88, metalness: o.metal ?? 0, map: o.map || null, normalMap: o.normalMap || null,
    side: o.side ?? THREE.FrontSide, emissive: o.emissive ?? 0x000000, emissiveIntensity: o.emissiveIntensity ?? 1,
  });
  for (const k of ['rifle', 'assault', 'heavy']) {
    const T = ENEMY_TYPES[k];
    EMAT[k] = {
      cloth: mk(T.cloth, { map: TEX.burlap.map, normalMap: TEX.burlap.normalMap }),
      vest: mk(T.vest, { rough: 0.78, map: TEX.concrete.map, normalMap: TEX.concrete.normalMap }),
      vest2: mk(new THREE.Color(T.vest).multiplyScalar(1.35).getHex(), { rough: 0.8 }),
      helmet: mk(T.helmet, { rough: 0.55, metal: 0.25 }),
    };
  }
  EMAT.dark = mk(0x191817, { rough: 0.82 });
  EMAT.skin = mk(0x9a7157, { rough: 0.72 });
  EMAT.visor = mk(0x0c0f13, { rough: 0.18, metal: 0.65 });
  EMAT.redEyes = mk(0x2a0503, { rough: 0.3, metal: 0.2, emissive: 0xff2a12, emissiveIntensity: 3.2 });
  EMAT.gunMetal = mk(0x23262a, { rough: 0.42, metal: 0.82 });
  EMAT.gunWood = mk(0x6f4d31, { rough: 0.62, metal: 0.02 });
  EMAT.gunTan = mk(0x67563f, { rough: 0.7, metal: 0.04 });
}

const _UP = new THREE.Vector3(0, 1, 0), _DOWN = new THREE.Vector3(0, -1, 0);
const _ikDir = new THREE.Vector3(), _ikPerp = new THREE.Vector3(), _ikE = new THREE.Vector3(), _ikT = new THREE.Vector3(), _ikQ = new THREE.Quaternion(), _ikD2 = new THREE.Vector3();
const _tR = new THREE.Vector3(), _tL = new THREE.Vector3();
const _SH_R = new THREE.Vector3(0.205, -0.02, 0), _SH_L = new THREE.Vector3(-0.205, -0.02, 0);
const _POLE_R = new THREE.Vector3(0.8, -0.55, 0.5), _POLE_L = new THREE.Vector3(-0.8, -0.75, 0.25);
const RIFLE_POS = new THREE.Vector3(0.10, -0.02, -0.14);
function solveArm(armObj, shoulder, target, L1, L2, pole) {
  const arm = armObj.arm, elbow = armObj.elbow;
  _ikDir.copy(target).sub(shoulder);
  let dist = _ikDir.length(); dist = clamp(dist, Math.abs(L1 - L2) + 0.03, L1 + L2 - 0.01);
  _ikDir.normalize();
  const a = (L1 * L1 - L2 * L2 + dist * dist) / (2 * dist);
  const h = Math.sqrt(Math.max(0.0004, L1 * L1 - a * a));
  _ikPerp.copy(pole).addScaledVector(_ikDir, -pole.dot(_ikDir));
  if (_ikPerp.lengthSq() < 1e-6) _ikPerp.set(0, -1, 0); _ikPerp.normalize();
  _ikE.copy(shoulder).addScaledVector(_ikDir, a).addScaledVector(_ikPerp, h);
  _ikT.copy(shoulder).addScaledVector(_ikDir, dist);
  arm.quaternion.setFromUnitVectors(_DOWN, _ikD2.copy(_ikE).sub(shoulder).normalize());
  _ikD2.copy(_ikT).sub(_ikE).normalize().applyQuaternion(_ikQ.copy(arm.quaternion).invert());
  elbow.quaternion.setFromUnitVectors(_DOWN, _ikD2);
}
function angleDelta(a, b) { let d = (b - a) % TAU; if (d > PI) d -= TAU; if (d < -PI) d += TAU; return d; }
function turnToward(cur, target, rate, dt) { const d = angleDelta(cur, target); return cur + clamp(d, -rate * dt, rate * dt); }

/* ---------------- 建造单个敌人模型 ---------------- */
function buildEnemyModel(key) {
  const T = ENEMY_TYPES[key], M = EMAT[key];
  const root = new THREE.Group();
  const body = new THREE.Group(); root.add(body);
  const add = (parent, geo, mat, x = 0, y = 0, z = 0, shadow = false) => { const m = new THREE.Mesh(egeo(geo, () => null), mat); m.position.set(x, y, z); if (shadow) m.castShadow = true; parent.add(m); return m; };
  // 骨盆 + 腰带
  const pelvis = add(body, 'pelvis', M.cloth, 0, 0.95, 0, true);
  add(body, 'belt', EMAT.dark, 0, 1.035, 0);
  const buckle = add(body, 'pouch', EMAT.gunMetal, 0, 1.03, -0.13); buckle.scale.set(0.55, 0.55, 0.6);
  // 躯干 + 战术背心 + 弹匣包
  const torso = new THREE.Group(); torso.position.y = 1.0; body.add(torso);
  add(torso, 'torso', M.cloth, 0, 0, 0, true);
  add(torso, 'vest', M.vest, 0, 0, 0, true);
  for (let i = 0; i < 3; i++) add(torso, 'pouch', M.vest2, -0.11 + i * 0.11, 0.18, -0.16);
  const radio = add(torso, 'pouch', EMAT.dark, 0.145, 0.37, -0.09); radio.scale.set(0.5, 0.75, 0.75);
  if (key === 'heavy') {
    add(torso, 'pack', M.vest, 0, 0, 0, true);
    add(torso, 'plate', M.helmet, 0, 0.3, -0.165);
    // 护肩
    for (const s of [-1, 1]) { const p = add(torso, 'pad', M.helmet, s * 0.27, 0.44, 0, true); p.rotation.z = -s * 0.35; }
  } else if (key === 'rifle') {
    const pack = add(torso, 'pack', M.vest, 0, 0, 0); pack.scale.set(0.82, 0.72, 0.75);
    for (const s of [-1, 1]) { const p = add(torso, 'pad', M.vest, s * 0.245, 0.46, 0, true); p.scale.set(0.75, 0.6, 0.85); }
  } else {
    // 突击手：胸前斜挎弹链 + 背后小包
    const roll = add(torso, 'pouch', M.vest2, -0.02, 0.3, -0.17); roll.scale.set(3.4, 0.42, 0.6); roll.rotation.z = 0.55;
  }
  // 颈 + 头
  add(torso, 'neck', EMAT.skin, 0, 0.51, 0);
  const head = new THREE.Group(); head.position.set(0, 0.55, 0); torso.add(head);
  add(head, 'head', EMAT.skin, 0, 0.14, 0, true);
  let helmet = null;
  if (key === 'rifle' || key === 'heavy') {
    helmet = new THREE.Group(); head.add(helmet);
    add(helmet, 'helmet', M.helmet, 0, 0.19, 0, true);
    const visor = add(helmet, 'visor', key === 'heavy' ? EMAT.redEyes : EMAT.visor, 0, 0.155, -0.108);
    visor.rotation.x = -0.08;
    if (key === 'heavy') { const rim = add(helmet, 'belt', EMAT.dark, 0, 0.2, 0.01); rim.scale.set(0.92, 0.25, 0.95); }
  } else {
    const hood = add(head, 'hood', M.cloth, 0, 0.15, 0, true); hood.rotation.x = 0.05;
    add(head, 'mask', EMAT.dark, 0, 0.09, -0.1);
    add(head, 'visor', EMAT.visor, 0, 0.17, -0.1);
  }
  // 肩部瞄准枢轴 + 双臂（挂在枢轴上，随俯仰一起转动）
  const aimPivot = new THREE.Group(); aimPivot.position.set(0, 0.42, 0); torso.add(aimPivot);
  const mkArm = (side) => {
    const arm = new THREE.Group(); arm.position.set(side * 0.205, -0.02, 0); aimPivot.add(arm);
    add(arm, 'limbUpper', M.cloth, 0, 0, 0, true);
    const elbow = new THREE.Group(); elbow.position.set(0, -0.30, 0); arm.add(elbow);
    add(elbow, 'limbFore', M.cloth, 0, 0, 0, true);
    add(elbow, 'hand', EMAT.dark, 0, -0.29, 0);
    return { arm, elbow };
  };
  const armR = mkArm(1), armL = mkArm(-1);
  // 手持步枪
  const rifle = new THREE.Group(); rifle.position.copy(RIFLE_POS); rifle.rotation.y = 0.04; aimPivot.add(rifle);
  const gunS = key === 'short' ? 0.86 : key === 'heavy' ? 1.12 : 1.0;
  const gMat = key === 'heavy' ? EMAT.gunTan : EMAT.gunMetal;
  const part = (geo, mat, x, y, z, sx = 1, sy = 1, sz = 1) => { const m = add(rifle, geo, mat, x * gunS, y * gunS, z * gunS, false); m.scale.set(sx * gunS, sy * gunS, sz * gunS); return m; };
  part('gRecv', EMAT.gunMetal, 0, 0, 0);
  part('gHand', gMat, 0, -0.004, -0.27);
  part('gBarrel', EMAT.gunMetal, 0, 0.012, -0.42);
  part('gBrake', EMAT.gunMetal, 0, 0.012, -0.6);
  part('gStock', gMat, 0, -0.025, 0.25);
  const gMag = add(rifle, 'gMag', EMAT.gunMetal, 0, -0.125 * gunS, -0.05 * gunS); gMag.rotation.x = 0.2; gMag.scale.setScalar(gunS);
  const gGrip = add(rifle, 'gGrip', EMAT.dark, 0, -0.095 * gunS, 0.09 * gunS); gGrip.rotation.x = -0.25; gGrip.scale.setScalar(gunS);
  part('gSight', EMAT.gunMetal, 0, 0.062, -0.05);
  const muzzle = new THREE.Object3D(); muzzle.position.set(0, 0.012 * gunS, -0.64 * gunS); rifle.add(muzzle);
  const gripR = new THREE.Object3D(); gripR.position.set(0, -0.135 * gunS, 0.09 * gunS); rifle.add(gripR);
  const gripL = new THREE.Object3D(); gripL.position.set(0, -0.05 * gunS, -0.30 * gunS); rifle.add(gripL);
  // 双腿
  const mkLeg = (side) => {
    const hip = new THREE.Group(); hip.position.set(side * 0.105, 0.95, 0); body.add(hip);
    add(hip, 'thigh', M.cloth, 0, 0, 0, true);
    const knee = new THREE.Group(); knee.position.set(0, -0.46, 0); hip.add(knee);
    add(knee, 'shin', M.cloth, 0, 0, 0, true);
    add(knee, 'boot', EMAT.dark, 0, 0, 0, true);
    if (key === 'rifle' || key === 'heavy') add(knee, 'kneePad', EMAT.dark, 0, -0.02, -0.02);
    // 大腿侧袋
    const bag = add(hip, 'pouch', M.vest2, side * 0.095, -0.17, 0.0); bag.scale.set(0.55, 1.15, 1.1);
    return { hip, knee };
  };
  const legL = mkLeg(-1), legR = mkLeg(1);
  root.scale.setScalar(T.scale);
  return { root, body, torso, head, helmet, aimPivot, armR, armL, rifle, muzzle, gripR, gripL, legL, legR, gunS, groundOffset: 0 };
}

/* ============================================================
   EnemyManager
   ============================================================ */
class EnemyManager {
  constructor(scene) {
    this.scene = scene;
    buildEnemyGeos(); buildEnemyMaterials();
    this.list = [];
    this.time = 0;
    this.helmetPool = [];
    this.helmetGeos = {};
    this._v = new THREE.Vector3(); this._q = new THREE.Quaternion(); this._e = new THREE.Euler();
    this._eye = new THREE.Vector3(); this._f = new THREE.Vector3(); this._r = new THREE.Vector3(); this._u = new THREE.Vector3();
    this._qc = new THREE.Quaternion();
  }

  spawn(key, x, z, yaw = 0) {
    const T = ENEMY_TYPES[key]; if (!T) return null;
    const m = buildEnemyModel(key);
    const e = {
      key, type: T, ...m,
      pos: m.root.position, vel: new THREE.Vector3(), yaw,
      hp: T.hp, maxHp: T.hp, hpFrac: 1, dead: false, state: 'patrol', tactic: 'fight',
      canSee: false, sawLast: false, lastSeen: new THREE.Vector3(x, 1, z), lastSeenT: 99, lostT: 99,
      reactionT: 0, aimPitch: 0, searchT: 0, searchGoal: { x, z }, searchLookT: 0, arrived: false,
      path: null, wp: 0, moveTarget: null, repathT: 0, tacticT: 0, idleT: rand(0.5, 2.5), patrolT: 0,
      burstLeft: 0, burstCD: rand(0.5, 1.5), fireCD: 0, recoil: 0, flashT: 0, phase: Math.random() * TAU,
      strafeDir: Math.random() < 0.5 ? -1 : 1, strafeT: rand(0.5, 1.5), dodgeDir: { x: 0, z: 0 }, dodgeT: 0, dodgeDur: 0.6, dodgeCD: 0,
      staggerT: 0, combatT: 0, crouchT: 0, crouchTarget: 0, coverPoint: null, coverT: 0, coverCD: 0, hot: 0, peek: false, peekT: 0, peekDur: 1.6, crouchDur: 1.1, coverCycles: 0, coverValidT: 0,
      throwT: 0, throwReleased: false, grenadeCD: rand(2.5, 5.5),
      deadT: 0, fallK: 0, fallAxis: new THREE.Vector3(1, 0, 0), qYaw: new THREE.Quaternion(), exploded: false, angVel: new THREE.Vector3(), settled: false, settleT: 0, settleY: 0, postT: 0, sink: 0,
      helmetGone: false, killedByHead: false, deathCause: '', stuckT: 0, lastX: x, lastZ: z, wantMove: false, speedScale: 1,
      recoilVel: 0, lootGiven: false,
    };
    e.strafeDur = 1.5;
    e.root.position.set(x, groundY(x, z), z); e.root.rotation.y = yaw;
    e.vel._grounded = true;
    e.qYaw.setFromAxisAngle(_UP, yaw);
    e.root.traverse((o) => { if (o.isMesh) { o.frustumCulled = true; o.matrixAutoUpdate = true; } });
    this.scene.add(e.root);
    this.list.push(e);
    return e;
  }

  aliveCount() { let n = 0; for (const e of this.list) if (!e.dead) n++; return n; }
  aliveList() { return this.list.filter((e) => !e.dead); }

  clearAll() {
    for (const e of this.list) this.scene.remove(e.root);
    this.list.length = 0;
    for (const h of this.helmetPool) { h.active = false; h.mesh.visible = false; }
  }

  /* ---------- 命中检测 ---------- */
  raycast(ox, oy, oz, dx, dy, dz, maxDist = 200) {
    let bestT = maxDist, bestE = null, bestHead = false;
    for (const e of this.list) {
      if (e.dead) continue;
      const sc = e.type.scale;
      const drop = smoothstep(0, 1, e.crouchT) * 0.36 * sc;
      const bx = e.pos.x, bz = e.pos.z, by = e.pos.y - drop;
      // 头：球
      const hx = bx - Math.sin(e.yaw) * 0.02, hz = bz - Math.cos(e.yaw) * 0.02;
      const hy = by + 1.65 * sc;
      const th = raySphere(ox, oy, oz, dx, dy, dz, hx, hy, hz, 0.185 * sc);
      if (th >= 0 && th < bestT) { bestT = th; bestE = e; bestHead = true; }
      // 躯干 + 四肢：沿中轴的一串球
      const br = (e.key === 'heavy' ? 0.245 : 0.205) * sc;
      const ys = [0.5, 0.76, 1.02, 1.26, 1.44];
      for (let i = 0; i < ys.length; i++) {
        const tb = raySphere(ox, oy, oz, dx, dy, dz, bx, by + ys[i] * sc, bz, br * (i === 4 ? 0.92 : 1));
        if (tb >= 0 && tb < bestT && !(bestHead && bestE === e && tb > th)) { bestT = tb; bestE = e; bestHead = false; }
      }
    }
    return bestE ? { t: bestT, enemy: bestE, head: bestHead } : null;
  }

  notifyNoise(x, y, z, radius, kind) {
    for (const e of this.list) {
      if (e.dead) continue;
      const d = Math.hypot(e.pos.x - x, e.pos.z - z);
      const hear = radius * (e.type.key === 'heavy' ? 0.8 : e.type.key === 'assault' ? 0.9 : 1.0);
      if (d > hear) continue;
      if (e.state === 'patrol' || e.state === 'search' || (e.state === 'react' && !e.canSee)) {
        e.state = 'search'; e.searchT = 0; e.arrived = false; e.searchLookT = 0;
        const gx = x + rand(-2.5, 2.5), gz = z + rand(-2.5, 2.5);
        e.searchGoal = { x: gx, z: gz }; e.lastSeen.set(x, y + 1, z); e.lastSeenT = 0.5;
        this.setPath(e, gx, gz);
      } else if (e.state === 'combat' && kind !== 'step' && !e.canSee && e.lastSeenT > 2.2) {
        e.lastSeen.set(x, y + 1, z); e.lastSeenT = 1.2;
      }
    }
  }

  /* 玩家手雷威胁 → 附近敌人侧闪 / 弃掩体 */
  alertGrenade(x, z) {
    for (const e of this.list) {
      if (e.dead || e.state === 'dead') continue;
      const dx = e.pos.x - x, dz = e.pos.z - z, d = Math.hypot(dx, dz);
      if (d > 9.5) continue;
      let ax = d > 0.2 ? dx / d : rand(-1, 1), az = d > 0.2 ? dz / d : rand(-1, 1);
      const a = rand(-0.55, 0.55), c = Math.cos(a), s = Math.sin(a);
      const rx2 = ax * c - az * s, rz2 = ax * s + az * c;
      if (!navWorldFree(e.pos.x + rx2 * 3, e.pos.z + rz2 * 3)) { ax = -ax; az = -az; } else { ax = rx2; az = rz2; }
      if (e.state !== 'combat' && e.state !== 'react') {
        // 巡逻中：听到/看到手雷 → 搜索并避开
        e.state = 'search'; e.searchGoal = { x: e.pos.x + ax * 5, z: e.pos.z + az * 5 }; e.searchT = 0; e.arrived = false;
        this.setPath(e, e.searchGoal.x, e.searchGoal.z);
      } else {
        e.tactic = 'dodge'; e.dodgeDir = { x: ax, z: az }; e.dodgeT = 0; e.dodgeDur = 0.78; e.peek = false; e.coverPoint = null; e.path = null;
        e.dodgeCD = 1.4;
      }
    }
  }

  setPath(e, tx, tz) {
    const tx2 = clamp(tx, -70, 70), tz2 = clamp(tz, -70, 70);
    const p = findPath(e.pos.x, e.pos.z, tx2, tz2);
    e.path = p; e.wp = 0; e.moveTarget = { x: tx2, z: tz2 };
    return !!p;
  }
  stepAlongPath(e) {
    while (e.path && e.wp < e.path.length) {
      const wp = e.path[e.wp]; const dx = wp[0] - e.pos.x, dz = wp[1] - e.pos.z; const d = Math.hypot(dx, dz);
      if (d < 0.5) { e.wp++; continue; }
      return { vx: dx / d, vz: dz / d, done: false };
    }
    return { vx: 0, vz: 0, done: true };
  }

  /* ---------- 进入战斗 ---------- */
  enterCombat(e, provoked = false) {
    if (e.dead) return;
    e.state = 'combat'; e.tactic = 'fight'; e.burstLeft = 0; e.burstCD = provoked ? 0.15 : rand(0.3, 0.7); e.combatT = 0;
    e.repathT = 0; e.tacticT = rand(0.5, 1.4); e.path = null; e.peek = false; e.coverPoint = null; e.coverCycles = 0;
    e.coverCD = rand(1.2, 3.0); e.lostT = 0; e.searchT = 0;
    e.phase = e.phase || 0;
  }

  /* ---------- 每帧更新 ---------- */
  update(dt) {
    this.time += dt;
    const p = G.player;
    const pe = { x: p.pos.x, y: p.pos.y + p.eyeHCur, z: p.pos.z };
    for (let i = this.list.length - 1; i >= 0; i--) {
      const e = this.list[i];
      if (e.dead) { this.updateDead(e, dt); if (e.removeMe) { this.scene.remove(e.root); this.list.splice(i, 1); } continue; }
      this.updateAlive(e, dt, pe);
    }
    this.updateHelmets(dt);
  }

  /* ---------- 感知 + 状态机 ---------- */
  updateAlive(e, dt, pe) {
    const T = e.type, p = G.player;
    const sc = T.scale;
    const eye = this._eye.set(e.pos.x, e.pos.y + (1.6 - e.crouchT * 0.36) * sc, e.pos.z);
    // 冷却
    e.fireCD -= dt; e.burstCD -= dt; e.staggerT = Math.max(0, e.staggerT - dt); e.dodgeCD -= dt; e.tacticT -= dt; e.repathT -= dt; e.strafeT -= dt; e.coverCD -= dt; e.grenadeCD -= dt; e.coverValidT -= dt;
    e.hot = Math.max(0, e.hot - dt * 0.45);
    e.combatT = e.state === 'combat' ? e.combatT + dt : 0;
    if (e.flashT > 0) e.flashT -= dt;

    /* --- 感知 --- */
    let canSee = false;
    if (p.alive && G.game.state === 'playing') {
      const dx = pe.x - eye.x, dy = pe.y - eye.y, dz = pe.z - eye.z;
      const d3 = Math.hypot(dx, dy, dz), dh = Math.hypot(dx, dz) || 1e-4;
      const facingDot = (-Math.sin(e.yaw) * dx - Math.cos(e.yaw) * dz) / dh;
      const inCombat = e.state === 'combat' || e.state === 'react';
      const range = T.viewDis * (inCombat ? 1.12 : 1.0);
      if (d3 < range && (facingDot > (inCombat ? -0.1 : 0.3) || d3 < 4.5)) {
        if (hasLOS(eye.x, eye.y, eye.z, pe.x, pe.y, pe.z, range + 4)) canSee = true;
      }
    }
    if (canSee) {
      if (!e.sawLast) {
        if (e.state === 'patrol' || e.state === 'search') { e.state = 'react'; e.reactionT = rand(T.react[0], T.react[1]); }
      }
      e.sawLast = true; e.lastSeenT = 0; e.lostT = 0;
      e.lastSeen.set(p.pos.x, p.pos.y + 1.0, p.pos.z);
      if (e.state === 'search') { e.state = 'react'; e.reactionT = rand(T.react[0], T.react[1]) * 0.8; }
    } else {
      e.sawLast = false; e.lastSeenT += dt; e.lostT += dt;
    }
    e.canSee = canSee;

    let moveX = 0, moveZ = 0, speed = T.walk, moving = false, wantShoot = false, faceYaw = null, wantCrouch = 0;
    const dxp = p.pos.x - e.pos.x, dzp = p.pos.z - e.pos.z; const distH = Math.hypot(dxp, dzp) || 1e-4;
    const dist3 = Math.hypot(dxp, (p.pos.y + p.eyeHCur) - eye.y, dzp);

    /* --- 状态机 --- */
    if (e.state === 'patrol') {
      e.crouchTarget = 0;
      if (e.staggerT > 0) { /* 硬直 */ }
      else if (!e.path) {
        e.idleT -= dt;
        if (e.idleT <= 0) {
          e.idleT = rand(1.6, 4.2);
          const near = navRandomPointNear(e.pos.x, e.pos.z, 3, 12, 10);
          if (near) this.setPath(e, near[0], near[1]);
        }
      } else {
        const r = this.stepAlongPath(e);
        if (r.done) { e.path = null; e.idleT = rand(1.2, 3.5); }
        else { moveX = r.vx; moveZ = r.vz; moving = true; speed = T.walk; faceYaw = Math.atan2(-r.vx, -r.vz); }
      }
    } else if (e.state === 'search') {
      e.crouchTarget = 0; e.searchT += dt;
      if (e.staggerT <= 0) {
        if (!e.arrived) {
          if (!e.path) this.setPath(e, e.searchGoal.x, e.searchGoal.z);
          const r = this.stepAlongPath(e);
          if (r.done) { e.arrived = true; e.searchLookT = 0; e.lookBaseYaw = e.yaw; }
          else { moveX = r.vx; moveZ = r.vz; moving = true; speed = T.walk * 1.45; faceYaw = Math.atan2(-r.vx, -r.vz); }
        } else {
          // 原地环顾
          e.searchLookT += dt;
          faceYaw = (e.lookBaseYaw || e.yaw) + Math.sin(e.searchLookT * 1.6) * 1.15;
          if (e.searchLookT > 2.4) { e.state = 'patrol'; e.arrived = false; e.idleT = 0.2; }
        }
        // 到达后看向声源方向
        if (!e.arrived && Math.hypot(e.searchGoal.x - e.pos.x, e.searchGoal.z - e.pos.z) < 1.6) { e.arrived = true; e.searchLookT = 0; e.lookBaseYaw = Math.atan2(-(e.searchGoal.x - e.pos.x), -(e.searchGoal.z - e.pos.z)); }
      }
      if (e.searchT > 11) { e.state = 'patrol'; e.arrived = false; e.path = null; }
    } else if (e.state === 'react') {
      e.crouchTarget = 0; e.reactionT -= dt;
      faceYaw = Math.atan2(-dxp, -dzp);
      if (e.lostT > 0.85) { e.state = 'search'; e.searchGoal = { x: e.lastSeen.x, z: e.lastSeen.z }; e.searchT = 0; e.arrived = false; e.path = null; }
      else if (e.reactionT <= 0) this.enterCombat(e);
    } else {
      // combat
      if (!canSee && e.lostT > 8.5) {
        e.state = 'search'; e.searchGoal = { x: e.lastSeen.x, z: e.lastSeen.z }; e.searchT = 0; e.arrived = false; e.path = null;
      } else if (e.staggerT > 0.08) {
        // 受击踉跄：短暂停步
        wantCrouch = e.tactic === 'cover' && !e.peek ? 1 : 0;
      } else {
        const res = this.combatTactic(e, dt, distH, dist3, dxp, dzp);
        moveX = res.moveX; moveZ = res.moveZ; speed = res.speed; moving = res.moving; wantShoot = res.wantShoot; wantCrouch = res.wantCrouch;
        // 朝向玩家（战斗中）
        const lx = canSee ? p.pos.x : e.lastSeen.x, lz = canSee ? p.pos.z : e.lastSeen.z;
        faceYaw = Math.atan2(-(lx - e.pos.x), -(lz - e.pos.z));
        // 瞄准俯仰
        const ty = canSee ? p.pos.y + p.eyeHCur - 0.35 : e.lastSeen.y;
        e.aimPitch = damp(e.aimPitch, clamp(Math.atan2(ty - eye.y, Math.hypot(lx - e.pos.x, lz - e.pos.z) || 1), -0.8, 0.8), 8, dt);
        // 开火
        if (wantShoot && canSee && dist3 < 52 && p.alive) {
          const inCover = e.tactic === 'cover';
          const allowed = !inCover || (e.peek && e.peekT > 0.28);
          if (allowed) {
            if (e.burstLeft > 0) {
              if (e.burstCD <= 0 && e.fireCD <= 0) { e.fireCD = T.shotGap; this.enemyShoot(e, dist3); }
            } else if (e.burstCD <= 0) { e.burstLeft = randInt(T.burst[0], T.burst[1]); }
          }
        }
      }
    }

    /* --- 转向（非战斗状态） --- */
    if (faceYaw !== null) {
      const rate = e.state === 'combat' ? ((e.tactic === 'cover' && !e.peek) ? 2.4 : (e.tactic === 'dodge' ? 2.0 : 6.5)) : (e.state === 'react' ? 7.5 : 4.5);
      if (e.state === 'combat') { const lx = canSee ? p.pos.x : e.lastSeen.x, lz = canSee ? p.pos.z : e.lastSeen.z; faceYaw = Math.atan2(-(lx - e.pos.x), -(lz - e.pos.z)); }
      e.yaw = turnToward(e.yaw, faceYaw, rate, dt);
    }
    e.crouchTarget = wantCrouch;

    /* --- 移动积分（带分离 & 防卡住） --- */
    let sepX = 0, sepZ = 0;
    for (const o of this.list) {
      if (o === e || o.dead) continue;
      const sx = e.pos.x - o.pos.x, sz = e.pos.z - o.pos.z; const d2 = sx * sx + sz * sz;
      if (d2 < 1.6 && d2 > 1e-4) { const d = Math.sqrt(d2), k = (1.26 - d) / 1.26; sepX += (sx / d) * k; sepZ += (sz / d) * k; }
    }
    const tvx = moving ? (moveX * speed + sepX * 2.2) : sepX * 1.2;
    const tvz = moving ? (moveZ * speed + sepZ * 2.2) : sepZ * 1.2;
    const acc = moving ? 12 : 16;
    e.vel.x = damp(e.vel.x, tvx, acc, dt); e.vel.z = damp(e.vel.z, tvz, acc, dt);
    if (e.staggerT > 0.15) { e.vel.x = damp(e.vel.x, 0, 22, dt); e.vel.z = damp(e.vel.z, 0, 22, dt); }
    moveCharacter(e.pos, e.vel, dt, 0.36, 1.7, 0.5);
    // 卡住检测
    e.wantMove = moving;
    const moved = Math.hypot(e.pos.x - e.lastX, e.pos.z - e.lastZ);
    if (moving && moved < speed * dt * 0.25) {
      e.stuckT += dt;
      if (e.stuckT > 0.35) {
        e.stuckT = 0; e.repathT = 0;
        if (e.state === 'combat') {
          if (e.tactic === 'fight') { e.strafeDir *= -1; e.strafeT = rand(0.8, 1.6); }
          else if (e.tactic === 'toCover') { e.tactic = 'fight'; e.coverCD = 2.5; e.path = null; }
          else if (e.tactic === 'dodge') { e.tactic = 'fight'; e.dodgeCD = 2.0; }
        }
        if (e.state === 'patrol' || e.state === 'search') { e.path = null; e.idleT = 0.1; }
      }
    } else e.stuckT = Math.max(0, e.stuckT - dt * 0.5);
    e.lastX = e.pos.x; e.lastZ = e.pos.z;

    this.animate(e, dt);
  }

  /* ---------- 战斗战术选择 ---------- */
  combatTactic(e, dt, distH, dist3, dxp, dzp) {
    const T = e.type, p = G.player, out = { moveX: 0, moveZ: 0, speed: T.walk, moving: false, wantShoot: false, wantCrouch: 0 };
    const ex = e.pos.x, ez = e.pos.z;

    if (e.tactic === 'dodge') {
      e.dodgeT += dt;
      out.moveX = e.dodgeDir.x; out.moveZ = e.dodgeDir.z; out.speed = T.run * 1.08; out.moving = true;
      if (e.dodgeT >= e.dodgeDur) { e.tactic = 'fight'; e.dodgeCD = Math.max(e.dodgeCD, rand(1.8, 3.2)); e.tacticT = rand(0.6, 1.2); e.repathT = 0; }
      return out;
    }
    if (e.tactic === 'throw') {
      e.throwT += dt;
      e.aimPitch = damp(e.aimPitch, 0.35, 8, dt);
      if (e.throwT >= 0.32 && !e.throwReleased) { e.throwReleased = true; G.game.enemyThrowGrenade(e); }
      if (e.throwT >= 0.68) { e.tactic = 'fight'; e.grenadeCD = rand(6.5, 11); e.tacticT = rand(0.8, 1.4); e.repathT = 0; }
      return out;
    }
    if (e.tactic === 'toCover') {
      const cp = e.coverPoint;
      if (!cp) { e.tactic = 'fight'; return out; }
      out.speed = T.run; out.moving = true;
      if (!e.path) this.setPath(e, cp.x, cp.z);
      const r = this.stepAlongPath(e);
      out.moveX = r.vx; out.moveZ = r.vz;
      if (r.done || Math.hypot(cp.x - ex, cp.z - ez) < 0.55) {
        e.tactic = 'cover'; e.coverT = 0; e.peek = false; e.coverCycles = 0; e.crouchDur = rand(0.6, 1.2); e.peekDur = rand(1.3, 2.0); e.path = null;
      }
      return out;
    }
    if (e.tactic === 'cover') {
      out.wantCrouch = e.peek ? 0 : 1;
      e.coverT += dt;
      if (!e.peek) {
        // 蹲在掩体后：检查是否被绕侧翼（蹲姿也能被看到 → 弃掩体）
        if (e.canSee && e.crouchT > 0.55) { e.tactic = 'fight'; e.coverCD = 3.2; e.tacticT = 0.3; e.repathT = 0; e.peek = false; return out; }
        if (distH < 5.5) { e.tactic = 'fight'; e.coverCD = 4; e.tacticT = 0.3; e.repathT = 0; return out; }
        if (e.coverT >= e.crouchDur) { e.peek = true; e.peekT = 0; e.coverT = 0; }
      } else {
        e.peekT += dt; out.wantShoot = true;
        if (e.peekT >= e.peekDur) {
          e.peek = false; e.coverT = 0; e.coverCycles++;
          e.crouchDur = rand(0.7, 1.3); e.peekDur = rand(1.2, 1.9);
          if (e.coverCycles >= 3 || e.hpFrac < 0.28) { e.tactic = 'fight'; e.coverCD = 5.0; e.tacticT = rand(1.0, 1.8); e.repathT = 0; }
        }
      }
      return out;
    }
    // --- fight ---
    if (e.tacticT <= 0) {
      e.tacticT = rand(1.0, 2.0);
      // 被瞄准 / 被击中 → 闪避
      if (e.dodgeCD <= 0 && distH > 4 && (e.hot > 0 || (e.combatT > 0.8 && Math.random() < 0.5)) && this.isAimedAt(e)) { this.startDodge(e, dxp, dzp, distH); return out; }
      // 扔手雷
      if (T.thrower && e.grenadeCD <= 0 && e.canSee && distH > 7 && distH < 27 && Math.random() < 0.55) {
        e.tactic = 'throw'; e.throwT = 0; e.throwReleased = false; return out;
      }
      // 找掩体
      const hurt = e.hpFrac < 0.72;
      if (e.coverCD <= 0 && hurt && distH > 6.5 && Math.random() < (T.key === 'assault' ? 0.35 : 0.72)) {
        const cp = this.findCover(e, dxp, dzp, distH);
        if (cp && this.setPath(e, cp.x, cp.z)) { e.tactic = 'toCover'; e.coverPoint = cp; e.peek = false; return out; }
        e.coverCD = 1.5;
      }
    }
    // 丢失视线超过 1 秒：沿寻路绕向最后目击位置，重新建立交战
    if (!e.canSee && e.lostT > 1.0) {
      if (!e.path || e.repathT <= 0) { e.repathT = rand(0.9, 1.5); this.setPath(e, e.lastSeen.x, e.lastSeen.z); }
      const rr = this.stepAlongPath(e);
      out.moveX = rr.vx; out.moveZ = rr.vz; out.moving = true; out.speed = T.run; out.wantShoot = false;
      return out;
    }
    out.wantShoot = true;
    if (distH > T.pref[1]) {
      // 推进：A* 绕过建筑
      out.speed = T.run; out.moving = true;
      if (!e.path || e.repathT <= 0) {
        e.repathT = rand(0.65, 1.15);
        this.setPath(e, p.pos.x + rand(-1, 1), p.pos.z + rand(-1, 1));
      }
      const r = this.stepAlongPath(e);
      out.moveX = r.vx; out.moveZ = r.vz;
      if (r.done) { e.repathT = Math.min(e.repathT, 0.12); e.moveX = dxp / distH; e.moveZ = dzp / distH; }
    } else if (distH < T.pref[0]) {
      // 后撤 + 侧移
      const ax = -dxp / distH, az = -dzp / distH, bx = -az * e.strafeDir, bz = ax * e.strafeDir;
      let mx = ax * 0.82 + bx * 0.45, mz = az * 0.82 + bz * 0.45; const ml = Math.hypot(mx, mz) || 1; mx /= ml; mz /= ml;
      if (blockedAt(ex + mx * 1.0, e.pos.y, ez + mz * 1.0, 0.4, 1.6, 0.5)) { e.strafeDir *= -1; mx = (ax - bx) / 1.2; mz = (az - bz) / 1.2; }
      out.moveX = mx; out.moveZ = mz; out.moving = true; out.speed = T.walk * 1.12; e.path = null;
    } else {
      // 保持距离：左右横移
      const sx = -dzp / distH * e.strafeDir, sz = dxp / distH * e.strafeDir;
      if (blockedAt(ex + sx * 1.1, e.pos.y, ez + sz * 1.1, 0.4, 1.6, 0.5) || e.strafeT <= 0) {
        if (blockedAt(ex + sx * 1.1, e.pos.y, ez + sz * 1.1, 0.4, 1.6, 0.5) || e.strafeT <= 0) {
          e.strafeDir *= -1; e.strafeT = rand(0.9, 2.1);
        }
      }
      out.moveX = -dzp / distH * e.strafeDir; out.moveZ = dxp / distH * e.strafeDir; out.moving = true;
      out.speed = T.walk * (T.key === 'assault' ? 1.2 : 0.95); e.path = null;
    }
    return out;
  }

  startDodge(e, dxp, dzp, distH) {
    const nx = dxp / distH, nz = dzp / distH;
    const side = Math.random() < 0.5 ? -1 : 1;
    let ax = -nz * side - nx * 0.35, az = nx * side - nz * 0.35; const l = Math.hypot(ax, az) || 1; ax /= l; az /= l;
    if (!navWorldFree(e.pos.x + ax * 2.2, e.pos.z + az * 2.2)) { ax = -(-nz * side) - nx * 0.35; az = -(nx * side) - nz * 0.35; const l2 = Math.hypot(ax, az) || 1; ax /= l2; az /= l2; }
    e.tactic = 'dodge'; e.dodgeDir.x = ax; e.dodgeDir.z = az; e.dodgeT = 0; e.dodgeDur = rand(0.5, 0.78);
  }
  /* 玩家是否正瞄着该敌人：视线方向与「玩家→敌人」夹角很小 */
  isAimedAt(e) {
    const cam = G.camera; cam.getWorldDirection(this._f);
    const dx = e.pos.x - cam.position.x, dy = (e.pos.y + 1.2 * e.type.scale) - cam.position.y, dz = e.pos.z - cam.position.z;
    const d = Math.hypot(dx, dy, dz) || 1;
    const dot = (dx * this._f.x + dy * this._f.y + dz * this._f.z) / d;
    if (dot < 0.975) return false; // ~13°
    // 视线不被遮挡
    return hasLOS(cam.position.x, cam.position.y, cam.position.z, e.pos.x, e.pos.y + 1.2, e.pos.z, 80);
  }
  /* 找能挡住玩家视线的掩体点 */
  findCover(e, dxp, dzp, distH) {
    const p = G.player;
    const pex = p.pos.x, pey = p.pos.y + p.eyeHCur, pez = p.pos.z;
    let best = null, bestScore = 1e9;
    const baseAng = Math.atan2(dzp, dxp);
    const seen = new Set();
    const tryPoint = (cx, cz) => {
      if (Math.abs(cx) > 70 || Math.abs(cz) > 70) return;
      const key = ((cx * 2) | 0) + ',' + ((cz * 2) | 0);
      if (seen.has(key)) return; seen.add(key);
      if (!navWorldFree(cx, cz) || blockedAt(cx, e.pos.y, cz, 0.45, 1.6, 0.5)) return;
      const dPlayer = Math.hypot(cx - pex, cz - pez);
      if (dPlayer < 5.5 || dPlayer > 36) return;
      const gy = groundY(cx, cz);
      // 蹲下后应当看不见玩家（头高 0.92m）；站起/探身时能看见
      if (hasLOS(pex, pey, pez, cx, gy + 0.92, cz, 70)) return;
      const peekOk = hasLOS(pex, pey, pez, cx, gy + 1.6, cz, 70);
      const score = Math.hypot(cx - e.pos.x, cz - e.pos.z) + (peekOk ? 0 : 2.4) + Math.abs(dPlayer - 15) * 0.06;
      if (score < bestScore) { bestScore = score; best = { x: cx, z: cz }; }
    };
    // 1) 网格环扫：绕敌人 2..11m、每圈 14 个方向，吸附到寻路格中心（保证 A* 可达）
    for (let r = 2; r <= 11; r++) {
      const cnt = 10 + r;
      for (let a = 0; a < cnt; a++) {
        const ang = baseAng + (a / cnt) * TAU + r * 0.61;
        const cx = e.pos.x + Math.cos(ang) * r, cz = e.pos.z + Math.sin(ang) * r;
        const [ix, iz] = navCellOf(cx, cz); const [sx, sz] = navCellCenter(ix, iz);
        tryPoint(sx, sz);
      }
      // 找到足够好的就近掩体就提前收手，省射线
      if (best && r >= 6) break;
    }
    // 2) 随机采样补充
    for (let i = 0; i < 14; i++) {
      const ang = i < 8 ? baseAng + (Math.random() < 0.5 ? -1 : 1) * rand(0.5, 2.3) : Math.random() * TAU;
      const rad = rand(2.2, 10);
      tryPoint(e.pos.x + Math.cos(ang) * rad, e.pos.z + Math.sin(ang) * rad);
    }
    return best;
  }

  /* ---------- 敌人开火 ---------- */
  enemyShoot(e, dist3) {
    const T = e.type, p = G.player, cam = G.camera, fx = G.fx;
    e.burstLeft--; e.recoil = 1; e.flashT = 0.06;
    if (e.burstLeft === 0) e.burstCD = rand(T.burstGap[0], T.burstGap[1]);
    e.root.updateMatrixWorld(true);
    e.muzzle.getWorldPosition(this._v);
    const mx = this._v.x, my = this._v.y, mz = this._v.z;
    cam.getWorldQuaternion(this._qc);
    this._f.set(0, 0, -1).applyQuaternion(this._qc); this._r.set(1, 0, 0).applyQuaternion(this._qc); this._u.set(0, 1, 0).applyQuaternion(this._qc);
    const ex = cam.position.x, ey = cam.position.y, ez = cam.position.z;
    const f = this._f, r = this._r, u = this._u;
    // 命中率模型
    const pv = Math.hypot(p.vel.x, p.vel.z), es = Math.hypot(e.vel.x, e.vel.z);
    let ch = T.acc * clamp(1.28 - dist3 / 52, 0.2, 1.08);
    if (!p.grounded) ch *= 0.5; else if (p.sprinting) ch *= 0.62; else if (pv > 1.0) ch *= 0.82;
    if (es > 1.0) ch *= 0.7;
    if (p.crouching) ch *= 0.86;
    ch *= clamp(1.06 - 0.028 * ((G.game.wave || 1) - 1), 0.66, 1.06);
    const hit = Math.random() < clamp(ch, 0.04, 0.92);
    const side = Math.random() < 0.5 ? -1 : 1, lat = side * rand(0.55, 1.75), upOff = rand(-0.75, 0.55), fwdOff = rand(-0.2, 0.75);
    let tx, ty, tz;
    if (hit) {
      tx = ex - f.x * 0.3 + r.x * rand(-0.18, 0.18) - u.x * 0.35;
      ty = ey - 0.42 + rand(-0.22, 0.15);
      tz = ez - f.z * 0.3 + r.z * rand(-0.18, 0.18) - u.z * 0.35;
    } else {
      tx = ex + r.x * lat + u.x * upOff + f.x * fwdOff;
      ty = ey + r.y * lat + u.y * upOff + f.y * fwdOff;
      tz = ez + r.z * lat + u.z * upOff + f.z * fwdOff;
    }
    let ax = tx - mx, ay = ty - my, az = tz - mz; let L = Math.hypot(ax, ay, az) || 1; ax /= L; ay /= L; az /= L;
    let endX = tx, endY = ty, endZ = tz, wh = null;
    if (!hit) {
      // 未命中：看这条弹道最终打在哪
      wh = raycastAll(mx, my, mz, ax, ay, az, 130, {});
      if (wh) { endX = wh.x; endY = wh.y; endZ = wh.z; }
      else { endX = mx + ax * 70; endY = my + ay * 70; endZ = mz + az * 70; }
    }
    // 靠近摄像机时截断：曳光终点至少距相机 1.3m
    const dotF = (endX - ex) * f.x + (endY - ey) * f.y + (endZ - ez) * f.z;
    const distE = Math.hypot(endX - ex, endY - ey, endZ - ez);
    if (distE < 1.35 || dotF < 1.3) {
      const k = 1.35 - dotF;
      endX += f.x * k; endY += f.y * k; endZ += f.z * k;
    }
    fx.muzzleFlash(mx, my, mz, ax, ay, az, 0.8 * (e.key === 'heavy' ? 1.35 : 1) * (e.key === 'assault' ? 0.8 : 1), false);
    fx.spawnTracer(mx, my, mz, endX, endY, endZ, { color: [1.5, 0.55, 0.28], trail: 4.2, width: e.key === 'heavy' ? 0.032 : 0.026, speed: 250, opacity: 0.82 });
    G.audio.shot(T.sound, e.pos, false);
    if (hit) {
      p.takeDamage(T.dmg, e.pos.x, e.pos.z, 'bullet');
    } else {
      if (wh) {
        fx.hitEffect(wh.surface || 'concrete', wh.x, wh.y, wh.z, wh.nx, wh.ny, wh.nz, ax, ay, az, { noDecal: false, small: true });
      }
      // 从耳边掠过：呼啸声
      if (Math.abs(lat) < 1.7 && fwdOff > -0.4) { G.audio.whiz(clamp(lat / 1.5, -1, 1)); }
    }
  }

  /* ---------- 受伤 / 死亡 ---------- */
  damageEnemy(e, dmg, head, dx, dy, dz, cause = 'bullet', weaponName = '') {
    if (e.dead) return false;
    e.hp -= dmg; e.hpFrac = clamp01(e.hp / e.maxHp); e.hot = 1;
    if (head && e.helmet && !e.helmetGone) this.popHelmet(e, dx, dy, dz);
    if (e.hp > 0) {
      e.staggerT = Math.max(e.staggerT, head ? 0.36 : 0.22);
      if (e.state === 'patrol' || e.state === 'search' || e.state === 'react') {
        this.enterCombat(e, true); e.reactionT = 0.2;
      }
      if (e.dodgeCD <= 0 && e.tactic === 'fight' && e.state === 'combat' && Math.hypot(dx, dz) > 0.01) {
        // 被击中 → 侧闪
        const distH = Math.hypot(e.pos.x - G.player.pos.x, e.pos.z - G.player.pos.z) || 1;
        this.startDodge(e, G.player.pos.x - e.pos.x, G.player.pos.z - e.pos.z, distH);
      }
      return false;
    }
    this.killEnemy(e, head, dx, dy, dz, cause, weaponName);
    return true;
  }

  killEnemy(e, head, dx, dy, dz, cause, weaponName) {
    e.dead = true; e.state = 'dead'; e.deadT = 0; e.fallK = 0; e.settled = false; e.settleT = 0; e.postT = 0; e.exploded = cause === 'explosion';
    e.crouchTarget = 0; e.killedByHead = head; e.deathCause = cause; e.deathWeapon = weaponName; e.burstLeft = 0;
    if (head && e.helmet && !e.helmetGone) { this.popHelmet(e, dx, dy, dz); }
    let fx = dx, fz = dz; const l = Math.hypot(fx, fz);
    if (l < 0.01) { fx = Math.sin(e.yaw); fz = Math.cos(e.yaw); } else { fx /= l; fz /= l; }
    const cy = Math.cos(e.yaw), sy = Math.sin(e.yaw);
    const lx = fx * cy - fz * sy, lz = fx * sy + fz * cy;
    e.fallAxis.set(lz, 0, -lx).normalize();
    e.qYaw.setFromAxisAngle(_UP, e.yaw);
    e.vel.set(0, 0, 0); e.vel._grounded = false;
    e.angVel.set(0, 0, 0);
    e.torso.rotation.set(0, 0, 0); e.body.position.set(0, 0, 0); e.body.position.y = -smoothstep(0, 1, e.crouchT) * 0.36;
    e.root.updateMatrixWorld(true);
    e.knockX = fx; e.knockZ = fz;
    if (G.game && G.game.onEnemyKilled) G.game.onEnemyKilled(e, head, cause, weaponName);
  }

  /* 爆炸伤害（按距离衰减 + 遮挡检测），返回击杀数 */
  explodeAt(x, y, z, radius, maxDmg, source = 'explosion') {
    let kills = 0;
    for (const e of this.list) {
      if (e.dead) continue;
      const sc = e.type.scale;
      const cx = e.pos.x, cy = e.pos.y + 1.05 * sc - e.crouchT * 0.3, cz = e.pos.z;
      const dx = cx - x, dy = cy - y, dz = cz - z; const d = Math.hypot(dx, dy, dz);
      if (d > radius) continue;
      // 遮挡：墙后只吃 30% 伤害
      const occl = hasLOS(x, y + 0.5, z, cx, cy, cz, radius + 3) ? 1 : 0.3;
      const fall = Math.pow(1 - clamp(d / radius, 0, 1), 1.25);
      const dmg = maxDmg * fall * occl;
      const hl = Math.hypot(dx, dz) || 1; const nxn = dx / hl, nzn = dz / hl;
      const wasAlive = !e.dead;
      this.damageEnemy(e, dmg, false, nxn, 0.25, nzn, 'explosion', source);
      if (wasAlive && e.dead) {
        kills++;
        // 冲击力抛飞
        const f = (0.35 + fall) * 13;
        e.exploded = true; e.deadT = 0; e.settled = false;
        e.vel.set(nxn * f + rand(-1, 1), 4.5 + fall * 7.5 + rand(0, 2), nzn * f + rand(-1, 1));
        e.vel._grounded = false;
        e.angVel.set(rand(-5, 5), rand(-4, 4), rand(-5, 5));
        e.pos.y += 0.08;
      }
    }
    return kills;
  }

  /* ---------- 头盔飞出 ---------- */
  popHelmet(e, dx, dy, dz) {
    if (!e.helmet || e.helmetGone) return;
    e.helmetGone = true;
    const pos = this._v; e.helmet.getWorldPosition(pos);
    const sx = pos.x, sy = pos.y, sz = pos.z;
    e.helmet.visible = false;
    let h = this.helmetPool.find((x) => !x.active);
    if (!h) {
      if (this.helmetPool.length >= 8) h = this.helmetPool[0];
      else {
        const g = new THREE.Group();
        const dome = new THREE.Mesh(egeo('helmet'), EMAT.rifle.helmet); g.add(dome);
        const vis = new THREE.Mesh(egeo('visor'), EMAT.visor); vis.position.set(0, 0.125, -0.105); g.add(vis);
        dome.castShadow = true;
        this.scene.add(g);
        h = { mesh: g, active: false, vel: new THREE.Vector3(), ang: new THREE.Vector3(), life: 0, radius: 0.2 };
        this.helmetPool.push(h);
      }
    }
    h.active = true; h.mesh.visible = true; h.life = 0;
    h.mesh.position.set(sx, sy, sz); h.mesh.scale.setScalar(e.type.scale);
    h.mesh.material = EMAT[e.key].helmet; h.mesh.children[0].material = EMAT[e.key].helmet;
    const hl = Math.hypot(dx, dz) || 1;
    h.vel.set((dx / hl) * rand(1.5, 3.2) + rand(-1, 1), rand(2.6, 4.2), (dz / hl) * rand(1.5, 3.2) + rand(-1, 1));
    h.ang.set(rand(-9, 9), rand(-7, 7), rand(-9, 9));
    h.mesh.rotation.set(Math.random() * TAU, Math.random() * TAU, Math.random() * TAU);
  }
  updateHelmets(dt) {
    for (const h of this.helmetPool) {
      if (!h.active) continue;
      h.life += dt;
      h.vel.y -= 20 * dt;
      h.mesh.position.addScaledVector(h.vel, dt);
      h.mesh.rotation.x += h.ang.x * dt; h.mesh.rotation.y += h.ang.y * dt; h.mesh.rotation.z += h.ang.z * dt;
      const gy = groundY(h.mesh.position.x, h.mesh.position.z) + 0.1;
      if (h.mesh.position.y < gy && h.vel.y < 0) {
        h.mesh.position.y = gy;
        const imp = -h.vel.y;
        h.vel.y = imp * 0.36; h.vel.x *= 0.6; h.vel.z *= 0.6; h.ang.multiplyScalar(0.55);
        if (imp > 1.2) G.audio.shell(0.45);
        if (imp < 1.4) { h.vel.set(0, 0, 0); h.ang.set(0, 0, 0); }
      }
      if (h.life > 7) { h.active = false; h.mesh.visible = false; }
    }
  }

  /* ---------- 死亡动画：倒地 / 抛飞 / 下沉 ---------- */
  updateDead(e, dt) {
    const sc = e.type.scale;
    e.deadT += dt;
    if (!e.settled) {
      if (e.exploded) {
        // 爆炸抛飞：弹道 + 翻滚 + 落地弹跳
        e.vel.y -= 22 * dt;
        const nx = e.pos.x + e.vel.x * dt, nz = e.pos.z + e.vel.z * dt;
        if (!blockedAt(nx, e.pos.y, e.pos.z, 0.32, 1.0, 0.5)) { e.pos.x = nx; e.pos.z = nz; }
        else { e.vel.x *= -0.25; e.vel.z *= -0.25; }
        e.pos.x = clamp(e.pos.x, -72, 72); e.pos.z = clamp(e.pos.z, -72, 72);
        e.pos.y += e.vel.y * dt;
        const w = e.angVel;
        this._q.setFromEuler(this._e.set(w.x * dt, w.y * dt, w.z * dt)); e.root.quaternion.multiply(this._q);
        const gy = groundY(e.pos.x, e.pos.z) + 0.22 * sc;
        if (e.pos.y <= gy) {
          e.pos.y = gy; const imp = -e.vel.y;
          e.vel.y = imp * 0.3; e.vel.x *= 0.55; e.vel.z *= 0.55; e.angVel.multiplyScalar(0.5);
          if (imp > 2.5) { this.dustAt(e.pos.x, e.pos.y, e.pos.z); }
          if (imp < 2.4 || e.deadT > 3.2) {
            e.exploded = false; e.settled = true; e.settleY = gy - 0.1 * sc; e.pos.y = e.settleY; e.postT = 0;
            // 落地后把姿态压低一点
            e.root.position.y = e.settleY - 0.62 * sc;
          }
        }
      } else {
        // 普通倒地：按中弹方向倒下（绕本地水平轴旋转）
        e.fallK = clamp01(e.fallK + dt / 0.52);
        const f = 1 - (1 - e.fallK) * (1 - e.fallK);
        e.root.quaternion.copy(e.qYaw).multiply(this._q.setFromAxisAngle(e.fallAxis, f * 1.47));
        const gy = groundY(e.pos.x, e.pos.z);
        e.pos.y = gy - Math.sin(f * Math.PI * 0.5) * 0.72 * sc;
        // 膝盖在倒地过程中先弯一下再伸直
        const bend = Math.sin(f * Math.PI) * 0.5;
        e.legL.knee.rotation.x = 0.1 + bend; e.legR.knee.rotation.x = 0.1 + bend * 0.7;
        if (e.fallK >= 1) {
          e.settleT += dt;
          if (e.settleT > 0.3) { e.settled = true; e.postT = 0; e.settleY = e.pos.y; }
        }
      }
    } else {
      // 沉降消失
      e.postT += dt;
      if (e.postT > 4.8) {
        e.sink = clamp01((e.postT - 4.8) / 1.5);
        e.root.position.y = e.settleY - e.sink * 1.75 * sc;
        if (e.sink >= 1) e.removeMe = true;
      }
    }
  }
  dustAt(x, y, z) {
    const fx = G.fx; if (!fx) return;
    for (let i = 0; i < 6; i++) fx.pSmoke.spawn({ x: x + rand(-0.4, 0.4), y: y - 0.2, z: z + rand(-0.4, 0.4), vx: rand(-1.4, 1.4), vy: rand(0.3, 1.2), vz: rand(-1.4, 1.4), life: rand(0.7, 1.3), s0: 0.3, s1: 1.6, c0: [0.36, 0.33, 0.29, 0.32], c1: [0.4, 0.38, 0.35, 0], drag: 1.6, grav: 0.15, wind: 1, ease: 0.5 });
  }

  /* ---------- 程序化动画 + 双臂 IK ---------- */
  animate(e, dt) {
    const T = e.type;
    e.crouchT = damp(e.crouchT, e.crouchTarget, 9, dt);
    const crouch = smoothstep(0, 1, e.crouchT);
    e.recoil = damp(e.recoil, 0, 15, dt);
    const c = Math.cos(e.yaw), s = Math.sin(e.yaw);
    const fx = -s, fz = -c, rx = c, rz = -s;
    const vFwd = e.vel.x * fx + e.vel.z * fz, vLat = e.vel.x * rx + e.vel.z * rz;
    const spd = Math.hypot(e.vel.x, e.vel.z);
    if (spd > 0.25) e.phase += dt * (3.4 + spd * 2.1);
    const ph = e.phase, sw = Math.sin(ph), cw = Math.cos(ph);
    const ampF = clamp(Math.abs(vFwd) / 4.2, 0, 1.1) * (1 - crouch * 0.45);
    const lat = clamp(vLat / 4.2, -1.15, 1.15) * (1 - crouch * 0.35);
    const sgn = vFwd >= 0 ? 1 : -1;
    e.root.rotation.y = e.yaw;
    // 骨盆 / 躯干
    const bob = Math.abs(sw) * 0.028 * ampF;
    const stag = e.staggerT > 0 ? Math.sin(clamp01(e.staggerT / 0.3) * PI) : 0;
    e.body.position.y = -crouch * 0.36 - bob - stag * 0.04;
    const lean = -crouch * 0.3 + clamp(vFwd / 7, -0.12, 0.2) * (1 - crouch * 0.3) + stag * 0.25 + e.recoil * -0.03;
    e.torso.rotation.x = lean;
    e.torso.rotation.z = clamp(-vLat / 9, -0.14, 0.14) * (1 - crouch * 0.5);
    e.torso.rotation.y = clamp(-vLat / 14, -0.2, 0.2) * 0.5;
    // 双腿
    const baseThigh = -crouch * 1.02, baseKnee = crouch * 1.52 + 0.07;
    e.legL.hip.rotation.x = baseThigh - sw * 0.66 * ampF * sgn;
    e.legR.hip.rotation.x = baseThigh + sw * 0.66 * ampF * sgn;
    e.legL.hip.rotation.z = -(0.045 + crouch * 0.1) + lat * 0.4 * sw;
    e.legR.hip.rotation.z = (0.045 + crouch * 0.1) + lat * 0.4 * sw;
    e.legL.knee.rotation.x = baseKnee + Math.max(0, Math.sin(ph + 0.95)) * 0.95 * ampF;
    e.legR.knee.rotation.x = baseKnee + Math.max(0, Math.sin(ph + Math.PI + 0.95)) * 0.95 * ampF;
    // 瞄准枢轴 + 头
    const aimA = clamp(e.aimPitch - lean, -1.15, 1.15) + e.recoil * 0.055;
    e.aimPivot.rotation.x = aimA;
    e.aimPivot.rotation.y = 0.04;
    e.head.rotation.x = -clamp(e.aimPitch, -0.9, 0.9) * 0.45;
    e.head.rotation.y = clamp(angleDelta(e.yaw, Math.atan2(-(G.player.pos.x - e.pos.x), -(G.player.pos.z - e.pos.z))), -0.6, 0.6) * (e.state === 'patrol' ? 0 : 0.35);
    // 枪：后坐 / 投雷时枪口下压
    let gunRx = e.recoil * 0.035, gunY = RIFLE_POS.y - e.recoil * 0.006, gunZ = RIFLE_POS.z + e.recoil * 0.045;
    if (e.tactic === 'throw') { const u = clamp01(e.throwT / 0.68); const k = Math.sin(u * PI); gunRx = -0.55 * k; gunY -= 0.05 * k; }
    e.rifle.position.set(RIFLE_POS.x, gunY, gunZ);
    e.rifle.rotation.x = gunRx;
    // 双臂 IK：目标点取枪上的握把节点
    _tR.copy(e.gripR.position).applyQuaternion(e.rifle.quaternion).add(e.rifle.position);
    _tL.copy(e.gripL.position).applyQuaternion(e.rifle.quaternion).add(e.rifle.position);
    solveArm(e.armR, _SH_R, _tR, 0.30, 0.29, _POLE_R);
    solveArm(e.armL, _SH_L, _tL, 0.30, 0.29, _POLE_L);
  }
}

/* 射线-球求交（返回最近正 t，无交返回 -1） */
function raySphere(ox, oy, oz, dx, dy, dz, cx, cy, cz, r) {
  const mx = ox - cx, my = oy - cy, mz = oz - cz;
  const b = mx * dx + my * dy + mz * dz;
  const c = mx * mx + my * my + mz * mz - r * r;
  if (c > 0 && b > 0) return -1;
  const disc = b * b - c;
  if (disc < 0) return -1;
  const t = -b - Math.sqrt(disc);
  return t >= 0 ? t : (c < 0 ? 0.01 : -1);
}
