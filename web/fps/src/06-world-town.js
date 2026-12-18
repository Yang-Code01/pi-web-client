/* ============================================================
   05 · 地图区域（二）：居民街区 / 加油站 / 十字路口 / 电线杆
   ============================================================ */

/* 立面局部坐标 → 世界坐标（ry 为立面外法线朝向） */
function fPoint(x, z, ry, lx, lz) {
  return [x + Math.cos(ry) * lx + Math.sin(ry) * lz, z - Math.sin(ry) * lx + Math.cos(ry) * lz];
}
function fAdd(mat, w, h, d, x, y, z, ry, lx, ly, lz, o = {}) {
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(o.rx || 0, ry + (o.dry || 0), o.rz || 0, 'YXZ'));
  const m = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), q, new THREE.Vector3(1, 1, 1));
  m.multiply(TRS(lx, ly, lz));
  W.b.add(mat, new THREE.BoxGeometry(w, h, d), m, { texScale: o.texScale });
}

/* 店铺卷帘门：洞口 + 卷帘（按 open 比例收起）+ 卷帘箱 + 导轨 + 台阶 + 遮阳篷 + 招牌 */
function shopfront(x, z, ry, w, floorH, y0, opt = {}) {
  const open = opt.open ?? 0.12, h = opt.h ?? 2.42, mat = opt.mat ?? 'corrDark';
  fAdd('glassDark', w, h, 0.06, x, y0, z, ry, 0, h / 2 + 0.02, 0.04);
  const hh = Math.max(0.3, h * (1 - open));
  fAdd(mat, w, hh, 0.06, x, y0, z, ry, 0, h + 0.02 - hh / 2, 0.13);
  // 卷帘箱
  fAdd('paintDark', w + 0.26, 0.34, 0.32, x, y0, z, ry, 0, h + 0.22, 0.16);
  // 导轨
  fAdd('paintDark', 0.1, h + 0.15, 0.18, x, y0, z, ry, -(w / 2 + 0.06), (h + 0.15) / 2 + 0.02, 0.11);
  fAdd('paintDark', 0.1, h + 0.15, 0.18, x, y0, z, ry, w / 2 + 0.06, (h + 0.15) / 2 + 0.02, 0.11);
  // 台阶
  fAdd('concreteLight', w + 0.4, 0.14, 0.62, x, y0, z, ry, 0, 0.05, 0.34);
  // 卷帘横向压条
  for (let yy = 0.34; yy < hh - 0.1; yy += 0.34) {
    fAdd('paintDark', w - 0.05, 0.03, 0.025, x, y0, z, ry, 0, h + 0.02 - yy, 0.168);
  }
  // 遮阳篷
  if (opt.awning) {
    fAdd(opt.awning, w + 0.55, 0.05, 1.45, x, y0, z, ry, 0, h + 0.74, 0.68, { rx: 0.36 });
    fAdd(opt.awning, w + 0.55, 0.3, 0.03, x, y0, z, ry, 0, h + 0.36, 1.34, {});
    for (const sx of [-(w / 2 + 0.08), w / 2 + 0.08]) {
      fAdd('paintDark', 0.035, 0.035, 1.4, x, y0, z, ry, sx, h + 0.48, 0.68, { rx: 0.34 });
    }
  }
  // 招牌
  if (opt.signKey) {
    const [sx, sz] = fPoint(x, z, ry, opt.signLx || 0, 0.1);
    signBoard(opt.signKey, opt.lines, opt.signOpt || {}, sx, y0 + floorH + 0.34, sz, ry, opt.signW || Math.min(w + 0.6, 3.8), opt.signH || 0.56);
  }
}

/* 入户门 */
function doorway(x, z, ry, y0, w = 1.08, h = 2.25, mat = 'paintDark', opt = {}) {
  fAdd('glassDark', w, h, 0.05, x, y0, z, ry, 0, h / 2 + 0.03, 0.035);
  fAdd(mat, 0.14, h + 0.1, 0.18, x, y0, z, ry, -(w / 2 + 0.07), (h + 0.1) / 2 + 0.02, 0.07);
  fAdd(mat, 0.14, h + 0.1, 0.18, x, y0, z, ry, w / 2 + 0.07, (h + 0.1) / 2 + 0.02, 0.07);
  fAdd(mat, w + 0.38, 0.16, 0.22, x, y0, z, ry, 0, h + 0.15, 0.09);
  fAdd('concreteLight', w + 0.55, 0.16, 0.6, x, y0, z, ry, 0, 0.04, 0.3);
  if (opt.lit) fAdd('glassLit', w * 0.6, h * 0.3, 0.03, x, y0, z, ry, 0, h * 0.74, 0.075);
  fAdd('paintDark', 0.05, 0.26, 0.08, x, y0, z, ry, w * 0.3, h * 0.48, 0.09);
}

/* 居民楼外壳：墙体 + 勒脚 + 腰线 + 女儿墙 + 屋顶油毡 */
function aptShell(bx, bz, w, d, floors, mat, base, floorH = 3.25, opt = {}) {
  const h = floors * floorH;
  wBox(mat, w, h, d, bx, base + h / 2, bz, { solid: true, tag: 'building' });
  for (const s of [-1, 1]) {
    addBoxTo('concreteDark', w + 0.16, 0.85, 0.13, bx, base + 0.425, bz + s * (d / 2 + 0.035));
    addBoxTo('concreteDark', 0.13, 0.85, d + 0.16, bx + s * (w / 2 + 0.035), base + 0.425, bz);
  }
  for (let f = 1; f < floors; f++) addBeltCourse(bx, bz, w, d, base + f * floorH, opt.beltMat || 'concreteLight', 0.16, 0.11);
  addBeltCourse(bx, bz, w, d, base + h - 0.12, 'concrete', 0.22, 0.14);
  addParapet(bx, bz, w, d, base + h, 0.62, 0.28, opt.parapetMat || (mat === 'brick' || mat === 'brickDark' || mat === 'brickGrey' ? 'brick' : mat));
  W.b.add('tar', new THREE.PlaneGeometry(w - 0.5, d - 0.5), TRS(bx, base + h + 0.02, bz, -PI / 2, 0, 0), { texScale: 2.5 });
  // 每层楼层线脚（压在窗下）
  for (let f = 1; f < floors; f++) {
    for (const s of [-1, 1]) {
      addBoxTo('concreteLight', w - 0.3, 0.1, 0.1, bx, base + (f - 1) * floorH + 2.68, bz + s * (d / 2 + 0.05));
      addBoxTo('concreteLight', 0.1, 0.1, d - 0.3, bx + s * (w / 2 + 0.05), base + (f - 1) * floorH + 2.68, bz);
    }
  }
  return h;
}

