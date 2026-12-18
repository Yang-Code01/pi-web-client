/* ============================================================
   05 · 地图区域（一）：工厂区 与 集装箱堆场
   ============================================================ */

/* 厂房锯齿屋顶（北向采光天窗 + 山墙三角封板） */
function sawtoothRoof(x0, x1, z0, z1, yBase, teeth, mat = 'roofCorr') {
  const totalW = x1 - x0, tw = totalW / teeth, span = z1 - z0, zc = (z0 + z1) / 2;
  const rise = 2.15;
  const rng = mulberry(4242);
  for (let i = 0; i < teeth; i++) {
    const xa = x0 + i * tw, xb = xa + tw;
    const slopeLen = Math.hypot(tw, rise), ang = Math.atan2(rise, tw);
    // 斜屋面
    W.b.add(mat, new THREE.BoxGeometry(slopeLen + 0.12, 0.16, span + 0.3), TRS((xa + xb) / 2, yBase + rise / 2, zc, 0, 0, ang), { texScale: 2.4 });
    // 低端檐口封边
    addBoxTo('paintDark', 0.16, 0.24, span + 0.3, xa, yBase + 0.02, zc);
    // 高端竖向采光带（朝 -X）
    const sk = rng() < 0.45 ? 0 : rng() < 0.6 ? 1 : 2;
    const gl = sk === 0 ? 'glass' : sk === 1 ? 'glassDark' : 'glassLit';
    const gx = xb - 0.08;
    addBoxTo(gl === 'glass' ? 'glass' : gl, 0.1, rise - 0.12, span - 0.6, gx, yBase + rise / 2, zc);
    // 采光带钢框
    addBoxTo('paintDark', 0.2, 0.16, span + 0.2, gx, yBase + 0.04, zc);
    addBoxTo('paintDark', 0.2, 0.16, span + 0.2, gx, yBase + rise, zc);
    for (let z = z0 + 0.4; z <= z1 - 0.3; z += 2.4) addBoxTo('paintDark', 0.17, rise, 0.1, gx, yBase + rise / 2, z);
    // 山墙三角封板（两端）
    if (i === 0 || i === teeth) { /* noop */ }
    const tri = new THREE.Shape();
    tri.moveTo(0, 0); tri.lineTo(tw, 0); tri.lineTo(tw, rise); tri.closePath();
    const tg = new THREE.ExtrudeGeometry(tri, { depth: 0.26, bevelEnabled: false });
    W.b.add('brick', tg, TRS(xa, yBase, z0 - 0.3, 0, 0, 0), { texScale: 2.6 });
    W.b.add('brick', tg, TRS(xa, yBase, z1 + 0.04, 0, 0, 0), { texScale: 2.6 });
  }
  // 屋脊纵向檩条（细节层次）
  for (let i = 0; i <= teeth; i += 1) {
    const xb = x0 + i * tw;
    addBoxTo('paintDark', 0.14, 0.14, span + 0.25, xb, yBase + rise + 0.12, zc);
  }
}

