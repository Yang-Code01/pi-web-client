/* ============================================================
   03 · 建筑构件 / 窗 / 消防梯 / 道具库
   ============================================================ */

/* 单个窗户：暗腔 + 窗框 + 中梃 + 窗台 + 过梁 + 三种状态（玻璃 / 破碎 / 封板） */
function windowAt(wx, wy, wz, ry, w, h, state, frameMat = 'paintWhite') {
  const root = TRS(wx, wy, wz, 0, ry, 0);
  const add = (mat, ww, hh, dd, lx, ly, lz, rz = 0, rx = 0) => {
    W.b.add(mat, new THREE.BoxGeometry(ww, hh, dd), mul4(root, TRS(lx, ly, lz, rx, 0, rz)));
  };
  add('glassDark', w - 0.08, h - 0.08, 0.06, 0, 0, -0.2);
  const ft = 0.085, fd = 0.15;
  add(frameMat, w, ft, fd, 0, h / 2 - ft / 2, 0);
  add(frameMat, w, ft * 1.3, fd + 0.04, 0, -h / 2 + ft * 0.65, 0.02);
  add(frameMat, ft, h, fd, -w / 2 + ft / 2, 0, 0);
  add(frameMat, ft, h, fd, w / 2 - ft / 2, 0, 0);
  if (w > 0.95) add(frameMat, 0.055, h - 0.1, 0.1, 0, 0, -0.03);
  if (h > 1.35) add(frameMat, w - 0.1, 0.055, 0.1, 0, h * 0.16, -0.03);
  add('concreteLight', w + 0.28, 0.085, 0.3, 0, -h / 2 - 0.08, 0.1);
  add('concreteLight', w + 0.34, 0.14, 0.17, 0, h / 2 + 0.1, 0.025);
  if (state === 0) {
    add(Math.random() < 0.4 ? 'glassLit' : 'glass', w - 0.13, h - 0.13, 0.02, 0, 0, -0.1);
  } else if (state === 1) {
    add('glass', w * 0.3, h * 0.24, 0.02, -w * 0.28, h * 0.32, -0.092);
    add('glass', w * 0.22, h * 0.3, 0.02, w * 0.35, -h * 0.28, -0.092, 0.24);
    add('glassDark', w - 0.13, h - 0.13, 0.02, 0, 0, -0.11);
  } else {
    const n = 3 + (Math.random() < 0.4 ? 1 : 0);
    for (let i = 0; i < n; i++) add('woodOld', w * 0.99, 0.16, 0.035, 0, (i - (n - 1) / 2) * h * 0.24, 0.05, (Math.random() - 0.5) * 0.14);
    add('woodOld', 0.15, h * 0.95, 0.03, 0, 0, 0.03, 0.05);
  }
}

/* 给一个长方体建筑四面布置窗户 */
function addWindowsAll(bx, bz, w, d, opts = {}) {
  const { y0 = 0.12, floors = 3, floorH = 3.1, startFloor = 0, winW = 1.15, winH = 1.5, bay = 3.0, margin = 1.8, frameMat = 'paintWhite', facades = 'nsew', glassRatio = 0.36, skipChance = 0.14 } = opts;
  const rng = mulberry(opts.seed || Math.floor((bx * 131 + bz * 71) | 0) + 99);
  const st = () => { const q = rng(); return q < glassRatio ? 0 : q < glassRatio + 0.3 ? 1 : 2; };
  const sides = [
    { key: 's', x0: bx - w / 2 + margin, x1: bx + w / 2 - margin, z: bz + d / 2, ry: 0, axis: 'x' },
    { key: 'n', x0: bx - w / 2 + margin, x1: bx + w / 2 - margin, z: bz - d / 2, ry: PI, axis: 'x' },
    { key: 'e', z0: bz - d / 2 + margin, z1: bz + d / 2 - margin, x: bx + w / 2, ry: PI / 2, axis: 'z' },
    { key: 'w', z0: bz - d / 2 + margin, z1: bz + d / 2 - margin, x: bx - w / 2, ry: -PI / 2, axis: 'z' },
  ];
  for (const s of sides) {
    if (!facades.includes(s.key)) continue;
    const a0 = s.axis === 'x' ? s.x0 : s.z0, a1 = s.axis === 'x' ? s.x1 : s.z1;
    const n = Math.max(1, Math.floor((a1 - a0) / bay) + 1);
    const step = n > 1 ? (a1 - a0) / (n - 1) : 0;
    for (let f = startFloor; f < floors; f++) {
      const wy = y0 + f * floorH + Math.min(floorH * 0.52, 1.75);
      for (let i = 0; i < n; i++) {
        if (rng() < skipChance) continue;
        const a = a0 + i * step + (rng() - 0.5) * 0.08;
        const off = 0.03;
        if (s.axis === 'x') windowAt(a, wy, s.z + (s.ry === 0 ? off : -off), s.ry, winW, winH, st(), frameMat);
        else windowAt(s.x + (s.ry > 0 ? off : -off), wy, a, s.ry, winW, winH, st(), frameMat);
      }
    }
  }
}

