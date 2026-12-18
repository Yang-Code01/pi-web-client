/* ============================================================
   07 · 粒子特效：实例化公告板粒子 / 贴花池 / 曳光弹 / 枪口火光 /
        燃烧点 / 爆炸 / 冲击波 / 尘埃及灰烬
   ============================================================ */

function fxCanvas(size, draw) {
  const c = document.createElement('canvas'); c.width = c.height = size;
  const g = c.getContext('2d'); draw(g, size);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.needsUpdate = true;
  return t;
}
function makeFxTextures() {
  const soft = fxCanvas(64, (g, s) => {
    const gr = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.35, 'rgba(255,255,255,.75)'); gr.addColorStop(0.7, 'rgba(255,255,255,.22)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr; g.fillRect(0, 0, s, s);
  });
  const smoke = fxCanvas(128, (g, s) => {
    const rng = mulberry(991);
    g.clearRect(0, 0, s, s);
    for (let i = 0; i < 46; i++) {
      const x = s / 2 + (rng() - 0.5) * s * 0.52, y = s / 2 + (rng() - 0.5) * s * 0.52, r = s * (0.1 + rng() * 0.2);
      const gr = g.createRadialGradient(x, y, 0, x, y, r);
      const a = 0.1 + rng() * 0.16;
      gr.addColorStop(0, `rgba(255,255,255,${a})`); gr.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = gr; g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill();
    }
    // 边缘收拢，避免方形轮廓
    const m = g.createRadialGradient(s / 2, s / 2, s * 0.28, s / 2, s / 2, s * 0.5);
    m.addColorStop(0, 'rgba(0,0,0,0)'); m.addColorStop(1, 'rgba(0,0,0,1)');
    g.globalCompositeOperation = 'destination-out'; g.fillStyle = m; g.fillRect(0, 0, s, s);
  });
  const star = fxCanvas(128, (g, s) => {
    g.translate(s / 2, s / 2);
    const gr = g.createRadialGradient(0, 0, 0, 0, 0, s * 0.22);
    gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.5, 'rgba(255,240,210,.8)'); gr.addColorStop(1, 'rgba(255,200,120,0)');
    g.fillStyle = gr; g.beginPath(); g.arc(0, 0, s * 0.24, 0, TAU); g.fill();
    const rng = mulberry(313);
    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * TAU + (rng() - 0.5) * 0.3, len = s * (0.28 + rng() * 0.2), w = 0.06 + rng() * 0.05;
      g.save(); g.rotate(a);
      const lg = g.createLinearGradient(0, 0, len, 0);
      lg.addColorStop(0, 'rgba(255,245,220,.95)'); lg.addColorStop(0.5, 'rgba(255,200,120,.45)'); lg.addColorStop(1, 'rgba(255,150,60,0)');
      g.fillStyle = lg; g.beginPath(); g.moveTo(0, -len * w); g.lineTo(len, 0); g.lineTo(0, len * w); g.closePath(); g.fill();
      g.restore();
    }
  });
  const ring = fxCanvas(256, (g, s) => {
    const gr = g.createRadialGradient(s / 2, s / 2, s * 0.3, s / 2, s / 2, s / 2);
    gr.addColorStop(0, 'rgba(255,255,255,0)'); gr.addColorStop(0.62, 'rgba(255,255,255,0)'); gr.addColorStop(0.8, 'rgba(255,255,255,.85)'); gr.addColorStop(0.92, 'rgba(255,255,255,.25)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr; g.fillRect(0, 0, s, s);
  });
  const hole = fxCanvas(256, (g, s) => {
    const rng = mulberry(77); const cx = s / 2, cy = s / 2;
    g.clearRect(0, 0, s, s);
    // 崩裂的浅色边缘
    const rim = g.createRadialGradient(cx, cy, s * 0.1, cx, cy, s * 0.42);
    rim.addColorStop(0, 'rgba(40,36,32,.9)'); rim.addColorStop(0.45, 'rgba(90,84,76,.55)'); rim.addColorStop(0.8, 'rgba(150,142,130,.25)'); rim.addColorStop(1, 'rgba(150,142,130,0)');
    g.fillStyle = rim; g.beginPath(); g.arc(cx, cy, s * 0.42, 0, TAU); g.fill();
    // 放射状裂纹
    g.strokeStyle = 'rgba(18,15,13,.85)'; g.lineCap = 'round';
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * TAU + (rng() - 0.5) * 0.5, len = s * (0.16 + rng() * 0.26);
      g.lineWidth = 1 + rng() * 2.4; g.beginPath(); g.moveTo(cx, cy);
      g.lineTo(cx + Math.cos(a) * len * 0.55 + (rng() - 0.5) * 8, cy + Math.sin(a) * len * 0.55 + (rng() - 0.5) * 8);
      g.lineTo(cx + Math.cos(a + (rng() - 0.5) * 0.4) * len, cy + Math.sin(a + (rng() - 0.5) * 0.4) * len); g.stroke();
    }
    // 中心弹孔
    const cg = g.createRadialGradient(cx, cy, 0, cx, cy, s * 0.13);
    cg.addColorStop(0, 'rgba(0,0,0,1)'); cg.addColorStop(0.65, 'rgba(8,7,6,.98)'); cg.addColorStop(1, 'rgba(30,26,22,.85)');
    g.fillStyle = cg; g.beginPath(); g.arc(cx, cy, s * 0.13, 0, TAU); g.fill();
  });
  const scorch = fxCanvas(256, (g, s) => {
    const rng = mulberry(55); const cx = s / 2, cy = s / 2;
    g.clearRect(0, 0, s, s);
    for (let i = 0; i < 26; i++) {
      const a = rng() * TAU, d = rng() * s * 0.22, x = cx + Math.cos(a) * d, y = cy + Math.sin(a) * d, r = s * (0.14 + rng() * 0.22);
      const gr = g.createRadialGradient(x, y, 0, x, y, r);
      gr.addColorStop(0, 'rgba(8,7,6,.62)'); gr.addColorStop(0.6, 'rgba(14,12,10,.36)'); gr.addColorStop(1, 'rgba(20,18,15,0)');
      g.fillStyle = gr; g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill();
    }
    // 迸射线
    g.strokeStyle = 'rgba(10,9,8,.5)'; g.lineCap = 'round';
    for (let i = 0; i < 30; i++) {
      const a = (i / 30) * TAU + (rng() - 0.5) * 0.3, len = s * (0.25 + rng() * 0.23);
      g.lineWidth = 1 + rng() * 3; g.beginPath(); g.moveTo(cx + Math.cos(a) * s * 0.16, cy + Math.sin(a) * s * 0.16); g.lineTo(cx + Math.cos(a) * len, cy + Math.sin(a) * len); g.stroke();
    }
  });
  return { soft, smoke, star, ring, hole, scorch };
}

