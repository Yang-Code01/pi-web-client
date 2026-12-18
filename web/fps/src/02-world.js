/* ============================================================
   02 · 世界基础：合批器 / 天空 / 光照 / 地面 / 围墙 / 远景
   ============================================================ */

/* 常用矩阵组合 */
function TRS(x, y, z, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
  return new THREE.Matrix4().compose(
    new THREE.Vector3(x, y, z),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ')),
    new THREE.Vector3(sx, sy, sz)
  );
}
const mul4 = (a, b) => new THREE.Matrix4().multiplyMatrices(a, b);

/* ---------------- 静态几何合批器：材质 × 空间象限 ---------------- */
class Batcher {
  constructor(scene) {
    this.scene = scene;
    this.buckets = new Map();
    this.tris = 0;
  }
  add(matKey, geom, matrix = null, opt = {}) {
    const def = MAT_DEFS[matKey] || {};
    const g = prepGeo(geom);
    if (matrix) g.applyMatrix4(matrix);
    const pos = g.attributes.position, nrm = g.attributes.normal, uv = g.attributes.uv;
    const n = pos.count;
    if (opt.uv === 'local') {
      const su = opt.uvScale ? opt.uvScale[0] : 1, sv = opt.uvScale ? opt.uvScale[1] : 1;
      for (let i = 0; i < n; i++) uv.setXY(i, uv.getX(i) * su, uv.getY(i) * sv);
    } else {
      const sc = 1 / (opt.texScale ?? def.scale ?? 2);
      for (let i = 0; i < n; i++) {
        const nx = Math.abs(nrm.getX(i)), ny = Math.abs(nrm.getY(i)), nz = Math.abs(nrm.getZ(i));
        const px = pos.getX(i), py = pos.getY(i), pz = pos.getZ(i);
        if (ny >= nx && ny >= nz) uv.setXY(i, px * sc, pz * sc);
        else if (nx >= nz) uv.setXY(i, pz * sc, py * sc);
        else uv.setXY(i, px * sc, py * sc);
      }
    }
    // 空间分区：按几何中心落入 75m 象限
    let cx = 0, cz = 0;
    const step = Math.max(1, Math.floor(n / 12));
    for (let i = 0; i < n; i += step) { cx += pos.getX(i); cz += pos.getZ(i); }
    cx /= Math.ceil(n / step); cz /= Math.ceil(n / step);
    const key = matKey + '|' + (cx >= 0 ? 1 : 0) + (cz >= 0 ? 1 : 0);
    if (!this.buckets.has(key)) this.buckets.set(key, []);
    this.buckets.get(key).push(g);
    this.tris += n / 3;
  }
  build() {
    let meshes = 0;
    for (const [key, list] of this.buckets) {
      const matKey = key.split('|')[0];
      const merged = list.length === 1 ? list[0] : mergeGeometries(list, false);
      if (!merged) { console.warn('合并几何失败', key, list.length); continue; }
      merged.computeBoundingSphere();
      const mesh = new THREE.Mesh(merged, MAT[matKey]);
      mesh.castShadow = matKey !== 'glass' && matKey !== 'glassLit' && matKey !== 'glassDark';
      mesh.receiveShadow = true;
      mesh.name = 'world_' + key;
      mesh.matrixAutoUpdate = false;
      this.scene.add(mesh);
      meshes++;
    }
    return meshes;
  }
}

/* ---------------- 世界构建上下文 ---------------- */
const W = {
  mode: 'world',           // 当前正在生成哪个区域（用于 chunk / 杂物）
  b: null,
  cols: null,
  spawnPoints: [],
  navRect: null,
};
G.W = W;

/* 添加轴对齐碰撞盒（可带旋转的包围盒估算） */
function addCollider(cx, cy, cz, sx, sy, sz, surface = 'concrete', tag = 'static', ry = 0) {
  const hx = Math.abs(Math.cos(ry)) * sx / 2 + Math.abs(Math.sin(ry)) * sz / 2;
  const hz = Math.abs(Math.sin(ry)) * sx / 2 + Math.abs(Math.cos(ry)) * sz / 2;
  const box = new THREE.Box3(
    new THREE.Vector3(cx - hx, cy - sy / 2, cz - hz),
    new THREE.Vector3(cx + hx, cy + sy / 2, cz + hz)
  );
  box.userData = { surface, tag };
  G.colliders.push(box);
  return box;
}