/* 手动加一排窗（用于留给店面/入户门的临街立面） */
function windowRow(axis, wall, others, ry, y0, f0, f1, floorH, states, w = 1.3, h = 1.55, frameMat = 'paintWhite') {
  for (let f = f0; f < f1; f++) {
    others.forEach((o, i) => {
      const wy = y0 + f * floorH + 1.72;
      const st = states[(i + f * 2) % states.length];
      if (axis === 'x') windowAt(o, wy, wall, ry, w, h, st, frameMat);
      else windowAt(wall, wy, o, ry, w, h, st, frameMat);
    });
  }
}

/* ============================================================
   居民街区（东南 + 西南）
   ============================================================ */
function buildResidential() {
  const base = 0.15;
  W.b.add('concrete', new THREE.BoxGeometry(21.5, 0.15, 27.5), TRS(32.75, 0.075, 43.75), { texScale: 3.2 });
  W.b.add('concrete', new THREE.BoxGeometry(22, 0.15, 27.5), TRS(-33, 0.075, 43.75), { texScale: 3.2 });
  W.b.add('tar', new THREE.BoxGeometry(4.5, 0.012, 3), TRS(-14.5, 0.158, 33), { texScale: 2.2 });

  /* ---------- A · 东南砖楼（4 层公寓 + 底层店铺） ---------- */
  {
    const bx = 31, bz = 37.6, w = 14, d = 12, fl = 4, fh = 3.25;
    const h = aptShell(bx, bz, w, d, fl, 'brick', base, fh);
    addWindowsAll(bx, bz, w, d, { y0: base, floors: fl, floorH: fh, winW: 1.3, winH: 1.55, bay: 2.65, margin: 1.5, frameMat: 'paintWhite', facades: 'nse', seed: 301, glassRatio: 0.38, skipChance: 0.08 });
    const wx = bx - w / 2 + 0.02;
    windowRow('z', wx, [bz - 4.5, bz - 1.5, bz + 1.5, bz + 4.5], -PI / 2, base, 1, fl, fh, [0, 1, 2, 1, 0, 2], 1.3, 1.55, 'paintWhite');
    shopfront(wx, bz - 3.55, -PI / 2, 2.6, fh, base, {
      open: 0.32, mat: 'corrDark', awning: 'awning',
      signKey: 'shopSign', lines: ['兴隆百货'], signOpt: { bg: '#22201c', fg: '#e9d8a9', border: 'rgba(233,216,169,.3)', fs: 112, seed: 11, rust: true },
    });
    doorway(wx, bz + 0.15, -PI / 2, base, 1.05, 2.25, 'paintDark', { lit: true });
    windowAt(wx, base + 1.65, bz + 3.9, -PI / 2, 1.25, 1.45, 1, 'paintWhite');
    // 门牌 + 消防梯 + 空调 + 落水管 + 屋顶设备
    signBoard('unitSign', ['3 单元'], { bg: '#1c1e1f', fg: '#e8ddc3', border: 'rgba(232,221,195,.25)', fs: 96, seed: 8 }, wx - 0.08, base + 2.62, bz + 0.15, -PI / 2, 0.8, 0.32);
    fireEscape(wx - 0.04, base, bz + 2.8, -PI / 2, fl, fh, 2.0);
    acUnit(wx - 0.02, base + fh + 1.15, bz - 2.95, -PI / 2);
    acUnit(wx - 0.02, base + fh * 2 + 0.6, bz + 2.95, -PI / 2);
    acUnit(wx - 0.02, base + fh * 3 + 0.6, bz - 2.95, -PI / 2);
    addDownpipe(wx + 0.02, bz + d / 2 - 0.22, base, base + h + 0.4);
    addDownpipe(bx + w / 2 + 0.1, bz - d / 2 + 0.25, base, base + h + 0.3);
    roofWaterTank(bx + 2.8, base + h + 0.02, bz - 2.2, 1.2, 2.0);
    roofVent(bx - 3.6, base + h + 0.02, bz + 3.2, 1.0); roofVent(bx - 1.2, base + h + 0.02, bz - 4.0, 0.8);
    addGraffiti(wx - 0.07, base + 1.5, bz - 5.2, -PI / 2, 2.3, 1.4, 2);
    addGraffiti(bx, base + 1.7, bz - d / 2 - 0.07, PI, 3.6, 1.6, 6);
  }

  /* ---------- B · 东南抹灰楼（3 层 + 两间店 + 饭馆） ---------- */
  {
    const bx = 30.5, bz = 50.8, w = 14.5, d = 10.6, fl = 3, fh = 3.25;
    const h = aptShell(bx, bz, w, d, fl, 'plasterOchre', base, fh, { parapetMat: 'plasterOchre', beltMat: 'concreteLight' });
    addWindowsAll(bx, bz, w, d, { y0: base, floors: fl, floorH: fh, winW: 1.25, winH: 1.5, bay: 2.7, margin: 1.45, frameMat: 'paintWhite', facades: 'nse', seed: 322, glassRatio: 0.4, skipChance: 0.1 });
    const wx = bx - w / 2 + 0.02;
    windowRow('z', wx, [bz - 4.7, bz - 1.7, bz + 1.7, bz + 4.7], -PI / 2, base, 1, fl, fh, [0, 2, 1, 0, 1, 2], 1.25, 1.5, 'paintDark');
    shopfront(wx, bz - 2.95, -PI / 2, 2.55, fh, base, {
      open: 0.08, mat: 'corrDark', awning: 'awning',
      signKey: 'dinerSign', lines: ['老地方饭馆'], signOpt: { bg: '#3a1c14', fg: '#f2d387', border: 'rgba(242,211,135,.45)', fs: 112, seed: 15, rust: true },
    });
    shopfront(wx, bz + 2.95, -PI / 2, 2.55, fh, base, {
      open: 0.58, mat: 'corrDark',
      signKey: 'storeSign', lines: ['五金 · 杂货'], signOpt: { bg: '#1d3438', fg: '#e7dcc0', border: 'rgba(231,220,192,.3)', fs: 104, seed: 16, rust: true },
    });
    doorway(wx, bz, -PI / 2, base, 0.95, 2.2, 'plasterOchre');
    acUnit(wx - 0.02, base + fh + 1.0, bz - 3.2, -PI / 2);
    acUnit(bx + w / 2 + 0.02, base + fh + 0.55, bz + 2.4, PI / 2);
    addDownpipe(wx + 0.02, bz - d / 2 + 0.2, base, base + h + 0.4);
    addDownpipe(bx + w / 2 + 0.1, bz + d / 2 - 0.22, base, base + h + 0.3);
    roofWaterTank(bx - 2.2, base + h + 0.02, bz + 1.8, 1.05, 1.85);
    roofVent(bx + 3.8, base + h + 0.02, bz - 2.4, 0.9);
    // 立面污渍
    W.b.add('tar', new THREE.PlaneGeometry(1.6, 3.2), TRS(wx - 0.03, base + 6.2, bz + 5.2, 0, -PI / 2, 0), { texScale: 2 });
    addGraffiti(wx - 0.07, base + 1.55, bz + 5.05, -PI / 2, 1.9, 1.3, 1);
  }

  /* ---------- C · 西南粉色抹灰楼（4 层 + 药房） ---------- */
  {
    const bx = -29.8, bz = 37.2, w = 13, d = 12.5, fl = 4, fh = 3.25;
    const h = aptShell(bx, bz, w, d, fl, 'plasterPink', base, fh, { parapetMat: 'plasterPink', beltMat: 'concreteLight' });
    addWindowsAll(bx, bz, w, d, { y0: base, floors: fl, floorH: fh, winW: 1.25, winH: 1.5, bay: 2.6, margin: 1.45, frameMat: 'paintWhite', facades: 'nse', seed: 333, glassRatio: 0.34, skipChance: 0.12 });
    const wx = bx + w / 2 - 0.02;
    windowRow('z', wx, [bz - 4.3, bz - 1.4, bz + 1.5, bz + 4.4], PI / 2, base, 1, fl, fh, [1, 0, 2, 1, 0, 1], 1.25, 1.5, 'paintWhite');
    shopfront(wx, bz - 3.35, PI / 2, 2.55, fh, base, {
      open: 0.12, mat: 'corrGreen', awning: 'awning',
      signKey: 'pharmSign', lines: ['康民药房'], signOpt: { bg: '#14322a', fg: '#e8f0d8', border: 'rgba(232,240,216,.35)', fs: 118, seed: 18, rust: true },
    });
    doorway(wx, bz + 0.1, PI / 2, base, 1.05, 2.25, 'paintDark');
    windowAt(wx, base + 1.65, bz + 3.8, PI / 2, 1.25, 1.45, 0, 'paintWhite');
    fireEscape(wx + 0.02, base, bz - 2.6, PI / 2, fl, fh, 2.0);
    acUnit(wx + 0.02, base + fh + 0.6, bz + 2.85, PI / 2);
    acUnit(wx + 0.02, base + fh * 2 + 0.6, bz - 2.9, PI / 2);
    acUnit(wx + 0.02, base + fh * 3 + 0.6, bz + 2.85, PI / 2);
    addDownpipe(wx - 0.02, bz + d / 2 - 0.22, base, base + h + 0.4);
    addDownpipe(bx - w / 2 - 0.1, bz - d / 2 + 0.25, base, base + h + 0.3);
    roofWaterTank(bx - 2.6, base + h + 0.02, bz - 2.0, 1.15, 1.9);
    roofVent(bx + 3.2, base + h + 0.02, bz + 3.0, 0.95);
    addGraffiti(wx + 0.07, base + 1.5, bz + 4.95, PI / 2, 2.0, 1.3, 0);
  }

  /* ---------- D · 西南蓝灰楼（3 层 + 便利店） ---------- */
  {
    const bx = -29.5, bz = 51.2, w = 14, d = 11.5, fl = 3, fh = 3.25;
    const h = aptShell(bx, bz, w, d, fl, 'plasterBlue', base, fh, { parapetMat: 'plasterBlue', beltMat: 'concreteLight' });
    addWindowsAll(bx, bz, w, d, { y0: base, floors: fl, floorH: fh, winW: 1.25, winH: 1.5, bay: 2.7, margin: 1.45, frameMat: 'paintWhite', facades: 'nsw', seed: 344, glassRatio: 0.36, skipChance: 0.12 });
    const ex = bx + w / 2 - 0.02;
    windowRow('z', ex, [bz - 4.4, bz - 1.5, bz + 1.6, bz + 4.4], PI / 2, base, 1, fl, fh, [2, 0, 1, 2, 1, 0], 1.25, 1.5, 'paintDark');
    shopfront(ex, bz - 1.2, PI / 2, 2.8, fh, base, {
      open: 0.46, mat: 'corrDark', awning: 'awning',
      signKey: 'martSign', lines: ['烟酒 · 便利店'], signOpt: { bg: '#3a2a12', fg: '#ffe2a0', border: 'rgba(255,226,160,.4)', fs: 100, seed: 19, rust: true },
    });
    doorway(ex, bz + 3.4, PI / 2, base, 1.0, 2.2, 'paintDark', { lit: true });
    windowAt(ex, base + 1.62, bz + 1.55, PI / 2, 1.15, 1.4, 2, 'paintDark');
    // 便利店雨棚下的红色霓虹小招牌
    const [nx, nz] = fPoint(ex, bz - 1.2, PI / 2, 0.3, 0.3);
    signBoard('neonOpen', ['24H'], { bg: '#1a0a08', fg: '#ff5a3c', border: '#ff5a3c', fs: 150, seed: 31, glow: true, emissive: '#ff4a2a', ei: 2.0, flicker: true, w: 512, h: 256 }, nx, base + 3.62, nz, PI / 2, 0.82, 0.42);
    acUnit(ex + 0.02, base + fh + 0.6, bz + 2.2, PI / 2);
    addDownpipe(ex - 0.02, bz + d / 2 - 0.2, base, base + h + 0.4);
    addDownpipe(bx - w / 2 - 0.1, bz - d / 2 + 0.25, base, base + h + 0.3);
    roofVent(bx - 3.0, base + h + 0.02, bz + 2.0, 0.9); roofVent(bx + 1.5, base + h + 0.02, bz - 3.4, 1.0);
    roofWaterTank(bx + 2.4, base + h + 0.02, bz + 1.5, 1.0, 1.8);
    addGraffiti(bx, base + 1.7, bz - d / 2 - 0.07, PI, 3.4, 1.6, 7);
  }

  // 院子砖墙（把居民楼背后兜起来）
  brickWall(-37.6, 30.5, -37.6, 58.5, 2.3);
  brickWall(24.0, 58.3, 40.5, 58.3, 2.1);
  brickWall(-40.5, 58.3, -37.5, 58.3, 2.1);

  /* ---------- 居民区散件 ---------- */
  vehicle(18.0, 51.4, 0.04, 'van', 'paintCream', true);
  vehicle(19.4, 42.6, -0.05, 'pickup', 'paintBlue', false, { cargo: false });
  vehicle(-19.2, 52.4, 0.06, 'truck', 'paintGreen', true);
  vehicle(-19.4, 33.2, 0.03, 'sedan', 'paintDark', true);
  // 店门口杂物
  crate(18.6, base, 33.4, 0.95, 0.3, 'wood'); addCollider(18.6, base + 0.38, 33.4, 0.95, 0.76, 0.95, 'wood', 'crate');
  crate(19.6, base, 32.7, 0.8, -0.2, 'woodOld'); addCollider(19.6, base + 0.32, 32.7, 0.8, 0.64, 0.8, 'wood', 'crate');
  crate(19.0, base + 0.76, 33.35, 0.75, 0.5, 'woodOld');
  palletStack(19.0, base, 45.0, 4, 0.12, 2.1); addCollider(19.0, base + 0.38, 45.0, 1.25, 0.76, 1.05, 'wood', 'pallet');
  crate(20.2, base, 45.4, 0.9, 0.6, 'wood'); addCollider(20.2, base + 0.36, 45.4, 0.9, 0.72, 0.9, 'wood', 'crate');
  tireStack(18.3, base, 38.9, 3); tireStack(17.8, base, 55.2, 4, 0.42);
  staticDrum(18.2, base, 39.8, 'rust', 0.4); staticDrum(18.9, base, 40.5, 'paintBlue', 1.2);
  crate(-18.2, base, 36.4, 0.9, 0.2, 'wood'); addCollider(-18.2, base + 0.36, 36.4, 0.9, 0.72, 0.9, 'wood', 'crate');
  palletStack(-18.0, base, 45.4, 3, -0.2, 2.1);
  rubblePile(-15.6, base, 26.6, 9, 1.4, 'brick'); rubblePile(16.2, base, 56.4, 8, 1.3, 'concrete'); rubblePile(-37.0, 0.0, 46.0, 7, 1.5, 'brick');
  tireStack(-17.6, base, 55.0, 3, 0.4);
  staticDrum(-19.6, 0.0, 31.4, 'rustRed', 0.2); staticDrum(-20.4, 0.0, 30.8, 'rust', 1.4);
  deadTree(15.4, 36.5, 0.9); deadTree(-15.6, 49.0, 1.0); deadTree(-40.5, 36.0, 1.15); deadTree(41.2, 34.0, 1.05);
  deadTree(-40.0, 52.5, 0.9); deadTree(-31.0, 62.5, 1.0); deadTree(31.5, 62.0, 0.95);
  grassLot(-42, -12.5, 56.5, 71.5, 16); grassLot(12.5, 42, 56.5, 71.5, 14); grassLot(-21.5, -12, 25.5, 58, 10); grassLot(12, 23.5, 26, 58, 10);
  addGrass(16.6, 34.0, 0.55); addGrass(21.8, 45.6, 0.6); addGrass(-16.8, 39.6, 0.5);

  // 后巷 / 院内杂物
  palletStack(-40.6, 0.0, 42.3, 4, 0.4); tireStack(-41.2, 0.0, 50.6, 4, 0.36);
  crate(41.0, 0.0, 44.4, 1.0, 0.3, 'wood'); addCollider(41.0, 0.4, 44.4, 1.0, 0.8, 1.0, 'wood', 'crate');
  crate(40.2, 0.0, 51.3, 0.9, -0.4, 'woodOld'); addCollider(40.2, 0.36, 51.3, 0.9, 0.72, 0.9, 'wood', 'crate');
  brickWall(42.2, 38.0, 42.2, 54.0, 2.0);
}

