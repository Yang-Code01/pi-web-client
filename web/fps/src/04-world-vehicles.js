/* ============================================================
   04 · 载具 / 集装箱 / 枯树
   ============================================================ */

/* 载具：轿车 / 皮卡 / 厢式车 / 巴士 / 货车（多部件 + 可烧毁状态） */
function vehicle(x, z, ry, type, bodyMat, burned = false, opt = {}) {
  const root = TRS(x, 0, z, 0, ry, 0);
  const gm = burned ? 'glassDark' : (opt.glass || 'glassDark');
  const add = (mat, w, h, d, lx, ly, lz, rx = 0, ryy = 0, rz = 0, bevel = 0) => {
    const g = bevel ? new RoundedBoxGeometry(w, h, d, 2, bevel) : new THREE.BoxGeometry(w, h, d);
    W.b.add(mat, g, mul4(root, TRS(lx, ly, lz, rx, ryy, rz)));
  };
  const wheel = (lx, lz, r = 0.34, wdt = 0.24) => {
    const g = new THREE.CylinderGeometry(r, r, wdt, 14);
    W.b.add('rubber', g, mul4(root, TRS(lx, r, lz, PI / 2, 0, 0)), { uv: 'local', uvScale: [2.4, 1] });
    const hub = new THREE.CylinderGeometry(r * 0.56, r * 0.56, wdt + 0.025, 10);
    W.b.add(burned ? 'rust' : 'chrome', hub, mul4(root, TRS(lx, r, lz, PI / 2, 0, 0)), { uv: 'local', uvScale: [1, 1] });
    // 轮拱
    add(burned ? 'rust' : 'paintBlack', r * 2.5, 0.1, 0.08, lx, r * 1.9, lz + Math.sign(lz) * 0.0, 0, 0, 0);
  };
  const bm = burned ? (opt.burnMat || 'rust') : bodyMat;
  let L = 4.6, Wd = 1.86, H = 1.55;
  if (type === 'sedan') {
    L = 4.6; Wd = 1.86; H = 1.6;
    add(bm, 4.5, 0.62, 1.8, 0, 0.72, 0, 0, 0, 0, 0.12);
    add(bm, 1.3, 0.15, 1.68, 1.55, 1.07, 0, 0, 0, -0.04, 0.05);
    add(bm, 1.15, 0.15, 1.68, -1.6, 1.06, 0, 0, 0, 0.035, 0.05);
    add(bm, 2.2, 0.5, 1.66, -0.15, 1.35, 0, 0, 0, 0, 0.1);
    add(bm, 1.86, 0.08, 1.58, -0.2, 1.62, 0, 0, 0, 0, 0.04);
    add(gm, 0.05, 0.46, 1.52, 0.86, 1.37, 0, 0, 0, -0.5);
    add(gm, 0.05, 0.42, 1.52, -1.17, 1.37, 0, 0, 0, 0.46);
    add(gm, 1.68, 0.34, 0.03, -0.18, 1.41, 0.835); add(gm, 1.68, 0.34, 0.03, -0.18, 1.41, -0.835);
    add('paintDark', 0.16, 0.22, 1.82, 2.26, 0.56, 0); add('paintDark', 0.16, 0.22, 1.82, -2.26, 0.56, 0);
    add('paintDark', 0.06, 0.2, 0.92, 2.27, 0.84, 0);
    add(burned ? 'glassDark' : 'chrome', 0.06, 0.15, 0.3, 2.26, 0.87, 0.62); add(burned ? 'glassDark' : 'chrome', 0.06, 0.15, 0.3, 2.26, 0.87, -0.62);
    add(burned ? 'rust' : 'paintRed', 0.06, 0.13, 0.36, -2.26, 0.86, 0.62); add(burned ? 'rust' : 'paintRed', 0.06, 0.13, 0.36, -2.26, 0.86, -0.62);
    add('paintWhite', 0.02, 0.12, 0.42, 2.35, 0.64, 0); add('paintWhite', 0.02, 0.12, 0.42, -2.35, 0.64, 0);
    add('paintDark', 0.16, 0.1, 0.09, 0.8, 1.24, 0.98); add('paintDark', 0.16, 0.1, 0.09, 0.8, 1.24, -0.98);
    for (const sz of [-1, 1]) {
      add('paintBlack', 0.025, 0.5, 0.03, 0.36, 0.98, sz * 0.905);
      add('paintBlack', 0.025, 0.5, 0.03, -0.82, 0.98, sz * 0.905);
      add(burned ? 'rust' : 'chrome', 0.13, 0.035, 0.04, -0.5, 1.0, sz * 0.92); add(burned ? 'rust' : 'chrome', 0.13, 0.035, 0.04, 0.68, 1.0, sz * 0.92);
    }
    for (const wx of [1.35, -1.35]) for (const wz of [0.84, -0.84]) wheel(wx, wz, 0.33, 0.24);
  } else if (type === 'pickup') {
    L = 5.2; Wd = 2.0; H = 1.98;
    add(bm, 5.1, 0.66, 1.94, 0, 0.78, 0, 0, 0, 0, 0.1);
    add(bm, 1.35, 0.16, 1.84, 1.78, 1.15, 0, 0, 0, -0.045, 0.05);
    add(bm, 1.95, 0.7, 1.84, 0.5, 1.45, 0, 0, 0, 0, 0.1);
    add(bm, 1.72, 0.08, 1.74, 0.48, 1.84, 0, 0, 0, 0, 0.04);
    add(gm, 0.06, 0.5, 1.64, 1.37, 1.5, 0, 0, 0, -0.42);
    add(gm, 1.3, 0.4, 0.03, 0.52, 1.56, 0.925); add(gm, 1.3, 0.4, 0.03, 0.52, 1.56, -0.925);
    add(gm, 0.05, 0.36, 1.5, -0.42, 1.56, 0);
    // 货斗
    add(bm, 2.25, 0.12, 1.86, -1.42, 1.1, 0);
    add(bm, 2.25, 0.46, 0.09, -1.42, 1.34, 0.9); add(bm, 2.25, 0.46, 0.09, -1.42, 1.34, -0.9);
    add(bm, 0.09, 0.46, 1.86, -2.53, 1.34, 0); add(bm, 0.09, 0.42, 1.86, -0.38, 1.32, 0);
    add('paintDark', 0.17, 0.24, 1.96, 2.56, 0.6, 0); add('paintDark', 0.17, 0.2, 1.98, -2.6, 0.62, 0);
    add('paintDark', 0.06, 0.24, 1.0, 2.57, 0.9, 0);
    add(burned ? 'glassDark' : 'chrome', 0.06, 0.17, 0.34, 2.56, 0.94, 0.68); add(burned ? 'glassDark' : 'chrome', 0.06, 0.17, 0.34, 2.56, 0.94, -0.68);
    add(burned ? 'rust' : 'paintRed', 0.06, 0.16, 0.3, -2.58, 0.9, 0.74); add(burned ? 'rust' : 'paintRed', 0.06, 0.16, 0.3, -2.58, 0.9, -0.74);
    add('paintDark', 0.17, 0.11, 0.09, 1.14, 1.34, 1.03); add('paintDark', 0.17, 0.11, 0.09, 1.14, 1.34, -1.03);
    add('paintDark', 0.04, 0.16, 1.9, -0.1, 0.5, 0); // 踏板
    for (const wx of [1.62, -1.62]) for (const wz of [0.88, -0.88]) wheel(wx, wz, 0.38, 0.26);
  } else if (type === 'van') {
    L = 5.05; Wd = 2.02; H = 2.3;
    add(bm, 4.95, 1.55, 1.96, -0.05, 1.25, 0, 0, 0, 0, 0.14);
    add(bm, 0.9, 0.34, 1.86, 2.28, 1.06, 0, 0, 0, -0.05, 0.06);
    add(bm, 4.4, 0.09, 1.78, -0.2, 2.04, 0, 0, 0, 0, 0.05);
    add(gm, 0.06, 0.64, 1.72, 2.02, 1.62, 0, 0, 0, -0.42);
    add(gm, 1.2, 0.5, 0.03, 1.05, 1.66, 0.985); add(gm, 1.2, 0.5, 0.03, 1.05, 1.66, -0.985);
    add(gm, 0.03, 0.42, 0.86, -2.53, 1.72, 0.44); add(gm, 0.03, 0.42, 0.86, -2.53, 1.72, -0.44);
    add('paintDark', 0.03, 1.3, 0.04, 0.35, 1.2, 0.99); add('paintDark', 0.03, 1.3, 0.04, 0.35, 1.2, -0.99);
    add('paintDark', 0.16, 0.24, 1.98, 2.62, 0.58, 0); add('paintDark', 0.16, 0.22, 2.0, -2.58, 0.6, 0);
    add(burned ? 'glassDark' : 'chrome', 0.06, 0.17, 0.34, 2.66, 0.9, 0.66); add(burned ? 'glassDark' : 'chrome', 0.06, 0.17, 0.34, 2.66, 0.9, -0.66);
    add(burned ? 'rust' : 'paintRed', 0.06, 0.3, 0.18, -2.56, 1.05, 0.82); add(burned ? 'rust' : 'paintRed', 0.06, 0.3, 0.18, -2.56, 1.05, -0.82);
    add('paintDark', 0.17, 0.12, 0.1, 1.82, 1.52, 1.06); add('paintDark', 0.17, 0.12, 0.1, 1.82, 1.52, -1.06);
    add('paintDark', 2.0, 0.07, 0.07, -0.4, 2.13, 0.5); add('paintDark', 2.0, 0.07, 0.07, -0.4, 2.13, -0.5);
    for (const wx of [1.65, -1.6]) for (const wz of [0.9, -0.9]) wheel(wx, wz, 0.36, 0.25);
  } else if (type === 'bus') {
    L = 9.6; Wd = 2.5; H = 3.0;
    add(bm, 9.5, 2.15, 2.44, 0, 1.5, 0, 0, 0, 0, 0.16);
    add(bm, 9.3, 0.14, 2.3, 0, 2.68, 0, 0, 0, 0, 0.06);
    add(opt.stripeMat || 'paintWhite', 9.3, 0.26, 2.47, 0, 1.02, 0, 0, 0, 0, 0.02);
    for (const sz of [-1, 1]) {
      add(gm, 8.3, 0.72, 0.04, 0.15, 2.02, sz * 1.225);
      for (let i = -3; i <= 3; i++) add(bm, 0.1, 0.78, 0.06, i * 1.18 + 0.15, 2.02, sz * 1.235);
      add('paintDark', 0.04, 1.85, 0.06, 3.3, 1.5, sz * 1.24);
      // 后视镜
      add('paintDark', 0.18, 0.12, 0.1, 4.55, 2.0, sz * 1.36);
      add('paintDark', 0.04, 0.3, 0.04, 4.62, 2.05, sz * 1.32);
    }
    add(gm, 0.06, 1.05, 2.2, 4.77, 1.98, 0, 0, 0, -0.1);
    add(gm, 0.05, 0.7, 2.1, -4.77, 2.05, 0);
    add('glassDark', 0.05, 0.32, 1.5, 4.79, 2.64, 0);
    add('paintDark', 0.2, 0.3, 2.5, 4.8, 0.62, 0); add('paintDark', 0.2, 0.28, 2.5, -4.8, 0.62, 0);
    add(burned ? 'glassDark' : 'chrome', 0.07, 0.2, 0.42, 4.85, 0.95, 0.8); add(burned ? 'glassDark' : 'chrome', 0.07, 0.2, 0.42, 4.85, 0.95, -0.8);
    add(burned ? 'rust' : 'paintRed', 0.07, 0.22, 0.34, -4.82, 1.0, 0.86); add(burned ? 'rust' : 'paintRed', 0.07, 0.22, 0.34, -4.82, 1.0, -0.86);
    add('paintDark', 2.4, 0.1, 0.7, -1.8, 2.78, 0); add('paintDark', 2.4, 0.1, 0.7, 1.3, 2.78, 0);
    for (const wx of [3.25, -2.9]) for (const wz of [1.06, -1.06]) wheel(wx, wz, 0.48, 0.32);
  } else if (type === 'truck') {
    L = 7.2; Wd = 2.42; H = 3.2;
    add('paintDark', 6.8, 0.26, 0.95, -0.1, 0.78, 0); add('paintDark', 6.8, 0.16, 0.2, 0.2, 0.9, 0.8); add('paintDark', 6.8, 0.16, 0.2, 0.2, 0.9, -0.8);
    add(bm, 1.9, 1.65, 2.3, 2.42, 1.62, 0, 0, 0, 0, 0.1);
    add(bm, 1.2, 0.35, 2.2, 3.15, 1.0, 0, 0, 0, -0.08, 0.06);
    add(gm, 0.06, 0.75, 2.02, 3.34, 1.98, 0, 0, 0, -0.08);
    add(gm, 0.9, 0.55, 0.03, 2.75, 2.0, 1.16); add(gm, 0.9, 0.55, 0.03, 2.75, 2.0, -1.16);
    add('paintDark', 0.04, 1.35, 0.04, 2.9, 1.6, 1.165); add('paintDark', 0.04, 1.35, 0.04, 2.9, 1.6, -1.165);
    add('paintDark', 0.2, 0.28, 2.36, 3.42, 0.62, 0);
    add('paintDark', 0.07, 0.42, 1.3, 3.44, 1.25, 0);
    add(burned ? 'glassDark' : 'chrome', 0.07, 0.18, 0.34, 3.44, 1.05, 0.88); add(burned ? 'glassDark' : 'chrome', 0.07, 0.18, 0.34, 3.44, 1.05, -0.88);
    add(burned ? 'rust' : 'paintYellow', 0.3, 0.1, 0.2, 2.8, 2.58, 1.0); add(burned ? 'rust' : 'paintYellow', 0.3, 0.1, 0.2, 2.8, 2.58, -1.0);
    const cargo = burned ? (opt.burnMat || 'rustPanels') : (opt.cargo || 'corrBlue');
    add(cargo, 4.95, 2.4, 2.42, -0.95, 2.12, 0, 0, 0, 0, 0.05);
    for (const sx of [-3.4, 1.5]) for (const sz of [-1.2, 1.2]) for (const sy of [0.98, 3.24]) add('paintDark', 0.2, 0.2, 0.2, sx, sy, sz);
    add(cargo, 0.07, 2.15, 2.2, -3.45, 2.12, 0);
    add('paintDark', 0.03, 2.1, 0.05, -3.5, 2.12, 0);
    for (const rz of [0.28, -0.28, 0.68, -0.68]) add('rust', 0.05, 2.1, 0.05, -3.52, 2.12, rz);
    add('paintDark', 0.2, 0.3, 2.38, -3.46, 0.66, 0);
    add(burned ? 'rust' : 'paintRed', 0.06, 0.16, 0.3, -3.56, 0.95, 0.9); add(burned ? 'rust' : 'paintRed', 0.06, 0.16, 0.3, -3.56, 0.95, -0.9);
    for (const wz of [1.05, -1.05]) { wheel(2.5, wz, 0.46, 0.3); wheel(-1.55, wz, 0.46, 0.3); wheel(-2.65, wz, 0.46, 0.3); }
  }
  // 碰撞盒
  addCollider(x, 1.0, z, L, type === 'bus' ? 2.9 : H, Wd, 'metal', 'car', ry);
}