/* 楼层腰线（四面凸出的线脚） */
function addBeltCourse(bx, bz, w, d, y, mat = 'concreteLight', th = 0.17, pr = 0.12) {
  W.b.add(mat, new THREE.BoxGeometry(w + pr * 2, th, pr), TRS(bx, y, bz + d / 2 + pr / 2));
  W.b.add(mat, new THREE.BoxGeometry(w + pr * 2, th, pr), TRS(bx, y, bz - d / 2 - pr / 2));
  W.b.add(mat, new THREE.BoxGeometry(pr, th, d + pr * 2), TRS(bx + w / 2 + pr / 2, y, bz));
  W.b.add(mat, new THREE.BoxGeometry(pr, th, d + pr * 2), TRS(bx - w / 2 - pr / 2, y, bz));
}

/* 女儿墙 */
function addParapet(bx, bz, w, d, yTop, h = 0.62, th = 0.3, mat = 'concrete') {
  W.b.add(mat, new THREE.BoxGeometry(w + th, h, th), TRS(bx, yTop + h / 2, bz + d / 2 - th / 2 + 0.02), { texScale: 2.6 });
  W.b.add(mat, new THREE.BoxGeometry(w + th, h, th), TRS(bx, yTop + h / 2, bz - d / 2 + th / 2 - 0.02), { texScale: 2.6 });
  W.b.add(mat, new THREE.BoxGeometry(th, h, d), TRS(bx + w / 2 - th / 2 + 0.02, yTop + h / 2, bz), { texScale: 2.6 });
  W.b.add(mat, new THREE.BoxGeometry(th, h, d), TRS(bx - w / 2 + th / 2 - 0.02, yTop + h / 2, bz), { texScale: 2.6 });
  // 压顶
  W.b.add('concreteLight', new THREE.BoxGeometry(w + th + 0.12, 0.08, th + 0.12), TRS(bx, yTop + h + 0.04, bz + d / 2 - th / 2 + 0.02));
  W.b.add('concreteLight', new THREE.BoxGeometry(w + th + 0.12, 0.08, th + 0.12), TRS(bx, yTop + h + 0.04, bz - d / 2 + th / 2 - 0.02));
  W.b.add('concreteLight', new THREE.BoxGeometry(th + 0.12, 0.08, d), TRS(bx + w / 2 - th / 2 + 0.02, yTop + h + 0.04, bz));
  W.b.add('concreteLight', new THREE.BoxGeometry(th + 0.12, 0.08, d), TRS(bx - w / 2 + th / 2 - 0.02, yTop + h + 0.04, bz));
}

/* 落水管 */
function addDownpipe(x, z, y0, y1, mat = 'paintDark') {
  wCyl(mat, 0.07, 0.07, y1 - y0, x, (y0 + y1) / 2, z, { seg: 7 });
  for (let y = y0 + 1.2; y < y1; y += 2.6) W.b.add('paintDark', new THREE.BoxGeometry(0.24, 0.05, 0.24), TRS(x, y, z));
  // 底部弯头
  wCyl(mat, 0.07, 0.08, 0.4, x, y0 + 0.1, z + 0.14, { seg: 7, rx: PI / 2 });
}