/* 在矩形区域里随机撒草 */
function grassLot(x0, x1, z0, z1, n) {
  for (let i = 0; i < n; i++) addGrass(rand(x0, x1), rand(z0, z1), 0.45 + Math.random() * 0.6);
}

/* 简单的独栋砖墙 */
function brickWall(x1, z1, x2, z2, h = 2.2) {
  const len = dist2D(x1, z1, x2, z2), ry = Math.atan2(x2 - x1, z2 - z1);
  const cx = (x1 + x2) / 2, cz = (z1 + z2) / 2;
  W.b.add('brick', new THREE.BoxGeometry(0.3, h, len), TRS(cx, h / 2, cz, 0, ry, 0), { texScale: 2.4 });
  W.b.add('concrete', new THREE.BoxGeometry(0.42, 0.12, len), TRS(cx, h + 0.06, cz, 0, ry, 0), { texScale: 2 });
  const n = Math.max(1, Math.round(len / 3.4));
  for (let i = 0; i <= n; i++) {
    W.b.add('concrete', new THREE.BoxGeometry(0.46, h + 0.3, 0.46), TRS(lerp(x1, x2, i / n), (h + 0.3) / 2, lerp(z1, z2, i / n)), { texScale: 2.2 });
  }
  addCollider(cx, h / 2, cz, 0.4, h + 0.1, len, 'brick', 'wall', ry);
}

