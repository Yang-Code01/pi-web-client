/* ============================================================
   12 · 场景装配：世界收尾 / 红色爆炸油桶 / 燃烧点 / 刷新点
   ============================================================ */

/* 红色油桶用材质（锈蚀金属 + 警示色带） */
let _drumMats = null;
function drumMaterials() {
  if (_drumMats) return _drumMats;
  const t = TEX.rust;
  const mk = (col) => new THREE.MeshStandardMaterial({
    map: t.map, normalMap: t.normalMap, roughnessMap: t.roughnessMap,
    color: col, roughness: 0.62, metalness: 0.42, envMapIntensity: 0.85,
    normalScale: new THREE.Vector2(1.1, 1.1),
  });
  _drumMats = { red: mk(0xe2402a), warn: mk(0xd8b23a), dark: mk(0x7c6a5e) };
  return _drumMats;
}

/* 油桶几何：桶身 + 顶/底盖 + 两道加强筋 + 卷边 + 桶口盖（多部件合并成单个网格） */
let _drumGeo = null, _drumBandGeo = null;
function drumGeometry() {
  if (_drumGeo) return _drumGeo;
  const parts = [];
  const add = (g, m) => { const pg = prepGeo(g); if (m) pg.applyMatrix4(m); parts.push(pg); };
  add(new THREE.CylinderGeometry(0.295, 0.295, 0.86, 20, 1, true), null);
  add(new THREE.CylinderGeometry(0.295, 0.295, 0.035, 20), TRS(0, 0.43, 0));
  add(new THREE.CylinderGeometry(0.295, 0.295, 0.035, 20), TRS(0, -0.43, 0));
  for (const y of [-0.15, 0.15]) add(new THREE.TorusGeometry(0.303, 0.022, 6, 20), TRS(0, y, 0, PI / 2, 0, 0));
  for (const y of [0.432, -0.432]) add(new THREE.TorusGeometry(0.3, 0.02, 6, 20), TRS(0, y, 0, PI / 2, 0, 0));
  add(new THREE.CylinderGeometry(0.045, 0.045, 0.04, 10), TRS(0.13, 0.462, 0.06));
  add(new THREE.CylinderGeometry(0.028, 0.028, 0.03, 8), TRS(-0.12, 0.458, -0.07));
  _drumGeo = mergeGeometries(parts, false);
  _drumGeo.computeBoundingSphere();
  const band = new THREE.CylinderGeometry(0.3, 0.3, 0.17, 20, 1, true);
  _drumBandGeo = prepGeo(band);
  return _drumGeo;
}

/* 可爆炸红油桶：独立网格（可隐藏/销毁）+ 碰撞盒挂接 drum 句柄 */
function explosiveDrum(x, y, z, matKey = 'rustRed', ry = 0) {
  const mk = drumMaterials();
  const isWarn = matKey === 'paintYellow' || matKey === 'rust';
  const mat = isWarn ? mk.warn : mk.red;
  const group = new THREE.Group();
  group.position.set(x, y + 0.45, z); group.rotation.y = ry;
  const body = new THREE.Mesh(drumGeometry(), mat);
  body.castShadow = true; body.receiveShadow = true;
  group.add(body);
  const band = new THREE.Mesh(_drumBandGeo, isWarn ? mk.dark : mk.warn);
  band.position.y = 0.02; band.scale.set(1.005, 1, 1.005);
  group.add(band);
  G.scene.add(group);
  const box = addCollider(x, y + 0.45, z, 0.62, 0.9, 0.62, 'metal', 'drum');
  const drum = {
    id: G.drums.length, x, y: y + 0.45, z, group, body, mat, box,
    hp: 45, alive: true, exploded: false, burning: false, fuse: -1, seed: Math.random() * 100,
  };
  box.userData.drum = drum;
  G.drums.push(drum);
  return drum;
}

