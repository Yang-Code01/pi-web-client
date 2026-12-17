/* ============================================================
   14 · 玩法 · 后期处理链 · 主循环（50-game.js）
   ============================================================ */

/* ---------- 画质档位（运行中可切换） ---------- */
const GRAPHICS_PRESETS = {
  high:   { label: '高', res: 1.0,  ao: true,  msaa: 4, shadow: 2048, exposure: 1.0 },
  medium: { label: '中', res: 0.85, ao: true,  msaa: 2, shadow: 1024, exposure: 1.04 },
  low:    { label: '低', res: 0.66, ao: false, msaa: 0, shadow: 512,  exposure: 1.08 },
};

/* ---------- 第一人称武器层 Pass（自写：先绑目标 → 清深度 → 渲染武器场景） ---------- */
class WeaponOverlayPass extends Pass {
  constructor(scene, camera, rig) {
    super();
    this.scene = scene; this.camera = camera; this.rig = rig;
    this.needsSwap = false;
  }
  render(renderer, writeBuffer, readBuffer) {
    if (!this.rig || !this.rig.visible) return;
    const old = renderer.getRenderTarget();
    // 关键顺序：先绑定渲染目标，再清深度（自带的 RenderPass 顺序相反）
    renderer.setRenderTarget(readBuffer);
    renderer.clearDepth();
    const ac = renderer.autoClear;
    renderer.autoClear = false;
    renderer.render(this.scene, this.camera);
    renderer.autoClear = ac;
    renderer.setRenderTarget(old);
  }
  dispose() {}
}

/* ---------- GTAO 子类：把粒子面片 / 透明贴花 / 告示牌 / alphaTest 草丛排除在遮蔽之外 ---------- */
class GameGTAOPass extends GTAOPass {
  constructor(scene, camera, w, h) {
    super(scene, camera, w, h, {}, {
      radius: 0.45, distanceExponent: 1.6, thickness: 2.2, distanceFallOff: 1.0,
      scale: 1.1, samples: 12, screenSpaceRadius: false,
    }, {
      lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 4, radiusExponent: 1, rings: 2, samples: 12,
    });
    this.blendIntensity = 0.8;
    this._extrasHidden = [];
    // 收集要排除的物体：场景里打过标记的 + 材质透明 / alphaTest 大于 0 的
    const list = [];
    const f = G.fx;
    const add = (o) => { if (o && list.indexOf(o) < 0) list.push(o); };
    if (f) {
      for (const o of f.aoHidden || []) if (o && o.traverse) add(o);
      for (const pool of [f.sprites, f.tracers, f.rings]) {
        if (!pool) continue;
        for (const it of pool) { const m = it && (it.mesh || it); if (m && m.traverse) add(m); }
      }
      add(f.groundFx); add(f.decalGroup);
    }
    scene.traverse((o) => {
      if (o === scene || !(o.isMesh || o.isPoints || o.isLine || o.isSprite)) return;
      if (o.userData.gtaoIgnore) { add(o); return; }
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        if (!m) continue;
        if (m.transparent || m.alphaTest > 0 || (m.userData && m.userData.gtaoIgnore)) { add(o); break; }
      }
    });
    this._ignore = list;
  }
  overrideVisibility() {
    super.overrideVisibility();
    this._extrasHidden.length = 0;
    for (const o of this._ignore) {
      if (o.visible) { this._visibilityCache.set(o, true); this._extrasHidden.push(o); o.visible = false; }
    }
  }
  restoreVisibility() {
    for (const o of this._extrasHidden) o.visible = true;
    this._extrasHidden.length = 0;
    super.restoreVisibility();
  }
}

/* ---------- 自定义调色 Pass：冷暖分离 / 暗角 / 色差 / 胶片颗粒 / 受伤红晕 / 低血量去饱和 ---------- */
class ColorGradePass extends Pass {
  constructor() {
    super();
    this.needsSwap = false;
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null }, uTime: { value: 0 },
        uHurt: { value: 0 }, uLowHp: { value: 0 }, uDead: { value: 0 }, uFlash: { value: 0 },
        uVig: { value: 0.5 }, uCA: { value: 0.0016 }, uGrain: { value: 0.035 },
      },
      vertexShader: /* glsl */`
        varying vec2 vUv;
        void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
      `,
      fragmentShader: /* glsl */`
        precision highp float;
        uniform sampler2D tDiffuse;
        uniform float uTime, uHurt, uLowHp, uDead, uFlash, uVig, uCA, uGrain;
        varying vec2 vUv;
        float hash12(vec2 p) {
          vec3 p3 = fract(vec3(p.xyx) * 0.1031);
          p3 += dot(p3, p3.yzx + 33.33);
          return fract((p3.x + p3.y) * p3.z);
        }
        void main() {
          vec2 uv = vUv; vec2 c = uv - 0.5;
          float r2 = dot(c, c);
          // 轻微色差：径向越远偏移越大
          vec2 off = c * (uCA + r2 * uCA * 2.0);
          vec3 col;
          col.r = texture2D(tDiffuse, uv + off).r;
          col.g = texture2D(tDiffuse, uv).g;
          col.b = texture2D(tDiffuse, uv - off).b;
          // 低血量 / 死亡去饱和
          float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
          float desat = clamp(uLowHp * 0.62 + uDead * 0.95, 0.0, 1.0);
          col = mix(col, vec3(lum), desat);
          // 冷暖分离：暗部偏青蓝，亮部偏暖橙
          float w = smoothstep(0.02, 0.75, lum);
          vec3 shade = vec3(0.92, 1.0, 1.09);
          vec3 high = vec3(1.07, 1.0, 0.92);
          col *= mix(shade, high, w) * 1.02;
          // 轻微 S 曲线增加对比
          col = clamp(col, 0.0, 1.5);
          col = mix(col, col * col * (3.0 - 2.0 * col), 0.2);
          // 受伤红晕（边缘泛红）
          float edge = smoothstep(0.18, 0.85, r2 * 2.2 + length(c) * 0.9);
          col = mix(col, col * vec3(1.05, 0.42, 0.36) + vec3(0.16, 0.012, 0.01), clamp(uHurt * edge * 0.95 + uLowHp * edge * 0.25, 0.0, 1.0));
          // 爆炸闪白
          col += vec3(1.0, 0.9, 0.76) * uFlash * edge * 0.45;
          // 暗角
          float vig = 1.0 - uVig * smoothstep(0.3, 1.05, length(c) * 1.414) * 0.72;
          col *= vig;
          // 胶片颗粒
          float g = hash12(gl_FragCoord.xy + fract(uTime) * 91.7) - 0.5;
          col += g * uGrain * (1.0 - lum * 0.55);
          gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
        }
      `,
      depthTest: false, depthWrite: false,
    });
    this.uniforms = this.material.uniforms;
    this.fsQuad = new FullScreenQuad(this.material);
  }
  render(renderer, writeBuffer, readBuffer) {
    this.material.uniforms.tDiffuse.value = readBuffer.texture;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.fsQuad.render(renderer);
  }
  dispose() { this.material.dispose(); if (this.fsQuad) this.fsQuad.dispose(); }
}

/* ---------- 手雷外观 ---------- */
function makeGrenadeMesh() {
  const g = new THREE.Group();
  const bodyMat = new THREE.MeshStandardMaterial({ color: 0x3d4532, roughness: 0.55, metalness: 0.55 });
  const metalMat = new THREE.MeshStandardMaterial({ color: 0x8d9196, roughness: 0.35, metalness: 0.9 });
  const redMat = new THREE.MeshStandardMaterial({ color: 0xa3241c, roughness: 0.5, metalness: 0.2, emissive: 0x4a0a06, emissiveIntensity: 0.9 });
  const body = new THREE.Mesh(new THREE.SphereGeometry(0.06, 12, 9), bodyMat);
  body.scale.set(1, 1.22, 1); g.add(body);
  for (let i = 0; i < 2; i++) {
    const band = new THREE.Mesh(new THREE.TorusGeometry(0.0605, 0.007, 6, 14), redMat);
    band.rotation.x = Math.PI / 2; band.position.y = -0.02 + i * 0.045; g.add(band);
  }
  const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.026, 0.045, 8), metalMat);
  cap.position.y = 0.086; g.add(cap);
  const lever = new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.11, 0.024), metalMat);
  lever.position.set(0.034, 0.04, 0); lever.rotation.z = 0.3; g.add(lever);
  const pinRing = new THREE.Mesh(new THREE.TorusGeometry(0.02, 0.0045, 6, 12), metalMat);
  pinRing.position.set(-0.045, 0.085, 0); pinRing.rotation.y = 0.5; g.add(pinRing);
  return g;
}

/* ============================================================
   Game：玩法主体
   ============================================================ */
class Game {
  constructor() {
    this.state = 'boot';          // boot | menu | playing | paused | dead
    this.pending = null;          // null | 'start' | 'resume'：等待指针锁定的动作
    this.locked = false;
    this.freeMode = false;        // 指针锁定不可用时的回退：自由瞄准（鼠标在画面内移动即转向）
    this.everLocked = false;      // 成功锁定过 → 后续锁定失败只当作暂时性（如刚按 Esc 后立刻继续）
    this.quality = 'high';
    this.q = GRAPHICS_PRESETS.high;
    this.renderer = null; this.composer = null; this.gradePass = null; this.renderPass = null; this.gtaoPass = null;
    this.cssW = 1; this.cssH = 1; this.dpr = 1; this.pr = 1;
    this.rawDt = 1 / 60; this.fpsEma = 60; this.time = 0; this.sens = 1;
    this._lastT = performance.now(); this._resizeT = null; this._fpsAcc = 0; this._fpsN = 0; this._firstGestureDone = false;
    // 玩法状态
    this.score = 0; this.kills = 0; this.headshots = 0; this.streak = 0; this.streakT = 0; this.maxStreak = 0;
    this.multiN = 0; this.multiT = 0; this.nades = 2; this.runTime = 0; this.deadT = 0;
    // 一局制：阵亡即结算（settleShown 控制结算面板在倒地镜头之后才出现），并记录本地最佳
    this.settleShown = false; this.lastResult = null;
    this.best = { score: 0, wave: 0, kills: 0, headshots: 0 };
    this.wave = 0; this.waveActive = false; this.nextWaveT = 2.5; this.spawnQueue = []; this.spawnT = 0;
    this.artillery = { active: false, shells: [], count: 0, total: 0, t: 0, warnDur: 1.9 };
    this.grenadeCD = 0; this.heartT = 0; this.threatT = 0; this.lastThreatKey = '';
    this.lastLeft = -1; this.statsDirty = true; this.scopeOn = false;
    this.grenades = []; this.grenadeMeshPool = []; this.enemyGrenades = []; this.enemyGrenadePool = [];
    this.hurtVis = 0; this.lowVis = 0; this.deadVis = 0; this.flashVis = 0; this.gradeTime = 0;
    this.recentSpawns = [];
    this._tmpV = new THREE.Vector3();
  }