/* ---------------- 几何快捷函数（全部并入合批） ---------------- */
function wBox(mat, w, h, d, x, y, z, o = {}) {
  const rx = o.rx || 0, ry = o.ry || 0, rz = o.rz || 0;
  const g = o.bevel
    ? new RoundedBoxGeometry(w, h, d, o.seg || 2, o.bevel)
    : new THREE.BoxGeometry(w, h, d);
  W.b.add(mat, g, TRS(x, y, z, rx, ry, rz), o);
  if (o.solid) addCollider(x, y, z, w, h, d, mat, o.tag || 'static', ry);
}
function wCyl(mat, rt, rb, h, x, y, z, o = {}) {
  const seg = o.seg || 14;
  const g = new THREE.CylinderGeometry(rt, rb, h, seg, 1, !!o.open);
  const sc = (MAT_DEFS[mat] && MAT_DEFS[mat].scale) || 2;
  const circ = TAU * Math.max(rt, rb);
  let m = TRS(x, y, z, o.rx || 0, o.ry || 0, o.rz || 0);
  if (o.matrix) m = mul4(o.matrix, m);
  W.b.add(mat, g, m, { uv: 'local', uvScale: o.uvScale || [circ / sc, h / sc] });
  if (o.solid) {
    const r = Math.max(rt, rb);
    if (o.axis === 'x') addCollider(x, y, z, h, r * 2, r * 2, mat, o.tag || 'static');
    else if (o.axis === 'z') addCollider(x, y, z, r * 2, h, r * 2, mat, o.tag || 'static');
    else addCollider(x, y, z, r * 2, h, r * 2, mat, o.tag || 'static');
  }
}
function wSphere(mat, r, x, y, z, o = {}) {
  const g = new THREE.SphereGeometry(r, o.seg || 12, o.seg ? Math.max(6, o.seg >> 1) : 8);
  const sc = (MAT_DEFS[mat] && MAT_DEFS[mat].scale) || 2;
  W.b.add(mat, g, TRS(x, y, z, o.rx || 0, o.ry || 0, o.rz || 0, o.sx || 1, o.sy || 1, o.sz || 1), { uv: 'local', uvScale: [TAU * r / sc, PI * r / sc] });
}
function wPlane(mat, w, h, x, y, z, o = {}) {
  const g = new THREE.PlaneGeometry(w, h, o.sx || 1, o.sy || 1);
  W.b.add(mat, g, TRS(x, y, z, o.rx || 0, o.ry || 0, o.rz || 0), o);
}
/* 两点之间的圆管（管线 / 支架） */
function wPipe(mat, a, b, r, o = {}) {
  const dir = new THREE.Vector3().subVectors(b, a);
  const len = dir.length();
  const g = new THREE.CylinderGeometry(o.r2 ?? r, r, len, o.seg || 8, 1, false);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
  const m = new THREE.Matrix4().compose(new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5), q, new THREE.Vector3(1, 1, 1));
  const sc = (MAT_DEFS[mat] && MAT_DEFS[mat].scale) || 2;
  W.b.add(mat, g, m, { uv: 'local', uvScale: [TAU * r / sc, len / sc] });
}
/* 圆环（轮胎、盘管、铁丝网圈） */
function wTorus(mat, R, r, x, y, z, o = {}) {
  const g = new THREE.TorusGeometry(R, r, o.rseg || 6, o.tseg || 14, o.arc || TAU);
  const sc = (MAT_DEFS[mat] && MAT_DEFS[mat].scale) || 2;
  W.b.add(mat, g, TRS(x, y, z, o.rx ?? PI / 2, o.ry || 0, o.rz || 0), { uv: 'local', uvScale: [TAU * R / sc, TAU * r / sc] });
}
/* 悬链线电线：从 a 到 b 的下垂曲线（细圆柱段合并） */
function wWire(mat, a, b, sag, r = 0.028, segs = 10) {
  let prev = null;
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const p = new THREE.Vector3().lerpVectors(a, b, t);
    p.y -= sag * 4 * t * (1 - t);
    if (prev) {
      const g = new THREE.CylinderGeometry(r, r, prev.distanceTo(p), 4, 1, true);
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), p.clone().sub(prev).normalize());
      const m = new THREE.Matrix4().compose(new THREE.Vector3().addVectors(prev, p).multiplyScalar(0.5), q, new THREE.Vector3(1, 1, 1));
      W.b.add(mat, g, m, { uv: 'local', uvScale: [1, prev.distanceTo(p) / 2] });
    }
    prev = p;
  }
}