/* ---------------- 世界总装配 ---------------- */
function buildWorldAll(scene, renderer) {
  W.b = new Batcher(scene);
  W.mode = 'build';
  W.cols = W.cols || null;
  G.drums = [];
  G.lampHeads = [];
  G.neonSigns = [];
  G.graffitiMats = [];
  G.decorationMeshes = [];
  grassMatInit();

  // 天空 / 光照 / 环境贴图
  buildSkyAndLights(scene, renderer);
  // 地面、道路、围墙、远景
  buildGroundAndBoundary(scene);
  // 各区域建筑与杂物（全部写入合批器）
  buildFactory();
  buildContainerYard();
  buildResidential();
  buildGasStation();     // 内含 2 个 explosiveDrum（需要 G.drums 已存在）
  buildIntersection();
  // 合并静态几何 + 草丛
  finalizeWorld();

  /* ---- 额外的红色爆炸油桶：先做净空检测，避免卡进建筑 ---- */
  const DRUM_SPOTS = [
    [8.6, 2.8, 0.3], [-8.8, -2.6, 1.1], [7.4, -8.4, 0.7], [-7.6, 8.8, 0.2],
    [30.5, -28.0, 0.2], [31.6, -27.2, 1.3], [24.2, -19.6, 0.5],
    [-20.0, -46.0, 0.9], [-21.3, -46.6, 0.1], [-34.0, -16.0, 0.4],
    [23.0, 23.0, 0.4], [24.2, 23.6, 1.2], [-27.0, 33.5, 0.7], [-28.2, 34.1, 0.1],
    [0.9, -12.0, 0.6], [-22.0, 7.5, 0.2], [51.7, -36.2, 0.8], [-52.0, 26.0, 1.0],
    [36.5, -35.7, 0.3], [-33.0, 47.0, 0.7], [13.5, 33.0, 0.5], [-13.5, -33.0, 0.5],
    // 密集油桶簇（可连环殉爆）
    [29.4, -28.8, 0.5], [32.4, -29.0, 1.4], [30.1, -25.3, 0.2], [22.0, 24.2, 0.9], [-26.2, 34.6, 0.4], [-28.8, 32.6, 1.1], [6.9, 3.6, 0.8], [-7.0, -3.4, 0.6],
  ];
  for (const [x, z, ry] of DRUM_SPOTS) {
    const gy = groundY(x, z);
    if (blockedAt(x, gy + 0.25, z, 0.66, 0.9, 0.28)) continue;
    explosiveDrum(x, gy, z, 'rustRed', ry);
  }
  // 碰撞盒标签：油桶碰撞不参与寻路阻挡（已在 NAV_BLOCK_TAGS 之外）

  /* ---- 敌人刷新点（远端点，运行时再按距离/遮挡筛选） ---- */
  W.spawnPoints = [
    [0.0, -69.0], [3.0, -67.0], [-3.0, -63.0], [-1.5, -56.0],
    [0.0, 69.0], [-3.0, 67.0], [3.0, 63.0], [1.5, 56.0],
    [-69.0, 0.0], [-67.0, 3.0], [-63.0, -3.0], [-56.0, -1.5],
    [69.0, 0.0], [67.0, -3.0], [63.0, 3.0], [56.0, 1.5],
    [3.0, -50.0], [-3.0, 50.0], [-50.0, -3.0], [50.0, 3.0],
    [2.5, -40.0], [-2.5, 40.0], [40.0, -2.5], [-40.0, 2.5],
    [2.8, 30.0], [-2.8, -30.0], [30.0, 2.8], [-30.0, -2.8],
  ];
  G.spawnPoints = W.spawnPoints;

  /* ---- 玩家出生点（偏向路口四周的道路上） ---- */
  G.playerSpawns = [
    [2.2, 15.5], [-2.2, 16.5], [2.4, -15.5], [-2.4, -15.0],
    [15.0, 2.4], [15.5, -2.4], [-15.5, 2.2], [-15.0, -2.2],
    [42.0, 3.0], [-42.0, -3.0], [-3.0, 42.0], [3.0, -42.0],
    [58.0, -30.0], [-30.0, 58.0], [28.5, 4.0], [-4.0, -28.5],
  ];
}

/* ---------------- 燃烧点（需在 Effects 与 Audio 就绪后调用） ---------------- */
function buildWorldFires() {
  const fires = [
    [3.4, 1.72, 3.6, 0.95, true],      // 路口燃烧轿车
    [-3.9, 2.02, -4.3, 1.05, true],    // 路口燃烧面包车
    [-13.0, 1.6, 19.8, 0.9, true],     // 路口燃烧皮卡
    [19.2, 2.15, -12.7, 1.2, true],    // 燃烧巴士
    [42.1, 1.9, -41.9, 1.0, true],     // 加油站燃烧皮卡
  ];
  // 地面火堆：放在路肩/空地，先验净空
  const groundFires = [[6.9, 22.5, 0.78], [-6.9, -23.0, 0.82], [23.5, -6.9, 0.72], [-23.5, 6.9, 0.8], [-6.9, 31.0, 0.7], [6.9, -33.0, 0.74]];
  for (const [x, z, s] of groundFires) {
    const gy = groundY(x, z);
    if (blockedAt(x, gy + 0.5, z, 0.75, 1.0, 0.2)) continue;
    fires.push([x, gy + 0.42, z, s, false]);
  }
  for (const [x, y, z, s, lit] of fires) {
    G.fx.addFire(x, y, z, s, lit);
    G.audio.addFireLoop(x, y, z, s);
  }
  G.worldFires = fires;
}