  /* ================= 启动 ================= */
  boot() {
    const hud = this.hud = new HUD();
    // 读取本地最佳（一局制结算时写入；localStorage 不可用时只用内存）
    try {
      const b = JSON.parse(localStorage.getItem('ironDusk.best') || 'null');
      if (b && typeof b === 'object') this.best = { score: Math.max(0, +b.score || 0), wave: Math.max(0, +b.wave || 0), kills: Math.max(0, +b.kills || 0), headshots: Math.max(0, +b.headshots || 0) };
    } catch (e) { /* 忽略 */ }
    hud.setBest(this.best);
    // 宿主页面（内网通面板）切走页签 / 隐藏 iframe 时让游戏暂停，免得看不见画面还在挨打
    window.addEventListener("message", (ev) => {
      if (ev.data === "iron-dusk:pause" && this.state === "playing") this.pauseGame();
    });
    document.addEventListener("visibilitychange", () => {
      if (document.hidden && this.state === "playing") this.pauseGame();
    });
    // 读取上次画质设置
    try {
      const qs = new URLSearchParams(location.search).get('quality');
      const saved = qs || localStorage.getItem('ironDusk.quality') || 'high';
      if (GRAPHICS_PRESETS[saved]) this.quality = saved;
    } catch (e) { /* file:// 下 localStorage 可能不可用，忽略 */ }
    this.q = GRAPHICS_PRESETS[this.quality];
    if (hud.el.quality) hud.el.quality.value = this.quality;

    const canvas = document.getElementById('gl');
    // 渲染器（HDR 渲染在后期链的 HalfFloat 目标里完成，这里用 8 位画布输出）
    const renderer = this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, powerPreference: 'high-performance', stencil: false });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = this.q.exposure;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.setClearColor(0x05060a, 1);
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.pr = this.dpr * this.q.res;
    this.cssW = window.innerWidth; this.cssH = window.innerHeight;
    renderer.setPixelRatio(this.pr); renderer.setSize(this.cssW, this.cssH, false);

    G.renderer = renderer; G.canvas = canvas;
    G.scene = new THREE.Scene();
    G.camera = new THREE.PerspectiveCamera(75, this.cssW / this.cssH, 0.08, 620);
    G.camera.rotation.order = 'YXZ';
    G.camera.position.set(2.2, 3.3, 15.5);
    G.camera.lookAt(0, 4.5, -10);
    G.game = this; G.time = 0;

    // 关闭浏览器右键菜单 / 双击选中等干扰
    const root = document.getElementById('game-root') || document.body;
    root.addEventListener('contextmenu', (e) => e.preventDefault());

    // 绑定 DOM 事件（必须在加载期间就绪）
    this.bindUI();

    // 异步分步加载，让进度条能刷新
    const nextFrame = () => new Promise((res) => requestAnimationFrame(() => setTimeout(res, 0)));
    (async () => {
      hud.setLoad('tex', 8, '生成程序化 PBR 贴图（反照率 / 法线 / 粗糙度）…'); await nextFrame();
      buildTextures();
      hud.setLoad('tex', 14, '绘制涂鸦与招牌贴图…'); await nextFrame();
      buildGraffiti();

      // 材质（依赖贴图）
      hud.setLoad('world', 20, '生成 PBR 材质库…'); await nextFrame();
      buildMaterials();

      // 世界（建天空、光照、地面、各区域并合并几何）
      hud.setLoad('world', 28, '构筑废弃工业小镇：十字路口、工厂区、堆场…'); await nextFrame();
      buildWorldAll(G.scene, renderer);

      hud.setLoad('fx', 62, '生成粒子池、贴花与火焰系统…'); await nextFrame();
      G.fx = new Effects(G.scene, G.camera);
      buildWorldFires();

      hud.setLoad('fx', 70, '布置碰撞体与导航网格…'); await nextFrame();
      buildNavGrid();
      // 标记环境声燃烧点
      if (G.audio && G.audio.setFires) { try { G.audio.setFires(G.drums.filter((d) => d.burning).map((d) => ({ x: d.x, y: d.y + 0.6, z: d.z }))); } catch (e) { /* 可选接口 */ } }

      hud.setLoad('audio', 78, '准备空间化音频引擎…'); await nextFrame();
      // 音频在首次用户手势时初始化（浏览器自动播放策略）

      hud.setLoad('shader', 83, '生成武器模型与手臂…'); await nextFrame();
      G.player = new Player(G.camera);
      const weapons = G.weapons = new WeaponSystem(G.player);
      weapons.onThrow = () => this.onPlayerThrow();
      this.hurtVis = 0; this.lowVis = 0; this.deadVis = 0; this.flashVis = 0; this.gradeTime = 0;

      hud.setLoad('shader', 90, '生成敌人模型…'); await nextFrame();
      G.enemies = new EnemyManager(G.scene);
      hud.buildWeaponSlots(WEAPON_DEFS);

      // 手雷外观池（玩家 12 枚 + 敌人 6 枚）
      for (let i = 0; i < 12; i++) { const m = makeGrenadeMesh(); m.visible = false; G.scene.add(m); this.grenadeMeshPool.push({ mesh: m, active: false, owner: 'player', vx: 0, vy: 0, vz: 0, fuse: 0, restT: 0, trailT: 0, spin: 0 }); this.grenades.push(this.grenadeMeshPool[i]); }
      for (let i = 0; i < 6; i++) { const m = makeGrenadeMesh(); m.visible = false; G.scene.add(m); this.enemyGrenadePool.push({ mesh: m, active: false, owner: 'enemy', vx: 0, vy: 0, vz: 0, fuse: 0, restT: 0, trailT: 0, spin: 0 }); }
      this.grenades.push(...this.enemyGrenadePool);
      // 初始的油桶 / 敌人 / 玩家位置
      this.resetDrums();
      G.player.resetAt(2.2, 15.5, 0.25);

      hud.setLoad('shader', 95, '预编译所有材质着色器与后处理链…'); await nextFrame();
      this.buildPipeline();
      await this.warmup();

      hud.setLoad('shader', 99, '进入主菜单…'); await nextFrame();
      this.state = 'menu';
      hud.showMenu('main');
      hud.el.coldStart.classList.add('lift');
      hud.finishLoad();
      this._lastT = performance.now();
      cancelAnimationFrame(this._raf);
      this._raf = requestAnimationFrame((t) => this.frame(t));
    })().catch((err) => {
      console.error('[IRON DUSK] 启动失败：', err);
      hud.setLoad(null, 100, '启动失败：' + (err && err.message ? err.message : err));
      const el = document.getElementById('load-error');
      if (el) { el.style.display = 'block'; el.textContent = '启动失败：' + (err && err.message ? err.message : err); }
    });
  }

  /* ================= 后期处理链 ================= */
  buildPipeline() {
    const r = this.renderer, q = this.q;
    // 释放旧链
    if (this.composer) {
      try {
        for (const p of this.composer.passes) { if (p !== this.renderPass && p.dispose) p.dispose(); }
        this.composer.dispose();
      } catch (e) { console.warn('释放旧后处理链失败', e); }
      this.composer = null; this.gradePass = null; this.gtaoPass = null; this.renderPass = null;
    }
    clearTimeout(this._resizeT); this._resizeT = null;
    this.cssW = Math.max(320, window.innerWidth); this.cssH = Math.max(200, window.innerHeight);
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.pr = this.dpr * q.res;
    r.setPixelRatio(this.pr); r.setSize(this.cssW, this.cssH, false);
    r.toneMapping = THREE.ACESFilmicToneMapping; r.toneMappingExposure = q.exposure;
    if (G.camera) { G.camera.aspect = this.cssW / this.cssH; G.camera.updateProjectionMatrix(); }

    // 渲染目标：HalfFloat（HDR）+ 可选 MSAA
    const rt = new THREE.WebGLRenderTarget(2, 2, { type: THREE.HalfFloatType, samples: q.msaa, depthBuffer: true, stencilBuffer: false });
    rt.texture.name = 'IronDusk.HDR';
    const composer = this.composer = new EffectComposer(r, rt);
    composer.setPixelRatio(this.pr);
    composer.setSize(this.cssW, this.cssH);

    // 1) 场景渲染（HDR）
    this.renderPass = new RenderPass(G.scene, G.camera);
    composer.addPass(this.renderPass);
    // 2) GTAO 环境光遮蔽（低画质关闭）
    if (q.ao) { this.gtaoPass = new GameGTAOPass(G.scene, G.camera, this.cssW, this.cssH); composer.addPass(this.gtaoPass); }
    // 3) 第一人称武器层（独立场景 + 独立相机）
    G.weapons.camera.aspect = this.cssW / this.cssH; G.weapons.camera.updateProjectionMatrix();
    composer.addPass(new WeaponOverlayPass(G.weapons.scene, G.weapons.camera, G.weapons.rig));
    // 4) 泛光（加性粒子已经压过亮度，阈值调高防止过曝）
    composer.addPass(new UnrealBloomPass(new THREE.Vector2(this.cssW, this.cssH), q.ao ? 0.2 : 0.16, 0.5, 1.0));
    // 5) 色调映射 + sRGB 输出（ACES）
    composer.addPass(new OutputPass());
    // 6) 自定义调色
    this.gradePass = new ColorGradePass();
    composer.addPass(this.gradePass);
  }

  /* 预热：预编译全部材质着色器，并先渲染两帧触发所有管线创建（避免进入战斗才卡顿） */
  async warmup() {
    const r = this.renderer, sc = G.scene, cam = G.camera, fx = G.fx, w = G.weapons, p = G.player;
    // 临时显示全部武器模型
    w.models.forEach((m) => { m.group.visible = true; });
    // 临时生成三种敌人
    const tmpE = [];
    try {
      for (const k of ['rifle', 'assault', 'heavy']) { const e = G.enemies.spawn(k, -3 + tmpE.length * 3, 21, Math.PI); if (e) tmpE.push(e); }
    } catch (e) { console.warn('预热生成敌人失败', e); }
    // 所有特效网格预热（可见性恢复原状）
    const vis = [];
    const fxs = fx ? [fx.group, ...(fx.aoHidden || [])] : [];
    const showAll = (o) => o && o.traverse((c) => { if (c.isMesh || c.isSprite || c.isPoints || c.isLine) { vis.push([c, c.visible]); c.visible = true; } });
    showAll(fx && fx.group);
    for (const t of (fx && fx.tracers) || []) showAll(t.mesh || t);
    for (const t of (fx && fx.rings) || []) showAll(t.mesh || t);
    for (const d of this.grenadeMeshPool.slice(0, 1)) { vis.push([d.mesh, d.mesh.visible]); d.mesh.visible = true; }
    try { r.compile(sc, cam); } catch (e) { console.warn('compile 预热失败', e); }
    // 让后期链创建内部资源：渲染两帧
    try {
      const sm = r.shadowMap.autoUpdate; r.shadowMap.autoUpdate = true;
      this.composer.render(0.016); this.composer.render(0.016);
      r.shadowMap.autoUpdate = sm;
    } catch (e) { console.warn('warmup 渲染失败', e); }
    // 恢复
    for (const [o, v] of vis) o.visible = v;
    G.enemies.clearAll();
    this.grenadeMeshPool[0].mesh.visible = false;
    w.models.forEach((m, i) => { m.group.visible = i === w.cur; });
    w.rig.visible = false;
    // 复位可能被预热影响的阴影相机
    updateSunShadow(p.pos.x, p.pos.z);
  }

  /* ================= 画质切换 / 尺寸 ================= */
  setQuality(name, persist = true) {
    if (!GRAPHICS_PRESETS[name]) return;
    if (persist) { try { localStorage.setItem('ironDusk.quality', name); } catch (e) { /* 忽略 */ } }
    const q = GRAPHICS_PRESETS[name];
    const changed = name !== this.quality || q !== this.q;
    this.quality = name; this.q = q;
    if (this.hud && this.hud.el.quality) this.hud.el.quality.value = name;
    // 阴影贴图尺寸（先释放旧的阴影贴图）
    if (G.sun) {
      if (G.sun.shadow.mapSize.x !== q.shadow) {
        G.sun.shadow.mapSize.set(q.shadow, q.shadow);
        if (G.sun.shadow.map) { G.sun.shadow.map.dispose(); G.sun.shadow.map = null; }
      }
      updateSunShadow(G.player.pos.x, G.player.pos.z);
    }
    if (this.gradePass) this.gradeTime = this.gradePass.uniforms.uTime.value;
    if (changed && this.composer && this.state !== 'boot') {
      this.buildPipeline();
      // 新链的调色 Pass 初始为默认值，后续 syncGrade 会平滑推入
    }
  }

  onResize() {
    if (!this.renderer) return;
    const w = Math.max(320, window.innerWidth), h = Math.max(200, window.innerHeight);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pr = dpr * this.q.res;
    if (w === this.cssW && h === this.cssH && Math.abs(pr - this.pr) < 1e-4) return;
    this.cssW = w; this.cssH = h; this.dpr = dpr; this.pr = pr;
    this.renderer.setPixelRatio(pr); this.renderer.setSize(w, h, false);
    if (this.composer) { this.composer.setPixelRatio(pr); this.composer.setSize(w, h); }
    if (G.camera) { G.camera.aspect = w / h; G.camera.updateProjectionMatrix(); }
    if (G.weapons && G.weapons.camera) { G.weapons.camera.aspect = w / h; G.weapons.camera.updateProjectionMatrix(); }
  }

  /* ================= UI 绑定 ================= */
  bindUI() {
    const hud = this.hud, E = hud.el;
    // 首次手势：初始化音频
    const firstGesture = () => {
      if (!this._firstGestureDone) {
        this._firstGestureDone = true;
        try { G.audio.init(); } catch (e) { console.warn('音频初始化失败', e); }
      }
      try { G.audio.resume(); } catch (e) { /* 忽略 */ }
    };
    window.addEventListener('pointerdown', firstGesture, true);
    window.addEventListener('keydown', firstGesture, true);

    E.btnStart.addEventListener('click', (e) => {
      e.stopPropagation(); firstGesture();
      if (this.state === 'menu') this.startFromMenu();
      else if (this.state === 'paused') this.resumeClick();
    });
    E.btnRestart.addEventListener('click', (e) => {
      e.stopPropagation(); firstGesture();
      if (this.state !== 'paused') return;
      this.resetRunState(); this.state = 'playing'; this.pending = 'start';
      hud.showHUD(); hud.showDeath(false); hud.showLockHint(true); this._lastT = performance.now();
      this.requestLock();
    });
    E.btnRespawn.addEventListener('click', (e) => {
      e.stopPropagation(); firstGesture();
      if (this.state === 'dead' && this.settleShown) this.restartRun();
    });
    E.btnFull.addEventListener('click', (e) => { e.stopPropagation(); this.toggleFullscreen(); });
    document.addEventListener('fullscreenchange', () => {
      E.btnFull.textContent = document.fullscreenElement ? '退出全屏' : '进入全屏';
      clearTimeout(this._resizeT); this._resizeT = setTimeout(() => this.onResize(), 160);
    });
    // 画质下拉
    if (E.quality) {
      E.quality.value = this.quality;
      E.quality.addEventListener('change', () => {
        if (this.state === 'boot') return;
        this.setQuality(E.quality.value);
        const note = document.getElementById('menu-note');
        if (note && this.state !== 'menu') { /* 暂停界面反馈 */ }
        if (this.state === 'paused') hud.showMenu('pause');
      });
    }
    // 鼠标灵敏度（0.3 - 2.5，写入本机存储）
    try {
      const savedSens = parseFloat(localStorage.getItem('ironDusk.sens') || '1');
      if (savedSens >= 0.3 && savedSens <= 2.5) {
        this.sens = savedSens;
        if (E.sensRange) E.sensRange.value = String(savedSens);
        if (E.sensVal) E.sensVal.textContent = savedSens.toFixed(2);
      }
    } catch (e) { /* 忽略 */ }
    if (E.sensRange) {
      E.sensRange.addEventListener('input', () => {
        const v = parseFloat(E.sensRange.value) || 1;
        this.sens = v;
        if (E.sensVal) E.sensVal.textContent = v.toFixed(2);
        try { localStorage.setItem('ironDusk.sens', String(v)); } catch (e) { /* 忽略 */ }
      });
    }
    // 让下拉框 / 滑块上的按键不触发游戏操作
    const stop = (el) => { if (!el) return; el.addEventListener('keydown', (e) => e.stopPropagation()); el.addEventListener('keyup', (e) => e.stopPropagation()); };
    stop(E.quality); stop(E.sensRange);

    // 声音控制：HUD 小喇叭 + 菜单静音按钮 + 音量滑块（均与 G.audio 同步）
    const applySound = () => hud.syncSound(G.audio.volume, G.audio.muted);
    const toggleSnd = (e) => {
      if (e) { e.preventDefault(); e.stopPropagation(); }
      try { G.audio.init(); G.audio.resume(); } catch (err) { /* 忽略 */ }
      G.audio.toggleMute(); applySound();
    };
    const bindTap = (el, fn) => {
      if (!el) return;
      el.addEventListener('mousedown', (e) => e.stopPropagation());
      el.addEventListener('pointerdown', (e) => e.stopPropagation());
      el.addEventListener('click', fn);
    };
    bindTap(E.soundToggle, toggleSnd);
    bindTap(E.soundBtn, toggleSnd);
    if (E.volRange) {
      E.volRange.addEventListener('input', () => {
        G.audio.setVolume((parseFloat(E.volRange.value) || 0) / 100);
        try { G.audio.resume(); } catch (err) { /* 忽略 */ }
        applySound();
      });
      E.volRange.addEventListener('change', applySound);
    }
    stop(E.volRange);
    applySound();

    window.addEventListener('resize', () => { clearTimeout(this._resizeT); this._resizeT = setTimeout(() => this.onResize(), 140); });
    document.addEventListener('pointerlockchange', () => this.onLockChange());
    document.addEventListener('pointerlockerror', () => this.onLockError());

    // 键盘
    window.addEventListener('keydown', (e) => this.onKeyDown(e));
    window.addEventListener('keyup', (e) => { if (G.player) G.player.keys.delete(e.code); });
    window.addEventListener('blur', () => { this.clearHeldInput(); });

    // 鼠标
    window.addEventListener('mousemove', (e) => {
      if (this.state !== 'playing' || !this.locked || !G.player) return;
      const mx = e.movementX || 0, my = e.movementY || 0;
      if (mx === 0 && my === 0) return;
      // 过滤个别驱动在锁定瞬间抛出的超大位移
      if (Math.abs(mx) > 650 || Math.abs(my) > 650) return;
      G.player.look(mx, my, this.sens);
    });
    window.addEventListener('mousedown', (e) => this.onMouseDown(e));
    window.addEventListener('mouseup', (e) => this.onMouseUp(e));
    window.addEventListener('wheel', (e) => {
      if (!(this.state === 'playing' && this.locked)) return;
      e.preventDefault();
      if (Math.abs(e.deltaY) < 1) return;
      G.weapons.next(e.deltaY > 0 ? 1 : -1);
    }, { passive: false });
  }

  toggleFullscreen() {
    const el = document.documentElement;
    try {
      if (!document.fullscreenElement) {
        const r = el.requestFullscreen ? el.requestFullscreen({ navigationUI: 'hide' }) : null;
        if (r && r.catch) r.catch(() => { const n = document.getElementById('menu-note'); if (n) n.innerHTML = '全屏请求被浏览器拒绝，可按键盘 <b>F</b> 再试。'; });
      } else if (document.exitFullscreen) {
        const r = document.exitFullscreen(); if (r && r.catch) r.catch(() => {});
      }
    } catch (e) { /* 忽略 */ }
  }

  clearHeldInput() {
    if (G.player) G.player.keys.clear();
    if (G.weapons) { G.weapons.setTrigger(false); G.weapons.setADS(false); }
  }

  /* ================= 指针锁定状态机 ================= */
  requestLock() {
    const c = this.renderer && this.renderer.domElement; if (!c) return;
    if (this.freeMode) { this.enterFreeMode(); return; }
    if (document.pointerLockElement === c) { this.onLockChange(); return; }
    try {
      const r = c.requestPointerLock();
      if (r && r.catch) r.catch(() => { this.onLockError(); });
    } catch (e) { this.onLockError(); }
  }

  // 回退：环境不允许指针锁定（如预览面板的 iframe 没有 allow="pointer-lock"）时
  // 改用自由瞄准：鼠标在画面内移动即可转视角，Esc 仍可暂停。
  enterFreeMode() {
    if (this.state === 'dead') return;
    const first = !this.freeMode;
    this.freeMode = true; this.locked = true; this.pending = null;
    this.state = 'playing';
    this.hud.setFreeLook(true);
    this.hud.showHUD();
    this._lastT = performance.now();
    if (first) {
      try { G.audio.init(); G.audio.resume(); } catch (e) { /* 忽略 */ }
    }
  }

  onLockChange() {
    if (this.freeMode) return;
    const c = this.renderer && this.renderer.domElement;
    const locked = !!c && document.pointerLockElement === c;
    this.locked = locked;
    if (locked) {
      this.everLocked = true;
      this.hud.showLockHint(false);
      if (this.pending === 'resume') this.state = 'playing';
      this.pending = null;
      this._lastT = performance.now();
    } else if (this.state === 'playing' && !this.pending) {
      this.pauseGame();
    }
  }

  onLockError() {
    if (this.freeMode) return;
    // 从未成功锁定过 → 当前环境不支持指针锁定，直接进入自由瞄准，不再停在「点击锁定」
    if (!this.everLocked && (this.pending || this.state === 'playing')) { this.enterFreeMode(); return; }
    // 曾经锁定成功过：属于暂时性失败（例如刚按 Esc 后太快点击继续），保留提示等用户再点一下
    if (this.state === 'playing' || this.state === 'paused') {
      this.locked = false;
      this.hud.showLockHint(true);
    }
  }

  cancelPending() {
    if (!this.pending) return;
    this.pending = null;
    if (this.state === 'playing') this.pauseGame();
    else if (this.state === 'paused') { this.hud.showLockHint(false); this.hud.showMenu('pause'); }
  }

  startFromMenu() {
    if (this.pending) return;
    this.resetRunState();
    this.state = 'playing'; this.pending = 'start';
    this.hud.showHUD(); this.hud.showDeath(false); this.hud.showLockHint(true);
    this._lastT = performance.now();
    this.requestLock();
    // 有些环境在点击回调外不派发 pointerlockchange：兜底轮询已在 onLockError/点击中处理
  }

  resumeClick() {
    if (this.state !== 'paused' || this.pending) return;
    if (this.freeMode) {
      // 自由瞄准模式：无需锁定，直接继续
      this.state = 'playing'; this.locked = true; this.pending = null;
      this.hud.showHUD(); this.hud.setFreeLook(true);
      this._lastT = performance.now();
      try { G.audio.resume(); } catch (e) { /* 忽略 */ }
      return;
    }
    this.pending = 'resume';
    this.hud.showHUD(); this.hud.showLockHint(true);
    this._lastT = performance.now();
    this.requestLock();
  }

  pauseGame() {
    if (this.state !== 'playing') return;
    this.state = 'paused'; this.pending = null;
    this.locked = false;
    this.clearHeldInput();
    this.hud.deadK = 0;
    this.hud.showLockHint(false);
    this.hud.showMenu('pause');
    const c = this.renderer && this.renderer.domElement;
    if (c && document.pointerLockElement === c) { try { document.exitPointerLock(); } catch (e) { /* 忽略 */ } }
  }

  /* ================= 输入 ================= */
  onKeyDown(e) {
    const tagNow = (e.target && e.target.tagName) || '';
    if (e.code === 'KeyM' && !e.repeat) {
      if (tagNow === 'INPUT' || tagNow === 'SELECT' || tagNow === 'TEXTAREA') return;
      e.preventDefault();
      G.audio.toggleMute();
      this.hud.syncSound(G.audio.volume, G.audio.muted);
      return;
    }
    if (e.code === 'Escape') {
      if (this.pending) { this.cancelPending(); return; }
      if (this.state === 'playing' && (!this.locked || this.freeMode)) { this.pauseGame(); return; }
      return;
    }
    if (e.code === 'KeyF' && !e.repeat) {
      // 输入框内不抢 F
      const tag = (e.target && e.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      e.preventDefault(); this.toggleFullscreen(); return;
    }
    if (this.state !== 'playing' || !this.locked) return;
    const p = G.player, w = G.weapons;
    if (e.code === 'Space' || e.code === 'Tab' || e.code === 'ArrowUp' || e.code === 'ArrowDown') e.preventDefault();
    p.keys.add(e.code);
    switch (e.code) {
      case 'KeyR': if (!e.repeat) w.startReload(); break;
      case 'KeyG': if (!e.repeat) this.tryThrowGrenade(); break;
      case 'Digit1': w.switchTo(0); break;
      case 'Digit2': w.switchTo(1); break;
      case 'Digit3': w.switchTo(2); break;
      case 'Digit4': w.switchTo(3); break;
      default: break;
    }
    // 其余键（WASD / Shift / 空格 / Ctrl / C）由 Player 直接读 keys
  }

  onMouseDown(e) {
    // 点在界面控件上（静音按钮、滑块等）不算开火
    if (e.target && e.target.closest && e.target.closest('button, input, select, textarea, a')) return;
    if (this.state === 'playing') {
      if (!this.locked) {
        // 正在等待锁定（开始 / 继续 / 重生）：点击画面即重试
        if (this.pending) { e.preventDefault(); this.requestLock(); }
        return;
      }
      if (e.button === 0) G.weapons.setTrigger(true);
      else if (e.button === 2) G.weapons.setADS(true);
    }
  }

  onMouseUp(e) {
    if (!G.weapons) return;
    if (e.button === 0) G.weapons.setTrigger(false);
    else if (e.button === 2) G.weapons.setADS(false);
  }

  /* ================= 重置一局 ================= */
  resetRunState() {
    const w = G.weapons, p = G.player, hud = this.hud;
    this.score = 0; this.kills = 0; this.headshots = 0; this.streak = 0; this.streakT = 0; this.maxStreak = 0;
    this.multiN = 0; this.multiT = 0; this.nades = 2; this.runTime = 0; this.deadT = 0;
    this.settleShown = false; this.lastResult = null;
    this.wave = 0; this.waveActive = false; this.nextWaveT = 2.4; this.spawnQueue = []; this.spawnT = 0;
    this.artillery.active = false; this.artillery.shells.length = 0; this.artillery.count = 0; this.artillery.total = 0; this.artillery.t = 0;
    this.grenadeCD = 0; this.heartT = 0; this.threatT = 0; this.lastThreatKey = '';
    this.lastLeft = -1; this.statsDirty = true; this.scopeOn = false; this.recentSpawns.length = 0;
    this.hurtVis = 0; this.lowVis = 0; this.deadVis = 0; this.flashVis = 0;
    this.clearGrenades();
    this.resetDrums();
    if (G.enemies) G.enemies.clearAll();
    // 武器 / 弹药复位
    w.slots.forEach((s, i) => { s.mag = s.def.mag; s.reserve = s.def.reserveStart; w.models[i].group.visible = i === 0; });
    w.cur = 0; w.pendingIdx = -1; w.state = 'ready'; w.stateT = 0; w.stateDur = 0; w.swapDone = true; w.bloom = 0;
    w.trigger = false; w.triggerEdge = false; w.adsHeld = false; w.adsT = 0; w.aiming = false; w.sprintT = 0; w.landT = 0; w.landK = 0;
    w.pumpT = -1; w.pumped = true; w.throwT = -1; w.throwReleased = false; w.reloadStage = 0;
    w.fireCD = 0; w.hudDirty = true;
    for (const c of w.casings) { c.active = false; c.mesh.visible = false; }
    // HUD 复位
    hud.deadK = 0; hud.setGrenadeWarn(false); hud.setReloadHint(false, '', false); hud.setScope(false); hud.setArtillery(false, 0);
    hud.setStreak(0); hud.setNades(this.nades); hud.setScore(0, 0, 0); hud.setWave(1, 0); hud.setThreat('low', '十字路口');
    hud.showDeath(false);
    // 玩家复位（初始点可选 16 个出生点里最靠近地图中心安全区的一个）
    const sp = G.playerSpawns[0] || [2.2, 15.5];
    p.keys.clear();
    p.resetAt(sp[0], sp[1], Math.atan2(sp[0], sp[1]));
    p.adsT = 0; p.deadT = 0;
    G.time = 0;
    w.update(1 / 240); p.update(1 / 240);
    updateSunShadow(p.pos.x, p.pos.z);
    this._lastT = performance.now();
    // 上局可能因阵亡隐藏了第一人称武器模型，重新开始时恢复
    if (w.rig) w.rig.visible = true;
  }

  /* ================= 每帧主循环 ================= */
  frame(now) {
    this._raf = requestAnimationFrame((t) => this.frame(t));
    let rawDt = (now - this._lastT) / 1000; this._lastT = now;
    if (!(rawDt > 0)) rawDt = 1 / 60;
    if (rawDt > 0.1) rawDt = 0.1; // 切标签页回来不要瞬移
    this.rawDt = rawDt;
    G.time = this.time; // 音频 / 动画读取
    const hud = this.hud;

    // FPS 统计（真实墙钟）
    this._fpsAcc += rawDt; this._fpsN++;
    if (this._fpsAcc >= 0.4) { const fps = this._fpsN / this._fpsAcc; this.fpsEma = fps; hud.tickFps(fps); this._fpsAcc = 0; this._fpsN = 0; }

    if (this.state === 'playing' && this.locked) this.simulate(rawDt);
    else if (this.state === 'dead') this.updateDead(rawDt);
    else if (this.state === 'playing' && !this.locked) {
      // 等待锁定：画面保持，玩家落地动作继续收尾
      G.camera.updateMatrixWorld();
    }

    // HUD 轻量动画永远在跑（淡出、命中标记、波次横幅）
    hud.update(rawDt);
    // 音频监听器
    if (G.camera) { G.camera.updateMatrixWorld(); if (G.audio && G.audio.ready) G.audio.updateListener(G.camera); }
    // 自定义调色 uniform 平滑
    this.syncGrade(rawDt);
    // 画质重建后确保调色 Pass 的耗时基准连续
    // 渲染
    if (this.composer) {
      const c = G.camera;
      if (c) c.layers.set(0);
      this.composer.render(rawDt);
    }
  }

  simulate(rawDt) {
    const dt = Math.min(rawDt, 0.05); // 物理 / AI 最大步长
    this.runTime += dt;
    G.time += dt; G.dt = dt;
    this.time = G.time;
    const p = G.player, w = G.weapons, fx = G.fx, hud = this.hud;

    // 玩家（含相机、脚步、落地）
    p.update(dt);
    // 武器（相机姿态已更新）
    w.update(dt);
    // DMR 开镜时显示瞄准镜遮罩（隐藏武器层，只留中心镂空的镜框与十字线）
    const scopeNow = w.def.id === 'dmr' && w.adsT > 0.72 && p.alive;
    w.rig.visible = p.alive && !scopeNow;
    if (scopeNow !== this.scopeOn) { this.scopeOn = scopeNow; hud.setScope(scopeNow); if (scopeNow) hud.setCrosshair(0, true, p.camFov || 75); }

    // 投雷动作不打断换弹？玩家按 G 时取消换弹
    this.grenadeCD = Math.max(0, this.grenadeCD - dt);
    // 敌人、特效、环境
    G.enemies.update(dt);
    fx.update(dt);
    this.updateDrums(dt);
    this.updateGrenades(dt);
    this.updateArtillery(dt);
    this.updateWaves(dt);

    // 影子相机跟随
    updateSunShadow(p.pos.x, p.pos.z);

    // 受伤 / 低血量心跳
    hud.setHP(p.hp, p.maxHp, p.regening, p.invuln);
    if (p.alive) {
      const low = clamp01(1 - p.hp / (p.maxHp * 0.45));
      if (low > 0.05) { this.heartT -= dt; if (this.heartT <= 0) { this.heartT = lerp(1.05, 0.62, low); G.audio.heartbeat(low); } }
      else this.heartT = 0;
    }

    // 武器 HUD
    if (w.hudDirty) {
      w.hudDirty = false;
      hud.setAmmo(w.hudData(), w.cur, w.slots.map((s) => ({ mag: s.mag, res: s.reserve })));
      const d = w.def, sl = w.slot;
      let hint = '', show = false, warn = false;
      if (p.alive) {
        if (w.state === 'reloading') { show = true; hint = d.id === 'sg' ? '逐发装填中…' : '换弹中…'; }
        else if (sl.mag === 0 && sl.reserve === 0) { show = true; hint = '弹药耗尽 · 按 1-4 切换武器'; warn = true; }
        else if (sl.mag === 0) { show = true; hint = '弹匣已空 · 按 R 换弹'; warn = true; }
        else if (sl.mag <= Math.max(2, Math.ceil(d.mag * 0.25))) { show = true; hint = '弹药不足 · 按 R 换弹'; warn = true; }
      }
      hud.setReloadHint(show, hint, warn);
    }
    // 准星：每帧按实际扩散更新（开镜时隐藏）
    if (!this.scopeOn) hud.setCrosshair(w.curSpreadDeg(), w.aiming || w.sprintT > 0.5, p.camFov || 75);

    // 连杀计时
    if (this.streakT > 0) { this.streakT -= dt; if (this.streakT <= 0) { if (this.streak > 0) { this.streak = 0; hud.setStreak(0); } } }
    if (this.multiT > 0) { this.multiT -= dt; if (this.multiT <= 0) this.multiN = 0; }

    // 威胁等级与区域名（0.5 秒刷新一次）
    this.threatT -= dt;
    if (this.threatT <= 0) {
      this.threatT = 0.5;
      let alive = 0; for (const e of G.enemies.list) if (!e.dead) alive++;
      const lvl = alive === 0 ? 'low' : alive <= 2 ? 'low' : alive <= 5 ? 'mid' : alive <= 8 ? 'high' : 'extreme';
      const area = this.areaName(p.pos.x, p.pos.z);
      const key = lvl + '|' + area + '|' + alive;
      if (key !== this.lastThreatKey) { this.lastThreatKey = key; hud.setThreat(lvl, area); }
    }

    // 炮火状态条
    if (this.artillery.active) hud.setArtillery(true, clamp01(this.artillery.t / Math.max(0.01, this.artillery.total)));

    // 低血量 / 死亡过渡
    if (!p.alive) { /* die() 已切状态，这里不会持续到达 */ }
  }

  areaName(x, z) {
    if (Math.abs(x) <= 13 && Math.abs(z) <= 13) return '十字路口';
    const half = (x >= 0 ? '东' : '西') + (z >= 0 ? '南' : '北');
    if (x < -13 && z < -13) return '工厂区';
    if (x > 13 && z < -13 && z > -37) return '集装箱堆场';
    if (x > 24 && z <= -37 && z > -68) return '加油站';
    if (x > 13 && z >= 13) return '居民街区（东南）';
    if (x < -13 && z >= 13) return '居民街区（西南）';
    return half + '干道';
  }

  /* ================= 调色 uniform 平滑 ================= */
  syncGrade(dt) {
    const gp = this.gradePass; if (!gp) return;
    const u = gp.uniforms, hud = this.hud, p = G.player;
    // 重建后新 Pass 的 uTime 为 0：保持连续，避免颗粒跳变
    this.gradeTime += dt; u.uTime.value = this.gradeTime;
    this.hurtVis = damp(this.hurtVis, Math.min(1, hud.hurt * 0.85), 14, dt);
    u.uHurt.value = this.hurtVis;
    let lowT = 0;
    if (p && p.alive && (this.state === 'playing' || this.state === 'paused')) lowT = clamp01(1 - p.hp / (p.maxHp * 0.45));
    this.lowVis = damp(this.lowVis, lowT, 5, dt); u.uLowHp.value = this.lowVis;
    if (this.state === 'dead' && p) {
      this.deadVis = smoothstep(0.25, 1.9, p.deadT);
    } else {
      this.deadVis = damp(this.deadVis, 0, 4, dt);
    }
    u.uDead.value = clamp01(this.deadVis);
    this.flashVis = damp(this.flashVis, Math.min(1, hud.flash * 0.8), 24, dt); u.uFlash.value = this.flashVis;
    u.uVig.value = 0.5 + this.lowVis * 0.14 + this.deadVis * 0.33 + (this.state === 'menu' ? 0.12 : 0);
    u.uCA.value = 0.0016 + this.lowVis * 0.002 + this.deadVis * 0.0015 + this.hurtVis * 0.002;
    u.uGrain.value = 0.035;
  }

  /* ================= 波次系统 ================= */
  updateWaves(dt) {
    const p = G.player, hud = this.hud;
    if (this.waveActive) {
      const alive = G.enemies.aliveCount();
      // 分批投放
      if (this.spawnQueue.length > 0) {
        this.spawnT -= dt;
        const cap = Math.min(9, 3 + this.wave);
        if (this.spawnT <= 0 && alive + this.spawnedPending() < cap) {
          const key = this.spawnQueue.shift();
          const sp = this.pickSpawn();
          G.enemies.spawn(key, sp[0], sp[1], Math.atan2(p.pos.x - sp[0], p.pos.z - sp[1]) + Math.PI);
          this.spawnT = rand(0.35, 0.9);
        }
      }
      const left = alive + this.spawnQueue.length;
      if (left !== this.lastLeft) { this.lastLeft = left; hud.setWave(Math.max(1, this.wave), left); }
      if (left <= 0) this.waveCleared();
    } else if (this.nextWaveT > 0) {
      this.nextWaveT -= dt;
      if (this.nextWaveT <= 0) { this.nextWaveT = -1; this.startWave(this.wave + 1); }
    }
  }

  spawnedPending() { return 0; }

  pickSpawn() {
    const p = G.player, pts = G.spawnPoints || [];
    const list = [];
    for (const raw of pts) {
      const x = raw[0] !== undefined ? raw[0] : raw.x, z = raw[1] !== undefined ? raw[1] : raw.z;
      const d = Math.hypot(x - p.pos.x, z - p.pos.z);
      if (d < 22) continue;
      let blocked = false;
      try { blocked = hasLOS(p.pos.x, p.pos.y + 1.6, p.pos.z, x, 1.3, z, 65); } catch (e) { blocked = false; }
      const score = d * (blocked ? 0.22 : 1) - (this.recentSpawns.some((r) => Math.hypot(r[0] - x, r[1] - z) < 1) ? 14 : 0);
      list.push([x, z, Math.max(1, score)]);
    }
    if (list.length === 0) {
      const raw = pts[Math.floor(Math.random() * pts.length)] || [0, -50];
      return [raw[0] !== undefined ? raw[0] : raw.x, raw[1] !== undefined ? raw[1] : raw.z];
    }
    let sum = 0; for (const it of list) sum += it[2];
    let r = Math.random() * sum;
    for (const it of list) {
      r -= it[2];
      if (r <= 0) { this.recentSpawns.push([it[0], it[1]]); if (this.recentSpawns.length > 4) this.recentSpawns.shift(); return [it[0], it[1]]; }
    }
    return [list[0][0], list[0][1]];
  }

  startWave(n) {
    const hud = this.hud;
    this.wave = n; this.waveActive = true;
    const total = Math.min(40, 4 + n * 2 + Math.floor(n * n * 0.12));
    const q = [];
    let heavy = 0;
    for (let i = 0; i < total; i++) {
      const r = Math.random(); let key;
      if (n <= 1) key = r < 0.75 ? 'rifle' : 'assault';
      else if (n === 2) key = r < 0.55 ? 'rifle' : r < 0.9 ? 'assault' : 'heavy';
      else if (n <= 4) key = r < 0.45 ? 'rifle' : r < 0.78 ? 'assault' : 'heavy';
      else key = r < 0.36 ? 'rifle' : r < 0.68 ? 'assault' : 'heavy';
      if (key === 'heavy') { const cap = Math.max(1, Math.floor(total * 0.3)); if (heavy >= cap) key = Math.random() < 0.5 ? 'rifle' : 'assault'; else heavy++; }
      // 前几只不全是同一种，避免开局无聊
      if (i < 3 && key === 'heavy') { key = i === 1 ? 'assault' : 'rifle'; heavy = Math.max(0, heavy - 1); }
      q.push(key);
    }
    this.spawnQueue = q; this.spawnT = 0.7; this.lastLeft = -1;
    const sub = '第 ' + String(n).padStart(2, '0') + ' 波';
    const titles = ['敌军侦察队', '突击小队', '重装压境', '全面进攻', '钢铁洪流', '炼狱攻势'];
    const title = titles[Math.min(titles.length - 1, n - 1)] || '炼狱攻势';
    hud.showWaveBanner(sub, title, '共 ' + total + ' 名敌人 · 警戒等级 ' + (n >= 6 ? '极高' : n >= 3 ? '高' : '中'), 3.6);
    hud.setWave(n, total);
  }

  waveCleared() {
    this.waveActive = false; this.nextWaveT = 6.0;
    const hud = this.hud, p = G.player;
    const bonus = 250 + this.wave * 100;
    this.addScore(bonus);
    this.nades = Math.min(4, this.nades + 2); hud.setNades(this.nades);
    G.weapons.resupply('reserve', 0.45);
    p.heal(40);
    hud.showWaveBanner('区域肃清', '第 ' + this.wave + ' 波已击退', '补给：+2 手雷 · 备弹补充 · 生命恢复 · 奖励 +' + bonus + ' 分', 4.0);
    hud.setScore(this.score, this.kills, this.headshots);
    try { G.audio.pickup(); } catch (e) { /* 忽略 */ }
    this.lastLeft = 0;
  }

  /* ================= 得分 / 连杀 ================= */
  addScore(v) {
    this.score += v; this.statsDirty = true;
    this.hud.setScore(this.score, this.kills, this.headshots);
  }

  onEnemyKilled(e, head, cause, weaponName) {
    const p = G.player, hud = this.hud;
    this.kills++;
    if (head) this.headshots++;
    // 计分
    let base = 100, bonus = 0;
    if (cause === 'explosion') { base = 150; bonus += 50; }
    if (head) bonus += 50;
    // 连续击杀（双杀 / 三杀 / 四杀+）
    this.multiN = this.multiT > 0 ? this.multiN + 1 : 1; this.multiT = 2.2;
    const multiNames = ['', '', '双杀', '三杀', '四杀', '五杀'];
    if (this.multiN === 2) bonus += 50;
    else if (this.multiN === 3) bonus += 100;
    else if (this.multiN >= 4) bonus += 150;
    const gained = base + bonus;
    this.addScore(gained);
    // 击杀信息流 / 得分飘字
    const how = (head ? '爆头 · ' : '') + (cause === 'explosion' ? '爆炸击杀' : (weaponName || '击杀'));
    const pos = this._tmpV.set(e.pos.x, e.pos.y + 1.9, e.pos.z).project(G.camera);
    if (pos.z < 1 && Math.abs(pos.x) < 1.05 && Math.abs(pos.y) < 1.05) {
      hud.scorePopup((pos.x * 0.5 + 0.5) * window.innerWidth, (-pos.y * 0.5 + 0.5) * window.innerHeight, '+' + gained, head ? 'head' : (this.multiN >= 2 ? 'multi' : ''));
    }
    const vname = e.type && e.type.name ? e.type.name : '敌人';
    hud.killFeed(vname, how, '+' + (head ? 50 : cause === 'explosion' ? 50 : 0), head ? 'head' : (this.multiN >= 2 ? 'multi' : ''));
    if (this.multiN >= 2) {
      const nm = multiNames[Math.min(5, this.multiN)];
      hud.showStreak(nm + '！', '连续击杀奖励 +' + (this.multiN === 2 ? 50 : this.multiN === 3 ? 100 : 150) + ' 分', 1.8);
    }
    // 连杀
    this.streak++; this.streakT = 10; this.maxStreak = Math.max(this.maxStreak, this.streak);
    hud.setStreak(this.streak);
    try { G.audio.hitmarker('kill'); G.audio.enemyDown(); } catch (err) { /* 忽略 */ }
    this.checkStreakReward();
  }

  checkStreakReward() {
    const hud = this.hud, p = G.player, w = G.weapons;
    const s = this.streak;
    const toast = (title, desc) => hud.showStreak(title, desc, 3.0);
    if (s === 3) {
      w.resupply('reserveAll'); w.hudDirty = true;
      toast('3 连杀 · 弹药补给', '全部武器备弹补满');
      try { G.audio.pickup(); } catch (e) { /* 忽略 */ }
    } else if (s === 5) {
      p.heal(p.maxHp); this.nades = Math.min(4, this.nades + 2); hud.setNades(this.nades);
      toast('5 连杀 · 战地急救', '生命回满 · 获得 2 枚手雷');
      try { G.audio.pickup(); G.audio.heartbeat(0.6); } catch (e) { /* 忽略 */ }
    } else if (s === 7) {
      toast('7 连杀 · 炮火覆盖', '呼叫远程炮击，炮弹即将落下！');
      this.startArtillery();
    } else if (s === 10) {
      w.resupply('all'); w.hudDirty = true;
      toast('10 连杀 · 全面补给', '全部武器弹匣与备弹补满');
    } else if (s > 10 && (s - 10) % 5 === 0) {
      w.resupply('all'); w.hudDirty = true; p.heal(40);
      toast('无视一切 · ' + s + ' 连杀', '武器补满 · 生命 +40');
    }
  }

  onEnemyHit(enemy, dmg, head, tx, ty, tz, dx, dy, dz, def, dist) {
    if (!enemy || enemy.dead) return;
    const killed = enemy.hp - dmg <= 0;
    const kind = killed ? 'kill' : head ? 'head' : 'normal';
    this.hud.showHitmarker(kind);
    try { G.audio.hitmarker(killed ? 'kill' : head ? 'head' : 'hit'); } catch (e) { /* 忽略 */ }
    // 实际扣血（内部处理头盔飞出、踉跄、侧闪、死亡与计分回调）
    G.enemies.damageEnemy(enemy, dmg, head, dx, dy, dz, 'bullet', def && def.name ? def.name : '');
    // 枪声惊动附近敌人
    try { G.enemies.notifyNoise(tx, ty, tz, 26, 'shot'); } catch (e) { /* 忽略 */ }
  }

  /* ================= 玩家受伤 / 死亡 / 重生 ================= */
  onPlayerDamaged(amount, fromX, fromZ) {
    const p = G.player, hud = this.hud;
    hud.hurtFlash(Math.min(1, amount / 42 + 0.3));
    if (typeof fromX === 'number' && typeof fromZ === 'number') {
      const dx = fromX - p.pos.x, dz = fromZ - p.pos.z;
      const f = -dx * Math.sin(p.yaw) - dz * Math.cos(p.yaw);
      const r = dx * Math.cos(p.yaw) - dz * Math.sin(p.yaw);
      hud.damageFrom(Math.atan2(r, f));
    }
    try { G.audio.hurt(); } catch (e) { /* 忽略 */ }
  }

  onPlayerDeath(cause) {
    const hud = this.hud, p = G.player;
    this.state = 'dead'; this.deadT = 0; this.pending = null; this.locked = false; this.settleShown = false;
    this.clearHeldInput();
    this.scopeOn = false;
    hud.setScope(false); hud.setReloadHint(false, '', false); hud.setGrenadeWarn(false); hud.showLockHint(false);
    // 一局制：阵亡即结算 —— 先算出本局成绩并写入本地最佳（倒地镜头播完后才弹结算面板）
    const wave = Math.max(1, this.wave), b = this.best;
    const record = { score: this.score > b.score, wave: wave > b.wave, kills: this.kills > b.kills };
    const best = {
      score: Math.max(b.score, this.score), wave: Math.max(b.wave, wave),
      kills: Math.max(b.kills, this.kills), headshots: Math.max(b.headshots || 0, this.headshots),
    };
    this.best = best;
    try { localStorage.setItem('ironDusk.best', JSON.stringify(best)); } catch (e) { /* 忽略 */ }
    this.lastResult = { wave, kills: this.kills, headshots: this.headshots, score: this.score, time: this.runTime, maxStreak: this.maxStreak, best, record };
    hud.setSettlement(this.lastResult);
    hud.showDeath(false);                   // 先播倒地镜头
    if (G.weapons) G.weapons.rig.visible = false;
    const c = this.renderer && this.renderer.domElement;
    if (c && document.pointerLockElement === c) { try { document.exitPointerLock(); } catch (e) { /* 忽略 */ } }
  }

  updateDead(rawDt) {
    const dt = Math.min(rawDt, 0.05);
    this.deadT += dt; G.time += dt; G.dt = dt;
    const p = G.player;
    p.update(dt);                            // 倒地镜头 / 死亡倒下动画（Player 内部按 deadT 处理）
    if (G.fx) G.fx.update(dt);               // 让余烬 / 火焰继续动
    this.updateDrums(dt); this.updateGrenades(dt);
    updateSunShadow(p.pos.x, p.pos.z);
    this.hud.deadK = smoothstep(0.15, 1.6, p.deadT);
    // 一局制：倒地镜头播完再弹结算面板（没有自动重生）
    if (!this.settleShown && this.deadT >= 1.2) { this.settleShown = true; this.hud.showDeath(true); }
  }

  /* 结算面板上的「再来一局」：走与主菜单「开始游戏」完全相同的重置流程 */
  restartRun() {
    if (this.state !== 'dead') return;
    this.hud.showDeath(false);
    this.lastResult = null;
    this.startFromMenu();
  }

  /* ================= 油桶（爆炸物 / 连锁殉爆） ================= */
  resetDrums() {
    for (const d of G.drums || []) {
      d.alive = true; d.exploded = false; d.hp = 45; d.fuse = -1;
      if (d.group) d.group.visible = true;
      if (d.body) d.body.rotation.set(0, 0, 0);
    }
  }

  damageDrum(drum, dmg) {
    if (!drum || !drum.alive || drum.fuse >= 0) return;
    drum.hp -= dmg;
    if (drum.hp <= 0) {
      drum.fuse = rand(0.06, 0.14);
      // 受击反馈：轻微抖动计时
      this.flashVis = Math.min(1, this.flashVis + 0.05);
    }
  }

  updateDrums(dt) {
    for (const d of G.drums || []) {
      if (!d.alive || d.fuse < 0) continue;
      d.fuse -= dt;
      if (d.group) { const s = 1 + Math.sin(d.fuse * 80) * 0.03; d.group.scale.set(s, 1, s); }
      if (d.fuse <= 0) this.explodeDrumAt(d);
    }
  }

  explodeDrumAt(d) {
    if (!d.alive) return;
    d.alive = false; d.exploded = true; d.fuse = -1;
    if (d.group) { d.group.visible = false; d.group.scale.set(1, 1, 1); }
    const x = d.x, y = d.y + 0.55, z = d.z;
    G.fx.explosion(x, y, z, 1.41);
    try { G.audio.explosion(x, y, z, true); } catch (e) { /* 忽略 */ }
    G.enemies.explodeAt(x, y + 0.2, z, 8.6, 190, '油桶爆炸');
    this.damagePlayerExplosion(x, y, z, 8.4, 92, '油桶爆炸');
    // 玩家离得近时更强的镜头震动
    const p = G.player; if (p.alive) { const dist = Math.hypot(p.pos.x - x, p.pos.z - z); p.addShake(clamp01(1 - dist / 30) * 0.9); }
    // 连锁殉爆
    for (const o of G.drums) {
      if (!o.alive || o === d || o.fuse >= 0) continue;
      const dist = Math.hypot(o.x - x, (o.y + 0.45) - y, o.z - z);
      if (dist < 8.2) { o.hp = 0; o.fuse = rand(0.14, 0.4) + dist * 0.02; }
    }
    this.flashVis = Math.min(1, this.flashVis + 0.12);
  }

  damagePlayerExplosion(x, y, z, radius, maxDmg, cause) {
    const p = G.player;
    if (!p.alive || this.state !== 'playing') return;
    const py = p.pos.y + p.eyeHCur * 0.55;
    const d = Math.hypot(p.pos.x - x, p.pos.z - z, py - y);
    if (d >= radius) return;
    let k = Math.pow(1 - d / radius, 1.25);
    // 墙体遮挡检测：掩体后伤害大幅降低
    if (d > 1.3) { try { if (!hasLOS(x, y + 0.2, z, p.pos.x, py + 0.3, p.pos.z, radius + 2)) k *= 0.28; } catch (e) { /* 忽略 */ } }
    const dmg = maxDmg * k;
    if (dmg > 2) p.takeDamage(dmg, x, z, cause);
  }

  /* ================= 手雷 ================= */
  clearGrenades() {
    for (const g of this.grenades) { g.active = false; g.mesh.visible = false; }
  }

  tryThrowGrenade() {
    const p = G.player, w = G.weapons;
    if (!p.alive || this.state !== 'playing') return false;
    if (this.nades <= 0 || this.grenadeCD > 0 || w.state !== 'ready' || w.throwT >= 0) {
      if (this.nades <= 0) { this.hud.setReloadHint(true, '没有手雷了', true); w.hudDirty = true; setTimeout(() => { if (w) w.hudDirty = true; }, 900); }
      return false;
    }
    this.nades--; this.hud.setNades(this.nades);
    this.grenadeCD = 0.95;
    w.cancelReload(); w.startThrow();
    try { G.audio.pin(); } catch (e) { /* 忽略 */ }
    return true;
  }

  onPlayerThrow() {
    const p = G.player, w = G.weapons;
    if (this.nades < 0) return;
    const g = this.grenadeMeshPool.find((x) => !x.active);
    if (!g) return;
    const cy = Math.cos(p.yaw), sy = Math.sin(p.yaw), cp = Math.cos(p.pitch), sp = Math.sin(p.pitch);
    const fx = -sy * cp, fy = sp, fz = -cy * cp;
    const rx = cy, rz = -sy;
    let sx = p.pos.x + rx * 0.26 + fx * 0.5, sy2 = p.pos.y + p.eyeHCur - 0.12, sz = p.pos.z + rz * 0.26 + fz * 0.5;
    sx = clamp(sx, -58, 58); sz = clamp(sz, -58, 58);
    g.active = true; g.mesh.visible = true; g.mesh.position.set(sx, Math.max(sy2, groundY(sx, sz) + 0.15), sz);
    const pw = 1.0;
    g.vx = fx * 15.5 + rx * 2.4 + p.vel.x * 0.45;
    g.vy = fy * 15.5 + 3.6 + Math.max(0, p.vel.y) * 0.3;
    g.vz = fz * 15.5 + rz * 2.4 + p.vel.z * 0.45;
    g.fuse = 2.4; g.restT = 0; g.trailT = 0; g.spin = 1; g.bounced = false;
    g.mesh.rotation.set(rand(0, 3), rand(0, 3), rand(0, 3));
    // 告知附近敌人躲避
    try { G.enemies.alertGrenade(sx + g.vx * 0.35, sz + g.vz * 0.35); } catch (e) { /* 忽略 */ }
  }

  enemyThrowGrenade(e) {
    if (!e || e.dead) return;
    const slot = this.enemyGrenadePool.find((x) => !x.active);
    if (!slot) return;
    const p = G.player;
    const dx = p.pos.x - e.pos.x, dz = p.pos.z - e.pos.z, dist = Math.hypot(dx, dz);
    // 抛物线飞行时间更长 → 水平速度更低，落地后滚动距离短（否则会滚过玩家头顶飞到身后）
    const flight = clamp(dist * 0.075, 0.7, 2.1);
    const gx = p.pos.x + p.vel.x * flight * 0.5 + rand(-1.2, 1.2);
    const gz = p.pos.z + p.vel.z * flight * 0.5 + rand(-1.2, 1.2);
    const sx = e.pos.x, sy = e.pos.y + 1.75 * (e.type.scale || 1), sz = e.pos.z;
    const g = 16;
    slot.active = true; slot.mesh.visible = true; slot.mesh.position.set(sx, sy, sz);
    slot.vx = (gx - sx) / flight; slot.vz = (gz - sz) / flight;
    slot.vy = ((groundY(gx, gz) + 0.2 - sy) + 0.5 * g * flight * flight) / flight;
    slot.fuse = 2.4; slot.restT = 0; slot.trailT = 0; slot.spin = 1;
    slot.mesh.rotation.set(rand(0, 3), rand(0, 3), rand(0, 3));
    try { G.audio.pin && G.audio.pin(); } catch (err) { /* 忽略 */ }
  }

  updateGrenades(dt) {
    const p = G.player; let warn = false;
    let nearest = 99;
    for (const g of this.grenades) {
      if (!g.active) continue;
      g.fuse -= dt;
      const pos = g.mesh.position;
      // 拖尾（轻微烟点）
      g.trailT -= dt;
      if (g.trailT <= 0 && Math.hypot(g.vx, g.vy, g.vz) > 2) { g.trailT = 0.07; if (G.fx && G.fx.pSmoke) G.fx.pSmoke.spawn({ x: pos.x, y: pos.y, z: pos.z, vx: 0, vy: 0.3, vz: 0, life: 0.55, s0: 0.05, s1: 0.22, c0: [0.55, 0.55, 0.55, 0.16], c1: [0.5, 0.5, 0.5, 0], gravity: -0.2, drag: 1.5, wind: 0.4 }); }
      // 子步进：防止高速穿墙
      const speed = Math.hypot(g.vx, g.vy, g.vz);
      const steps = speed > 9 ? 3 : speed > 4 ? 2 : 1;
      const h = dt / steps;
      for (let s = 0; s < steps; s++) this.stepGrenade(g, h);
      // 自转
      const sp2 = Math.hypot(g.vx, g.vz);
      g.mesh.rotation.x += sp2 * dt * 2.2; g.mesh.rotation.z += g.vy * dt * 1.4;
      // 限制在地图内
      pos.x = clamp(pos.x, -60, 60); pos.z = clamp(pos.z, -60, 60);
      // HUD 手雷警示
      const d = Math.hypot(pos.x - p.pos.x, pos.z - p.pos.z);
      if (d < 8.2 && g.fuse > 0) { warn = true; if (d < nearest) nearest = d; }
      if (g.fuse <= 0) this.explodeGrenade(g);
    }
    if (warn !== this.grenadeWarnOn) { this.grenadeWarnOn = warn; this.hud.setGrenadeWarn(warn); }
  }

  stepGrenade(g, dt) {
    const pos = g.mesh.position, rad = 0.075;
    g.vy -= 17.5 * dt;
    if (g.vy < -32) g.vy = -32;
    // 位移扫掠：与碰撞盒求交，命中则反弹
    const dx = g.vx * dt, dy = g.vy * dt, dz = g.vz * dt;
    const d = Math.hypot(dx, dy, dz);
    let hit = null;
    if (d > 1e-5) {
      hit = raycastAll(pos.x, pos.y, pos.z, dx / d, dy / d, dz / d, d + rad + 0.02, { skipGround: true });
    }
    if (hit && hit.t <= d + rad) {
      const travel = Math.max(0, hit.t - rad);
      pos.x += (dx / d) * travel; pos.y += (dy / d) * travel; pos.z += (dz / d) * travel;
      const vn = g.vx * hit.nx + g.vy * hit.ny + g.vz * hit.nz;
      if (vn < 0) {
        // 敌方手雷落地后更「死」：反弹弱、摩擦大，停在玩家脚边而不是一路滚走
        const isEnemyNade = g.owner === 'enemy';
        const e = isEnemyNade ? 0.18 : 0.42;
        g.vx -= (1 + e) * vn * hit.nx; g.vy -= (1 + e) * vn * hit.ny; g.vz -= (1 + e) * vn * hit.nz;
        // 切向摩擦
        const tf = isEnemyNade ? 0.55 : 0.82;
        g.vx *= tf; g.vy *= 0.9; g.vz *= tf;
        if (-vn > 0.9) {
          try { G.audio.bounce(pos.x, pos.y, pos.z, clamp(-vn / 12, 0.15, 1)); } catch (err) { /* 忽略 */ }
          if (G.fx && G.fx.hitEffect && -vn > 2.5) G.fx.hitEffect(hit.surface || 'concrete', pos.x - hit.nx * rad, pos.y - hit.ny * rad, pos.z - hit.nz * rad, hit.nx, hit.ny, hit.nz, hit.nx, hit.ny, hit.nz, { small: true, noDecal: true });
        }
      }
    } else {
      pos.x += dx; pos.y += dy; pos.z += dz;
    }
    // 地面 / 平台顶面：向下探测
    const gh = raycastAll(pos.x, pos.y + 0.05, pos.z, 0, -1, 0, 0.5, {});
    if (gh) {
      const gap = pos.y - gh.y;
      if (gap < rad) {
        pos.y = gh.y + rad;
        if (g.vy < -0.85) {
          const str = -g.vy; const isEnemyNade = g.owner === 'enemy';
          g.vy = -g.vy * (isEnemyNade ? 0.2 : 0.38);
          const gf = isEnemyNade ? 0.45 : 0.72;
          g.vx *= gf; g.vz *= gf;
          try { G.audio.bounce(pos.x, pos.y, pos.z, clamp(str / 10, 0.12, 1)); } catch (err) { /* 忽略 */ }
        } else {
          g.vy = 0;
          // 滚动阻力
          const dampK = Math.exp(-(hit ? 5.5 : (g.owner === 'enemy' ? 5.0 : 2.6)) * dt);
          g.vx *= dampK; g.vz *= dampK;
          if (Math.hypot(g.vx, g.vz) < 0.12) { g.vx = 0; g.vz = 0; }
        }
      }
    }
  }

  explodeGrenade(g) {
    if (!g.active) return;
    g.active = false; g.mesh.visible = false;
    const pos = g.mesh.position;
    const x = pos.x, z = pos.z, y = Math.max(groundY(x, z) + 0.22, pos.y);
    G.fx.explosion(x, y, z, 1.02);
    try { G.audio.explosion(x, y, z, false); } catch (e) { /* 忽略 */ }
    G.enemies.explodeAt(x, y + 0.3, z, 8.6, 160, '手雷');
    this.chainDrumsFrom(x, y, z, 8.2);
    this.damagePlayerExplosion(x, y + 0.2, z, 8.4, 92, '手雷');
    const p = G.player; if (p.alive) { const d = Math.hypot(p.pos.x - x, p.pos.z - z); p.addShake(clamp01(1 - d / 26) * 0.7); }
    this.flashVis = Math.min(1, this.flashVis + 0.08 * clamp01(1 - Math.hypot(p.pos.x - x, p.pos.z - z) / 18));
  }

  chainDrumsFrom(x, y, z, radius) {
    for (const o of G.drums) {
      if (!o.alive || o.fuse >= 0) continue;
      const dist = Math.hypot(o.x - x, (o.y + 0.45) - y, o.z - z);
      if (dist < radius) { o.hp = 0; o.fuse = rand(0.12, 0.34) + dist * 0.02; }
    }
  }

  /* ================= 炮火覆盖（7 连杀奖励） ================= */
  startArtillery() {
    const a = this.artillery, enemies = G.enemies.aliveList();
    const count = 14;
    a.active = true; a.shells.length = 0; a.count = 0; a.t = 0;
    a.warnDur = 2.0;
    a.total = a.warnDur + count * 0.6 + 1.4;
    for (let i = 0; i < count; i++) {
      let tx, tz;
      if (enemies.length > 0 && i % 3 !== 2) {
        const e = enemies[Math.floor(Math.random() * enemies.length)];
        tx = clamp(e.pos.x + rand(-4.5, 4.5), -55, 55); tz = clamp(e.pos.z + rand(-4.5, 4.5), -55, 55);
      } else if (enemies.length > 0) {
        const e = enemies[Math.floor(Math.random() * enemies.length)];
        tx = clamp(e.pos.x + rand(-7, 7), -55, 55); tz = clamp(e.pos.z + rand(-7, 7), -55, 55);
      } else {
        tx = clamp(G.player.pos.x + rand(-10, 10), -55, 55); tz = clamp(G.player.pos.z + rand(-10, 10), -55, 55);
      }
      // 第一轮故意撒得开一点
      if (i === 0) { tx = clamp((enemies[0] ? enemies[0].pos.x : G.player.pos.x) + rand(-3, 3), -55, 55); tz = clamp((enemies[0] ? enemies[0].pos.z : G.player.pos.z) + rand(-3, 3), -55, 55); }
      a.shells.push({ tx, tz, ty: groundY(tx, tz), tImpact: a.warnDur + i * 0.6 + rand(0, 0.12), state: 0, warned: false, fired: false, sx: 0, sy: 0, sz: 0 });
    }
    // 警报：呼啸声 + 无线电提示
    try { G.audio.whistle(a.warnDur); } catch (e) { /* 忽略 */ }
    this.hud.showStreak('炮火覆盖已呼叫', '注意弹着点 · 远离炸区', 2.2);
  }

  updateArtillery(dt) {
    const a = this.artillery;
    if (!a.active) return;
    a.t += dt;
    const p = G.player;
    for (const sh of a.shells) {
      // 预警圈 + 来袭炮弹
      if (!sh.warned && a.t >= sh.tImpact - 1.05) {
        sh.warned = true;
        // 落点警戒圈
        try { G.fx.spawnRing(sh.tx, sh.ty + 0.12, sh.tz, 0.5, 4.8, 1.0, [1.0, 0.32, 0.14]); } catch (e) { /* 忽略 */ }
      }
      if (!sh.fired && a.t >= sh.tImpact - 0.62) {
        sh.fired = true;
        const ox = sh.tx + rand(-9, 9), oz = sh.tz + rand(-9, 9);
        sh.sx = ox; sh.sy = 150; sh.sz = oz;
        const dx = sh.tx - ox, dy = sh.ty - sh.sy, dz = sh.tz - oz;
        const len = Math.hypot(dx, dy, dz);
        try { G.fx.spawnTracer(ox, sh.sy, oz, sh.tx, sh.ty, sh.tz, { trail: 7.5, speed: len / 0.62, width: 0.14, opacity: 0.5, color: [0.85, 0.55, 0.3] }); } catch (e) { /* 忽略 */ }
        try { G.audio.whistle(0.62); } catch (e) { /* 忽略 */ }
      }
      if (!sh.exploded && a.t >= sh.tImpact) {
        sh.exploded = true; a.count++;
        const x = sh.tx, y = groundY(x, sh.tz) + 0.3, z = sh.tz;
        try { G.fx.explosion(x, y, z, 1.38); } catch (e) { /* 忽略 */ }
        try { G.audio.explosion(x, y, z, true); } catch (e) { /* 忽略 */ }
        try { G.enemies.explodeAt(x, y + 0.3, z, 8.4, 230, '炮火覆盖'); } catch (e) { /* 忽略 */ }
        this.chainDrumsFrom(x, y, z, 8.0);
        this.damagePlayerExplosion(x, y + 0.25, z, 7.8, 82, '炮火覆盖');
        if (p.alive) { const d = Math.hypot(p.pos.x - x, p.pos.z - z); p.addShake(clamp01(1 - d / 34) * 0.85); }
        this.flashVis = Math.min(1, this.flashVis + 0.07 * clamp01(1 - Math.hypot(p.pos.x - x, p.pos.z - z) / 22));
      }
    }
    this.hud.setArtillery(true, clamp01(a.t / Math.max(0.01, a.total)));
    if (a.t >= a.total) { a.active = false; a.shells.length = 0; this.hud.setArtillery(false, 0); }
  }
}

/* ============================================================
   15 · 启动入口
   ============================================================ */
const game = new Game();
game.G = G;
window.__IRON_DUSK__ = () => game; // 调试探针（不影响玩家）
window.__IRON_DUSK_G__ = () => G; // 调试探针：访问当前武器 / 玩家 / 特效状态
// 非桌面设备（触屏 / 窄屏）只显示「请使用电脑键鼠游玩」，不启动 WebGL；回到桌面尺寸后再启动
if (typeof window.__IRON_DUSK_DESKTOP__ === 'function' && !window.__IRON_DUSK_DESKTOP__()) {
  const mq = window.matchMedia('(pointer: coarse), (max-width: 720px)');
  const onChange = () => { if (!mq.matches) { mq.removeEventListener('change', onChange); game.boot(); } };
  mq.addEventListener('change', onChange);
} else {
  game.boot();
}