/* ============================================================
   天空 / 太阳 / 雾 / 环境贴图 / 阴影
   ============================================================ */
const SUN = {
  elevation: 7.5, azimuth: 214, // 度
  dir: new THREE.Vector3(), color: new THREE.Color(0xffb069),
};
function buildSkyAndLights(scene, renderer) {
  // 东偏南的落日方向（球坐标：theta 从 +Z 向 +X）
  const phi = deg(90 - SUN.elevation), theta = deg(SUN.azimuth);
  SUN.dir.setFromSphericalCoords(1, phi, theta).normalize();

  // 渲染用天空
  const sky = new Sky();
  sky.scale.setScalar(4500);
  const u = sky.material.uniforms;
  u.turbidity.value = 9.5;
  u.rayleigh.value = 2.4;
  u.mieCoefficient.value = 0.012;
  u.mieDirectionalG.value = 0.86;
  u.sunPosition.value.copy(SUN.dir);
  // 已知坑 5：Sky 原始输出过亮 → 替换片元着色器降低亮度
  sky.material.fragmentShader = sky.material.fragmentShader.replace(
    'gl_FragColor = vec4( retColor, 1.0 );',
    'retColor *= uSkyScale;\n\tgl_FragColor = vec4( retColor, 1.0 );'
  ).replace('varying vec3 vWorldPosition;', 'uniform float uSkyScale;\nvarying vec3 vWorldPosition;');
  sky.material.uniforms.uSkyScale = { value: 0.5 };
  sky.material.depthWrite = false; sky.material.fog = false;
  sky.frustumCulled = false;
  sky.renderOrder = -10;
  sky.userData.gtaoIgnore = true; sky.userData.noHit = true;
  scene.add(sky);
  G.sky = sky;

  // PMREM 环境贴图：单独一个环境场景，避免与主场景互相影响
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  const envSky = new Sky(); envSky.scale.setScalar(100); envSky.material = sky.material; envScene.add(envSky);
  const envRT = pmrem.fromScene(envScene, 0.02, 0.1, 1000);
  scene.environment = envRT.texture;
  scene.environmentIntensity = 0.64;
  pmrem.dispose();

  // 指数雾：颜色贴近地平线暖灰
  scene.fog = new THREE.FogExp2(0x8b7565, 0.0074);
  scene.background = new THREE.Color(0x8b7565);

  // 主光：低角度暖色太阳
  const sun = new THREE.DirectionalLight(0xffb276, 2.9);
  sun.position.copy(SUN.dir).multiplyScalar(120);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  const sc = sun.shadow.camera;
  sc.left = -46; sc.right = 46; sc.top = 46; sc.bottom = -46; sc.near = 1; sc.far = 260;
  sun.shadow.bias = -0.0005; sun.shadow.normalBias = 0.045; sun.shadow.radius = 2.2;
  scene.add(sun); scene.add(sun.target);
  G.sun = sun;

  // 半球天光：冷色天空 + 暖色地面反弹
  const hemi = new THREE.HemisphereLight(0x7d9cc4, 0x4a3527, 0.62);
  scene.add(hemi);
  G.hemi = hemi;

  // 反向冷色轮廓补光（无阴影，固定数量）
  const rim = new THREE.DirectionalLight(0x5f7fae, 0.42);
  rim.position.set(-SUN.dir.x * 80, 55, -SUN.dir.z * 80);
  scene.add(rim);
  G.rim = rim;
}