/* 储罐：基础 + 罐体 + 色带 + 锥顶 + 护栏 + 爬梯 + 顶部接管 */
function storageTank(x, z, r, h, mat, bandMat = 'paintRed', baseY = 0.05) {
  wCyl('concrete', r + 0.45, r + 0.5, 0.45, x, baseY + 0.22, z, { seg: 22 });
  wCyl(mat, r, r, h, x, baseY + 0.45 + h / 2, z, { seg: 22 });
  // 环向焊缝 / 加强圈
  const nRings = Math.max(2, Math.round(h / 2.6));
  for (let i = 1; i < nRings; i++) {
    const g = new THREE.TorusGeometry(r + 0.025, 0.045, 4, 22); g.rotateX(PI / 2);
    W.b.add('paintDark', g, TRS(x, baseY + 0.45 + (h * i) / nRings, z), { uv: 'local', uvScale: [1, 1] });
  }
  // 红色警示色带
  wCyl(bandMat, r + 0.035, r + 0.035, 0.75, x, baseY + 0.45 + h * 0.72, z, { seg: 22 });
  // 锥顶 + 顶环
  wCyl('rust', r * 0.16, r * 1.03, 1.1, x, baseY + 0.45 + h + 0.55, z, { seg: 22 });
  const top = new THREE.TorusGeometry(r + 0.02, 0.035, 4, 22); top.rotateX(PI / 2);
  W.b.add('paintDark', top, TRS(x, baseY + 0.45 + h + 0.02, z), { uv: 'local', uvScale: [1, 1] });
  // 护栏立柱 + 扶手
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU;
    addBoxTo('paintDark', 0.05, 0.9, 0.05, x + Math.cos(a) * (r - 0.08), baseY + 0.45 + h + 0.47, z + Math.sin(a) * (r - 0.08));
  }
  const rail = new THREE.TorusGeometry(r - 0.08, 0.028, 4, 22); rail.rotateX(PI / 2);
  W.b.add('paintDark', rail, TRS(x, baseY + 0.45 + h + 0.92, z), { uv: 'local', uvScale: [1, 1] });
  // 爬梯（+X 侧）
  const lxp = x + r + 0.16;
  wPipe('paintDark', new THREE.Vector3(lxp, baseY, z - 0.24), new THREE.Vector3(lxp, baseY + 0.45 + h + 0.9, z - 0.24), 0.035, { seg: 6 });
  wPipe('paintDark', new THREE.Vector3(lxp, baseY, z + 0.24), new THREE.Vector3(lxp, baseY + 0.45 + h + 0.9, z + 0.24), 0.035, { seg: 6 });
  for (let y = 0.5; y < h + 0.4; y += 0.38) addBoxTo('paintDark', 0.04, 0.04, 0.48, lxp, baseY + y, z);
  // 爬梯护笼（环 + 竖条）
  for (let y = 2.2; y < h + 0.2; y += 1.9) {
    const cage = new THREE.TorusGeometry(0.42, 0.03, 4, 12, PI * 1.25); cage.rotateY(PI / 2); cage.rotateX(PI / 2);
    W.b.add('paintDark', cage, TRS(lxp + 0.2, baseY + y, z, 0, 0, 0), { uv: 'local', uvScale: [1, 1] });
  }
  for (const dz of [-0.4, 0, 0.4]) wPipe('paintDark', new THREE.Vector3(lxp + 0.42, baseY + 2.2, z + dz), new THREE.Vector3(lxp + 0.42, baseY + h + 0.25, z + dz), 0.022, { seg: 5 });
  // 顶部 = 人孔 / 接管
  wCyl('paintDark', 0.28, 0.3, 0.35, x, baseY + 0.45 + h + 1.25, z, { seg: 10 });
  addCollider(x, baseY + 0.4 + h / 2, z, (r + 0.5) * 2, h + 1.5, (r + 0.5) * 2, 'metal', 'tank');
}

/* 管廊：H 钢立柱 + 横梁 + 多层管线 + 阀组 */
function pipeRack(x0, x1, z, yTop = 4.6) {
  const n = Math.round((x1 - x0) / 6);
  for (let i = 0; i <= n; i++) {
    const x = lerp(x0, x1, i / n);
    addBoxTo('paintDark', 0.24, yTop, 0.24, x, yTop / 2 + 0.05, z);
    addBoxTo('concrete', 0.55, 0.2, 0.55, x, 0.1, z);
    for (const yy of [yTop - 0.25, yTop - 1.15]) {
      addBoxTo('paintDark', 0.16, 0.16, 1.7, x, yy, z);
      for (const dz of [-0.72, 0.72]) addBoxTo('paintDark', 0.08, 0.42, 0.08, x, yy + 0.29, z + dz);
    }
    addBoxTo('paintDark', 0.12, 1.1, 0.12, x, yTop - 0.7, z + 0.6, { rz: 0.7 });
    addBoxTo('paintDark', 0.12, 1.1, 0.12, x, yTop - 0.7, z - 0.6, { rz: -0.7 });
    addCollider(x, 1.2, z, 0.4, 2.4, 0.4, 'metal', 'post');
  }
  const specs = [
    { y: yTop + 0.3, z: z - 0.55, r: 0.17, mat: 'rustRed' },
    { y: yTop + 0.3, z: z - 0.18, r: 0.13, mat: 'paintYellow' },
    { y: yTop + 0.12, z: z + 0.25, r: 0.16, mat: 'rust' },
    { y: yTop - 0.78, z: z + 0.5, r: 0.1, mat: 'paintWhite' },
  ];
  for (const s of specs) {
    wPipe(s.mat, new THREE.Vector3(x0 - 0.8, s.y, s.z), new THREE.Vector3(x1 + 0.8, s.y, s.z), s.r, { seg: 10 });
    for (let i = 0; i <= n; i++) {
      const x = lerp(x0, x1, i / n);
      addBoxTo('paintDark', 0.14, 0.16, 0.5, x, s.y - s.r - 0.04, s.z);
    }
    // 法兰盘
    for (let x = x0 + 4; x < x1; x += 11.5) {
      wCyl('paintDark', s.r * 1.45, s.r * 1.45, 0.12, x, s.y, s.z, { seg: 12, rx: 0, rz: PI / 2 });
    }
  }
  // 两端落管 + 阀组
  for (const ex of [x0 - 0.75, x1 + 0.75]) {
    wPipe('rustRed', new THREE.Vector3(ex, yTop + 0.3, z - 0.55), new THREE.Vector3(ex, 0.9, z - 0.55), 0.17, { seg: 10 });
    wCyl('paintDark', 0.32, 0.32, 0.14, ex, yTop - 0.6, z - 0.55, { seg: 12 });
    // 阀轮
    const wheelG = new THREE.TorusGeometry(0.26, 0.04, 5, 12);
    W.b.add('paintRed', wheelG, TRS(ex - 0.34, 1.55, z - 0.55, 0, 0, PI / 2), { uv: 'local', uvScale: [1, 1] });
    addBoxTo('rustRed', 0.32, 0.06, 0.06, ex - 0.18, 1.55, z - 0.55);
    addBoxTo('paintDark', 1.1, 1.3, 1.1, ex, 0.68, z - 0.55);
  }
}