/* 集装箱：瓦楞箱体 + 角柱 + 上下横梁 + 双开门 + 锁杆 + 通风口，可多层堆叠 */
const CONTAINER_COLORS = ['corrRed', 'corrBlue', 'corrGreen', 'corrYellow', 'corrOrange', 'corrTeal', 'corrWhite', 'corrBrown', 'corrDark'];
function container(cx, baseY, cz, ry, mat, level = 0) {
  const mkMat = (base) => mat.startsWith('corr') ? base : mat;
  const root = TRS(cx + level * (Math.random() - 0.5) * 0.1, baseY + level * 2.62, cz + level * (Math.random() - 0.5) * 0.1, 0, ry + level * (Math.random() - 0.5) * 0.02, 0);
  const L = 6.06, CW = 2.44, H = 2.6;
  const add = (m, w, h, d, lx, ly, lz, rx = 0, ryy = 0, rz = 0) => W.b.add(m, new THREE.BoxGeometry(w, h, d), mul4(root, TRS(lx, ly, lz, rx, ryy, rz)));
  // 箱体（侧面瓦楞 + 顶底）
  W.b.add(mat, new RoundedBoxGeometry(L - 0.08, H - 0.06, CW - 0.06, 1, 0.04), mul4(root, TRS(0, H / 2, 0)));
  // 框架：四角柱
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    add('paintDark', 0.17, H, 0.17, sx * (L / 2 - 0.085), H / 2, sz * (CW / 2 - 0.085));
    add('rust', 0.2, 0.1, 0.2, sx * (L / 2 - 0.085), H - 0.04, sz * (CW / 2 - 0.085));
  }
  // 上下纵梁与端梁
  for (const sy of [0.065, H - 0.07]) {
    add('paintDark', L, 0.13, 0.1, 0, sy, CW / 2 - 0.05); add('paintDark', L, 0.13, 0.1, 0, sy, -CW / 2 + 0.05);
    add('paintDark', 0.1, 0.13, CW, L / 2 - 0.05, sy, 0); add('paintDark', 0.1, 0.13, CW, -L / 2 + 0.05, sy, 0);
  }
  // 双开门（+X 端）
  add(mat, 0.05, H - 0.28, CW / 2 - 0.1, L / 2 - 0.02, H / 2, 0.6);
  add(mat, 0.05, H - 0.28, CW / 2 - 0.1, L / 2 - 0.02, H / 2, -0.6);
  add('paintDark', 0.035, H - 0.2, 0.06, L / 2 + 0.01, H / 2, 0);
  // 锁杆
  for (const lz of [0.26, 0.94, -0.26, -0.94]) {
    wCyl(level > 1 ? 'rust' : 'chrome', 0.028, 0.028, H - 0.3, 0, H / 2, 0, { seg: 6, matrix: mul4(root, TRS(L / 2 + 0.05, 0, lz)) });
  }
  for (const lz of [0.26, 0.94, -0.26, -0.94]) add('paintDark', 0.07, 0.1, 0.14, L / 2 + 0.04, 0.95, lz);
  // 门铰链
  for (const hy of [0.55, H - 0.55]) for (const hz of [1.12, -1.12]) add('paintDark', 0.1, 0.24, 0.12, L / 2 - 0.01, hy, hz);
  // 侧壁加强立柱 + 叉车槽
  for (const sx of [-1.8, 0, 1.8]) {
    add(mat, 0.1, H - 0.24, 0.05, sx, H / 2, CW / 2 - 0.015); add(mat, 0.1, H - 0.24, 0.05, sx, H / 2, -CW / 2 + 0.015);
  }
  for (const sz of [-0.62, 0.62]) add('paintBlack', 0.5, 0.14, 0.14, 0.9, 0.12, sz);
  // 编号贴片
  add('paintWhite', 0.9, 0.34, 0.02, -1.1, H - 0.52, CW / 2 - 0.005);
  add(mat, 1.2, 0.02, 0.02, 0.6, H - 0.52, CW / 2 - 0.005);
  // 碰撞盒（每层单独）
  addCollider(cx, baseY + level * 2.62 + H / 2, cz, L, H, CW, 'metal', 'container', ry);
}