/* 粒子公告板顶点着色器：实例化位置 / 颜色 / 尺寸与旋转 */
const FX_PARTICLE_VS = `
attribute vec3 iPos; attribute vec4 iColor; attribute vec2 iSize;
varying vec2 vUv; varying vec4 vColor; varying float vFogDepth;
void main() {
  vUv = uv; vColor = iColor;
  vec4 mv = modelViewMatrix * vec4(iPos, 1.0);
  float c = cos(iSize.y), s = sin(iSize.y);
  vec2 p = position.xy * iSize.x;
  mv.xy += vec2(p.x * c - p.y * s, p.x * s + p.y * c);
  vFogDepth = -mv.z;
  gl_Position = projectionMatrix * mv;
}`;
const FX_PARTICLE_FS = `
uniform sampler2D uMap; uniform vec3 uFogColor; uniform float uFogDensity; uniform float uOpacity;
varying vec2 vUv; varying vec4 vColor; varying float vFogDepth;
void main() {
  vec4 t = texture2D(uMap, vUv);
  vec4 c = vColor * t;
  if (c.a < 0.004) discard;
  float f = 1.0 - exp(-uFogDensity * uFogDensity * vFogDepth * vFogDepth);
  #ifdef ADDITIVE
    c.rgb *= (1.0 - f) * uOpacity;
  #else
    c.rgb = mix(c.rgb, uFogColor, f); c.a *= uOpacity;
  #endif
  gl_FragColor = c;
}`;

class ParticleSystem {
  constructor(max, material) {
    this.max = max; this.parts = []; this.free = [];
    for (let i = 0; i < max; i++) { const p = { alive: false }; this.parts.push(p); this.free.push(p); }
    const base = new THREE.PlaneGeometry(1, 1);
    const g = new THREE.InstancedBufferGeometry();
    g.index = base.index;
    g.setAttribute('position', base.getAttribute('position'));
    g.setAttribute('uv', base.getAttribute('uv'));
    this.aPos = new THREE.InstancedBufferAttribute(new Float32Array(max * 3), 3);
    this.aColor = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4);
    this.aSize = new THREE.InstancedBufferAttribute(new Float32Array(max * 2), 2);
    this.aPos.setUsage(THREE.DynamicDrawUsage); this.aColor.setUsage(THREE.DynamicDrawUsage); this.aSize.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('iPos', this.aPos); g.setAttribute('iColor', this.aColor); g.setAttribute('iSize', this.aSize);
    g.instanceCount = 0;
    this.geo = g;
    this.mesh = new THREE.Mesh(g, material);
    this.mesh.frustumCulled = false; this.mesh.renderOrder = 4;
    this.material = material;
  }
  spawn(o) {
    const p = this.free.pop(); if (!p) return null;
    p.alive = true; p.age = 0;
    p.x = o.x; p.y = o.y; p.z = o.z; p.vx = o.vx || 0; p.vy = o.vy || 0; p.vz = o.vz || 0;
    p.life = o.life; p.s0 = o.s0; p.s1 = o.s1 ?? o.s0; p.ease = o.ease ?? 1;
    const c0 = o.c0, c1 = o.c1 || c0;
    p.r0 = c0[0]; p.g0 = c0[1]; p.b0 = c0[2]; p.a0 = c0[3] ?? 1;
    p.r1 = c1[0]; p.g1 = c1[1]; p.b1 = c1[2]; p.a1 = c1[3] ?? 0;
    p.rot = o.rot ?? (Math.random() * TAU); p.vr = o.vr ?? 0; p.drag = o.drag ?? 0; p.grav = o.grav ?? 0; p.wind = o.wind ?? 0;
    return p;
  }
  update(dt, wind) {
    const pos = this.aPos.array, col = this.aColor.array, siz = this.aSize.array;
    let n = 0; const parts = this.parts;
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i]; if (!p.alive) continue;
      p.age += dt;
      if (p.age >= p.life) { p.alive = false; this.free.push(p); continue; }
      const dr = Math.exp(-p.drag * dt);
      p.vx = p.vx * dr + wind.x * p.wind * dt * 1.2;
      p.vy = p.vy * dr + (p.grav + wind.y * p.wind) * dt;
      p.vz = p.vz * dr + wind.z * p.wind * dt * 1.2;
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
      const t = p.age / p.life;
      const tt = p.ease === 1 ? t : Math.pow(t, p.ease);
      const s = p.s0 + (p.s1 - p.s0) * tt;
      pos[n * 3] = p.x; pos[n * 3 + 1] = p.y; pos[n * 3 + 2] = p.z;
      col[n * 4] = p.r0 + (p.r1 - p.r0) * t; col[n * 4 + 1] = p.g0 + (p.g1 - p.g0) * t; col[n * 4 + 2] = p.b0 + (p.b1 - p.b0) * t; col[n * 4 + 3] = p.a0 + (p.a1 - p.a0) * t;
      siz[n * 2] = s; siz[n * 2 + 1] = p.rot + p.vr * p.age;
      n++;
    }
    this.geo.instanceCount = n;
    this.aPos.needsUpdate = true; this.aColor.needsUpdate = true; this.aSize.needsUpdate = true;
    this.aliveCount = n;
  }
  clear() { for (const p of this.parts) if (p.alive) { p.alive = false; this.free.push(p); } this.geo.instanceCount = 0; }
}