/* 空调外机 */
function acUnit(x, y, z, ry) {
  const root = TRS(x, y, z, 0, ry, 0);
  const add = (mat, w, h, d, lx, ly, lz) => W.b.add(mat, new RoundedBoxGeometry(w, h, d, 1, 0.03), mul4(root, TRS(lx, ly, lz)));
  add('paintWhite', 0.82, 0.55, 0.32, 0, 0, 0.16);
  add('paintDark', 0.86, 0.06, 0.36, 0, 0.29, 0.16);
  // 风扇格栅（同心圆环 + 十字）
  const g = new THREE.TorusGeometry(0.2, 0.022, 5, 14);
  W.b.add('paintDark', g, mul4(root, TRS(-0.12, 0, 0.33, 0, 0, 0)), { uv: 'local', uvScale: [1, 1] });
  for (let i = 0; i < 3; i++) W.b.add('paintDark', new THREE.BoxGeometry(0.42, 0.025, 0.02), mul4(root, TRS(-0.12, 0, 0.33, 0, 0, i * PI / 3)));
  // 支架
  W.b.add('paintDark', new THREE.BoxGeometry(0.06, 0.06, 0.42), mul4(root, TRS(-0.3, -0.31, 0.18)));
  W.b.add('paintDark', new THREE.BoxGeometry(0.06, 0.06, 0.42), mul4(root, TRS(0.3, -0.31, 0.18)));
  W.b.add('paintDark', new THREE.BoxGeometry(0.06, 0.34, 0.06), mul4(root, TRS(-0.3, -0.14, 0.36)));
  W.b.add('paintDark', new THREE.BoxGeometry(0.06, 0.34, 0.06), mul4(root, TRS(0.3, -0.14, 0.36)));
  // 冷媒管（向上延伸进墙体）
  const p0 = new THREE.Vector3(0.3, -0.1, 0.05).applyMatrix4(root);
  const p1 = new THREE.Vector3(0.95, 0.45, 0.05).applyMatrix4(root);
  const p2 = new THREE.Vector3(0.95, 0.8, -0.05).applyMatrix4(root);
  wPipe('paintWhite', p0, p1, 0.03, { seg: 5 });
  wPipe('paintWhite', p1, p2, 0.03, { seg: 5 });
}

/* 消防梯（贴合墙面，local +z 朝外） */
function fireEscape(x, yBase, z, ry, floors, floorH, width = 2.2) {
  const root = TRS(x, yBase, z, 0, ry, 0);
  const add = (mat, w, h, d, lx, ly, lz, rz = 0) => W.b.add(mat, new THREE.BoxGeometry(w, h, d), mul4(root, TRS(lx, ly, lz, 0, 0, rz)));
  for (let f = 1; f < floors; f++) {
    const fy = f * floorH + 0.25;
    // 平台格栅
    add('paintDark', width, 0.07, 0.95, 0, fy, 0.5);
    for (let i = -3; i <= 3; i++) add('paintDark', 0.04, 0.05, 0.95, i * width / 7, fy + 0.05, 0.5);
    // 栏杆
    add('paintDark', width, 0.045, 0.045, 0, fy + 1.0, 0.96);
    add('paintDark', width, 0.03, 0.03, 0, fy + 0.55, 0.96);
    for (const sx of [-width / 2, 0, width / 2]) add('paintDark', 0.045, 1.0, 0.045, sx, fy + 0.5, 0.96);
    add('paintDark', 0.04, 1.0, 0.04, -width / 2, fy + 0.5, 0.05);
    add('paintDark', 0.04, 1.0, 0.04, width / 2, fy + 0.5, 0.05);
    // 斜撑
    add('paintDark', 0.05, 0.05, 1.1, -width / 2, fy - 0.35, 0.45, 0.0);
    add('paintDark', 0.05, 0.05, 1.1, width / 2, fy - 0.35, 0.45, 0.0);
    // 斜梯
    const dir = f % 2 ? 1 : -1;
    const sx0 = dir * width * 0.28;
    const steps = 7, rise = floorH / steps;
    for (let s = 0; s < steps; s++) add('paintDark', 0.5, 0.035, 0.16, sx0, fy - floorH + (s + 0.5) * rise, 0.58 + s * 0.02);
    add('paintDark', 0.045, floorH * 1.08, 0.045, sx0 - 0.26, fy - floorH / 2, 0.62, 0);
    add('paintDark', 0.045, floorH * 1.08, 0.045, sx0 + 0.26, fy - floorH / 2, 0.62, 0);
  }
  // 底层收起的直梯
  add('paintDark', 0.045, floorH * 0.82, 0.045, -0.22, floorH * 0.55, 0.35);
  add('paintDark', 0.045, floorH * 0.82, 0.045, 0.22, floorH * 0.55, 0.35);
  for (let s = 0; s < 7; s++) add('paintDark', 0.48, 0.035, 0.035, 0, 0.6 + s * floorH * 0.1, 0.35);
}