/* ============================================================
   加油站废墟（东北象限）
   ============================================================ */
function fuelPump(x, y, z, ry = 0) {
  const root = TRS(x, y, z, 0, ry, 0);
  const add = (mat, w, h, d, lx, ly, lz) => W.b.add(mat, new THREE.BoxGeometry(w, h, d), mul4(root, TRS(lx, ly, lz)));
  W.b.add('paintWhite', new RoundedBoxGeometry(0.78, 1.62, 0.56, 2, 0.05), mul4(root, TRS(0, 0.81, 0)), { texScale: 2 });
  add('paintRed', 0.8, 0.14, 0.58, 0, 0.07, 0);
  add('paintRed', 0.8, 0.16, 0.58, 0, 1.62, 0);
  add('paintRed', 0.79, 0.26, 0.57, 0, 1.02, 0);
  add('glass', 0.48, 0.34, 0.05, 0, 1.36, 0.29);
  add('paintDark', 0.52, 0.42, 0.07, 0, 1.36, 0.27);
  add('paintDark', 0.44, 0.2, 0.04, 0, 0.72, 0.29);
  for (let i = 0; i < 3; i++) add('paintYellow', 0.1, 0.05, 0.03, -0.14 + i * 0.14, 0.72, 0.315);
  // 油枪 + 软管
  add('paintDark', 0.1, 0.3, 0.12, 0.45, 1.2, 0.1);
  add('paintDark', 0.08, 0.12, 0.26, 0.45, 1.28, 0.24);
  const hose = new THREE.TorusGeometry(0.34, 0.028, 5, 12, PI * 1.15);
  W.b.add('black', hose, mul4(root, TRS(0.52, 0.78, 0.06, 0.2, PI / 2, 0.4)), { uv: 'local', uvScale: [1, 1] });
  addCollider(x, y + 0.82, z, 0.95, 1.68, 0.95, 'metal', 'pump');
}