/* ============================================================
   工厂区（西北象限）
   ============================================================ */
function buildFactory() {
  const baseY = 0.05;
  W.b.add('concrete', new THREE.BoxGeometry(58, 0.1, 58), TRS(-42.5, 0, -42.5), { texScale: 3.6 });
  // 场区油污块
  W.b.add('tar', new THREE.BoxGeometry(9, 0.015, 5), TRS(-21, 0.056, -45), { texScale: 2.5 });
  W.b.add('tar', new THREE.BoxGeometry(5, 0.015, 7), TRS(-33, 0.056, -25), { texScale: 2.5 });

  /* ---- 主厂房 ---- */
  const fx = -44, fz = -47, fw = 36, fd = 30, wallH = 8.4;
  wBox('brick', fw, wallH, fd, fx, baseY + wallH / 2, fz, { solid: true, tag: 'building' });
  // 基座（勒脚）
  for (const s of [-1, 1]) {
    addBoxTo('concreteDark', fw + 0.24, 1.15, 0.15, fx, baseY + 0.575, fz + s * (fd / 2 + 0.04));
    addBoxTo('concreteDark', 0.15, 1.15, fd + 0.24, fx + s * (fw / 2 + 0.04), baseY + 0.575, fz);
  }
  // 壁柱
  for (let i = 0; i <= 6; i++) {
    const px = fx - fw / 2 + (fw * i) / 6;
    for (const s of [-1, 1]) {
      addBoxTo('brick', 0.72, wallH - 0.9, 0.28, px, baseY + (wallH - 0.9) / 2 + 0.9, fz + s * (fd / 2 + 0.08));
      addBoxTo('concreteLight', 0.82, 0.22, 0.36, px, baseY + wallH - 0.2, fz + s * (fd / 2 + 0.06));
    }
  }
  for (let i = 0; i <= 5; i++) {
    const pz = fz - fd / 2 + (fd * i) / 5;
    for (const s of [-1, 1]) {
      addBoxTo('brick', 0.28, wallH - 0.9, 0.72, fx + s * (fw / 2 + 0.08), baseY + (wallH - 0.9) / 2 + 0.9, pz);
      addBoxTo('concreteLight', 0.36, 0.22, 0.82, fx + s * (fw / 2 + 0.06), baseY + wallH - 0.2, pz);
    }
  }
  // 檐口线脚
  addBeltCourse(fx, fz, fw, fd, baseY + wallH - 0.1, 'concrete', 0.3, 0.16);

  // 高窗（工业格窗）
  const winRowsE = [[-56.6, 1], [-52.2, 0], [-41.4, 2], [-37.0, 1]];
  winRowsE.forEach(([z, st], i) => windowAt(fx + fw / 2 + 0.06, baseY + 5.1, z, PI / 2, 2.7, 3.5, st, 'paintDark'));
  winRowsE.forEach(([z, st], i) => windowAt(fx - fw / 2 - 0.06, baseY + 5.1, z + 2, -PI / 2, 2.7, 3.5, (st + 1) % 3, 'paintDark'));
  [-59.2, -53.0, -46.8, -40.6, -34.4, -29.2].forEach((x, i) => windowAt(x, baseY + 5.1, fz + fd / 2 + 0.06, 0, 2.8, 3.6, (i * 2 + 1) % 3, 'paintDark'));
  [-59.2, -53.0, -46.8, -40.6, -34.4, -29.2].forEach((x, i) => windowAt(x, baseY + 5.1, fz - fd / 2 - 0.06, PI, 2.8, 3.6, (i + 1) % 3, 'paintDark'));

  // 东侧大滑门（半开）
  const dx = fx + fw / 2 + 0.05;
  addBoxTo('glassDark', 0.12, 5.1, 7.0, dx - 0.02, baseY + 2.58, fz);
  addBoxTo('paintDark', 0.3, 0.4, 7.8, dx + 0.08, baseY + 5.35, fz);
  addBoxTo('paintDark', 0.3, 5.15, 0.42, dx + 0.08, baseY + 2.6, fz - 3.7);
  addBoxTo('paintDark', 0.3, 5.15, 0.42, dx + 0.08, baseY + 2.6, fz + 3.7);
  addBoxTo('paintDark', 0.12, 0.14, 15.5, dx + 0.35, baseY + 5.32, fz);
  // 滑开的门扇
  W.b.add('corrDark', new RoundedBoxGeometry(0.16, 5.0, 4.4, 1, 0.03), TRS(dx + 0.34, baseY + 2.56, fz + 2.5), { texScale: 2.3 });
  for (let i = 0; i < 5; i++) addBoxTo('paintDark', 0.05, 4.9, 0.12, dx + 0.44, baseY + 2.56, fz + 0.5 + i * 1.0);
  addBoxTo('paintDark', 0.08, 0.24, 0.3, dx + 0.5, baseY + 2.5, fz + 1.6);
  // 门内地面坡道
  W.b.add('concreteDark', new THREE.BoxGeometry(3.2, 0.14, 7.2), TRS(dx + 1.45, baseY + 0.03, fz), { texScale: 2.4 });
  // 墙上的老厂牌
  signBoard('facSign', ['第七机械厂'], { bg: '#2b2a25', fg: '#c8b98f', border: 'rgba(200,185,143,.4)', fs: 108, rust: true, seed: 51 }, dx + 0.12, baseY + 7.25, fz, PI / 2, 6.2, 1.1);

  // 锯齿屋顶
  sawtoothRoof(fx - fw / 2, fx + fw / 2, fz - fd / 2, fz + fd / 2, baseY + wallH + 0.05, 4, 'roofCorr');

  /* ---- 烟囱 ---- */
  const chx = -22.5, chz = -67.5;
  wCyl('concreteDark', 3.3, 3.6, 3.2, chx, baseY + 1.6, chz, { seg: 20 });
  wCyl('brick', 2.0, 2.55, 28.5, chx, baseY + 3.2 + 14.25, chz, { seg: 20 });
  for (const yy of [9, 17, 25, 31]) wCyl('concrete', 2.42 - (yy - 9) * 0.022, 2.46 - (yy - 9) * 0.022, 0.5, chx, baseY + yy, chz, { seg: 20 });
  wCyl('rust', 1.86, 2.02, 1.6, chx, baseY + 31.7 + 0.8, chz, { seg: 20 });
  wCyl('black', 1.68, 1.7, 0.2, chx, baseY + 33.35, chz, { seg: 20 });
  // 爬梯（朝东南侧）
  for (const off of [-0.26, 0.26]) {
    wPipe('paintDark', new THREE.Vector3(chx + 2.35 + off, baseY + 0.5, chz + 1.05), new THREE.Vector3(chx + 2.05 + off, baseY + 33.0, chz + 0.75), 0.04, { seg: 5 });
  }
  for (let y = 1.2; y < 32.6; y += 1.05) {
    const t = (y - 0.5) / 32.5;
    addBoxTo('paintDark', 0.56, 0.045, 0.045, chx + lerp(2.35, 2.05, t), baseY + y, chz + lerp(1.05, 0.75, t));
  }
  // 烟囱基座消防爬梯平台
  addBoxTo('paintDark', 3.4, 0.1, 1.2, chx + 2.1, baseY + 3.25, chz + 1.0);
  for (const ox of [-1.6, 0, 1.6]) addBoxTo('paintDark', 0.05, 1.0, 0.05, chx + 2.1 + ox, baseY + 3.8, chz + 1.56);
  addBoxTo('paintDark', 3.4, 0.05, 0.05, chx + 2.1, baseY + 4.3, chz + 1.56);
  addCollider(chx, baseY + 2.4, chz, 7.2, 4.8, 7.2, 'brick', 'chimney');
  G.chimneySmoke = { x: chx, y: baseY + 34.2, z: chz };

  /* ---- 储罐区 ---- */
  storageTank(-67.5, -38, 3.6, 9.5, 'rustPanels', 'paintRed');
  storageTank(-67.5, -22.5, 3.0, 8.2, 'paintWhite', 'paintRed');
  storageTank(-67.8, -54.5, 2.6, 7.2, 'paintCream', 'paintGreen');
  // 储罐顶部连接管
  wPipe('rustRed', new THREE.Vector3(-67.5, 11.1, -38), new THREE.Vector3(-67.5, 11.1, -22.5), 0.14, { seg: 8 });
  wPipe('rustRed', new THREE.Vector3(-67.5, 11.1, -22.5), new THREE.Vector3(-62.5, 5.0, -29.2), 0.14, { seg: 8 });

  /* ---- 管廊 ---- */
  pipeRack(-68, -29, -29.2, 4.6);
  // 管廊到办公楼的支管
  wPipe('paintYellow', new THREE.Vector3(-55, 4.9, -29.0), new THREE.Vector3(-55, 5.3, -24.2), 0.11, { seg: 8 });
  wPipe('paintYellow', new THREE.Vector3(-55, 5.3, -24.2), new THREE.Vector3(-52, 5.3, -23.9), 0.11, { seg: 8 });

  /* ---- 厂区办公楼 ---- */
  const ox = -52, oz = -20, ow = 12, od = 8, oh = 7.3;
  wBox('plasterGrey', ow, oh, od, ox, baseY + oh / 2, oz, { solid: true, tag: 'building' });
  for (const s of [-1, 1]) {
    addBoxTo('concreteDark', ow + 0.2, 0.9, 0.14, ox, baseY + 0.45, oz + s * (od / 2 + 0.03));
    addBoxTo('concreteDark', 0.14, 0.9, od + 0.2, ox + s * (ow / 2 + 0.03), baseY + 0.45, oz);
  }
  addBeltCourse(ox, oz, ow, od, baseY + 3.55, 'concrete', 0.2, 0.13);
  // 屋顶
  W.b.add('tar', new THREE.PlaneGeometry(ow - 0.3, od - 0.3), TRS(ox, baseY + oh + 0.02, oz, -PI / 2, 0, 0), { texScale: 2.5 });
  addParapet(ox, oz, ow, od, baseY + oh, 0.52, 0.28, 'concrete');
  addWindowsAll(ox, oz, ow, od, { y0: baseY, floors: 2, floorH: 3.35, winW: 1.2, winH: 1.45, bay: 2.5, margin: 1.5, frameMat: 'paintDark', seed: 412, glassRatio: 0.3, facades: 'nse' });
  // 东立面入口门 + 台阶 + 雨篷
  const odex = ox + ow / 2 + 0.06;
  addBoxTo('paintDark', 1.2, 2.3, 0.12, odex, baseY + 1.2, oz - 1.0, { ry: PI / 2 });
  addBoxTo('glassLit', 0.95, 0.75, 0.04, odex + 0.05, baseY + 1.75, oz - 1.0, { ry: PI / 2 });
  addBoxTo('concreteLight', 1.8, 0.18, 0.85, odex + 0.36, baseY + 0.05, oz - 1.0);
  addBoxTo('concreteLight', 1.8, 0.18, 0.55, odex + 0.36, baseY + 0.22, oz - 1.0);
  addBoxTo('roofCorrRust', 1.9, 0.07, 2.0, odex + 0.72, baseY + 2.65, oz - 1.0, { rz: -0.16, ry: PI / 2 });
  signBoard('officeSign', ['第七机械厂 · 办公楼'], { bg: '#1a1c1d', fg: '#d9c9a3', border: 'rgba(217,201,163,.25)', fs: 54, seed: 77 }, odex + 0.14, baseY + 3.05, oz - 1.9, PI / 2, 2.2, 0.4);
  acUnit(odex + 0.02, baseY + 4.7, oz + 2.4, PI / 2);
  acUnit(odex + 0.02, baseY + 1.55, oz + 2.7, PI / 2);
  addDownpipe(ox + ow / 2 + 0.1, oz - od / 2 + 0.12, baseY, baseY + oh + 0.3);
  addDownpipe(ox - ow / 2 - 0.1, oz + od / 2 - 0.12, baseY, baseY + oh + 0.3);
  addGraffiti(ox + ow / 2 + 0.07, baseY + 1.6, oz + 1.7, PI / 2, 3.2, 1.6, 5);

  /* ---- 厂区围墙（留出入口） ---- */
  const yardWall = (x1, z1, x2, z2) => {
    const len = dist2D(x1, z1, x2, z2), ry = Math.atan2(x2 - x1, z2 - z1);
    const cx = (x1 + x2) / 2, cz = (z1 + z2) / 2, h = 2.1;
    W.b.add('brick', new THREE.BoxGeometry(0.32, h, len), TRS(cx, baseY + h / 2, cz, 0, ry, 0), { texScale: 2.6 });
    W.b.add('concreteLight', new THREE.BoxGeometry(0.44, 0.12, len), TRS(cx, baseY + h + 0.06, cz, 0, ry, 0), { texScale: 2 });
    const n = Math.max(1, Math.round(len / 3.2));
    for (let i = 0; i <= n; i++) {
      const t = i / n, px = lerp(x1, x2, t), pz = lerp(z1, z2, t);
      W.b.add('concrete', new THREE.BoxGeometry(0.5, h + 0.36, 0.5), TRS(px, baseY + (h + 0.36) / 2, pz), { texScale: 2.4 });
    }
    addCollider(cx, baseY + h / 2, cz, 0.4, h + 0.2, len, 'brick', 'wall', ry);
  };
  yardWall(-12.9, -71, -12.9, -33.2); yardWall(-12.9, -25.8, -12.9, -13.2);
  yardWall(-71, -13.0, -25.2, -13.0); yardWall(-17.8, -13.0, -12.9, -13.0);

  /* ---- 厂区散件 ---- */
  vehicle(-18.6, -42.5, PI / 2 + 0.04, 'pickup', 'paintGreen', false, { cargo: false });
  crate(-19.2, baseY, -50.4, 1.0, 0.15, 'wood'); addCollider(-19.2, baseY + 0.4, -50.4, 1.0, 0.8, 1.0, 'wood', 'crate');
  crate(-19.3, baseY + 0.8, -50.35, 0.86, -0.1, 'woodOld'); addCollider(-19.3, baseY + 1.2, -50.35, 0.86, 0.74, 0.86, 'wood', 'crate');
  crate(-18.0, baseY, -49.4, 0.9, 0.5, 'woodOld'); addCollider(-18.0, baseY + 0.36, -49.4, 0.9, 0.75, 0.9, 'wood', 'crate');
  crate(-18.4, baseY, -55.6, 1.1, -0.2, 'wood'); addCollider(-18.4, baseY + 0.44, -55.6, 1.1, 0.9, 1.1, 'wood', 'crate');
  crate(-16.8, baseY, -54.2, 0.8, 0.7, 'woodOld'); addCollider(-16.8, baseY + 0.3, -54.2, 0.8, 0.65, 0.8, 'wood', 'crate');
  palletStack(-16.2, baseY, -45.6, 5, 0.1); addCollider(-16.2, baseY + 0.4, -45.6, 1.25, 0.8, 1.05, 'wood', 'pallet');
  pallet(-16.5, baseY + 0.02, -58.6, 0.7, 0.1); 
  tireStack(-15.0, baseY, -60.4, 4); tireStack(-15.9, baseY, -61.0, 2, 0.3);
  staticDrum(-64.2, baseY, -19.6, 'rustRed', 0.4); staticDrum(-63.4, baseY, -20.6, 'rust', 1.1); staticDrum(-63.2, baseY, -19.3, 'paintBlue', 2.1);
  staticDrum(-21.4, baseY, -28.6, 'rust', 0.3); staticDrum(-22.5, baseY, -28.2, 'rustRed', 1.6);
  rubblePile(-14.6, baseY + 0.1, -17.0, 9, 1.3, 'concrete'); rubblePile(-27.2, baseY + 0.08, -28.3, 7, 1.1, 'concrete');
  deadTree(-17.6, -20.2, 0.95); deadTree(-60.5, -14.6, 1.05);
  addPuddle(-18.2, -40.5, 1.9, 1.1, 1); addPuddle(-34.5, -26.5, 2.3, 1.3, 2); addPuddle(-57.5, -14.8, 1.6, 0.9, 3);
  addGrass(-13.8, -50.5, 0.9); addGrass(-13.4, -60, 0.7); addGrass(-14.0, -30.4, 1.0); addGrass(-40.5, -14.2, 0.8); addGrass(-44.5, -13.8, 0.75);
  for (let i = 0; i < 14; i++) addGrass(rand(-68, -16), rand(-70, -16), 0.55 + Math.random() * 0.5);
}