/* 屋顶水箱 */
function roofWaterTank(x, y, z, r = 1.25, h = 2.1) {
  const legH = 1.0;
  for (const [dx, dz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
    addBoxTo('paintDark', 0.11, legH, 0.11, x + dx * r * 0.62, y + legH / 2, z + dz * r * 0.62);
  }
  W.b.add('woodDark', new THREE.BoxGeometry(r * 1.7, 0.12, r * 1.7), TRS(x, y + legH, z), { texScale: 1.5 });
  wCyl('wood', r, r, h, x, y + legH + h / 2, z, { seg: 16 });
  for (const t of [0.22, 0.5, 0.8]) {
    const g = new THREE.TorusGeometry(r + 0.02, 0.035, 4, 16); g.rotateX(PI / 2);
    W.b.add('paintDark', g, TRS(x, y + legH + h * t, z), { uv: 'local', uvScale: [1, 1] });
  }
  wCyl('rust', 0.12, r * 1.04, h * 0.22, x, y + legH + h + h * 0.11, z, { seg: 16 });
  addBoxTo('paintDark', 0.07, 0.9, 0.07, x + r + 0.06, y + legH + h * 0.5, z);
  addBoxTo('paintDark', 0.07, 0.9, 0.07, x + r - 0.02, y + legH + h * 0.5, z + 0.4);
}
function addBoxTo(mat, w, h, d, x, y, z, o = {}) {
  W.b.add(mat, new THREE.BoxGeometry(w, h, d), TRS(x, y, z, o.rx || 0, o.ry || 0, o.rz || 0), o);
}

/* 屋顶空调 / 通风帽 */
function roofVent(x, y, z, s = 1) {
  wCyl('paintDark', 0.28 * s, 0.3 * s, 0.7 * s, x, y + 0.35 * s, z, { seg: 10 });
  wCyl('rust', 0.05 * s, 0.5 * s, 0.34 * s, x, y + 0.9 * s, z, { seg: 10 });
  addBoxTo('paintDark', 0.9 * s, 0.08, 0.9 * s, x, y + 0.04, z);
}

/* 斜靠的木板 / 托盘 / 轮胎堆 / 碎石 / 瓦砾堆 */
function pallet(x, y, z, ry, lean = 0, mat = 'woodOld') {
  const root = TRS(x, y, z, lean, ry, 0);
  const add = (mat2, w, h, d, lx, ly, lz) => W.b.add(mat2, new THREE.BoxGeometry(w, h, d), mul4(root, TRS(lx, ly, lz)));
  for (let i = 0; i < 3; i++) add(mat, 1.2, 0.07, 0.11, 0, 0.035, -0.5 + i * 0.5);
  for (let i = 0; i < 5; i++) add(mat, 0.16, 0.035, 1.0, -0.52 + i * 0.26, 0.135, 0);
  for (let i = 0; i < 3; i++) add('woodDark', 1.2, 0.06, 0.12, 0, -0.01, -0.5 + i * 0.5);
}
function crate(x, y, z, s = 1, ry = 0, mat = 'wood') {
  const w = 0.95 * s, h = 0.8 * s, d = 0.95 * s;
  wBox(mat, w, h, d, x, y + h / 2, z, { ry, bevel: 0.025, seg: 1, texScale: 1.6 });
  const root = TRS(x, y + h / 2, z, 0, ry, 0);
  const add = (m, ww, hh, dd, lx, ly, lz, rz = 0) => W.b.add(m, new THREE.BoxGeometry(ww, hh, dd), mul4(root, TRS(lx, ly, lz, 0, 0, rz)));
  // 包边与斜撑
  for (const sgn of [-1, 1]) {
    add('woodDark', 0.09 * s, h + 0.02, 0.09 * s, sgn * w * 0.46, 0, d / 2 + 0.012);
    add('woodDark', 0.09 * s, h + 0.02, 0.09 * s, sgn * w * 0.46, 0, -d / 2 - 0.012);
    add('woodDark', w + 0.02, 0.09 * s, 0.09 * s, 0, sgn * h * 0.42, d / 2 + 0.015);
    add('woodDark', w + 0.02, 0.09 * s, 0.09 * s, 0, sgn * h * 0.42, -d / 2 - 0.015);
  }
  add('woodDark', 0.075 * s, Math.hypot(w, h) * 0.94, 0.035, 0, 0, d / 2 + 0.03, Math.atan2(w, h) * 0.86);
  add('woodDark', 0.075 * s, Math.hypot(w, h) * 0.94, 0.035, 0, 0, -d / 2 - 0.03, -Math.atan2(w, h) * 0.86);
  add('paintWhite', 0.3 * s, 0.001, 0.3 * s, 0, 0, 0.001);
  // 侧面斜撑
  add('woodDark', 0.035, Math.hypot(d, h) * 0.9, 0.075 * s, w / 2 + 0.03, 0, 0, 0);
}
function tireStack(x, y, z, n = 3, r = 0.36) {
  for (let i = 0; i < n; i++) {
    const g = new THREE.TorusGeometry(r, 0.14, 6, 16);
    W.b.add('rubber', g, TRS(x + (Math.random() - 0.5) * 0.08, y + 0.14 + i * 0.29, z + (Math.random() - 0.5) * 0.08, PI / 2 + (Math.random() - 0.5) * 0.12, Math.random() * 3, (Math.random() - 0.5) * 0.1), { uv: 'local', uvScale: [3, 1] });
  }
}
function rubblePile(x, y, z, count = 8, spread = 1.4, mat = 'concrete') {
  for (let i = 0; i < count; i++) {
    const w = 0.25 + Math.random() * 0.7, h = 0.15 + Math.random() * 0.32, d = 0.25 + Math.random() * 0.6;
    const px = x + (Math.random() - 0.5) * spread * 2, pz = z + (Math.random() - 0.5) * spread * 2;
    const py = y + 0.08 + Math.random() * 0.26 * (1 - Math.abs(px - x) / (spread + 0.01)) + h * 0.3;
    W.b.add(Math.random() < 0.7 ? mat : (Math.random() < 0.5 ? 'brick' : 'concreteLight'), new THREE.BoxGeometry(w, h, d), TRS(px, py, pz, Math.random() * 0.7, Math.random() * 3.1, Math.random() * 0.7));
  }
  // 外露钢筋
  for (let i = 0; i < 3; i++) {
    const a = new THREE.Vector3(x + (Math.random() - 0.5) * spread, y + 0.15, z + (Math.random() - 0.5) * spread);
    const b = a.clone().add(new THREE.Vector3((Math.random() - 0.5) * 0.8, 0.3 + Math.random() * 0.4, (Math.random() - 0.5) * 0.8));
    wPipe('rust', a, b, 0.018, { seg: 4 });
  }
}
function palletStack(x, y, z, n = 4, ry = 0) {
  for (let i = 0; i < n; i++) pallet(x + (Math.random() - 0.5) * 0.08, y + 0.14 + i * 0.17, z + (Math.random() - 0.5) * 0.08, ry + (Math.random() - 0.5) * 0.12);
}

/* 油桶 / 蓝桶 / 红色爆炸桶（世界静态装饰；爆炸桶为独立动态对象，由 FX 模块生成） */
function staticDrum(x, y, z, mat = 'rustRed', ry = 0) {
  wCyl(mat, 0.29, 0.29, 0.88, x, y + 0.44, z, { seg: 14, ry });
  for (const t of [0.3, 0.7]) {
    const g = new THREE.TorusGeometry(0.3, 0.022, 4, 14); g.rotateX(PI / 2);
    W.b.add(mat === 'rustRed' ? 'paintRed' : 'paintDark', g, TRS(x, y + 0.88 * t, z), { uv: 'local', uvScale: [1, 1] });
  }
  wCyl(mat, 0.275, 0.275, 0.025, x, y + 0.885, z, { seg: 14 });
  addBoxTo('paintDark', 0.08, 0.03, 0.08, x + 0.16, y + 0.9, z);
}

/* 公用设施：电线杆、路灯 */
function utilityPole(x, z, kind = 'wood') {
  const h = 8.6;
  wCyl(kind === 'wood' ? 'woodDark' : 'concrete', 0.13, 0.19, h, x, h / 2, z, { seg: 8, solid: true, tag: 'pole' });
  // 横担
  for (const [yy, len] of [[h - 0.5, 2.2], [h - 1.25, 1.6]]) {
    addBoxTo('woodDark', 0.13, 0.13, len, x, yy, z);
    for (const s of [-1, 1]) {
      wCyl('glassDark', 0.065, 0.075, 0.2, x, yy + 0.16, z + s * (len / 2 - 0.18), { seg: 7 });
    }
  }
  // 变压器
  if (Math.random() < 0.4) {
    wCyl('paintDark', 0.28, 0.28, 0.72, x + 0.42, h - 2.4, z, { seg: 10 });
    wCyl('paintDark', 0.3, 0.3, 0.06, x + 0.42, h - 2.02, z, { seg: 10 });
  }
  // 拉线抱箍
  addBoxTo('paintDark', 0.22, 0.08, 0.22, x, 1.4, z);
  addBoxTo('paintDark', 0.2, 0.08, 0.2, x, 5.0, z);
}
function streetLamp(x, z, dir = 1, axis = 'x') {
  const h = 6.4;
  wCyl('paintDark', 0.085, 0.13, h, x, h / 2, z, { seg: 10, solid: true, tag: 'pole' });
  wCyl('concrete', 0.22, 0.26, 0.35, x, 0.17, z, { seg: 10 });
  // 弯臂
  const tip = new THREE.Vector3(x + (axis === 'x' ? dir * 1.6 : 0), h + 0.28, z + (axis === 'z' ? dir * 1.6 : 0));
  const mid = new THREE.Vector3(x + (axis === 'x' ? dir * 0.8 : 0), h + 0.42, z + (axis === 'z' ? dir * 0.8 : 0));
  wPipe('paintDark', new THREE.Vector3(x, h - 0.2, z), mid, 0.055, { seg: 7 });
  wPipe('paintDark', mid, tip, 0.05, { seg: 7 });
  // 灯头
  const root = TRS(tip.x, tip.y, tip.z, 0, axis === 'x' ? 0 : PI / 2, 0);
  W.b.add('paintDark', new RoundedBoxGeometry(0.72, 0.14, 0.34, 1, 0.04), mul4(root, TRS(dir * 0.24, -0.02, 0)));
  W.b.add('paintDark', new THREE.BoxGeometry(0.5, 0.1, 0.26), mul4(root, TRS(dir * 0.24, 0.08, 0)));
  G.lampHeads.push({ x: tip.x + (axis === 'x' ? dir * 0.24 : 0), y: tip.y - 0.1, z: tip.z + (axis === 'z' ? dir * 0.24 : 0) });
}

/* 混凝土隔离墩（新泽西护栏）：三段收分 + 吊环孔 + 警示条 */
function jerseyBarrier(x, z, ry = 0, len = 2.4, mat = 'concreteLight') {
  const root = TRS(x, 0, z, 0, ry, 0);
  const add = (m, w, h, d, lx, ly, lz, rz = 0) => W.b.add(m, new THREE.BoxGeometry(w, h, d), mul4(root, TRS(lx, ly, lz, 0, 0, rz)));
  add(mat, len, 0.32, 0.62, 0, 0.16, 0);
  add(mat, len, 0.42, 0.42, 0, 0.53, 0);
  add(mat, len, 0.42, 0.22, 0, 0.95, 0);
  // 顶部倒角压条
  add(mat, len - 0.04, 0.08, 0.28, 0, 1.16, 0);
  // 两端缺口
  add('concrete', 0.08, 0.28, 0.2, -len / 2 + 0.03, 0.55, 0);
  add('concrete', 0.08, 0.28, 0.2, len / 2 - 0.03, 0.55, 0);
  // 反光斜纹（褪色黄）
  add('paintYellow', 0.34, 0.3, 0.02, 0.55, 0.55, 0.22, -0.5);
  add('paintYellow', 0.34, 0.3, 0.02, -0.55, 0.55, 0.22, -0.5);
  add('paintYellow', 0.34, 0.3, 0.02, 0.55, 0.55, -0.22, 0.5);
  add('paintYellow', 0.34, 0.3, 0.02, -0.55, 0.55, -0.22, 0.5);
  // 吊环
  const tg = new THREE.TorusGeometry(0.09, 0.022, 5, 10, PI); tg.rotateZ(0.0);
  W.b.add('rust', tg, mul4(root, TRS(0, 1.24, 0, 0, PI / 2, 0)), { uv: 'local', uvScale: [1, 1] });
  const e = Math.abs(Math.cos(ry)) * len / 2 + Math.abs(Math.sin(ry)) * 0.31;
  const h2 = Math.abs(Math.sin(ry)) * len / 2 + Math.abs(Math.cos(ry)) * 0.31;
  addCollider(x, 0.6, z, e * 2 - Math.abs(Math.cos(ry)) * len + Math.abs(Math.cos(ry)) * len, 1.2, h2 * 2 - Math.abs(Math.sin(ry)) * len + Math.abs(Math.sin(ry)) * len, 'concrete', 'cover', 0);
}

/* 沙袋墙（L 形 / 直线，多层错缝） */
function sandbagWall(x, z, ry, cols = 4, rows = 3, curve = 0) {
  const root = TRS(x, 0, z, 0, ry, 0);
  for (let r = 0; r < rows; r++) {
    const n = cols - (r === rows - 1 ? 1 : 0);
    for (let c = 0; c < n; c++) {
      const off = (c - (n - 1) / 2) * 0.62 + (r % 2 ? 0.16 : 0);
      const ang = off * 0.18 * curve * 12;
      const g = new RoundedBoxGeometry(0.58, 0.27, 0.36, 2, 0.11);
      W.b.add('burlap', g, mul4(root, TRS(off * Math.cos(ang * 0.25), 0.15 + r * 0.24, Math.sin(ang * 0.25) * 0.12 + Math.sin(ang) * 0.3, (Math.random() - 0.5) * 0.08, ang + (Math.random() - 0.5) * 0.16, (Math.random() - 0.5) * 0.06)), { uv: 'local', uvScale: [1.3, 0.7] });
    }
  }
  addCollider(x, rows * 0.24 / 2 + 0.08, z, cols * 0.62, rows * 0.26, 0.42, 'sand', 'cover', ry);
}

/* 铁丝网围栏（立柱 + 横梁 + 斜撑，返回端点供碰撞使用） */
function fenceLine(x1, z1, x2, z2, h = 2.3, collider = true, mat = 'paintDark') {
  const len = dist2D(x1, z1, x2, z2), ry = Math.atan2(x2 - x1, z2 - z1);
  const n = Math.max(1, Math.round(len / 3.0));
  for (let i = 0; i <= n; i++) {
    const t = i / n, px = lerp(x1, x2, t), pz = lerp(z1, z2, t);
    wCyl(mat, 0.055, 0.06, h + 0.12, px, (h + 0.12) / 2, pz, { seg: 8 });
    addBoxTo('concrete', 0.28, 0.14, 0.28, px, 0.07, pz);
  }
  for (const yy of [h, h * 0.52, 0.14]) {
    const cx = (x1 + x2) / 2, cz = (z1 + z2) / 2;
    addBoxTo(yy === 0.14 ? 'paintDark' : mat, 0.05, yy === 0.14 ? 0.05 : 0.055, len, cx, yy, cz, { ry });
  }
  // 斜向铁丝纹理（细线交叉，近似网面感）
  const wires = 7;
  for (let i = 0; i < wires; i++) {
    const t = (i + 0.5) / wires;
    addBoxTo('paintDark', 0.014, 0.014, len, (x1 + x2) / 2, 0.14 + h * 0.86 * t, (z1 + z2) / 2, { ry, rz: 0 });
  }
  // 顶部防攀爬倒刺
  addBoxTo(mat, 0.04, 0.04, len, (x1 + x2) / 2, h + 0.12, (z1 + z2) / 2, { ry, rx: 0 });
  if (collider) {
    const cx = (x1 + x2) / 2, cz = (z1 + z2) / 2;
    addCollider(cx, h / 2, cz, 0.16, h, len, 'metal', 'fence', ry);
  }
}

/* 涂鸦（透明贴花，独立网格） */
G.graffitiMats = [];
function addGraffiti(x, y, z, ry, w, h, idx) {
  if (!G.graffitiMats.length) {
    for (const t of GRAFFITI_TEX) {
      const m = new THREE.MeshStandardMaterial({ map: t, transparent: true, roughness: 0.9, metalness: 0.0, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3, envMapIntensity: 0.3 });
      m.userData.gtaoIgnore = true; G.graffitiMats.push(m);
    }
  }
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), G.graffitiMats[idx % G.graffitiMats.length]);
  mesh.position.set(x, y, z); mesh.rotation.y = ry; mesh.renderOrder = 2; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
  G.scene.add(mesh);
  G.decorationMeshes = G.decorationMeshes || []; G.decorationMeshes.push(mesh);
}