function buildGasStation() {
  const baseY = 0.05;

  /* ---- 便利店 ---- */
  const bx = 62.2, bz = -60.8, w = 16, d = 8.5, h = 3.9;
  wBox('plasterGrey', w, h, d, bx, baseY + h / 2, bz, { solid: true, tag: 'building' });
  for (const s of [-1, 1]) {
    addBoxTo('concreteDark', w + 0.16, 0.7, 0.12, bx, baseY + 0.35, bz + s * (d / 2 + 0.03));
    addBoxTo('concreteDark', 0.12, 0.7, d + 0.16, bx + s * (w / 2 + 0.03), baseY + 0.35, bz);
  }
  addBeltCourse(bx, bz, w, d, baseY + 3.0, 'paintRed', 0.2, 0.09);
  addParapet(bx, bz, w, d, baseY + h, 0.5, 0.26, 'plasterGrey');
  W.b.add('tar', new THREE.PlaneGeometry(w - 0.5, d - 0.5), TRS(bx, baseY + h + 0.02, bz, -PI / 2, 0, 0), { texScale: 2.4 });
  acUnit(bx + 3.5, baseY + h + 0.5, bz - 1.2, 0); roofVent(bx - 4.0, baseY + h + 0.02, bz + 1.0, 0.9);
  // 南立面（朝油泵区）玻璃橱窗 + 门 + 招牌
  const sz = bz + d / 2 + 0.02;
  for (const dx of [-5.4, -2.0, 2.0, 5.4]) {
    fAdd('glass', 2.9, 2.0, 0.07, bx + dx, baseY, sz, 0, 0, 1.85, 0.03);
    fAdd('paintDark', 3.06, 0.1, 0.14, bx + dx, baseY, sz, 0, 0, 0.82, 0.06);
    fAdd('paintDark', 3.06, 0.1, 0.14, bx + dx, baseY, sz, 0, 0, 2.88, 0.06);
    fAdd('paintDark', 0.08, 2.1, 0.12, bx + dx, baseY, sz, 0, -1.49, 1.85, 0.05);
    fAdd('paintDark', 0.08, 2.1, 0.12, bx + dx, baseY, sz, 0, 1.49, 1.85, 0.05);
  }
  // 碎裂玻璃
  fAdd('glassDark', 2.86, 1.9, 0.08, bx - 2.0, baseY, sz, 0, 0, 1.85, 0.035);
  doorway(bx, sz, 0, baseY, 1.5, 2.35, 'paintDark', { lit: true });
  signBoard('gasShopSign', ['易捷便利店 · 24H'], { bg: '#1e2a33', fg: '#ffe7b0', border: 'rgba(255,231,176,.45)', fs: 100, seed: 41, glow: true, emissive: '#ffcf8a', ei: 1.15 }, bx, baseY + 3.42, sz + 0.12, 0, 9.5, 0.62);
  // 货架（透过橱窗能看到一点）
  for (let i = 0; i < 3; i++) addBoxTo('paintDark', 0.4, 1.5, 1.2, bx - 4.5 + i * 1.6, baseY + 0.78, bz + 2.2);
  // 东立面窗
  windowAt(bx + w / 2 + 0.05, baseY + 1.95, bz - 1.6, PI / 2, 1.6, 1.3, 1, 'paintDark');
  addDownpipe(bx - w / 2 - 0.08, bz + d / 2 - 0.2, baseY, baseY + h + 0.2);
  addGraffiti(bx - w / 2 - 0.07, baseY + 1.5, bz - 1.2, -PI / 2, 3.2, 1.5, 3);

  /* ---- 罩棚 ---- */
  const cx = 40, cz = -43, cw = 22, cd = 12, cy = 5.35;
  wBox('paintWhite', cw, 0.52, cd, cx, cy, cz, { bevel: 0.09, texScale: 2.4 });
  // 红色饰带（四面）
  addBoxTo('paintRed', cw + 0.08, 0.34, 0.07, cx, cy, cz + cd / 2 + 0.03);
  addBoxTo('paintRed', cw + 0.08, 0.34, 0.07, cx, cy, cz - cd / 2 - 0.03);
  addBoxTo('paintRed', 0.07, 0.34, cd + 0.08, cx + cw / 2 + 0.03, cy, cz);
  addBoxTo('paintRed', 0.07, 0.34, cd + 0.08, cx - cw / 2 - 0.03, cy, cz);
  addBoxTo('paintDark', cw - 0.6, 0.16, cd - 0.6, cx, cy - 0.34, cz);
  // 罩棚下灯管（发光材质，小面片）
  for (const lx of [-7.2, 0, 7.2]) for (const lz of [-3.0, 3.0]) addBoxTo('glassLit', 0.14, 0.06, 2.2, cx + lx, cy - 0.45, cz + lz);
  // 立柱
  for (const [px, pz] of [[-7.6, -4.6], [7.6, -4.6], [-7.6, 4.6], [7.6, 4.6]]) {
    wBox('concreteLight', 0.86, 0.62, 0.86, cx + px, baseY + 0.31, cz + pz, { bevel: 0.05, texScale: 2 });
    wBox('paintWhite', 0.5, cy - 0.3, 0.5, cx + px, baseY + 0.6 + (cy - 0.3 - baseY) / 2 - 0.01, cz + pz, { bevel: 0.035, solid: true, tag: 'pillar', texScale: 1.2 });
    for (const sy of [1.5, 2.1]) addBoxTo('paintRed', 0.53, 0.22, 0.53, cx + px, sy, cz + pz);
    addBoxTo('paintYellow', 0.56, 0.3, 0.56, cx + px, 0.95, cz + pz);
  }
  // 罩棚招牌
  signBoard('gasCanopy', ['易捷能源 · EASYJOY'], { bg: '#1c2b33', fg: '#fff0cd', border: 'rgba(255,240,205,.5)', fs: 104, seed: 42, glow: true, emissive: '#ffd79a', ei: 1.35, flicker: true }, cx, cy, cz + cd / 2 + 0.09, 0, 8.6, 0.5);
  signBoard('gasCanopyW', ['EASYJOY'], { bg: '#1c2b33', fg: '#fff0cd', border: 'rgba(255,240,205,.45)', fs: 120, seed: 43, glow: true, emissive: '#ffd79a', ei: 1.2 }, cx - cw / 2 - 0.09, cy, cz, -PI / 2, 4.2, 0.46);

  /* ---- 加油岛 + 油泵 ---- */
  for (const ix of [-7.6, 0, 7.6]) {
    wBox('concreteLight', 1.5, 0.2, 5.0, cx + ix, baseY + 0.1, cz, { bevel: 0.04, solid: true, tag: 'island', texScale: 2 });
    addBoxTo('paintYellow', 1.52, 0.05, 0.3, cx + ix, baseY + 0.21, cz + 2.3);
    addBoxTo('paintYellow', 1.52, 0.05, 0.3, cx + ix, baseY + 0.21, cz - 2.3);
    fuelPump(cx + ix, baseY + 0.2, cz - 1.25, 0);
    if (ix !== 0) fuelPump(cx + ix, baseY + 0.2, cz + 1.25, PI);
  }
  // 撞倒的油泵
  const fallen = TRS(43.0, baseY + 0.42, -43.4, 1.42, 0.6, 0.1);
  W.b.add('paintWhite', new RoundedBoxGeometry(0.78, 1.62, 0.56, 2, 0.05), mul4(fallen, TRS(0, 0, 0)), { texScale: 2 });
  W.b.add('paintRed', new THREE.BoxGeometry(0.79, 0.26, 0.57), mul4(fallen, TRS(0, 0.2, 0)), { texScale: 2 });

  // 燃烧的皮卡（撞在中间油岛上）
  vehicle(42.1, -41.9, 0.22, 'pickup', 'burn', true, { burnMat: 'tar' });
  // 便利店旁燃烧的油桶
  explosiveDrum(52.6, baseY, -55.4, 'rustRed', 0.3);
  explosiveDrum(51.5, baseY, -55.9, 'rustRed', 1.4);
  // 地标立柱招牌
  const sx = 54.2, sz2 = -16.2;
  wCyl('concreteDark', 0.55, 0.65, 0.9, sx, baseY + 0.45, sz2, { seg: 10 });
  wCyl('paintDark', 0.26, 0.3, 8.6, sx, baseY + 0.9 + 4.3, sz2, { seg: 10 });
  addBoxTo('paintDark', 5.2, 2.9, 0.36, sx, baseY + 10.1, sz2);
  signBoard('gasPylon', ['易捷加油站', 'EASYJOY · 92# 95#'], { bg: '#18262d', fg: '#ffe7ae', border: 'rgba(255,231,174,.55)', fs: 128, lineH: 1.4, seed: 44, glow: true, emissive: '#ffcf86', ei: 1.6, flicker: true }, sx, baseY + 10.1, sz2 + 0.22, 0, 4.9, 2.6);
  signBoard('gasPylonB', ['易捷加油站'], { bg: '#18262d', fg: '#ffe7ae', border: 'rgba(255,231,174,.5)', fs: 128, seed: 45, glow: true, emissive: '#ffcf86', ei: 1.1 }, sx, baseY + 10.1, sz2 - 0.22, PI, 4.9, 2.6);
  addBoxTo('paintRed', 5.3, 0.16, 0.44, sx, baseY + 11.62, sz2);
  addBoxTo('paintRed', 5.3, 0.16, 0.44, sx, baseY + 8.58, sz2);

  // 残破围栏 + 杂物
  fenceLine(54.2, -56.2, 54.2, -50.6, 2.2);
  fenceLine(54.2, -50.6, 48.6, -50.6, 2.2);
  fenceLine(60.5, -53.6, 70.6, -53.6, 2.1);
  gravelPile(56.5, baseY, -61.5, 'soil');
  rubblePile(53.6, baseY, -59.0, 8, 1.4, 'brick'); rubblePile(28.8, baseY, -45.5, 8, 1.3, 'concrete'); rubblePile(46.7, baseY, -36.2, 6, 1.0, 'concrete');
  crate(55.4, baseY, -56.6, 1.0, 0.2, 'wood'); addCollider(55.4, baseY + 0.4, -56.6, 1.0, 0.8, 1.0, 'wood', 'crate');
  crate(56.4, baseY, -57.1, 0.85, -0.3, 'woodOld'); addCollider(56.4, baseY + 0.34, -57.1, 0.85, 0.7, 0.85, 'wood', 'crate');
  palletStack(30.4, baseY, -37.6, 4, 0.3); tireStack(30.9, baseY, -48.8, 4); tireStack(31.8, baseY, -48.1, 2, 0.3);
  staticDrum(52.0, baseY, -62.6, 'rust', 0.4); staticDrum(52.8, baseY, -63.2, 'paintBlue', 1.1);
  deadTree(34.5, -61.5, 1.1); deadTree(59.0, -45.6, 0.9);
  addPuddle(37.5, -45.2, 1.6, 1.0, 8); addPuddle(33.8, -39.2, 2.0, 1.2, 9); addPuddle(58.5, -40.0, 2.6, 1.5, 10); addPuddle(62.5, -54.0, 1.8, 0.9, 11);
  gravelPile(63.5, baseY, -48.4, 'sand');
  grassLot(57, 70, -47, -40, 8); grassLot(26, 34, -62, -50, 8); grassLot(14.6, 71, -71, -69.4, 8);
}