/* 枯树：主干 + 分枝 + 细枝（无叶，适合黄昏剪影） */
function deadTree(x, z, s = 1) {
  const H = 3.4 * s;
  wCyl('woodDark', 0.13 * s, 0.26 * s, H, x, H / 2, z, { seg: 8, solid: true, tag: 'tree' });
  // 根部板根
  for (let i = 0; i < 4; i++) {
    const a = i / 4 * TAU + 0.4;
    wPipe('woodDark', new THREE.Vector3(x, 0.7 * s, z), new THREE.Vector3(x + Math.cos(a) * 0.55 * s, 0.02, z + Math.sin(a) * 0.55 * s), 0.07 * s, { seg: 5 });
  }
  const rng = mulberry(Math.floor(x * 37 + z * 91) + 555);
  for (let b = 0; b < 6; b++) {
    const t = 0.52 + (b / 6) * 0.46;
    const a = b * 2.4 + rng() * 0.8;
    const p0 = new THREE.Vector3(x, H * t, z);
    const len = (0.9 + rng() * 1.1) * s * (1.15 - t * 0.4);
    const p1 = new THREE.Vector3(x + Math.cos(a) * len, H * t + len * (0.55 + rng() * 0.5), z + Math.sin(a) * len);
    wPipe('woodDark', p0, p1, 0.055 * s, { seg: 6, r2: 0.025 * s });
    for (let c = 0; c < 2; c++) {
      const a2 = a + (rng() - 0.5) * 1.6;
      const p2 = new THREE.Vector3(p1.x + Math.cos(a2) * len * 0.62, p1.y + len * (0.25 + rng() * 0.35), p1.z + Math.sin(a2) * len * 0.62);
      wPipe('woodDark', p0.clone().lerp(p1, 0.55 + c * 0.3), p2, 0.024 * s, { seg: 5, r2: 0.01 * s });
    }
  }
}