/* 水洼：低粗糙度反射天空 */
const PUDDLE_MAT = new THREE.MeshStandardMaterial({ color: 0x191c20, roughness: 0.035, metalness: 0.92, envMapIntensity: 2.2, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
PUDDLE_MAT.userData.gtaoIgnore = false;
G.puddleMeshes = [];
function addPuddle(x, z, rx, rz, seed = 1) {
  const rng = mulberry(seed * 53 + 7);
  const shape = new THREE.Shape();
  const N = 12;
  for (let i = 0; i <= N; i++) {
    const a = (i / N) * TAU;
    const r = 1 + (rng() - 0.5) * 0.42 + Math.sin(a * 3 + seed) * 0.12;
    const px = Math.cos(a) * rx * r, py = Math.sin(a) * rz * r;
    if (i === 0) shape.moveTo(px, py); else shape.lineTo(px, py);
  }
  const g = new THREE.ShapeGeometry(shape, 2);
  g.rotateX(-PI / 2);
  const m = new THREE.Mesh(g, PUDDLE_MAT);
  m.position.set(x, 0.050 + (seed % 5) * 0.0008, z);
  m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix();
  G.scene.add(m);
  G.puddleMeshes.push(m);
}

/* 枯草丛：alphaTest 交叉面片（GTAO 必须忽略 alphaTest 植被） */
let GRASS_BATCH = null;
function grassMatInit() {
  const t = canvasTex(128, 128, (x, w, h) => {
    x.clearRect(0, 0, w, h);
    const rng = mulberry(301);
    for (let i = 0; i < 34; i++) {
      const bx = 12 + rng() * (w - 24), topX = bx + (rng() - 0.5) * 46, topY = 8 + rng() * 62;
      const g = 110 + rng() * 80;
      x.strokeStyle = `rgba(${g | 0},${(g * 0.86) | 0},${(g * 0.52) | 0},${0.75 + rng() * 0.25})`;
      x.lineWidth = 1.2 + rng() * 2.2; x.lineCap = 'round';
      x.beginPath(); x.moveTo(bx, h - 2); x.quadraticCurveTo((bx + topX) / 2 + (rng() - 0.5) * 10, (h + topY) / 2, topX, topY); x.stroke();
    }
  });
  GRASS_BATCH = { tex: t, list: [] };
  G.grassMat = new THREE.MeshStandardMaterial({ map: t, alphaTest: 0.42, side: THREE.DoubleSide, roughness: 0.95, metalness: 0, transparent: false, envMapIntensity: 0.3 });
  G.grassMat.userData.gtaoIgnore = true;
}
function addGrass(x, z, scale = 0.6 + Math.random() * 0.7) {
  if (!GRASS_BATCH) return;
  const n = 3;
  for (let i = 0; i < n; i++) {
    const ry = (i / n) * PI + Math.random() * 0.5;
    const w = 0.55 * scale * (0.8 + Math.random() * 0.4), h = 0.5 * scale * (0.8 + Math.random() * 0.5);
    const g = new THREE.PlaneGeometry(w, h);
    g.translate(0, h / 2, 0);
    g.rotateY(ry);
    g.rotateZ((Math.random() - 0.5) * 0.25);
    g.translate(x, 0.04, z);
    GRASS_BATCH.list.push(prepGeo(g));
  }
}
function buildGrassMesh() {
  if (!GRASS_BATCH || !GRASS_BATCH.list.length) return;
  const merged = mergeGeometries(GRASS_BATCH.list, false);
  const mesh = new THREE.Mesh(merged, G.grassMat);
  mesh.receiveShadow = true; mesh.castShadow = false; mesh.name = 'grass';
  mesh.userData.gtaoIgnore = true;
  G.scene.add(mesh);
  G.decorationMeshes = G.decorationMeshes || []; G.decorationMeshes.push(mesh);
  GRASS_BATCH.list.length = 0;
}

/* 招牌板：带字 Canvas 贴图，可选发光（霓虹闪烁由主循环驱动） */
function signBoard(texKey, lines, opt, x, y, z, ry, w, h) {
  const tex = makeSignTex(texKey, lines, opt);
  const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.62, metalness: 0.15, envMapIntensity: 0.5 });
  if (opt.emissive) {
    mat.emissive = new THREE.Color(opt.emissive); mat.emissiveMap = tex; mat.emissiveIntensity = opt.ei ?? 1.4;
  }
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.08), mat);
  mesh.position.set(x, y, z); mesh.rotation.y = ry; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
  mesh.castShadow = false; mesh.receiveShadow = true;
  G.scene.add(mesh);
  G.signMeshes = G.signMeshes || []; G.signMeshes.push(mesh);
  if (opt.flicker) G.neonSigns.push({ mat, base: opt.ei ?? 1.4, phase: Math.random() * 20, speed: 0.6 + Math.random() * 0.9 });
  return mesh;
}