/* 阴影相机跟随玩家 + 纹素对齐（防抖动） */
const _shadowF = new THREE.Vector3();
function updateSunShadow(px, pz) {
  const sun = G.sun; if (!sun) return;
  const size = sun.shadow.camera.right - sun.shadow.camera.left;
  const texel = size / sun.shadow.mapSize.x;
  // 沿光照水平方向取前向基，按纹素对齐
  const dir = SUN.dir;
  const fwd = new THREE.Vector3(-dir.x, 0, -dir.z).normalize();
  const right = new THREE.Vector3(fwd.z, 0, -fwd.x);
  // 投影到基并取整
  const rx = px * right.x + pz * right.z;
  const fz = px * fwd.x + pz * fwd.z;
  const snap = (v) => Math.round(v / texel) * texel;
  const cx = snap(rx), cz = snap(fz);
  // 中心大致在玩家前方 14m
  const offF = 12;
  const tx = right.x * cx + fwd.x * (cz + offF);
  const tz = right.z * cx + fwd.z * (cz + offF);
  sun.target.position.set(tx, 0, tz);
  sun.position.set(tx + dir.x * 130, Math.max(20, dir.y * 130), tz + dir.z * 130);
  sun.target.updateMatrixWorld();
  sun.updateMatrixWorld();
}

/* ============================================================
   基础地面 / 十字主干道 / 路缘 / 人行道 / 围墙 / 远景天际线
   ============================================================ */