/* 贴花池（InstancedMesh 环形复用） */
class DecalPool {
  constructor(scene, tex, max, opts = {}) {
    this.max = max; this.cursor = 0; this.count = 0;
    const mat = new THREE.MeshStandardMaterial({
      map: tex, transparent: true, depthWrite: false, roughness: 0.95, metalness: 0.0,
      polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4, opacity: opts.opacity ?? 0.92,
    });
    this.mat = mat;
    const geo = new THREE.PlaneGeometry(1, 1);
    this.mesh = new THREE.InstancedMesh(geo, mat, max);
    this.mesh.frustumCulled = false; this.mesh.renderOrder = 2; this.mesh.receiveShadow = true;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const zero = new THREE.Matrix4().makeScale(0, 0, 0);
    for (let i = 0; i < max; i++) this.mesh.setMatrixAt(i, zero);
    this.mesh.instanceMatrix.needsUpdate = true;
    scene.add(this.mesh);
    this._m = new THREE.Matrix4(); this._q = new THREE.Quaternion(); this._p = new THREE.Vector3(); this._s = new THREE.Vector3();
    this._z = new THREE.Vector3(0, 0, 1); this._n = new THREE.Vector3(); this._up = new THREE.Vector3(0, 1, 0);
  }
  add(x, y, z, nx, ny, nz, size, spin = 0) {
    const i = this.cursor; this.cursor = (this.cursor + 1) % this.max; this.count = Math.min(this.max, this.count + 1);
    this._n.set(nx, ny, nz);
    this._q.setFromUnitVectors(this._z, this._n);
    if (spin) { const q2 = new THREE.Quaternion().setFromAxisAngle(this._z, spin); this._q.multiply(q2); }
    this._p.set(x + nx * 0.018, y + ny * 0.018, z + nz * 0.018);
    this._s.set(size, size, 1);
    this._m.compose(this._p, this._q, this._s);
    this.mesh.setMatrixAt(i, this._m);
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}

/* 曳光弹材质 */
const FX_TRACER_VS = `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`;
const FX_TRACER_FS = `uniform vec3 uColor; uniform float uOpacity; varying vec2 vUv;
void main(){
  float a = smoothstep(0.0, 0.2, vUv.y) * (1.0 - smoothstep(0.72, 1.0, vUv.y));
  float core = 1.0 - abs(vUv.x - 0.5) * 2.0;
  gl_FragColor = vec4(uColor * (0.5 + core * 1.5), a * uOpacity * smoothstep(0.0, 0.35, core));
}`;
const FX_SPRITE_VS = FX_TRACER_VS;
const FX_RING_FS = `uniform sampler2D uMap; uniform vec3 uColor; uniform float uOpacity; varying vec2 vUv;
void main(){ vec4 t = texture2D(uMap, vUv); gl_FragColor = vec4(uColor * t.a, t.a * uOpacity); }`;

class Effects {
  constructor(scene, camera) {
    this.scene = scene; this.camera = camera;
    this.time = 0;
    this.wind = new THREE.Vector3(0.9, 0, -0.55);
    this.gust = 0;
    this.tex = makeFxTextures();
    this.group = new THREE.Group(); this.group.name = 'fx'; scene.add(this.group);
    this.aoHidden = [this.group];
    const fogC = scene.fog ? scene.fog.color : new THREE.Color(0x8b7565);
    const fogD = scene.fog ? scene.fog.density : 0.0074;
    this.makeMaterials(fogC, fogD);
    // 粒子系统
    this.pAdd = new ParticleSystem(1700, this.matAdd);
    this.pSmoke = new ParticleSystem(1100, this.matSmoke);
    this.pAlpha = new ParticleSystem(700, this.matAlpha);
    this.group.add(this.pAdd.mesh, this.pSmoke.mesh, this.pAlpha.mesh);
    // 贴花池
    this.decalHole = new DecalPool(scene, this.tex.hole, 150);
    this.decalScorch = new DecalPool(scene, this.tex.scorch, 18, { opacity: 0.95 });
    this.aoHidden.push(this.decalHole.mesh, this.decalScorch.mesh);
    // 曳光弹池
    this.tracers = [];
    const tGeo = new THREE.BufferGeometry();
    tGeo.setAttribute('position', new THREE.Float32BufferAttribute([-0.5, 0, 0, 0.5, 0, 0, 0.5, 0, 1, -0.5, 0, 0, 0.5, 0, 1, -0.5, 0, 1], 3));
    tGeo.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1], 2));
    for (let i = 0; i < 64; i++) {
      const mat = new THREE.ShaderMaterial({
        uniforms: { uColor: { value: new THREE.Color(1.7, 1.2, 0.7) }, uOpacity: { value: 1 } },
        vertexShader: FX_TRACER_VS, fragmentShader: FX_TRACER_FS,
        transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(tGeo, mat); mesh.visible = false; mesh.frustumCulled = false; mesh.renderOrder = 6;
      this.group.add(mesh);
      this.tracers.push({ mesh, mat, active: false, from: new THREE.Vector3(), dir: new THREE.Vector3(), len: 0, dist: 0, trail: 5, speed: 280, width: 0.035, opacity: 1 });
    }
    // 火光 / 火花精灵池
    this.sprites = [];
    for (let i = 0; i < 16; i++) {
      const spr = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.tex.star, color: 0xffffff, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0 }));
      spr.visible = false; spr.renderOrder = 7; this.group.add(spr);
      this.sprites.push({ spr, life: 0, ttl: 0.05, size: 0.5, intensity: 1, kind: 'star' });
    }
    // 冲击波光环池
    this.rings = [];
    for (let i = 0; i < 4; i++) {
      const mat = new THREE.ShaderMaterial({
        uniforms: { uMap: { value: this.tex.ring }, uColor: { value: new THREE.Color(1.4, 0.95, 0.6) }, uOpacity: { value: 0 } },
        vertexShader: FX_TRACER_VS, fragmentShader: FX_RING_FS,
        transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
      mesh.rotation.x = -PI / 2; mesh.visible = false; mesh.renderOrder = 5; this.group.add(mesh);
      this.rings.push({ mesh, mat, life: 0, ttl: 0.5, maxR: 8 });
    }
    // 灯光池：火点 5 + 枪口 1 + 爆炸 1（数量固定，运行时只改强度）
    this.fireLights = []; this.freeFireLights = [];
    for (let i = 0; i < 5; i++) {
      const l = new THREE.PointLight(0xff7b2e, 0, 26, 2); l.position.set(0, -50, 0); scene.add(l);
      this.fireLights.push(l); this.freeFireLights.push(l);
    }
    this.muzzleLight = new THREE.PointLight(0xffc27a, 0, 18, 2); this.muzzleLight.position.set(0, -50, 0); scene.add(this.muzzleLight);
    this.boomLight = new THREE.PointLight(0xff9a4a, 0, 60, 2); this.boomLight.position.set(0, -50, 0); scene.add(this.boomLight);
    this.muzzleLightT = 0; this.boomLightT = 0; this.boomLightI = 0;
    this.fires = []; this.debris = []; this.smokeAcc = 0; this.moteAcc = 0; this.emberAcc = 0; this.ashAcc = 0;
    this.lastCamPos = new THREE.Vector3();
    this._v = new THREE.Vector3(); this._v2 = new THREE.Vector3(); this._q = new THREE.Quaternion(); this._m = new THREE.Matrix4();
    this._z = new THREE.Vector3(0, 0, 1); this._x = new THREE.Vector3(); this._y = new THREE.Vector3();
    // 路灯灯头发光体
    this.buildLampBulbs();
  }

  makeMaterials(fogC, fogD) {
    const mk = (map, additive, extra = '') => new THREE.ShaderMaterial({
      uniforms: { uMap: { value: map }, uFogColor: { value: fogC }, uFogDensity: { value: fogD }, uOpacity: { value: 1 } },
      defines: additive ? { ADDITIVE: 1 } : {},
      vertexShader: FX_PARTICLE_VS, fragmentShader: FX_PARTICLE_FS,
      transparent: true, depthWrite: false, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    this.matAdd = mk(this.tex.soft, true);
    this.matSmoke = mk(this.tex.smoke, false);
    this.matAlpha = mk(this.tex.soft, false);
  }

  buildLampBulbs() {
    const heads = G.lampHeads || [];
    const mat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.9, 1.15, 0.55), fog: true });
    this.lampMat = mat;
    const g = new RoundedBoxGeometry(0.42, 0.1, 0.24, 1, 0.03);
    const im = new THREE.InstancedMesh(g, mat, Math.max(1, heads.length));
    heads.forEach((h, i) => { im.setMatrixAt(i, new THREE.Matrix4().makeTranslation(h.x, h.y, h.z)); });
    im.count = heads.length; im.frustumCulled = false;
    this.group.add(im); this.lampMesh = im;
  }

  /* ---------- 燃烧点 ---------- */
  addFire(x, y, z, scale = 1, wantLight = true) {
    const f = { x, y, z, scale, light: null, acc: Math.random(), smAcc: Math.random(), emAcc: 0, seed: Math.random() * 100, crack: 0 };
    if (wantLight) { f.light = this.freeFireLights.pop() || null; if (f.light) { f.light.position.set(x, y + 0.7 * scale, z); f.light.intensity = 10; } }
    this.fires.push(f);
    return f;
  }

  /* ---------- 枪口火光 ---------- */
  muzzleFlash(x, y, z, dirx, diry, dirz, scale = 1, light = true) {
    const s = this.sprites.find((s) => s.life <= 0);
    if (s) {
      s.life = s.ttl = 0.05; s.kind = 'star';
      s.spr.material.map = this.tex.star; s.spr.material.needsUpdate = true;
      s.spr.position.set(x + dirx * 0.18, y + diry * 0.18, z + dirz * 0.18);
      s.size = rand(0.42, 0.68) * scale; s.intensity = rand(0.9, 1.3);
      s.spr.material.rotation = Math.random() * TAU;
      s.spr.material.color.setRGB(1.2 * s.intensity, 0.82 * s.intensity, 0.45 * s.intensity);
      s.spr.material.opacity = 1; s.spr.scale.set(s.size * 1.6, s.size * 1.6, 1); s.spr.visible = true;
    }
    if (light) { this.muzzleLight.position.set(x, y, z); this.muzzleLightT = 0.055; this.muzzleLight.userData = { i: 16 * scale }; }
  }

  /* 短促火花闪光（命中金属） */
  sparkFlash(x, y, z, size = 0.35, color = [1.5, 1.05, 0.5], ttl = 0.07) {
    const s = this.sprites.find((s) => s.life <= 0); if (!s) return;
    s.life = s.ttl = ttl; s.kind = 'star';
    s.spr.material.map = this.tex.star; s.spr.material.needsUpdate = true;
    s.spr.position.set(x, y, z); s.size = size; s.intensity = 1;
    s.spr.material.rotation = Math.random() * TAU;
    s.spr.material.color.setRGB(color[0], color[1], color[2]); s.spr.material.opacity = 1;
    s.spr.scale.set(size, size, 1); s.spr.visible = true;
  }

  /* ---------- 曳光弹 ---------- */
  spawnTracer(fx0, fy0, fz0, tx, ty, tz, opt = {}) {
    const t = this.tracers.find((t) => !t.active); if (!t) return;
    const dx = tx - fx0, dy = ty - fy0, dz = tz - fz0; const len = Math.hypot(dx, dy, dz);
    if (len < 1.5) return;
    t.active = true; t.from.set(fx0, fy0, fz0); t.dir.set(dx / len, dy / len, dz / len); t.len = len; t.dist = 0;
    t.trail = opt.trail ?? 6; t.speed = opt.speed ?? 300; t.width = opt.width ?? 0.03;
    t.opacity = opt.opacity ?? 1;
    const c = opt.color || [1.5, 1.1, 0.62];
    t.mat.uniforms.uColor.value.setRGB(c[0], c[1], c[2]); t.mat.uniforms.uOpacity.value = t.opacity;
    t.mesh.visible = true;
  }

  /* ---------- 命中特效（按材质） ---------- */
  hitEffect(surface, x, y, z, nx, ny, nz, dirx, diry, dirz, opt = {}) {
    const rx = () => nx * 0.5 + dirx * 0.5, ry2 = () => ny * 0.5 + diry * 0.5, rz = () => nz * 0.5 + dirz * 0.5;
    const add = this.pAdd, smoke = this.pSmoke, alpha = this.pAlpha;
    const rndDir = (s) => { const a = Math.random() * TAU, u = Math.random() * 2 - 1, w = Math.sqrt(1 - u * u); return [Math.cos(a) * w * s, u * s, Math.sin(a) * w * s]; };
    if (surface === 'metal') {
      this.sparkFlash(x + nx * 0.05, y + ny * 0.05, z + nz * 0.05, rand(0.26, 0.42), [1.6, 1.1, 0.55], 0.05);
      for (let i = 0; i < 9; i++) {
        const r = rndDir(rand(2.5, 8.5));
        add.spawn({ x, y, z, vx: rx() * 4 + r[0], vy: ry2() * 4 + r[1] + 1.2, vz: rz() * 4 + r[2], life: rand(0.18, 0.46), s0: 0.075, s1: 0.02, c0: [2.0, 1.3, 0.55, 0.95], c1: [1.2, 0.3, 0.05, 0], grav: -11, drag: 1.4 });
      }
      smoke.spawn({ x, y, z, vx: nx * 0.6, vy: ny * 0.6 + 0.3, vz: nz * 0.6, life: 0.5, s0: 0.14, s1: 0.45, c0: [0.35, 0.33, 0.3, 0.32], c1: [0.4, 0.38, 0.36, 0], wind: 0.5 });
      if (!opt.noDecal) this.decalHole.add(x, y, z, nx, ny, nz, rand(0.16, 0.24), Math.random() * TAU);
    } else if (surface === 'wood') {
      for (let i = 0; i < 8; i++) {
        const r = rndDir(rand(1.5, 4.2));
        alpha.spawn({ x, y, z, vx: rx() * 2 + r[0], vy: ry2() * 2 + r[1] + 1, vz: rz() * 2 + r[2], life: rand(0.35, 0.7), s0: rand(0.04, 0.085), s1: 0.03, c0: [0.62, 0.46, 0.27, 1], c1: [0.42, 0.3, 0.17, 0], grav: -10, drag: 0.6, rot: Math.random() * TAU, vr: rand(-8, 8) });
      }
      for (let i = 0; i < 3; i++) smoke.spawn({ x, y, z, vx: nx * rand(0.4, 1.4) + rand(-0.3, 0.3), vy: rand(0.2, 0.9), vz: nz * rand(0.4, 1.4) + rand(-0.3, 0.3), life: rand(0.5, 0.9), s0: 0.2, s1: 0.75, c0: [0.52, 0.45, 0.34, 0.35], c1: [0.55, 0.5, 0.42, 0], wind: 0.7, ease: 0.6 });
      if (!opt.noDecal) this.decalHole.add(x, y, z, nx, ny, nz, rand(0.15, 0.22), Math.random() * TAU);
    } else if (surface === 'dirt' || surface === 'sand' || surface === 'asphalt') {
      const col = surface === 'sand' ? [0.62, 0.53, 0.37] : surface === 'asphalt' ? [0.24, 0.23, 0.22] : [0.4, 0.33, 0.24];
      for (let i = 0; i < 7; i++) {
        const r = rndDir(rand(1.2, 3.8));
        alpha.spawn({ x, y, z, vx: rx() * 2.2 + r[0], vy: ry2() * 2.2 + r[1] + 1.4, vz: rz() * 2.2 + r[2], life: rand(0.35, 0.65), s0: rand(0.05, 0.1), s1: 0.03, c0: [col[0] * 0.8, col[1] * 0.8, col[2] * 0.8, 1], c1: [col[0] * 0.7, col[1] * 0.7, col[2] * 0.7, 0], grav: -10, drag: 0.8 });
      }
      for (let i = 0; i < 5; i++) smoke.spawn({ x, y, z, vx: nx * rand(0.5, 1.6) + rand(-0.5, 0.5), vy: rand(0.5, 1.6), vz: nz * rand(0.5, 1.6) + rand(-0.5, 0.5), life: rand(0.6, 1.1), s0: 0.22, s1: 1.0, c0: [col[0], col[1], col[2], 0.45], c1: [col[0], col[1], col[2], 0], wind: 0.7, ease: 0.6 });
      if (!opt.noDecal) this.decalHole.add(x, y, z, nx, ny, nz, rand(0.2, 0.3), Math.random() * TAU);
    } else if (surface === 'flesh' || surface === 'blood') {
      for (let i = 0; i < 11; i++) {
        const r = rndDir(rand(0.8, 3.4));
        alpha.spawn({ x, y, z, vx: dirx * rand(1, 3.5) + r[0], vy: diry * 1.5 + r[1] + 0.8, vz: dirz * rand(1, 3.5) + r[2], life: rand(0.28, 0.5), s0: rand(0.05, 0.12), s1: 0.04, c0: [0.42, 0.02, 0.02, 0.95], c1: [0.25, 0.01, 0.01, 0], grav: -8, drag: 1.2 });
      }
      for (let i = 0; i < 4; i++) smoke.spawn({ x, y, z, vx: dirx * rand(0.5, 1.5) + rand(-0.4, 0.4), vy: rand(0.1, 0.6), vz: dirz * rand(0.5, 1.5) + rand(-0.4, 0.4), life: rand(0.35, 0.6), s0: 0.16, s1: 0.6, c0: [0.35, 0.04, 0.04, 0.5], c1: [0.25, 0.03, 0.03, 0], ease: 0.6, wind: 0.3 });
    } else if (surface === 'glass') {
      this.sparkFlash(x, y, z, 0.22, [1.2, 1.3, 1.45], 0.05);
      for (let i = 0; i < 8; i++) {
        const r = rndDir(rand(1.5, 4.5));
        add.spawn({ x, y, z, vx: rx() * 2 + r[0], vy: ry2() * 2 + r[1] + 0.8, vz: rz() * 2 + r[2], life: rand(0.3, 0.55), s0: 0.035, s1: 0.015, c0: [1.1, 1.25, 1.4, 0.8], c1: [0.7, 0.85, 1.0, 0], grav: -9, drag: 0.7 });
      }
      if (!opt.noDecal) this.decalHole.add(x, y, z, nx, ny, nz, rand(0.14, 0.2), Math.random() * TAU);
    } else { // 混凝土 / 砖石 / 金属锈蚀面
      const col = surface === 'brick' ? [0.46, 0.27, 0.2] : surface === 'metal' ? [0.3, 0.3, 0.3] : [0.52, 0.5, 0.46];
      for (let i = 0; i < 8; i++) {
        const r = rndDir(rand(1.4, 4.4));
        alpha.spawn({ x, y, z, vx: rx() * 2.4 + r[0], vy: ry2() * 2.4 + r[1] + 1.0, vz: rz() * 2.4 + r[2], life: rand(0.4, 0.85), s0: rand(0.045, 0.11), s1: 0.03, c0: [col[0], col[1], col[2], 1], c1: [col[0] * 0.8, col[1] * 0.8, col[2] * 0.8, 0], grav: -11, drag: 0.5 });
      }
      for (let i = 0; i < 5; i++) smoke.spawn({ x, y, z, vx: nx * rand(0.6, 1.8) + rand(-0.4, 0.4), vy: rand(0.3, 1.1), vz: nz * rand(0.6, 1.8) + rand(-0.4, 0.4), life: rand(0.7, 1.3), s0: 0.25, s1: 1.15, c0: [col[0] * 1.05, col[1] * 1.05, col[2] * 1.05, 0.5], c1: [col[0], col[1], col[2], 0], wind: 0.8, ease: 0.55 });
      if (!opt.noDecal) this.decalHole.add(x, y, z, nx, ny, nz, rand(0.2, 0.34), Math.random() * TAU);
    }
  }

  /* ---------- 爆炸（纯视觉；伤害与镜头震动由 Game 处理） ---------- */
  explosion(x, y, z, scale = 1) {
    const gy = groundY(x, z);
    const gy0 = Math.max(gy, y - 0.9 * scale);
    // 火球（加性，控制亮度与数量，避免过曝）
    for (let i = 0; i < 30; i++) {
      const a = Math.random() * TAU, u = Math.random() * 0.9, s = Math.sqrt(1 - u * u) * rand(1.5, 7.5) * scale;
      const b = rand(0.4, 3.2) * scale;
      this.pAdd.spawn({
        x: x + rand(-0.4, 0.4), y: y + rand(-0.1, 0.8) * scale, z: z + rand(-0.4, 0.4),
        vx: Math.cos(a) * s, vy: u * s + b, vz: Math.sin(a) * s,
        life: rand(0.32, 0.72), s0: rand(1.1, 2.3) * scale, s1: rand(0.6, 1.4) * scale, ease: 0.7,
        c0: [1.15, 0.62, 0.22, 0.75], c1: [0.5, 0.08, 0.02, 0], drag: 2.6, grav: 1.5, wind: 0.2,
      });
    }
    // 核心闪光
    this.sparkFlash(x, y + 0.8 * scale, z, 3.6 * scale, [1.15, 0.8, 0.45], 0.13);
    // 火花
    for (let i = 0; i < 34; i++) {
      const a = Math.random() * TAU, el = rand(-0.1, 1.2), sp = rand(7, 24) * Math.sqrt(scale);
      this.pAdd.spawn({ x, y: y + 0.4, z, vx: Math.cos(a) * Math.cos(el) * sp, vy: Math.sin(el) * sp + 3, vz: Math.sin(a) * Math.cos(el) * sp, life: rand(0.45, 1.15), s0: rand(0.07, 0.13), s1: 0.02, c0: [1.7, 1.1, 0.45, 0.9], c1: [1.0, 0.25, 0.04, 0], grav: -10, drag: 0.7 });
    }
    // 浓黑烟柱（上升、受风）
    for (let i = 0; i < 20; i++) {
      this.pSmoke.spawn({
        x: x + rand(-0.9, 0.9) * scale, y: y + rand(0.2, 1.6) * scale, z: z + rand(-0.9, 0.9) * scale,
        vx: rand(-1.6, 1.6), vy: rand(2.4, 5.6) * Math.sqrt(scale), vz: rand(-1.6, 1.6),
        life: rand(2.6, 4.8), s0: rand(1.4, 2.2) * scale, s1: rand(4.8, 7.5) * scale, ease: 0.55,
        c0: [0.035, 0.03, 0.028, 0.62], c1: [0.16, 0.15, 0.14, 0], drag: 1.0, grav: 1.1, wind: 1.15, vr: rand(-0.3, 0.3),
      });
    }
    // 地面扬尘环
    for (let i = 0; i < 30; i++) {
      const a = (i / 30) * TAU + rand(-0.1, 0.1), sp = rand(5.5, 10.5) * scale;
      this.pSmoke.spawn({
        x: x + Math.cos(a) * 0.7 * scale, y: gy0 + rand(0.15, 0.5), z: z + Math.sin(a) * 0.7 * scale,
        vx: Math.cos(a) * sp, vy: rand(0.3, 1.3), vz: Math.sin(a) * sp,
        life: rand(1.0, 1.9), s0: rand(0.9, 1.4) * scale, s1: rand(2.6, 4.0) * scale, ease: 0.5,
        c0: [0.46, 0.39, 0.3, 0.4], c1: [0.5, 0.44, 0.36, 0], drag: 2.4, grav: 0.25, wind: 0.6,
      });
    }
    // 冲击波光环（贴地）
    this.spawnRing(x, gy0 + 0.12, z, 0.6, 11 * scale, 0.5, [1.15, 0.82, 0.5]);
    this.spawnRing(x, y + 0.5 * scale, z, 0.4, 7 * scale, 0.36, [1.0, 0.75, 0.5]);
    // 燃烧碎片（拖尾火焰与烟）
    for (let i = 0; i < 16; i++) {
      const a = Math.random() * TAU, sp = rand(3, 10) * Math.sqrt(scale), up = rand(4, 11) * Math.sqrt(scale);
      this.debris.push({ x: x + rand(-0.3, 0.3), y: y + 0.6, z: z + rand(-0.3, 0.3), vx: Math.cos(a) * sp, vy: up, vz: Math.sin(a) * sp, life: rand(1.2, 2.4), acc: 0, burning: true, size: rand(0.1, 0.2) });
    }
    // 焦痕贴花
    this.decalScorch.add(x, gy0, z, 0, 1, 0, rand(3.4, 4.8) * scale, Math.random() * TAU);
    // 强点光源（短促）
    this.boomLight.position.set(x, y + 1.2 * scale, z); this.boomLightT = 0.26; this.boomLightI = 620 * scale;
  }

  spawnRing(x, y, z, r0, r1, ttl, color) {
    const r = this.rings.find((r) => r.life <= 0); if (!r) return;
    r.life = r.ttl = ttl; r.r0 = r0; r.r1 = r1; r.mesh.position.set(x, y, z); r.mesh.visible = true;
    r.mat.uniforms.uColor.value.setRGB(color[0], color[1], color[2]);
    r.mesh.scale.set(r0, r0, 1);
  }

  /* 命中 / 爆炸后立即刷新：只负责更新模拟 */
  update(dt) {
    this.time += dt;
    const t = this.time;
    // 阵风
    const gust = 1 + Math.sin(t * 0.21) * 0.35 + Math.sin(t * 0.67 + 1.3) * 0.22;
    const wind = this.wind; wind.x = 0.95 * gust; wind.z = -0.55 * gust;
    this.gust = gust;

    this.pAdd.update(dt, wind); this.pSmoke.update(dt, wind); this.pAlpha.update(dt, wind);

    /* 曳光弹 */
    const cam = this.camera;
    for (const tr of this.tracers) {
      if (!tr.active) continue;
      tr.dist += tr.speed * dt;
      const head = Math.min(tr.dist, tr.len), tail = Math.max(0, head - tr.trail);
      if (tail >= tr.len - 0.01) { tr.active = false; tr.mesh.visible = false; continue; }
      // 相机裁剪：靠近摄像机的曳光弹淡出并截断
      // 基向量：本地 Z 沿弹道，本地 X 同时垂直于弹道与视线
      const fx0 = tr.from.x + tr.dir.x * tail, fy0 = tr.from.y + tr.dir.y * tail, fz0 = tr.from.z + tr.dir.z * tail;
      this._v.set(tr.dir.x, tr.dir.y, tr.dir.z);
      this._v2.set(cam.position.x - fx0, cam.position.y - fy0, cam.position.z - fz0);
      this._x.crossVectors(this._v, this._v2);
      if (this._x.lengthSq() < 1e-5) { tr.active = false; tr.mesh.visible = false; continue; }
      this._x.normalize(); this._y.crossVectors(this._v, this._x).normalize();
      this._m.makeBasis(this._x, this._y, this._v);
      tr.mesh.quaternion.setFromRotationMatrix(this._m);
      tr.mesh.position.set(fx0, fy0, fz0);
      const seg = Math.max(0.05, head - tail);
      // 靠近相机 10m 内逐渐变细并淡出
      const dc = Math.sqrt(this._v2.lengthSq()) - seg * 0.5;
      const near = clamp01((dc - 2.5) / 9);
      tr.mesh.scale.set(tr.width * (0.35 + near * 0.65), 1, seg);
      tr.mat.uniforms.uOpacity.value = tr.opacity * near;
    }

    /* 闪光精灵 */
    for (const s of this.sprites) {
      if (s.life <= 0) continue;
      s.life -= dt;
      if (s.life <= 0) { s.spr.visible = false; s.spr.material.opacity = 0; continue; }
      const k = s.life / s.ttl;
      s.spr.material.opacity = k;
    }
    /* 冲击波 */
    for (const r of this.rings) {
      if (r.life <= 0) continue;
      r.life -= dt;
      if (r.life <= 0) { r.mesh.visible = false; continue; }
      const k = 1 - r.life / r.ttl;
      const rad = lerp(r.r0, r.r1, 1 - Math.pow(1 - k, 2.2));
      r.mesh.scale.set(rad, rad, 1);
      r.mat.uniforms.uOpacity.value = (1 - k) * (1 - k) * 0.85;
    }
    /* 爆炸碎片拖尾 */
    for (let i = this.debris.length - 1; i >= 0; i--) {
      const d = this.debris[i]; d.life -= dt;
      if (d.life <= 0) { this.debris.splice(i, 1); continue; }
      d.vy -= 13 * dt; d.x += d.vx * dt; d.y += d.vy * dt; d.z += d.vz * dt;
      const g = groundY(d.x, d.z) + 0.08;
      if (d.y < g) { d.y = g; d.vy = -d.vy * 0.25; d.vx *= 0.5; d.vz *= 0.5; d.burning = d.burning && d.vy > 0.5; }
      d.acc += dt * 34;
      while (d.acc > 1) {
        d.acc -= 1;
        if (d.burning) {
          this.pAdd.spawn({ x: d.x, y: d.y, z: d.z, vx: rand(-0.4, 0.4), vy: rand(0.2, 0.9), vz: rand(-0.4, 0.4), life: rand(0.2, 0.4), s0: d.size * 2.4, s1: d.size * 0.5, c0: [1.25, 0.6, 0.2, 0.7], c1: [0.6, 0.1, 0.02, 0], drag: 1.2, grav: 0.6, wind: 0.3 });
        }
        if (Math.random() < 0.6) this.pSmoke.spawn({ x: d.x, y: d.y, z: d.z, vx: rand(-0.3, 0.3), vy: rand(0.4, 1.1), vz: rand(-0.3, 0.3), life: rand(0.7, 1.3), s0: d.size * 2.2, s1: d.size * 7, c0: [0.16, 0.15, 0.14, 0.34], c1: [0.3, 0.28, 0.26, 0], ease: 0.6, wind: 0.9 });
      }
      if (Math.random() < dt * 22) this.pAdd.spawn({ x: d.x, y: d.y, z: d.z, vx: rand(-0.5, 0.5), vy: rand(0.1, 0.7), vz: rand(-0.5, 0.5), life: rand(0.3, 0.5), s0: d.size * 1.2, s1: d.size * 0.6, c0: [1.3, 0.55, 0.16, 0.8], c1: [0.5, 0.08, 0.02, 0], drag: 1.0 });
    }

    /* 燃烧点：火焰 + 黑烟 + 火星 */
    for (const f of this.fires) {
      const s = f.scale, tt = t + f.seed;
      f.acc += dt * 36 * s;
      while (f.acc >= 1) {
        f.acc -= 1;
        const r = 0.3 * s, ox = rand(-r, r), oz = rand(-r, r);
        const big = Math.random() < 0.3;
        this.pAdd.spawn({
          x: f.x + ox, y: f.y + rand(0.05, 0.25) * s, z: f.z + oz,
          vx: ox * 0.9 + rand(-0.35, 0.35), vy: rand(1.3, 2.7) * s, vz: oz * 0.9 + rand(-0.35, 0.35),
          life: rand(0.34, 0.72), s0: rand(0.45, 0.95) * s * (big ? 1.2 : 1), s1: rand(0.15, 0.4) * s, ease: 0.8,
          c0: [rand(1.1, 1.5), rand(0.55, 0.8), rand(0.16, 0.3), 0.8], c1: [0.7, 0.12, 0.02, 0], drag: 1.3, grav: 1.6, wind: 0.3, vr: rand(-1.5, 1.5),
        });
      }
      f.smAcc += dt * 8.5 * s;
      while (f.smAcc >= 1) {
        f.smAcc -= 1;
        this.pSmoke.spawn({
          x: f.x + rand(-0.25, 0.25) * s, y: f.y + rand(0.7, 1.3) * s, z: f.z + rand(-0.25, 0.25) * s,
          vx: rand(-0.35, 0.35), vy: rand(1.4, 2.3) * s, vz: rand(-0.35, 0.35),
          life: rand(2.2, 3.9), s0: rand(0.55, 0.85) * s, s1: rand(2.2, 3.4) * s, ease: 0.55,
          c0: [0.045, 0.04, 0.038, 0.5], c1: [0.14, 0.13, 0.125, 0], drag: 0.9, grav: 1.0, wind: 1.05, vr: rand(-0.5, 0.5),
        });
      }
      f.emAcc += dt * 3.6 * s;
      while (f.emAcc >= 1) {
        f.emAcc -= 1;
        this.pAdd.spawn({ x: f.x + rand(-0.3, 0.3) * s, y: f.y + rand(0.2, 0.8) * s, z: f.z + rand(-0.3, 0.3) * s, vx: rand(-0.6, 0.6), vy: rand(1.0, 2.6) * s, vz: rand(-0.6, 0.6), life: rand(1.0, 2.3), s0: rand(0.045, 0.085) * s, s1: 0.02, c0: [1.8, 0.85, 0.3, 0.9], c1: [1.0, 0.2, 0.03, 0], drag: 0.5, grav: 1.0, wind: 0.75, vr: rand(-3, 3) });
      }
      if (f.light) {
        const fl = 0.72 + 0.28 * Math.sin(tt * 13.1) * Math.sin(tt * 7.3 + 1.7) + (Math.random() - 0.5) * 0.25;
        f.light.intensity = 15 * s * Math.max(0.2, fl);
      }
    }

    /* 烟囱烟柱 */
    if (G.chimneySmoke) {
      this.smokeAcc += dt;
      if (this.smokeAcc > 0.14) {
        this.smokeAcc = 0; const c = G.chimneySmoke;
        this.pSmoke.spawn({ x: c.x + rand(-0.5, 0.5), y: c.y, z: c.z + rand(-0.5, 0.5), vx: rand(-0.4, 0.4), vy: rand(2.3, 3.4), vz: rand(-0.4, 0.4), life: rand(7, 10), s0: 1.5, s1: rand(9, 13), ease: 0.55, c0: [0.12, 0.115, 0.11, 0.55], c1: [0.3, 0.28, 0.26, 0], drag: 0.25, grav: 0.35, wind: 1.15, vr: rand(-0.25, 0.25) });
      }
    }
    /* 远景色烟柱 */
    if (G.distantSmokes) {
      for (const s of G.distantSmokes) {
        s.acc = (s.acc || 0) + dt;
        if (s.acc > 0.2) {
          s.acc = 0;
          this.pSmoke.spawn({ x: s.x + rand(-2, 2), y: s.y, z: s.z + rand(-2, 2), vx: rand(-0.5, 0.5) + s.drift * 0.3, vy: rand(2.5, 4.5) * s.scale * 0.35, vz: rand(-0.5, 0.5) - 0.4, life: rand(12, 17), s0: 2.2 * s.scale, s1: 13 * s.scale, ease: 0.55, c0: [0.1, 0.095, 0.09, 0.5], c1: [0.24, 0.22, 0.21, 0], drag: 0.12, grav: 0.3, wind: 1.3 });
        }
      }
    }

    /* 空气尘埃（镜头周围缓慢漂浮，低透明度） */
    this.moteAcc += dt;
    if (this.moteAcc > 0.045) {
      this.moteAcc = 0;
      const fwd = this._v.set(0, 0, -1).applyQuaternion(cam.quaternion);
      const px = cam.position.x + fwd.x * rand(1, 10) + rand(-6, 6), py = Math.max(0.2, cam.position.y + rand(-1.5, 3.5)), pz = cam.position.z + fwd.z * rand(1, 10) + rand(-6, 6);
      this.pAlpha.spawn({ x: px, y: py, z: pz, vx: rand(-0.25, 0.25), vy: rand(-0.05, 0.15), vz: rand(-0.25, 0.25), life: rand(2.2, 4.2), s0: rand(0.028, 0.05), s1: 0.04, c0: [0.85, 0.7, 0.5, 0.22], c1: [0.8, 0.66, 0.5, 0], drag: 0.2, grav: 0.02, wind: 0.35, ease: 0.5 });
      if (Math.random() < 0.2) this.pAlpha.spawn({ x: px - rand(-4, 4), y: py + rand(0, 2), z: pz - rand(-4, 4), vx: rand(-0.2, 0.2), vy: rand(-0.15, 0.1), vz: rand(-0.2, 0.2), life: rand(3, 5), s0: rand(0.05, 0.09), s1: 0.06, c0: [0.16, 0.15, 0.14, 0.5], c1: [0.2, 0.19, 0.18, 0], drag: 0.2, wind: 0.6, rot: Math.random() * TAU, vr: rand(-1, 1) });
    }

    /* 灯光衰减 */
    if (this.muzzleLightT > 0) {
      this.muzzleLightT -= dt;
      const i = this.muzzleLight.userData?.i || 16;
      this.muzzleLight.intensity = this.muzzleLightT > 0 ? i * (this.muzzleLightT / 0.055) : 0;
    }
    if (this.boomLightT > 0) {
      this.boomLightT -= dt;
      const k = Math.max(0, this.boomLightT / 0.26);
      this.boomLight.intensity = this.boomLightI * k * k;
    } else this.boomLight.intensity = 0;

    /* 霓虹招牌闪烁 */
    if (G.neonSigns) {
      for (const n of G.neonSigns) {
        const ph = t * n.speed * 7 + n.phase;
        let k = 0.82 + 0.18 * Math.sin(ph * 1.7);
        if (Math.sin(ph * 0.43 + 1.7) > 0.93) k *= 0.25 + 0.5 * Math.abs(Math.sin(ph * 31));
        if (Math.sin(ph * 0.21) > 0.975) k = 0.1;
        n.mat.emissiveIntensity = n.base * k;
      }
    }
    /* 路灯轻微闪烁 */
    if (this.lampMat) {
      const k = 0.9 + 0.1 * Math.sin(t * 2.1) * Math.sin(t * 3.7 + 0.5);
      this.lampMat.color.setRGB(1.9 * k, 1.15 * k, 0.55 * k);
    }
  }
}