/* ============================================================
   集装箱堆场（东北象限）
   ============================================================ */
function buildContainerYard() {
  const baseY = 0.05;
  // 堆场只占东南区北半条（z −37.4…−13），南侧留给加油站
  W.b.add('concrete', new THREE.BoxGeometry(58, 0.1, 24.4), TRS(42.5, 0, -25.2), { texScale: 3.8 });
  W.b.add('asphalt', new THREE.BoxGeometry(50, 0.02, 4.0), TRS(42, baseY + 0.004, -29.8), { texScale: 4 });
  const slots = [
    // 南排（z≈-34）
    [18, -34.0, 0, 2, 'corrRed'], [25.5, -34.0, 0, 1, 'corrBlue'], [35.5, -34.0, 0, 3, 'corrGreen'], [42.5, -34.0, 0, 1, 'corrYellow'],
    [49.5, -34.0, PI / 2, 1, 'corrDark'], [55.5, -34.0, 0, 2, 'corrTeal'], [62.5, -34.0, 0, 1, 'corrWhite'], [68.6, -34.0, PI / 2, 1, 'corrDark'],
    // 中排（z≈-25）
    [34.8, -25.0, 0, 1, 'corrYellow'], [47.5, -25.0, 0, 1, 'corrTeal'], [61.5, -25.0, 0, 1, 'corrRed'],
    // 北排（z≈-18.5，大门通道 x 24.5..32.5 留空）
    [19.8, -18.5, PI / 2, 1, 'corrBlue'], [36.5, -18.5, 0, 2, 'corrOrange'], [51.5, -18.5, PI / 2, 1, 'corrBlue'], [57.5, -18.5, 0, 1, 'corrOrange'], [64.5, -18.5, 0, 2, 'corrBrown'],
  ];
  for (const [x, z, ry, n, mat] of slots) for (let l = 0; l < n; l++) container(x, baseY, z, ry, mat, l);

  // 单箱特写：门口开箱 + 斜靠的门
  const ox = 44.5, oz = -19.0, ory = 0.18;
  container(ox, baseY, oz, ory, 'corrTeal', 0);
  // 掀开的一扇箱门
  const root = TRS(ox, baseY, oz, 0, ory, 0);
  W.b.add('corrTeal', new THREE.BoxGeometry(1.12, 2.36, 0.06), mul4(root, TRS(6.06 / 2 + 0.48, 1.32, 1.2 + 0.42, 0, -1.05, 0)));
  // 箱内阴影
  addBoxTo('glassDark', 0.05, 2.25, 2.1, ox + Math.cos(ory) * 3.02, baseY + 1.32, oz - Math.sin(ory) * 3.02, { ry: ory });

  /* ---- 围栏（两个大门） ---- */
  fenceLine(13.4, -37.2, 13.4, -32.4, 2.4);
  fenceLine(13.4, -27.6, 13.4, -13.4, 2.4);
  fenceLine(13.4, -37.2, 28.6, -37.2, 2.4);
  fenceLine(13.4, -13.4, 24.5, -13.4, 2.4);
  fenceLine(32.5, -13.4, 70, -13.4, 2.4);
  // 大门门柱 + 门楣招牌
  for (const gx of [24.5, 32.5]) {
    wBox('concreteLight', 0.6, 4.4, 0.6, gx, 2.2, -13.4, { solid: true, tag: 'post', texScale: 2 });
  }
  addBoxTo('paintDark', 8.8, 0.28, 0.28, 28.5, 4.1, -13.4);
  addBoxTo('paintDark', 8.8, 0.2, 0.2, 28.5, 3.35, -13.4);
  // 半开的铁栅门
  for (const [gx, dir] of [[24.6, 1], [32.4, -1]]) {
    for (let i = 0; i < 9; i++) addBoxTo('paintDark', 0.05, 2.6, 0.05, gx + dir * 0.3 * (1 + i * 0.9), 1.45, -13.4 + dir * 0.12 * i);
    for (const yy of [0.3, 1.4, 2.65]) addBoxTo('paintDark', 0.06, 0.06, 3.2, gx + dir * 1.55, yy, -13.4 + dir * 1.5, { ry: dir * 0.5 });
  }
  signBoard('yardSign', ['港务集装箱堆场'], { bg: '#1f2a2c', fg: '#e3d7ba', border: 'rgba(227,215,186,.3)', fs: 96, seed: 21, rust: true }, 28.5, 3.78, -13.26, 0, 6.2, 0.72);
  // 门卫室
  const gx = 15.2, gz = -15.9;
  wBox('paintCream', 2.6, 2.6, 2.6, gx, baseY + 1.3, gz, { solid: true, tag: 'building', texScale: 2.2 });
  wBox('roofCorrRust', 3.2, 0.14, 3.2, gx, baseY + 2.72, gz, { texScale: 2.2 });
  addBoxTo('glassDark', 1.5, 1.0, 0.06, gx, baseY + 1.72, gz + 1.32);
  addBoxTo('paintDark', 1.7, 0.08, 0.1, gx, baseY + 1.18, gz + 1.34);
  addBoxTo('paintDark', 1.0, 2.0, 0.07, gx + 0.4, baseY + 1.02, gz - 1.32, { ry: PI });
  acUnit(gx - 0.2, baseY + 1.95, gz + 1.36, 0);

  /* ---- 散件 ---- */
  vehicle(43.2, -29.9, 0.05, 'truck', 'paintWhite', false, { cargo: 'corrBlue' });
  palletStack(37.4, baseY, -29.9, 5, 0.2); addCollider(37.4, baseY + 0.45, -29.9, 1.3, 0.9, 1.1, 'wood', 'pallet');
  palletStack(36.9, baseY, -31.0, 3, -0.15);
  crate(53.4, baseY, -30.2, 1.0, 0.2, 'wood'); addCollider(53.4, baseY + 0.4, -30.2, 1.0, 0.8, 1.0, 'wood', 'crate');
  crate(54.5, baseY, -30.7, 0.85, -0.3, 'woodOld'); addCollider(54.5, baseY + 0.34, -30.7, 0.85, 0.7, 0.85, 'wood', 'crate');
  crate(53.7, baseY + 0.8, -30.3, 0.8, 0.6, 'woodOld');
  tireStack(26.6, baseY, -29.4, 4); tireStack(27.3, baseY, -28.7, 2, 0.3);
  staticDrum(57.6, baseY, -35.6, 'paintBlue', 0.3); staticDrum(58.4, baseY, -36.4, 'rust', 1.3); staticDrum(56.9, baseY, -36.7, 'rustRed', 2.2);
  staticDrum(66.2, baseY, -24.8, 'rust', 0.7);
  addGraffiti(36.5, baseY + 1.35, -17.26, 0, 4.6, 1.9, 3);
  addGraffiti(25.5, baseY + 1.35, -32.76, 0, 4.2, 1.7, 4);
  addGraffiti(18.0, baseY + 1.35, -34.56, PI, 4.0, 1.6, 5);
  rubblePile(22.8, baseY + 0.05, -14.9, 5, 0.8, 'concrete');
  deadTree(68.4, -48.6, 1.0);
  addPuddle(42.0, -44.2, 2.3, 1.5, 4); addPuddle(48.6, -28.8, 1.8, 1.1, 5); addPuddle(22.8, -21.8, 1.5, 0.8, 6); addPuddle(36.0, -30.2, 1.3, 1.6, 7);
  for (let i = 0; i < 22; i++) {
    const edge = Math.random() < 0.4;
    const gx2 = edge ? (Math.random() < 0.5 ? rand(13.6, 14.4) : rand(69.4, 71.4)) : rand(14, 71);
    const gz2 = edge ? rand(-37.0, -14.0) : (Math.random() < 0.5 ? rand(-13.8, -13.1) : rand(-37.0, -36.4));
    addGrass(gx2, gz2, 0.5 + Math.random() * 0.55);
  }
}