/* 小土堆 / 砂石堆（低模） */
function gravelPile(x, y, z, mat = 'soil') {
  const g = new THREE.SphereGeometry(1, 9, 5, 0, TAU, 0, PI / 2);
  g.scale(1.8, 0.55, 1.5);
  W.b.add(mat, g, TRS(x, y, z, 0, (x * 13 + z * 7) % 3, 0), { uv: 'local', uvScale: [1.2, 1.2] });
}

/* ============================================================
   十字路口：路障 / 沙袋 / 车辆残骸 / 街道设施 / 电线杆
   ============================================================ */
function buildIntersection() {
  /* ---- 斑马线 + 停止线（自建道路标线批次） ---- */
  const paintB = { list: [] };
  const zebra = (cx, cz, horizontal) => {
    for (let i = -3; i <= 3; i++) {
      const off = i * 0.95;
      if (horizontal) paintB.list.push({ x: cx + off, z: cz, w: 0.5, d: 3.4 });
      else paintB.list.push({ x: cx, z: cz + off, w: 3.4, d: 0.5 });
    }
  };
  zebra(0, 10.2, true); zebra(0, -10.2, true); zebra(10.2, 0, false); zebra(-10.2, 0, false);
  paintB.list.push({ x: -3.4, z: 12.6, w: 3.4, d: 0.36 }, { x: 3.4, z: -12.6, w: 3.4, d: 0.36 });
  const mWhite = new THREE.MeshStandardMaterial({ color: 0xcfc8b6, roughness: 0.82, metalness: 0.0 });
  MAT.crossWhite = mWhite;
  for (const s of paintB.list) addBoxTo('crossWhite', s.w, 0.02, s.d, 0, 0.045, 0);

  /* ---- 废弃车辆 ---- */
  vehicle(3.4, 3.6, 0.5, 'sedan', 'paintDark', true);
  vehicle(-3.9, -4.3, -0.28, 'van', 'paintCream', true);
  vehicle(12.8, -19.4, 0.03, 'sedan', 'paintRed', false, { stripeMat: 'paintWhite', burnMat: 'rust' });
  vehicle(-13.0, 19.8, PI + 0.05, 'pickup', 'paintBlue', true);
  vehicle(19.2, -12.7, 0.85, 'bus', 'burn', true);
  vehicle(40.5, 36.2, 0.06, 'sedan', 'paintCream', true);

  /* ---- 水泥隔离墩：路口四角 + 主路引导 ---- */
  const jb = [
    [8.6, 10.4, 0.12], [11.1, 10.5, 0.05], [-9.2, 10.8, -0.1], [-11.5, 10.0, 0.3],
    [9.4, -11.2, -0.18], [11.6, -9.4, -0.7], [-9.0, -10.6, 0.15], [-11.4, -9.9, 0.05],
    [10.8, 7.8, PI / 2 - 0.08], [-10.6, 8.2, PI / 2 + 0.1], [10.4, -7.9, PI / 2 + 0.2], [-10.9, -7.7, PI / 2 - 0.15],
    [2.5, 30.5, 0.06], [-2.8, 36.6, 0.1], [2.2, -36.4, -0.08], [-2.2, -30.4, 0.14],
  ];
  for (const [x, z, ry] of jb) jerseyBarrier(x, z, ry, 2.4, Math.random() < 0.3 ? 'concrete' : 'concreteLight');

  /* ---- 沙袋工事 ---- */
  sandbagWall(-8.4, 7.8, 0.25, 5, 3, 0.4);
  sandbagWall(7.9, -8.3, -0.3, 5, 3, 0.4);
  sandbagWall(27.8, 11.2, 0.08, 6, 3, 0.3);
  sandbagWall(-27.4, -11.3, 0.06, 6, 3, 0.3);
  // 沙袋工事旁的补给箱（只是环境装饰）
  crate(-9.2, 0.03, 6.2, 0.75, 0.4, 'woodOld'); addCollider(-9.2, 0.35, 6.2, 0.75, 0.7, 0.75, 'wood', 'crate');
  staticDrum(-6.9, 0.03, 6.6, 'paintGreen', 0.3);

  /* ---- 街道设施 ---- */
  // 路灯（发光灯头登记到 G.lampHeads）
  streetLamp(12.2, 22.0, 1, 'x'); streetLamp(12.2, -24.0, 1, 'x');
  streetLamp(-12.2, 39.0, -1, 'x'); streetLamp(-12.2, -40.0, -1, 'x');
  streetLamp(32.0, 11.2, 1, 'z'); streetLamp(34.0, -11.2, 1, 'z');
  streetLamp(-30.0, 11.2, -1, 'z'); streetLamp(-44.0, -11.2, -1, 'z');
  // 交通灯（路口四角，黑灯 / 黄闪）
  const tls = [[8.2, 8.2, 0.75], [-8.2, 8.2, -0.75], [8.2, -8.2, 2.35], [-8.2, -8.2, -2.35]];
  for (const [x, z, ry] of tls) {
    wCyl('paintDark', 0.1, 0.13, 5.4, x, 2.7, z, { seg: 8, solid: true, tag: 'pole' });
    const root = TRS(x, 0, z, 0, ry, 0);
    W.b.add('paintDark', new THREE.BoxGeometry(2.6, 0.1, 0.1), mul4(root, TRS(1.2, 5.36, 0)), { texScale: 1 });
    W.b.add('paintDark', new RoundedBoxGeometry(0.9, 0.42, 0.32, 1, 0.035), mul4(root, TRS(2.2, 5.12, 0)), { texScale: 1 });
    for (let i = 0; i < 3; i++) W.b.add(i === 1 ? 'glassLit' : 'glassDark', new THREE.CylinderGeometry(0.085, 0.085, 0.05, 10), mul4(root, TRS(1.92 + i * 0.28, 5.12, 0.17, PI / 2, 0, 0)), { uv: 'local', uvScale: [1, 1] });
    addCollider(x, 2.4, z, 0.3, 4.8, 0.3, 'metal', 'pole');
  }
  // 消防栓
  for (const [x, z] of [[13.2, 14.6], [-13.0, -14.2], [-13.2, 30.5], [12.9, -32.0]]) {
    wCyl('paintRed', 0.11, 0.13, 0.62, x, 0.33, z, { seg: 10, solid: true, tag: 'hydrant' });
    wCyl('paintRed', 0.15, 0.15, 0.08, x, 0.63, z, { seg: 10 });
    wCyl('paintDark', 0.06, 0.06, 0.42, x, 0.46, z, { seg: 8, rz: PI / 2 });
    wCyl('paintRed', 0.07, 0.07, 0.1, x + 0.2, 0.46, z, { seg: 8, rz: PI / 2 });
  }
  // 垃圾桶
  for (const [x, z, m] of [[11.8, 26.5, 'paintDark'], [-11.6, 44.5, 'paintGreen'], [12.4, -44.2, 'paintDark'], [-11.9, -27.5, 'paintBlue']]) {
    wCyl(m, 0.3, 0.26, 0.86, x, 0.43, z, { seg: 10, solid: true, tag: 'bin' });
    wCyl('paintDark', 0.33, 0.33, 0.07, x, 0.9, z, { seg: 10 });
    wCyl('black', 0.2, 0.2, 0.02, x, 0.94, z, { seg: 10 });
  }
  // 散落的路障（施工牌）
  addBoxTo('paintYellow', 1.6, 0.3, 0.06, 7.2, 0.72, 13.4, { rx: 0.2, ry: 0.4 });
  addBoxTo('paintDark', 0.06, 0.8, 0.06, 6.6, 0.42, 13.55, { rz: 0.2 }); addBoxTo('paintDark', 0.06, 0.8, 0.06, 7.8, 0.46, 13.28, { rz: -0.1 });

  /* ---- 电线杆与下垂电线 ---- */
  const polesE = [[15.6, 62, 0, 'wood'], [15.6, 43, 0, 'wood'], [15.6, 26, 0, 'wood'], [15.6, 15.4, PI / 4, 'trans']];
  const polesW = [[-15.6, 64, 0, 'wood'], [-15.6, 45, 0, 'wood'], [-15.6, 27, 0, 'wood'], [-15.6, 15.4, -PI / 4, 'wood']];
  const polesS = [[-62, 15.5, PI / 2, 'wood'], [-44, 15.5, PI / 2, 'wood'], [-26, 15.5, PI / 2, 'wood'], [-15.6, 15.4, PI / 4, 'wood']];
  const polesS2 = [[15.6, 15.4, PI / 4, 'trans'], [26, 15.5, PI / 2, 'wood'], [44, 15.5, PI / 2, 'wood'], [62, 15.5, PI / 2, 'wood']];
  const polesN = [[-58, -15.5, PI / 2, 'wood'], [-38, -15.5, PI / 2, 'wood'], [-18, -15.5, PI / 2, 'wood'], [-12.0, -15.3, PI / 2, 'wood']];
  const allLines = [polesE, polesW, polesS, polesS2, polesN];
  let poleSeed = 3;
  for (const line of allLines) {
    for (const [x, z, ry, kind] of line) poleP(x, z, ry, kind);
    for (let i = 0; i < line.length - 1; i++) {
      const a = line[i], b = line[i + 1];
      if (dist2D(a[0], a[1], b[0], b[1]) > 36) continue;
      for (const [off, yy] of [[-0.92, 8.26], [0, 8.26], [0.92, 8.26], [0, 7.5]]) {
        const da = [Math.cos(a[2]), -Math.sin(a[2])], db = [Math.cos(b[2]), -Math.sin(b[2])];
        const sag = 0.42 + ((poleSeed * 37) % 100) / 100 * 0.42; poleSeed += 7;
        wWire('black', new THREE.Vector3(a[0] + da[0] * off, yy, a[1] + da[1] * off), new THREE.Vector3(b[0] + db[0] * off, yy, b[1] + db[1] * off), sag, 0.016, 10);
      }
    }
  }
}