function buildGroundAndBoundary(scene) {
  // 场内泥土基底
  W.b.add('dirt', new THREE.PlaneGeometry(160, 160), TRS(0, -0.02, 0, -PI / 2, 0, 0), { texScale: 4 });
  // 界外远景地面（更大，颜色渐隐到雾里）
  W.b.add('dirt', new THREE.PlaneGeometry(900, 900), TRS(0, -0.08, 0, -PI / 2, 0, 0), { texScale: 7 });

  /* ---- 十字主干道：沥青板 ---- */
  const roadW = 12, roadL = 152;
  W.b.add('asphalt', new THREE.BoxGeometry(roadW, 0.12, roadL), TRS(0, -0.03, 0), { texScale: 5 });
  W.b.add('asphalt', new THREE.BoxGeometry(roadL, 0.115, roadW), TRS(0, -0.032, 0), { texScale: 5 });
  // 路面修补块（更黑 / 更旧）——层次细节
  const rng = mulberry(2024);
  for (let i = 0; i < 26; i++) {
    const onX = rng() > 0.5;
    const w = 1.2 + rng() * 2.8, l = 1.0 + rng() * 3.2;
    const x = onX ? (rng() - 0.5) * 9 : (rng() < 0.5 ? -1 : 1) * (11 + rng() * 64);
    const z = onX ? (rng() < 0.5 ? -1 : 1) * (11 + rng() * 64) : (rng() - 0.5) * 9;
    W.b.add('paintBlack', new THREE.BoxGeometry(onX ? w : l, 0.012, onX ? l : w), TRS(x, 0.036, z, 0, (rng() - 0.5) * 0.3, 0), { texScale: 3.2 });
  }
  // 路面标线：虚线 + 双黄线 + 斑马线 + 停止线（做旧黄色 / 白色）
  const paintY = 0.045;
  const yMat = new THREE.MeshStandardMaterial({ color: 0xb98f2f, roughness: 0.82, metalness: 0.0, map: TEX.asphalt.map, normalMap: TEX.asphalt.normalMap, roughnessMap: TEX.asphalt.roughnessMap, envMapIntensity: 0.4, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  const wMat = new THREE.MeshStandardMaterial({ color: 0xc7c1b2, roughness: 0.8, metalness: 0.0, map: TEX.asphalt.map, normalMap: TEX.asphalt.normalMap, roughnessMap: TEX.asphalt.roughnessMap, envMapIntensity: 0.4, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  MAT.roadYellow = yMat; MAT.roadWhite = wMat;
  const markGeo = (mat, w, d, x, z, ry = 0) => {
    const g = new THREE.PlaneGeometry(w, d); g.rotateX(-PI / 2); g.rotateY(ry);
    // 直接压入独立材质桶
    const pg = prepGeo(g); pg.translate(x, paintY, z);
    const uv = pg.attributes.uv, pos = pg.attributes.position;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, pos.getX(i) / 3, pos.getZ(i) / 3);
    const key = (mat === yMat ? 'roadYellow' : 'roadWhite') + '|' + (x >= 0 ? 1 : 0) + (z >= 0 ? 1 : 0);
    if (!W.b.buckets.has(key)) W.b.buckets.set(key, []);
    W.b.buckets.get(key).push(pg);
  };
  // 中心双黄线（避开路口、车辆遮挡不重要）
  for (let s = -1; s <= 1; s += 2) {
    for (let d = 15; d < 74; d += 6) {
      markGeo(yMat, 0.14, 3.4, s * 0.22, d); markGeo(yMat, 0.14, 3.4, s * 0.22, -d);
      markGeo(yMat, 3.4, 0.14, d, s * 0.22); markGeo(yMat, 3.4, 0.14, -d, s * 0.22);
    }
  }
  // 车道白虚线
  for (let s = -1; s <= 1; s += 2) for (let lane = -1; lane <= 1; lane += 2) {
    for (let d = 16; d < 74; d += 7) {
      markGeo(wMat, 0.12, 2.4, lane * 3.1, s * d, 0.02);
      markGeo(wMat, 2.4, 0.12, s * d, lane * 3.1, -0.02);
    }
  }
  // 路口四向斑马线
  for (const side of [-1, 1]) {
    for (let k = -4; k <= 4; k++) {
      markGeo(wMat, 0.55, 3.2, k * 1.05, side * 8.2);
      markGeo(wMat, 3.2, 0.55, side * 8.2, k * 1.05);
    }
    markGeo(wMat, 5.4, 0.34, 2.9, side * 10.4);
    markGeo(wMat, 5.4, 0.34, -2.9, side * 10.4);
    markGeo(wMat, 0.34, 5.4, side * 10.4, 2.9);
    markGeo(wMat, 0.34, 5.4, side * 10.4, -2.9);
  }

  /* ---- 人行道：沿主干道的抬高路缘砖带 ---- */
  const swW = 3.4, swH = 0.17;
  for (const s of [-1, 1]) {
    // 沿 Z 向道路 (x = ±(6 + swW/2))
    for (const half of [-1, 1]) {
      const len = 74 - 9.2;
      const zc = half * (9.2 + len / 2);
      W.b.add('sidewalk', new THREE.BoxGeometry(swW, swH, len), TRS(s * (6 + swW / 2), swH / 2 - 0.02, zc), { texScale: 2.4 });
      W.b.add('concreteLight', new THREE.BoxGeometry(0.22, swH + 0.03, len), TRS(s * 6.11, swH / 2 - 0.01, zc), { texScale: 2 });
    }
  }
  // 上面循环有点绕，这里重新精确铺四段横向人行道
  for (const sz of [-1, 1]) for (const sx of [-1, 1]) {
    const len = 74 - 9.2, xc = sx * (9.2 + len / 2), zc = sz * (6 + swW / 2);
    W.b.add('sidewalk', new THREE.BoxGeometry(len, swH, swW), TRS(xc, swH / 2 - 0.02, zc), { texScale: 2.4 });
    W.b.add('concreteLight', new THREE.BoxGeometry(len, swH + 0.03, 0.22), TRS(xc, swH / 2 - 0.01, sz * 6.11), { texScale: 2 });
  }
  // 路口四个转角铺装
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    W.b.add('sidewalk', new THREE.BoxGeometry(swW + 0.1, swH, swW + 0.1), TRS(sx * (6 + swW / 2), swH / 2 - 0.02, sz * (6 + swW / 2)), { texScale: 2.4 });
    // 转角路缘石圆弧简化：斜切小方块
    W.b.add('concreteLight', new THREE.BoxGeometry(0.3, swH + 0.04, 0.3), TRS(sx * 6.15, swH / 2, sz * 6.15), { texScale: 2 });
  }
  // 雨水篦子
  for (const [x, z] of [[5.5, 14], [-5.5, -18], [5.5, -33], [-5.5, 41], [22, 5.6], [-31, -5.55]]) {
    W.b.add('paintDark', new THREE.BoxGeometry(0.9, 0.05, 0.5), TRS(x, 0.05, z), { texScale: 1 });
    for (let i = -3; i <= 3; i++) W.b.add('black', new THREE.BoxGeometry(0.06, 0.052, 0.42), TRS(x + i * 0.11, 0.055, z), { texScale: 1 });
  }

  /* ---- 四周围墙 + 立柱 + 压顶 + 带刺铁丝网 ---- */
  const wallH = 3.4, wallT = 0.5, LIM = 74.5;
  const wallMat = 'concrete';
  for (const side of [-1, 1]) {
    // 南北墙（沿 X）
    W.b.add(wallMat, new THREE.BoxGeometry(150, wallH, wallT), TRS(0, wallH / 2, side * LIM), { texScale: 3.2 });
    W.b.add('concreteLight', new THREE.BoxGeometry(150, 0.22, wallT + 0.28), TRS(0, wallH + 0.06, side * LIM), { texScale: 3 });
    addCollider(0, wallH / 2, side * LIM, 150, wallH, wallT, 'concrete', 'boundary');
    // 东西墙（沿 Z）
    W.b.add(wallMat, new THREE.BoxGeometry(wallT, wallH, 150), TRS(side * LIM, wallH / 2, 0), { texScale: 3.2 });
    W.b.add('concreteLight', new THREE.BoxGeometry(wallT + 0.28, 0.22, 150), TRS(side * LIM, wallH + 0.06, 0), { texScale: 3 });
    addCollider(side * LIM, wallH / 2, 0, wallT, wallH, 150, 'concrete', 'boundary');
  }
  // 壁柱 + 铁丝网
  for (let d = -72; d <= 72; d += 8) {
    for (const side of [-1, 1]) {
      for (const axis of [0, 1]) {
        const px = axis === 0 ? d : side * (LIM + 0.16), pz = axis === 0 ? side * (LIM + 0.16) : d;
        W.b.add('concrete', new THREE.BoxGeometry(0.62, wallH + 0.34, 0.62), TRS(px, (wallH + 0.34) / 2, pz), { texScale: 2.6 });
        // 斜向铁丝支架
        const dx = axis === 0 ? 0 : side, dz = axis === 0 ? side : 0;
        const base = new THREE.Vector3(px, wallH + 0.24, pz);
        for (const off of [-1, 0, 1]) {
          const t = new THREE.Vector3(px + (axis ? side * 0.45 : off * 1.8), wallH + 0.95, pz + (axis ? off * 1.8 : side * 0.45));
          wPipe('paintDark', base, t, 0.04, { seg: 5 });
        }
      }
    }
    // 三道铁丝（水平连续，跨立柱）
    for (const side of [-1, 1]) {
      for (let k = 0; k < 3; k++) {
        const yy = wallH + 0.62 + k * 0.22, tilt = 0.45;
        const ax = d, bx = d + 8;
        const a = new THREE.Vector3(ax, yy, side * (LIM + 0.18 + k * 0.16));
        const b = new THREE.Vector3(bx, yy, side * (LIM + 0.18 + k * 0.16));
        wPipe('paintDark', a, b, 0.018, { seg: 4 });
        const a2 = new THREE.Vector3(side * (LIM + 0.18 + k * 0.16), yy, ax);
        const b2 = new THREE.Vector3(side * (LIM + 0.18 + k * 0.16), yy, bx);
        wPipe('paintDark', a2, b2, 0.018, { seg: 4 });
      }
    }
  }
  // 铁丝网刺（每隔 1m 的小交叉尖刺，只做近处墙段，省几何量）
  const barRng = mulberry(555);
  for (let d = -72; d < 72; d += 2.2) for (const side of [-1, 1]) {
    for (let k = 0; k < 2; k++) {
      const yy = wallH + 0.68 + k * 0.3, px = d + barRng() * 1.4, pz = side * (LIM + 0.25 + k * 0.08);
      const g = new THREE.CylinderGeometry(0.014, 0.014, 0.36, 3, 1, true);
      W.b.add('paintDark', g, TRS(px, yy, pz, 0.6, barRng() * 3, 0.9), { uv: 'local', uvScale: [1, 1] });
      const px2 = side * (LIM + 0.25 + k * 0.08), pz2 = d + barRng() * 1.4;
      W.b.add('paintDark', g, TRS(px2, yy, pz2, 0.8, barRng() * 3, -0.6), { uv: 'local', uvScale: [1, 1] });
    }
  }

  /* ---- 墙外远景：城市剪影 + 浓烟柱 ---- */
  buildSkyline(scene);
}

function buildSkyline(scene) {
  // 程序化窗格贴图（自发光的低亮窗 + 深色轮廓）
  const winTex = canvasTex(256, 512, (x, w, h) => {
    x.fillStyle = '#0c1017'; x.fillRect(0, 0, w, h);
    const rng = mulberry(771);
    const cols = 10, rows = 28, cw = w / cols, ch = h / rows;
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const q = rng();
      // 面结构线
      if (c === 0) { x.fillStyle = '#1b2029'; x.fillRect(c * cw, r * ch, cw, ch); }
      if (q < 0.16) { x.fillStyle = `rgba(255,${170 + rng() * 50 | 0},${90 + rng() * 60 | 0},${0.35 + rng() * 0.4})`; x.fillRect(c * cw + cw * 0.14, r * ch + ch * 0.22, cw * 0.72, ch * 0.5); }
      else if (q < 0.3) { x.fillStyle = 'rgba(120,140,170,.13)'; x.fillRect(c * cw + cw * 0.14, r * ch + ch * 0.22, cw * 0.72, ch * 0.5); }
    }
    // 顶部压暗融入雾
    const grd = x.createLinearGradient(0, 0, 0, h); grd.addColorStop(0, 'rgba(10,12,16,.15)'); grd.addColorStop(1, 'rgba(10,12,16,.85)');
    x.fillStyle = grd; x.fillRect(0, 0, w, h);
  });
  const skyMat = new THREE.MeshBasicMaterial({ map: winTex, color: 0x6b7686, fog: true });
  const skyMat2 = new THREE.MeshBasicMaterial({ map: winTex, color: 0x535c6b, fog: true });
  const rng = mulberry(8881);
  const towerGeo = new THREE.BoxGeometry(1, 1, 1);
  // 四周环绕：距离 105–210m，建筑越高越远
  for (let i = 0; i < 46; i++) {
    const ang = (i / 46) * TAU + rng() * 0.1;
    const r = 108 + rng() * 105;
    const w = 14 + rng() * 22, d = 14 + rng() * 20, h = 18 + rng() * 46 + (r - 108) * 0.22;
    const m = new THREE.Mesh(towerGeo, rng() > 0.5 ? skyMat : skyMat2);
    m.position.set(Math.cos(ang) * r, h / 2 - 0.1, Math.sin(ang) * r);
    m.scale.set(w, h, d); m.rotation.y = rng() * 0.8 - 0.4;
    m.matrixAutoUpdate = false; m.updateMatrix();
    m.userData.gtaoIgnore = true;
    scene.add(m);
    // 楼顶天线 / 水塔剪影
    if (rng() > 0.55) {
      const a = new THREE.Mesh(towerGeo, skyMat2);
      a.position.set(m.position.x, h + 4 + rng() * 6, m.position.z); a.scale.set(0.5, 8 + rng() * 8, 0.5); a.updateMatrix(); a.userData.gtaoIgnore = true; scene.add(a);
    }
  }
  // 工厂大烟囱剪影（远景）
  for (const [x, z, h] of [[-128, -150, 62], [150, -118, 46], [40, -175, 54], [-165, 60, 40]]) {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(2.2, 3.6, h, 10), skyMat2);
    m.position.set(x, h / 2, z); m.updateMatrix(); m.matrixAutoUpdate = false; m.userData.gtaoIgnore = true; scene.add(m);
  }
  // 远处浓烟柱（3 处，FX 模块生成持续大烟柱；这里只登记）
  G.distantSmokes = [
    { x: -150, y: 24, z: -170, scale: 3.2, drift: 22 },
    { x: 170, y: 20, z: -60, scale: 2.6, drift: 30 },
    { x: 60, y: 18, z: -200, scale: 2.8, drift: 26 },
  ];
}