/* 电线杆（带朝向） */
function poleP(x, z, ry = 0, kind = 'wood') {
  const h = 8.6;
  const root = TRS(x, 0, z, 0, ry, 0);
  wCyl(kind === 'trans' ? 'concrete' : 'woodDark', 0.13, 0.19, h, x, h / 2, z, { seg: 8, solid: true, tag: 'pole' });
  for (const [yy, len] of [[h - 0.5, 2.2], [h - 1.25, 1.6]]) {
    W.b.add('woodDark', new THREE.BoxGeometry(len, 0.13, 0.13), mul4(root, TRS(0, yy, 0)), { texScale: 1 });
    for (const s of [-1, 1]) {
      wCyl('glassDark', 0.065, 0.075, 0.2, 0, 0, 0, { seg: 7, matrix: mul4(root, TRS(s * (len / 2 - 0.18), yy + 0.17, 0)) });
    }
    for (const s of [-1, 1]) {
      W.b.add('paintDark', new THREE.BoxGeometry(0.05, 0.1, 0.4), mul4(root, TRS(s * 0.45, yy - 0.1, 0)), { texScale: 1 });
    }
  }
  addBoxTo('paintDark', 0.24, 0.08, 0.24, x, 1.4, z);
  addBoxTo('paintDark', 0.22, 0.08, 0.22, x, 5.0, z);
  if (kind === 'trans') {
    wCyl('paintDark', 0.3, 0.3, 0.82, x, h - 2.65, z, { seg: 10 });
    wCyl('paintDark', 0.34, 0.34, 0.06, x, h - 2.22, z, { seg: 10 });
    addBoxTo('paintDark', 0.12, 0.7, 0.12, x, h - 2.65, z - 0.36);
  }
  // 斜拉线（仅在道路外侧的杆上）
  if ((Math.abs(x) > 15 && Math.abs(z) > 15)) {
    wPipe('black', new THREE.Vector3(x, 6.4, z), new THREE.Vector3(x + (x > 0 ? 2.4 : -2.4), 0.03, z + (z > 0 ? 2.2 : -2.2)), 0.02, { seg: 5 });
  }
}

/* 收尾：把所有静态批次合并成网格，建草丛，关掉写模式 */
function finalizeWorld() {
  if (W.mode === 'build') W.b.build();
  buildGrassMesh();
  W.mode = 'off';
  G.lampBulbs = [];
}
