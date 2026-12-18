/* ============================================================
   01 · 工具函数 / 纹理 / 材质 / 音频
   ============================================================ */
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { Sky } from 'three/addons/objects/Sky.js';

/* ---------- 全局命名空间：各模块通过 G 共享世界数据 ---------- */
const G = {
  time: 0, frame: 0, dt: 0,
  world: null, camera: null, renderer: null, scene: null,
  audio: null, fx: null, weapons: null, enemies: null, player: null,
  colliders: [], shootables: [], fires: [],
  quality: 'high', paused: false, running: false, dead: false,
  sensitivity: 1, stats: null,
};
window.__IRON_DUSK__ = G;

/* ============================================================
   工具函数
   ============================================================ */
const PI = Math.PI, TAU = Math.PI * 2;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const lerp = (a, b, t) => a + (b - a) * t;
const smoothstep = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const damp = (a, b, k, dt) => lerp(a, b, 1 - Math.exp(-k * dt));
const rand = (a = 1, b) => (b === undefined ? Math.random() * a : a + Math.random() * (b - a));
const randInt = (a, b) => Math.floor(rand(a, b + 1));
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const fract = (x) => x - Math.floor(x);
const mod = (x, n) => ((x % n) + n) % n;
const dist2D = (ax, az, bx, bz) => Math.hypot(ax - bx, az - bz);
const angleDiff = (a, b) => { let d = (b - a) % TAU; if (d > PI) d -= TAU; if (d < -PI) d += TAU; return d; };
const deg = (d) => d * PI / 180;

/* 可播种随机数（纹理生成保持稳定） */
function mulberry(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* 可无缝平铺的周期值噪声与 fbm */
function tileNoise(seed, N) {
  const rng = mulberry(seed * 7919 + 17);
  const g = new Float32Array(N * N);
  for (let i = 0; i < g.length; i++) g[i] = rng();
  return function (u, v) {
    const x = mod(u, 1) * N, y = mod(v, 1) * N;
    const x0 = Math.floor(x), y0 = Math.floor(y);
    let fx = x - x0, fy = y - y0;
    fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy);
    const xa = x0 % N, xb = (x0 + 1) % N, ya = y0 % N, yb = (y0 + 1) % N;
    const a = g[ya * N + xa], b = g[ya * N + xb], c = g[yb * N + xa], d = g[yb * N + xb];
    return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
  };
}
function tileFbm(seed, N, oct = 3) {
  const ls = [];
  let s = seed, amp = 1, norm = 0;
  for (let i = 0; i < oct; i++) { ls.push([tileNoise(s + i * 131, N << i), amp]); norm += amp; s += 37; amp *= 0.5; }
  return function (u, v) {
    let t = 0; for (const [fn, a] of ls) t += fn(u, v) * a;
    return t / norm;
  };
}
function tileRidge(seed, N, oct = 2) {
  const f = tileFbm(seed, N, oct);
  return (u, v) => 1 - Math.abs(f(u, v) * 2 - 1);
}

/* ============================================================
   程序化纹理：albedo / normal / roughness 三张一组，全部无缝平铺
   ============================================================ */
const TEX = {};

function pbrPx(name, S, cfg, fn) {
  const cm = document.createElement('canvas'), cn = document.createElement('canvas'), cr = document.createElement('canvas');
  cm.width = cm.height = cn.width = cn.height = cr.width = cr.height = S;
  const xa = cm.getContext('2d'), xh = cn.getContext('2d'), xr = cr.getContext('2d');
  const da = xa.createImageData(S, S), dh = xh.createImageData(S, S), dr = xr.createImageData(S, S);
  const A = da.data, H = dh.data, R = dr.data;
  for (let y = 0; y < S; y++) {
    const v = y / S;
    for (let x = 0; x < S; x++) {
      const u = x / S;
      const r = fn(u, v);
      const i = (y * S + x) * 4;
      A[i] = clamp(r[0], 0, 255); A[i + 1] = clamp(r[1], 0, 255); A[i + 2] = clamp(r[2], 0, 255); A[i + 3] = 255;
      const hv = clamp(r[3], 0, 1) * 255; H[i] = H[i + 1] = H[i + 2] = hv; H[i + 3] = 255;
      const rv = clamp(r[4], 0.02, 1) * 255; R[i] = R[i + 1] = R[i + 2] = rv; R[i + 3] = 255;
    }
  }
  xa.putImageData(da, 0, 0); xh.putImageData(dh, 0, 0); xr.putImageData(dr, 0, 0);

  // 由高度图生成切线空间法线贴图（环绕采样，保持无缝）
  const hd = dh.data, nd = xh.createImageData(S, S), N = nd.data;
  const strength = cfg.nStrength ?? 2.2;
  const hAt = (x, y) => hd[(((y + S) % S) * S + ((x + S) % S)) * 4] / 255;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const dx = (hAt(x + 1, y) - hAt(x - 1, y)) * strength;
    const dy = (hAt(x, y + 1) - hAt(x, y - 1)) * strength;
    let nx = -dx, ny = dy, nz = 1;
    const l = Math.hypot(nx, ny, nz); nx /= l; ny /= l; nz /= l;
    const i = (y * S + x) * 4;
    N[i] = (nx * 0.5 + 0.5) * 255; N[i + 1] = (ny * 0.5 + 0.5) * 255; N[i + 2] = (nz * 0.5 + 0.5) * 255; N[i + 3] = 255;
  }
  xh.putImageData(nd, 0, 0);

  const mk = (cv, srgb) => {
    const t = new THREE.CanvasTexture(cv);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.anisotropy = 4; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter;
    return t;
  };
  TEX[name] = { map: mk(cm, true), normalMap: mk(cn, false), roughnessMap: mk(cr, false) };
}

/* 通用 RGB 亮度辅助 */
const rgb = (v) => [v, v, v];

function buildTextures() {
  /* ---- 沥青路面：骨料斑点 + 龟裂 ---- */
  {
    const n1 = tileFbm(11, 16, 4), n2 = tileFbm(12, 64, 2), cr = tileRidge(13, 8, 3);
    pbrPx('asphalt', 512, { nStrength: 1.4 }, (u, v) => {
      const a = n1(u, v), b = n2(u, v);
      let g = 46 + a * 26 + (b - 0.5) * 22;
      if (b > 0.72) g += 26; // 浅色骨料
      const crack = smoothstep(0.915, 0.985, cr(u, v)) * smoothstep(0.35, 0.6, n1(u * 2 % 1, v * 2 % 1));
      g = lerp(g, 16, crack * 0.85);
      return [g * 0.98, g, g * 1.03, 0.5 + b * 0.25 - crack * 0.3, 0.82 + (b - 0.5) * 0.18 - crack * 0.1];
    });
  }
  /* ---- 混凝土：污渍、气孔、细裂纹 ---- */
  {
    const n1 = tileFbm(21, 8, 4), n2 = tileFbm(22, 48, 2), cr = tileRidge(23, 10, 2);
    pbrPx('concrete', 512, { nStrength: 2.0 }, (u, v) => {
      const a = n1(u, v), b = n2(u, v);
      const streak = Math.pow(Math.max(0, Math.sin(u * TAU) * 0.5 + Math.sin(u * TAU * 3 + 1.3) * 0.3 + 0.4), 3) * smoothstep(0.45, 0.7, n1(u + 0.3, v * 0.5));
      let g = 128 + (a - 0.5) * 44 + (b - 0.5) * 16;
      g -= streak * 26;
      const pore = b < 0.2 ? (b - 0.2) * 80 : 0;
      g += pore;
      const crack = smoothstep(0.94, 0.99, cr(u, v));
      g = lerp(g, 52, crack * 0.7);
      return [g * 1.01, g * 0.99, g * 0.95, 0.55 + (a - 0.5) * 0.35 + (b - 0.5) * 0.1 - crack * 0.35 + pore * 0.004, 0.78 + (b - 0.5) * 0.22 + streak * 0.12];
    });
  }
  /* ---- 砖墙：错缝砌筑，砖面粗糙、灰缝凹陷 ---- */
  {
    const nr = mulberry(31); const cols = 8, rows = 20;
    const tint = []; for (let i = 0; i < cols * rows; i++) tint.push(nr());
    const n1 = tileFbm(32, 32, 2), n2 = tileFbm(33, 8, 2);
    pbrPx('brick', 512, { nStrength: 3.2 }, (u, v) => {
      const row = Math.floor(v * rows);
      const uu = fract(u * cols + (row % 2 ? 0.5 : 0));
      const col = Math.floor(u * cols + (row % 2 ? 0.5 : 0)) % cols;
      const fy = fract(v * rows), fx = uu;
      const mortar = (fx < 0.07 || fy < 0.13) ? 1 : 0;
      const t = tint[(row % rows) * cols + col];
      const n = n1(u, v), n2v = n2(u, v);
      if (mortar) {
        const g = 128 + (n - 0.5) * 40;
        return [g * 1.02, g * 0.98, g * 0.9, 0.15 + n * 0.08, 0.95];
      }
      const base = 0.72 + t * 0.4 + (n - 0.5) * 0.32 + (n2v - 0.5) * 0.1;
      const edge = smoothstep(0.0, 0.1, fx - 0.07) * smoothstep(0.0, 0.16, fy - 0.13);
      const bevel = 0.75 + 0.25 * Math.min(1, edge * 2.2);
      return [150 * base * bevel, 70 * base * bevel, 50 * base * bevel, 0.55 + 0.35 * edge * (0.6 + n * 0.4), 0.86 + (1 - t) * 0.1];
    });
  }
  /* ---- 抹灰墙面：轻微色斑 + 剥落露出底层 ---- */
  {
    const n1 = tileFbm(41, 8, 4), n2 = tileFbm(42, 40, 2), peel = tileFbm(43, 6, 3);
    pbrPx('plaster', 512, { nStrength: 2.4 }, (u, v) => {
      const a = n1(u, v), b = n2(u, v), p = peel(u, v);
      let g = 196 + (a - 0.5) * 36 + (b - 0.5) * 14;
      let h = 0.6 + (b - 0.5) * 0.22;
      let ro = 0.86;
      const pv = smoothstep(0.3, 0.26, p + (b - 0.5) * 0.12);
      if (pv > 0) {
        const c = 118 + (b - 0.5) * 50;
        g = lerp(g, c, pv);
        h = lerp(h, 0.3 + (b - 0.3) * 0.2, pv);
        ro = lerp(ro, 0.96, pv);
      }
      const stain = Math.pow(Math.abs(Math.sin(u * TAU * 2 + 0.7) * Math.sin(v * TAU + a * 2)), 2) * 0.5;
      g -= stain * 22;
      return [g * 1.01, g * 0.985, g * 0.94, h, ro];
    });
  }
  /* ---- 人行道砖：方砖 + 灰缝 ---- */
  {
    const n1 = tileFbm(51, 32, 2), n2 = tileFbm(52, 8, 3);
    pbrPx('sidewalk', 512, { nStrength: 2.6 }, (u, v) => {
      const N = 4, fx = fract(u * N), fy = fract(v * N);
      const ci = Math.floor(u * N), cj = Math.floor(v * N);
      const grout = fx < 0.035 || fy < 0.035;
      const n = n1(u, v), m = n2(u, v);
      const t = 0.9 + (((ci * 3 + cj * 5) % 7) / 7 - 0.5) * 0.09;
      if (grout) { const g = 92 + (n - 0.5) * 30; return [g, g * 0.97, g * 0.9, 0.2, 0.96]; }
      const g = (142 + (m - 0.5) * 26 + (n - 0.5) * 22) * t;
      const bevel = smoothstep(0.0, 0.05, Math.min(fx - 0.035, fy - 0.035));
      return [g * 1.01, g, g * 0.95, 0.55 + 0.35 * bevel + (n - 0.5) * 0.15, 0.8 + (n - 0.5) * 0.15];
    });
  }
  /* ---- 波纹钢板（集装箱 / 围挡）：竖向瓦楞 + 锈斑（中性底色，由材质染色） ---- */
  {
    const n1 = tileFbm(61, 8, 4), n2 = tileFbm(62, 48, 2), rust = tileFbm(63, 6, 3);
    pbrPx('corrugated', 512, { nStrength: 3.4 }, (u, v) => {
      const ribs = 14;
      const wave = Math.sin(u * TAU * ribs);
      const rib = 0.5 + 0.5 * wave;
      const shade = 0.8 + 0.24 * rib + (n1(u, v) - 0.5) * 0.16;
      let r = 232 * shade, g = 232 * shade, b = 232 * shade;
      const rv = smoothstep(0.56, 0.72, rust(u + 0.2, v * 1.3) + (n2(u, v) - 0.5) * 0.2) * smoothstep(0.3, 0.75, v + (n1(u, v) - 0.5));
      let rough = 0.46 + (n2(u, v) - 0.5) * 0.14;
      if (rv > 0) {
        const q = rv * 0.85;
        r = lerp(r, 120 + n2(u, v) * 46, q); g = lerp(g, 66 + n2(u, v) * 26, q); b = lerp(b, 36 + n2(u, v) * 14, q);
        rough = lerp(rough, 0.92, q);
      }
      // 底部泥污
      const mud = smoothstep(0.82, 1.0, v) * 0.45;
      r = lerp(r, 96, mud); g = lerp(g, 84, mud); b = lerp(b, 66, mud);
      return [r, g, b, 0.35 + 0.55 * rib + (n2(u, v) - 0.5) * 0.08, rough];
    });
  }
  /* ---- 厂房瓦楞铁皮屋顶（横向瓦楞，镀锌 + 锈迹） ---- */
  {
    const n1 = tileFbm(71, 8, 4), n2 = tileFbm(72, 44, 2), rust = tileFbm(73, 7, 3);
    pbrPx('roofCorrugated', 512, { nStrength: 3.2 }, (u, v) => {
      const ribs = 16;
      const rib = 0.5 + 0.5 * Math.sin(v * TAU * ribs);
      let g = 150 + 46 * rib + (n1(u, v) - 0.5) * 34 + (n2(u, v) - 0.5) * 14;
      let r = g * 1.0, gg = g * 1.0, b = g * 0.98;
      const rv = smoothstep(0.52, 0.7, rust(u * 1.2, v * 0.8) + (n2(u, v) - 0.5) * 0.25);
      let rough = 0.5 + (n2(u, v) - 0.5) * 0.18;
      if (rv > 0) {
        r = lerp(r, 126, rv); gg = lerp(gg, 72, rv); b = lerp(b, 40, rv); rough = lerp(rough, 0.93, rv);
      }
      return [r, gg, b, 0.3 + 0.6 * rib + (n2(u, v) - 0.5) * 0.1, rough];
    });
  }
  /* ---- 锈钢：斑驳氧化层 ---- */
  {
    const n1 = tileFbm(81, 8, 4), n2 = tileFbm(82, 40, 3);
    pbrPx('rust', 256, { nStrength: 2.6 }, (u, v) => {
      const a = n1(u, v), b = n2(u, v);
      const t = a * 0.65 + b * 0.35;
      return [lerp(88, 168, t), lerp(46, 96, t), lerp(26, 48, t), 0.4 + t * 0.35 + (b - 0.5) * 0.2, 0.82 + t * 0.14];
    });
  }
  /* ---- 油漆金属：底漆 + 划痕掉漆（中性亮色供染色） ---- */
  {
    const n1 = tileFbm(91, 8, 4), n2 = tileFbm(92, 64, 2), chip = tileFbm(93, 24, 3);
    pbrPx('painted', 512, { nStrength: 1.6 }, (u, v) => {
      const a = n1(u, v), b = n2(u, v), c = chip(u, v);
      let g = 210 + (a - 0.5) * 26 + (b - 0.5) * 12;
      let rough = 0.42 + (b - 0.5) * 0.16;
      let r = g, gg = g, bl = g;
      const edge = smoothstep(0.23, 0.2, c * 0.7 + a * 0.3);
      if (edge > 0) {
        r = lerp(r, 104, edge); gg = lerp(gg, 74, edge); bl = lerp(bl, 54, edge); rough = lerp(rough, 0.86, edge);
      }
      // 竖向水渍
      const drip = Math.pow(Math.max(0, Math.sin(u * TAU * 5 + Math.sin(v * TAU) * 0.4)), 6) * smoothstep(0.4, 0.8, a);
      r *= 1 - drip * 0.25; gg *= 1 - drip * 0.25; bl *= 1 - drip * 0.25;
      return [r, gg, bl, 0.55 + (b - 0.5) * 0.12 - edge * 0.3, rough];
    });
  }
  /* ---- 木板：竖向拼板 + 木纹（中性浅木色，可染色） ---- */
  {
    const n1 = tileFbm(101, 8, 3), grain = tileFbm(102, 4, 3), n2 = tileFbm(103, 64, 2);
    pbrPx('wood', 512, { nStrength: 2.6 }, (u, v) => {
      const planks = 6, fx = fract(u * planks);
      const pi = Math.floor(u * planks);
      const gap = fx < 0.035 || fx > 0.965 ? 1 : 0;
      const t = 0.85 + ((pi * 37) % 11) / 11 * 0.22;
      // 纵向拉伸纹理
      const gr = grain(u * 4 + pi * 0.37, v * 0.5 + pi * 0.13);
      const rings = 0.5 + 0.5 * Math.sin((u * 60 + gr * 7 + pi * 2.1) * 1.4);
      const g = (158 + (gr - 0.5) * 40 + (rings - 0.5) * 16 + (n2(u, v) - 0.5) * 8) * t;
      let r = g * 0.74, gg = g * 0.56, bl = g * 0.38;
      if (gap) { r *= 0.32; gg *= 0.3; bl *= 0.28; }
      return [r, gg, bl, 0.55 + (gr - 0.5) * 0.2 + (rings - 0.5) * 0.12 - gap * 0.4, 0.82 + (n2(u, v) - 0.5) * 0.14];
    });
  }
  /* ---- 沙土 ---- */
  {
    const n1 = tileFbm(111, 16, 4), n2 = tileFbm(112, 64, 2);
    pbrPx('sand', 256, { nStrength: 2.2 }, (u, v) => {
      const a = n1(u, v), b = n2(u, v);
      const g = 0.82 + (a - 0.5) * 0.36 + (b - 0.5) * 0.14;
      return [188 * g, 160 * g, 116 * g, 0.5 + (b - 0.5) * 0.35, 0.9 + (b - 0.5) * 0.08];
    });
  }
  /* ---- 泥地 ---- */
  {
    const n1 = tileFbm(121, 12, 4), n2 = tileFbm(122, 56, 2), peb = tileFbm(123, 28, 2);
    pbrPx('dirt', 512, { nStrength: 2.8 }, (u, v) => {
      const a = n1(u, v), b = n2(u, v), p = peb(u, v);
      let t = 0.72 + (a - 0.5) * 0.4 + (b - 0.5) * 0.16;
      let h = 0.45 + (b - 0.5) * 0.3;
      let ro = 0.93;
      let r = 118 * t, g = 96 * t, bl = 70 * t;
      if (p > 0.69) { const q = smoothstep(0.69, 0.78, p); const v2 = 110 + b * 60; r = lerp(r, v2, q); g = lerp(g, v2, q); bl = lerp(bl, v2 * 0.92, q); h = lerp(h, 0.85, q); ro = lerp(ro, 0.7, q); }
      return [r, g, bl, h, ro];
    });
  }
  /* ---- 屋顶油毡 / 沥青卷材 ---- */
  {
    const n1 = tileFbm(131, 16, 4), n2 = tileFbm(132, 96, 2);
    pbrPx('tar', 256, { nStrength: 2.6 }, (u, v) => {
      const a = n1(u, v), b = n2(u, v);
      const g = 48 + (a - 0.5) * 22 + (b - 0.5) * 22;
      return [g, g * 0.98, g * 0.96, 0.5 + (b - 0.5) * 0.5, 0.86 + (b - 0.5) * 0.12];
    });
  }
  /* ---- 麻布 / 沙袋编织 ---- */
  {
    const n1 = tileFbm(141, 8, 3), n2 = tileFbm(142, 72, 2);
    pbrPx('burlap', 256, { nStrength: 3.0 }, (u, v) => {
      const wu = Math.sin(u * TAU * 48), wv = Math.sin(v * TAU * 48);
      const weave = (Math.sin(u * TAU * 48) * Math.sin(v * TAU * 48) > 0 ? wu : wv) * 0.5 + 0.5;
      const a = n1(u, v), b = n2(u, v);
      const g = 0.74 + weave * 0.2 + (a - 0.5) * 0.24 + (b - 0.5) * 0.08;
      return [172 * g, 148 * g, 108 * g, 0.35 + weave * 0.45 + (b - 0.5) * 0.1, 0.92];
    });
  }
  /* ---- 遮阳篷条纹布（红白） ---- */
  {
    const n1 = tileFbm(151, 8, 3), n2 = tileFbm(152, 64, 2);
    pbrPx('awning', 256, { nStrength: 2.0 }, (u, v) => {
      const s = Math.sin(u * TAU * 4) > 0 ? 1 : 0;
      const a = n1(u, v), b = n2(u, v);
      const shrink = 0.9 + (a - 0.5) * 0.16;
      let r = s ? 168 : 208, g = s ? 62 : 198, bl = s ? 48 : 180, h = 0.5 + s * 0.18;
      if (b > 0.62) { const q = smoothstep(0.62, 0.72, b); r *= 1 - q * 0.28; g *= 1 - q * 0.28; bl *= 1 - q * 0.28; h -= q * 0.1; }
      return [r * shrink, g * shrink, bl * shrink, h, 0.88 + (b - 0.5) * 0.1];
    });
  }
  /* ---- 毛玻璃窗（不透明反射材质用） ---- */
  {
    const n1 = tileFbm(161, 8, 3), n2 = tileFbm(162, 32, 2);
    pbrPx('windowDirt', 128, { nStrength: 1.4 }, (u, v) => {
      const a = n1(u, v), b = n2(u, v);
      const g = 150 + (a - 0.5) * 70 + (b - 0.5) * 30;
      return [g, g, g, 0.5, 0.1 + (a - 0.3) * 0.3];
    });
  }
}

/* 非 PBR 用：招牌 / 涂鸦 / 天际线窗格 —— 2D Canvas 绘制 */
function canvasTex(w, h, draw, { srgb = true, repeat = false } = {}) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const x = c.getContext('2d'); draw(x, w, h);
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}
const SIGN_TEX = {};
function makeSignTex(key, lines, opt = {}) {
  const w = opt.w || 512, h = opt.h || 160;
  SIGN_TEX[key] = canvasTex(w, h, (x) => {
    const bg = opt.bg ?? '#16130f';
    x.fillStyle = bg; x.fillRect(0, 0, w, h);
    // 斑驳旧化
    const rng = mulberry(opt.seed || key.length * 97);
    for (let i = 0; i < 90; i++) {
      x.fillStyle = `rgba(${rng() > 0.5 ? '40,30,20' : '120,90,60'},${rng() * 0.12})`;
      x.fillRect(rng() * w, rng() * h, rng() * 90 + 10, rng() * 18 + 2);
    }
    if (opt.border) { x.strokeStyle = opt.border; x.lineWidth = Math.max(4, w * 0.014); x.strokeRect(8, 8, w - 16, h - 16); }
    x.textAlign = 'center'; x.textBaseline = 'middle';
    const fs = opt.fs || Math.floor(h * 0.56 / Math.max(1, lines.length));
    x.font = `700 ${fs}px "Microsoft YaHei","SimHei",sans-serif`;
    x.fillStyle = opt.fg || '#e8d9b8';
    if (opt.glow) { x.shadowColor = opt.glow; x.shadowBlur = 22; }
    lines.forEach((ln, i) => {
      const y = h / 2 + (i - (lines.length - 1) / 2) * fs * 1.05;
      x.fillText(ln, w / 2, y);
    });
    x.shadowBlur = 0;
    if (opt.rust) {
      for (let i = 0; i < 26; i++) { x.fillStyle = `rgba(110,58,30,${0.12 + rng() * 0.2})`; x.fillRect(rng() * w, h * 0.55 + rng() * h * 0.45, rng() * 40 + 6, rng() * 30 + 4); }
    }
  });
  return SIGN_TEX[key];
}
/* 涂鸦贴花纹理（透明底喷漆字） */
const GRAFFITI_TEX = [];
function buildGraffiti() {
  const sets = [
    ['废土', '#e33b2c'], ['NO FUTURE', '#d8d2c4'], ['禁区', '#f2b03a'], ['THE END', '#5bb3c9'], ['反抗', '#c9c2b2'], ['死路', '#d8473a'], ['K-9', '#e9e2d0'], ['别回头', '#e8a53c'],
  ];
  sets.forEach(([txt, col], idx) => {
    const t = canvasTex(512, 256, (x, w, h) => {
      x.clearRect(0, 0, w, h);
      const rng = mulberry(900 + idx * 31);
      x.save();
      x.translate(w / 2, h / 2 + 10); x.rotate((rng() - 0.5) * 0.16);
      x.textAlign = 'center'; x.textBaseline = 'middle';
      const isCjk = /[^\x00-\x7f]/.test(txt);
      const size = isCjk ? 130 : 108;
      x.font = `900 ${size}px "Impact","Arial Black","Microsoft YaHei",sans-serif`;
      x.lineJoin = 'round';
      // 喷漆晕影
      x.shadowColor = col; x.shadowBlur = 16; x.strokeStyle = col; x.lineWidth = 7; x.globalAlpha = 0.4;
      x.strokeText(txt, 6, 4);
      x.globalAlpha = 0.94; x.fillStyle = col;
      x.fillText(txt, rng() * 6 - 3, rng() * 6 - 3);
      x.shadowBlur = 0;
      // 流淌
      x.lineWidth = 5; x.lineCap = 'round'; x.globalAlpha = 0.5;
      const tw = x.measureText(txt).width;
      for (let i = 0; i < 7; i++) {
        const dx = (rng() - 0.5) * tw; const len = 26 + rng() * 70;
        x.beginPath(); x.moveTo(dx, 30 + rng() * 12); x.lineTo(dx + (rng() - 0.5) * 6, 42 + len); x.stroke();
      }
      x.restore();
      // 擦除斑驳
      x.globalCompositeOperation = 'destination-out';
      for (let i = 0; i < 300; i++) { x.fillStyle = `rgba(0,0,0,${rng() * 0.42})`; x.fillRect(rng() * w, rng() * h, rng() * 14 + 1, rng() * 3 + 1); }
      x.globalCompositeOperation = 'source-over';
    });
    GRAFFITI_TEX.push(t);
  });
}

/* ============================================================
   材质库：PBR（MeshStandardMaterial）
   ============================================================ */
const MAT = {};
const MAT_DEFS = {
  asphalt:        { tex: 'asphalt',        scale: 5.0, n: 1.0, env: 0.55 },
  concrete:       { tex: 'concrete',       scale: 3.2, n: 1.0 },
  concreteDark:   { tex: 'concrete',       scale: 3.2, color: 0x8c8880, n: 1.0 },
  concreteLight:  { tex: 'concrete',       scale: 3.0, color: 0xd6d0c2, n: 1.0 },
  sidewalk:       { tex: 'sidewalk',       scale: 2.4, n: 1.0 },
  brick:          { tex: 'brick',          scale: 2.6, n: 1.0 },
  brickDark:      { tex: 'brick',          scale: 2.6, color: 0xa08c86, n: 1.0 },
  brickGrey:      { tex: 'brick',          scale: 2.6, color: 0x9b9a98, n: 1.0, sat: 0.35 },
  plaster:        { tex: 'plaster',        scale: 3.0, color: 0xdccdb4, n: 1.0 },
  plasterOchre:   { tex: 'plaster',        scale: 3.0, color: 0xd8b280, n: 1.0 },
  plasterBlue:    { tex: 'plaster',        scale: 3.0, color: 0x9fb3b8, n: 1.0 },
  plasterPink:    { tex: 'plaster',        scale: 3.0, color: 0xc9a79a, n: 1.0 },
  plasterGrey:    { tex: 'plaster',        scale: 3.0, color: 0xa9aaa4, n: 1.0 },
  corrRed:        { tex: 'corrugated',     scale: 2.3, color: 0xa33d2d, metal: 0.55, env: 0.7 },
  corrBlue:       { tex: 'corrugated',     scale: 2.3, color: 0x2f5e80, metal: 0.55, env: 0.7 },
  corrGreen:      { tex: 'corrugated',     scale: 2.3, color: 0x456b4a, metal: 0.55, env: 0.7 },
  corrYellow:     { tex: 'corrugated',     scale: 2.3, color: 0xc0993c, metal: 0.55, env: 0.7 },
  corrOrange:     { tex: 'corrugated',     scale: 2.3, color: 0xb65926, metal: 0.55, env: 0.7 },
  corrTeal:       { tex: 'corrugated',     scale: 2.3, color: 0x2e7672, metal: 0.55, env: 0.7 },
  corrWhite:      { tex: 'corrugated',     scale: 2.3, color: 0xb9b5aa, metal: 0.45, env: 0.7 },
  corrBrown:      { tex: 'corrugated',     scale: 2.3, color: 0x74513c, metal: 0.45, env: 0.7 },
  corrDark:       { tex: 'corrugated',     scale: 2.3, color: 0x4d534f, metal: 0.5, env: 0.7 },
  roofCorr:       { tex: 'roofCorrugated', scale: 2.4, color: 0x9ea4a2, metal: 0.55, env: 0.75 },
  roofCorrRust:   { tex: 'roofCorrugated', scale: 2.4, color: 0xb08d72, metal: 0.4, env: 0.6 },
  rust:           { tex: 'rust',           scale: 2.0, metal: 0.3, env: 0.6 },
  rustPanels:     { tex: 'rust',           scale: 2.6, color: 0xb0a49a, metal: 0.4, env: 0.6 },
  paintDark:      { tex: 'painted',        scale: 2.2, color: 0x444b52, metal: 0.5, env: 0.7 },
  paintBlack:     { tex: 'painted',        scale: 2.2, color: 0x26292d, metal: 0.4, env: 0.7 },
  paintWhite:     { tex: 'painted',        scale: 2.2, color: 0xd0ccc0, metal: 0.25, env: 0.6 },
  paintBlue:      { tex: 'painted',        scale: 2.2, color: 0x3b5d7c, metal: 0.45, env: 0.7 },
  paintRed:       { tex: 'painted',        scale: 2.2, color: 0x8f3a2d, metal: 0.4, env: 0.7 },
  paintGreen:     { tex: 'painted',        scale: 2.2, color: 0x4a6749, metal: 0.4, env: 0.7 },
  paintYellow:    { tex: 'painted',        scale: 2.2, color: 0xc39a3d, metal: 0.4, env: 0.7 },
  paintOrange:    { tex: 'painted',        scale: 2.2, color: 0xb85c28, metal: 0.4, env: 0.7 },
  paintTeal:      { tex: 'painted',        scale: 2.2, color: 0x2f7570, metal: 0.45, env: 0.7 },
  paintCream:     { tex: 'painted',        scale: 2.2, color: 0xc9bb9a, metal: 0.3, env: 0.6 },
  rustRed:        { tex: 'rust',           scale: 2.2, color: 0xd85a38, metal: 0.4, env: 0.6 },
  wood:           { tex: 'wood',           scale: 2.0, color: 0xd9c7a8, n: 1.0 },
  woodDark:       { tex: 'wood',           scale: 2.0, color: 0x8e7761, n: 1.0 },
  woodOld:        { tex: 'wood',           scale: 2.4, color: 0x9c8f7a, n: 1.0 },
  tar:            { tex: 'tar',            scale: 3.0, n: 1.0 },
  rubber:         { tex: 'tar',            scale: 1.0, color: 0x3a3a3c, n: 1.2 },
  sand:           { tex: 'sand',           scale: 2.4, n: 1.0 },
  dirt:           { tex: 'dirt',           scale: 4.0, n: 1.0 },
  burlap:         { tex: 'burlap',         scale: 1.5, n: 1.0 },
  fabric:         { tex: 'burlap',         scale: 1.6, color: 0x7a8482, n: 1.0, side: THREE.DoubleSide },
  awning:         { tex: 'awning',         scale: 2.4, n: 1.0, side: THREE.DoubleSide },
  glass:          { plain: 0x1d2b36, rough: 0.06, metal: 1.0, env: 1.5 },
  glassLit:       { plain: 0x2c3d4c, rough: 0.08, metal: 1.0, env: 1.6 },
  glassDark:      { plain: 0x07090c, rough: 0.25, metal: 0.4, env: 0.4 },
  rubberDark:     { plain: 0x121314, rough: 0.9, metal: 0.0 },
  chrome:         { plain: 0x9a9c9e, rough: 0.25, metal: 1.0, env: 1.2 },
  black:          { plain: 0x0c0d0f, rough: 0.7, metal: 0.2 },
  soil:           { tex: 'dirt',           scale: 3.0, color: 0xb0a18c, n: 1.0 },
};
const MAT_EXCLUDE = new Set(); // 世界合批忽略的材质（透明 / 自发光等动态材质不进批）

function buildMaterials() {
  for (const [k, d] of Object.entries(MAT_DEFS)) {
    let m;
    if (d.plain !== undefined) {
      m = new THREE.MeshStandardMaterial({ color: d.plain, roughness: d.rough, metalness: d.metal, envMapIntensity: d.env ?? 0.8 });
    } else {
      const t = TEX[d.tex];
      m = new THREE.MeshStandardMaterial({
        map: t.map, normalMap: t.normalMap, roughnessMap: t.roughnessMap,
        roughness: 1.0, metalness: d.metal ?? 0.0, color: d.color ?? 0xffffff,
        normalScale: new THREE.Vector2(d.n ?? 1.0, d.n ?? 1.0),
        envMapIntensity: d.env ?? 0.5,
      });
      if (d.side) { m.side = d.side; }
    }
    m.name = 'M_' + k;
    MAT[k] = m;
  }
}

/* ============================================================
   音频系统：Web Audio 实时合成 + 卷积混响 + 压缩器
   ============================================================ */
class AudioSys {
  constructor() {
    this.ctx = null; this.ready = false;
    this.pendingLoops = [];
    this.fireLoops = [];
    this.lastStepAt = 0;
    this.listenerPos = new THREE.Vector3();
    // 音量设置（0..1）与静音：写入本机存储，音频未初始化前也可调
    this.volume = 0.85; this.muted = false;
    try {
      const v = parseFloat(localStorage.getItem('ironDusk.vol')); if (v >= 0 && v <= 1) this.volume = v;
      this.muted = localStorage.getItem('ironDusk.mute') === '1';
    } catch (e) { /* 忽略 */ }
  }
  /* 把当前音量 / 静音状态应用到主增益（尚未 init 时只记值，init 时读取） */
  _applyVol(instant) {
    if (!this.master || !this.ctx) return;
    const target = this.muted ? 0 : this.volume;
    try {
      const g = this.master.gain, t = this.ctx.currentTime;
      if (instant) { g.cancelScheduledValues(t); g.value = target; return; }
      g.cancelScheduledValues(t); g.setTargetAtTime(target, t, 0.025);
    } catch (e) { this.master.gain.value = target; }
  }
  setVolume(v) {
    this.volume = Math.max(0, Math.min(1, isFinite(v) ? v : 0.85));
    if (this.muted && this.volume > 0) this.muted = false; // 拖动音量即解除静音
    try { localStorage.setItem('ironDusk.vol', String(this.volume)); localStorage.setItem('ironDusk.mute', this.muted ? '1' : '0'); } catch (e) { /* 忽略 */ }
    this._applyVol();
  }
  setMuted(m) {
    this.muted = !!m;
    try { localStorage.setItem('ironDusk.mute', this.muted ? '1' : '0'); } catch (e) { /* 忽略 */ }
    this._applyVol();
    return this.muted;
  }
  toggleMute() { return this.setMuted(!this.muted); }
  init() {
    if (this.ready) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const c = this.ctx = new AC();
    // 输出链：master → 压缩器 → 限幅器 → 扬声器
    this.master = c.createGain(); this.master.gain.value = this.muted ? 0 : this.volume;
    try { if (c.state === 'suspended') c.resume(); } catch (e) { /* 忽略 */ }
    const comp = c.createDynamicsCompressor();
    comp.threshold.value = -16; comp.knee.value = 18; comp.ratio.value = 5; comp.attack.value = 0.004; comp.release.value = 0.22;
    const lim = c.createDynamicsCompressor();
    lim.threshold.value = -3; lim.knee.value = 0; lim.ratio.value = 16; lim.attack.value = 0.001; lim.release.value = 0.1;
    this.master.connect(comp); comp.connect(lim); lim.connect(c.destination);
    this.comp = comp;
    // 噪声缓冲
    this.noiseBuf = this._noise(2.0, 1);
    this.brownBuf = this._noise(3.0, 0);
    // 混响（程序生成冲激响应）
    const conv = c.createConvolver(); conv.buffer = this._makeIR(2.6, 3.2);
    this.rev = c.createGain(); this.rev.gain.value = 0.7;
    conv.connect(this.rev); this.rev.connect(this.master);
    this.wetInput = c.createGain(); this.wetInput.gain.value = 1; this.wetInput.connect(conv);
    this.ready = true;
    // 已登记的燃烧点声源
    for (const p of this.pendingLoops) this._startFireLoop(p.x, p.y, p.z, p.scale || 1);
    this.pendingLoops.length = 0;
    this._startWind();
  }
  _noise(dur, brown) {
    const c = this.ctx, len = Math.floor(dur * c.sampleRate);
    const buf = c.createBuffer(1, len, c.sampleRate);
    const d = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      if (brown) { last = (last + 0.02 * w) / 1.02; d[i] = last * 8.5; } else d[i] = w;
    }
    return buf;
  }
  _makeIR(dur, decay) {
    const c = this.ctx, sr = c.sampleRate, len = Math.floor(dur * sr);
    const buf = c.createBuffer(2, len, sr);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch); let lp = 0;
      for (let i = 0; i < len; i++) {
        const t = i / len;
        const env = Math.pow(1 - t, decay) * (i < sr * 0.012 ? i / (sr * 0.012) : 1);
        const w = (Math.random() * 2 - 1);
        lp += (w - lp) * (0.55 - t * 0.35); // 远处反射高频衰减
        d[i] = lp * env;
      }
      // 几个早期反射
      const taps = [0.031, 0.057, 0.089, 0.143, 0.211];
      taps.forEach((tt, k) => { const i = Math.floor((tt + ch * 0.007) * sr); if (i < len) d[i] += (0.55 - k * 0.09) * (ch ? -1 : 1); });
    }
    return buf;
  }
  _startWind() {
    const c = this.ctx;
    const src = c.createBufferSource(); src.buffer = this.brownBuf; src.loop = true;
    const f = c.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 280; f.Q.value = 0.5;
    const g = c.createGain(); g.gain.value = 0.055;
    // 风声起伏 LFO
    const lfo = c.createOscillator(); lfo.frequency.value = 0.07;
    const lg = c.createGain(); lg.gain.value = 0.03; lfo.connect(lg); lg.connect(g.gain); lfo.start();
    const lfo2 = c.createOscillator(); lfo2.frequency.value = 0.11;
    const lg2 = c.createGain(); lg2.gain.value = 90; lfo2.connect(lg2); lg2.connect(f.frequency); lfo2.start();
    src.connect(f); f.connect(g); g.connect(this.master); g.connect(this.wetInput); src.start();
  }
  _startFireLoop(x, y, z, scale) {
    const c = this.ctx;
    const p = c.createPanner(); p.panningModel = 'HRTF'; p.distanceModel = 'inverse'; p.refDistance = 2.5; p.maxDistance = 60; p.rolloffFactor = 1.3;
    this._setPanner(p, x, y, z);
    const src = c.createBufferSource(); src.buffer = this.noiseBuf; src.loop = true;
    const f = c.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 420; f.Q.value = 0.45;
    const g = c.createGain(); g.gain.value = 0.26 * scale;
    // 火焰噼啪起伏
    const lfo = c.createOscillator(); lfo.type = 'sawtooth'; lfo.frequency.value = 6.3 + Math.random() * 3;
    const lg = c.createGain(); lg.gain.value = 0.12 * scale; lfo.connect(lg); lg.connect(g.gain); lfo.start();
    const lfo2 = c.createOscillator(); lfo2.frequency.value = 0.6 + Math.random() * 0.4;
    const lg2 = c.createGain(); lg2.gain.value = 140; lfo2.connect(lg2); lg2.connect(f.frequency); lfo2.start();
    src.connect(f); f.connect(g); g.connect(p); p.connect(this.master);
    const send = c.createGain(); send.gain.value = 0.25; p.connect(send); send.connect(this.wetInput);
    src.start();
    this.fireLoops.push({ p, src, x, y, z });
  }
  addFireLoop(x, y, z, scale = 1) {
    if (!this.ready) { this.pendingLoops.push({ x, y, z, scale }); return; }
    this._startFireLoop(x, y, z, scale);
  }
  resume() { if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume(); }
  _setPanner(p, x, y, z) {
    if (p.positionX) { p.positionX.value = x; p.positionY.value = y; p.positionZ.value = z; }
    else p.setPosition(x, y, z);
  }
  updateListener(cam) {
    if (!this.ready) return;
    const c = this.ctx, l = c.listener, e = cam.matrixWorld.elements;
    const px = e[12], py = e[13], pz = e[14];
    const fx = -e[8], fy = -e[9], fz = -e[10], ux = e[4], uy = e[5], uz = e[6];
    if (l.positionX) {
      const t = c.currentTime;
      l.positionX.setTargetAtTime(px, t, 0.01); l.positionY.setTargetAtTime(py, t, 0.01); l.positionZ.setTargetAtTime(pz, t, 0.01);
      l.forwardX.setTargetAtTime(fx, t, 0.01); l.forwardY.setTargetAtTime(fy, t, 0.01); l.forwardZ.setTargetAtTime(fz, t, 0.01);
      l.upX.setTargetAtTime(ux, t, 0.01); l.upY.setTargetAtTime(uy, t, 0.01); l.upZ.setTargetAtTime(uz, t, 0.01);
    } else { l.setPosition(px, py, pz); l.setOrientation(fx, fy, fz, ux, uy, uz); }
    this.listenerPos.set(px, py, pz);
  }
  /* ---- 原子合成器 ---- */
  _noiseBurst(when, dur, o) {
    const c = this.ctx;
    const src = c.createBufferSource(); src.buffer = o.buf === 'brown' ? this.brownBuf : this.noiseBuf;
    src.loop = false; src.loopStart = 0;
    const f = c.createBiquadFilter(); f.type = o.type || 'bandpass'; f.frequency.setValueAtTime(o.f || 1000, when); f.Q.value = o.q ?? 0.8;
    if (o.f1) f.frequency.exponentialRampToValueAtTime(Math.max(20, o.f1), when + (o.sweep || dur));
    const g = c.createGain();
    const a = o.a ?? 0.002, peak = o.g ?? 0.4;
    g.gain.setValueAtTime(0.0001, when);
    g.gain.linearRampToValueAtTime(peak, when + a);
    g.gain.exponentialRampToValueAtTime(0.0001, when + Math.max(a + 0.01, dur));
    src.connect(f); f.connect(g);
    g.connect(o.dest || this.master);
    if (o.wet) { const s = c.createGain(); s.gain.value = o.wet; g.connect(s); s.connect(this.wetInput); }
    const off = Math.random() * 1.5;
    src.start(when, off, Math.min(dur + a + 0.05, 1.9));
    src.stop(when + dur + a + 0.08);
  }
  _tone(when, f0, f1, dur, o = {}) {
    const c = this.ctx;
    const osc = c.createOscillator(); osc.type = o.type || 'sine';
    osc.frequency.setValueAtTime(f0, when);
    if (f1 && f1 !== f0) osc.frequency.exponentialRampToValueAtTime(Math.max(10, f1), when + dur);
    const g = c.createGain(); const a = o.a ?? 0.003, peak = o.g ?? 0.4;
    g.gain.setValueAtTime(0.0001, when);
    g.gain.linearRampToValueAtTime(peak, when + a);
    g.gain.exponentialRampToValueAtTime(0.0001, when + Math.max(a + 0.02, dur));
    let last = g;
    if (o.lp) { const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = o.lp; g.connect(f); last = f; }
    osc.connect(g);
    last.connect(o.dest || this.master);
    if (o.wet) { const s = c.createGain(); s.gain.value = o.wet; last.connect(s); s.connect(this.wetInput); }
    osc.start(when); osc.stop(when + dur + 0.1);
  }
  _pannerFor(x, y, z, ref = 5, roll = 1.1, max = 160) {
    const c = this.ctx, p = c.createPanner();
    p.panningModel = 'HRTF'; p.distanceModel = 'inverse'; p.refDistance = ref; p.maxDistance = max; p.rolloffFactor = roll;
    this._setPanner(p, x, y, z);
    const send = c.createGain(); send.gain.value = 0.35; p.connect(this.master); p.connect(send); send.connect(this.wetInput);
    return p;
  }
  _distDelay(x, y, z) {
    if (!x) return 0;
    const l = this.listenerPos; const d = Math.hypot(x - l.x, y - l.y, z - l.z);
    return d / 343;
  }
  /* ---- 枪声：高频爆裂 + 中频枪体 + 低频冲击 + 机械声，逐枪独立音色 ---- */
  shot(weaponId, pos = null, isPlayer = true, suppressed = false) {
    if (!this.ready) return;
    const c = this.ctx, t0 = c.currentTime + (pos ? this._distDelay(pos.x, pos.y, pos.z) : 0);
    const p = pos ? this._pannerFor(pos.x, pos.y, pos.z, 4, 1.15, 200) : null;
    if (pos) {
      const l = this.listenerPos; const d = Math.hypot(pos.x - l.x, pos.y - l.y, pos.z - l.z);
      const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = clamp(19000 * Math.exp(-d / 42), 620, 19000);
      lp.connect(p); this._shotInto(lp, t0, weaponId, d, false, suppressed);
    } else {
      this._shotInto(this.master, t0, weaponId, 0, true, suppressed);
    }
  }
  _shotInto(dest, t, id, dist = 0, playerTail = false, suppressed = false) {
    const P = {
      ar:      { crack: 5200, body: 1150, boom: 155, dur: 0.22, g: 0.9, pitch: 1.0 },
      smg:     { crack: 6000, body: 1700, boom: 190, dur: 0.15, g: 0.72, pitch: 1.25 },
      shotgun: { crack: 3600, body: 700,  boom: 105, dur: 0.42, g: 1.25, pitch: 0.7 },
      dmr:     { crack: 4600, body: 980,  boom: 120, dur: 0.36, g: 1.15, pitch: 0.85 },
    }[id] || { crack: 5000, body: 1100, boom: 150, dur: 0.2, g: 0.8, pitch: 1 };
    const G0 = P.g;
    if (suppressed) {
      // 消音器：高频爆裂几乎抹平，只剩闷住的枪体气声 + 低频“噗”+ 清楚的枪机复进声
      this._noiseBurst(t, 0.07, { type: 'bandpass', f: 2200, f1: 900, q: 0.7, g: 0.16 * G0, a: 0.0012, dest, wet: 0.25 });
      this._noiseBurst(t, P.dur * 0.6, { type: 'lowpass', f: 420, f1: 180, q: 0.6, g: 0.34 * G0, a: 0.002, dest, wet: 0.35 });
      this._noiseBurst(t, 0.09, { type: 'bandpass', f: 780, f1: 480, q: 1.2, g: 0.24 * G0, a: 0.004, dest, wet: 0.3 });
      this._tone(t, P.boom * 1.1, P.boom * 0.5, P.dur * 1.1, { type: 'sine', g: 0.24 * G0, a: 0.002, dest });
      this._noiseBurst(t + 0.035, 0.5, { type: 'lowpass', f: 360, f1: 170, q: 0.5, g: 0.07 * G0, a: 0.02, dest: this.wetInput });
      this._noiseBurst(t + 0.028, 0.03, { type: 'bandpass', f: 3200, q: 3, g: 0.16 * G0, dest });
      this._tone(t + 0.03, 520, 300, 0.05, { type: 'triangle', g: 0.1 * G0, dest });
      return;
    }
    this._noiseBurst(t, 0.055, { type: 'highpass', f: P.crack, q: 0.5, g: 0.5 * G0, a: 0.0008, dest, wet: 0.35 });
    this._noiseBurst(t, P.dur * 0.62, { type: 'bandpass', f: P.body, f1: P.body * 0.35, q: 0.7, g: 0.42 * G0, a: 0.001, dest, wet: 0.45 });
    this._tone(t, P.boom * 1.5, P.boom * 0.4, P.dur * 1.5, { type: 'sine', g: 0.5 * G0, a: 0.0015, dest });
    this._noiseBurst(t + 0.004, P.dur, { type: 'lowpass', f: 520, f1: 160, q: 0.4, g: 0.34 * G0, dest, buf: 'brown' });
    // 机械声：枪机复进
    this._noiseBurst(t + (id === 'shotgun' ? 0.03 : 0.045), 0.03, { type: 'bandpass', f: 2600 * P.pitch, q: 3, g: 0.1 * G0, dest });
    if (P.pitch < 0.8) this._tone(t + 0.02, 90, 40, 0.3, { type: 'triangle', g: 0.25 * G0, dest });
    if (playerTail || dist < 80) {
      this._noiseBurst(t + 0.06, 0.5, { type: 'bandpass', f: 480, f1: 240, q: 0.5, g: 0.1 * G0, a: 0.03, dest: this.wetInput });
    }
  }
  explosion(x, y, z, big = 1) {
    if (!this.ready) return;
    const c = this.ctx, t0 = c.currentTime + this._distDelay(x, y, z);
    const p = this._pannerFor(x, y, z, 9, 0.95, 260);
    const dest = p;
    this._tone(t0, 85 * big, 26, 0.85 * big, { type: 'sine', g: 0.95, a: 0.004, dest });
    this._noiseBurst(t0, 0.75 * big, { type: 'lowpass', f: 380, f1: 90, q: 0.5, g: 0.85, a: 0.006, dest, buf: 'brown' });
    this._noiseBurst(t0, 0.28, { type: 'bandpass', f: 1400, f1: 300, q: 0.5, g: 0.5, a: 0.002, dest, wet: 0.2 });
    this._noiseBurst(t0 + 0.01, 0.08, { type: 'highpass', f: 3500, q: 0.5, g: 0.32, a: 0.001, dest });
    // 碎片噼啪
    for (let i = 0; i < 7; i++) {
      const dt = 0.08 + Math.random() * 0.65;
      this._noiseBurst(t0 + dt, 0.04, { type: 'bandpass', f: 1500 + Math.random() * 2500, q: 2.5, g: 0.1 + Math.random() * 0.1, dest, wet: 0.3 });
    }
    // 远处回声
    this._noiseBurst(t0 + 0.28, 1.3, { type: 'lowpass', f: 260, f1: 110, q: 0.4, g: 0.22, a: 0.12, dest: this.wetInput });
    this._tone(t0 + 0.3, 60, 32, 1.0, { type: 'sine', g: 0.25, a: 0.05, dest: this.wetInput });
  }
  footstep(running, surface = 'concrete') {
    if (!this.ready) return;
    const c = this.ctx, t = c.currentTime;
    if (t - this.lastStepAt < 0.09) return; this.lastStepAt = t;
    const g = running ? 0.3 : 0.17;
    this._noiseBurst(t, 0.09, { type: 'bandpass', f: surface === 'metal' ? 1900 : 520 + Math.random() * 200, q: surface === 'metal' ? 2.5 : 0.9, g, a: 0.003 });
    this._tone(t, 105, 55, 0.1, { type: 'sine', g: g * 0.8, a: 0.003 });
    if (surface === 'metal') this._noiseBurst(t, 0.16, { type: 'bandpass', f: 3200, q: 4, g: g * 0.25, wet: 0.3 });
  }
  land() {
    if (!this.ready) return; const t = this.ctx.currentTime;
    this._tone(t, 85, 38, 0.2, { type: 'sine', g: 0.5, a: 0.003 });
    this._noiseBurst(t, 0.14, { type: 'lowpass', f: 600, q: 0.6, g: 0.32 });
  }
  reload(stage) {
    if (!this.ready) return; const t = this.ctx.currentTime + 0.005;
    if (stage === 'magOut') { this._noiseBurst(t, 0.06, { type: 'bandpass', f: 1900, q: 3, g: 0.3 }); this._noiseBurst(t + 0.07, 0.14, { type: 'bandpass', f: 800, f1: 480, q: 2, g: 0.18 }); }
    else if (stage === 'magIn') { this._noiseBurst(t, 0.05, { type: 'bandpass', f: 1400, q: 3, g: 0.2 }); this._tone(t + 0.08, 220, 90, 0.09, { type: 'square', g: 0.1, lp: 900 }); this._noiseBurst(t + 0.085, 0.06, { type: 'bandpass', f: 2400, q: 3, g: 0.33 }); }
    else if (stage === 'bolt') { this._noiseBurst(t, 0.07, { type: 'bandpass', f: 2600, f1: 1300, q: 3, g: 0.32 }); this._noiseBurst(t + 0.12, 0.05, { type: 'bandpass', f: 3100, q: 4, g: 0.34 }); this._tone(t + 0.12, 300, 140, 0.05, { type: 'square', g: 0.08, lp: 1200 }); }
    else if (stage === 'pumpBack') { this._noiseBurst(t, 0.09, { type: 'bandpass', f: 1100, f1: 2400, q: 2, g: 0.36 }); this._tone(t, 160, 120, 0.06, { type: 'square', g: 0.07, lp: 800 }); }
    else if (stage === 'pumpFwd') { this._noiseBurst(t, 0.08, { type: 'bandpass', f: 2400, f1: 1200, q: 2, g: 0.36 }); this._tone(t + 0.04, 240, 100, 0.06, { type: 'square', g: 0.09, lp: 900 }); }
  }
  shell(t = 0) {
    if (!this.ready) return; const c = this.ctx, tt = c.currentTime + t;
    this._tone(tt, 3200 + Math.random() * 1400, 2600 + Math.random() * 1000, 0.09, { type: 'triangle', g: 0.045 });
    this._tone(tt + 0.045, 4300 + Math.random() * 1200, 3800, 0.05, { type: 'sine', g: 0.025 });
  }
  ricochet(x, y, z) {
    if (!this.ready) return; const c = this.ctx, t = c.currentTime + this._distDelay(x, y, z);
    const p = this._pannerFor(x, y, z, 4, 1.2, 90);
    const f = 2200 + Math.random() * 1800;
    this._tone(t, f, f * 0.32, 0.26, { type: 'sawtooth', g: 0.09, dest: p, lp: 5200, a: 0.004 });
    this._noiseBurst(t, 0.06, { type: 'highpass', f: 3000, q: 0.6, g: 0.2, dest: p });
  }
  whiz(pan = 0) {
    if (!this.ready) return; const c = this.ctx, t = c.currentTime;
    const src = c.createBufferSource(); src.buffer = this.noiseBuf;
    const f = c.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 3.5;
    f.frequency.setValueAtTime(2600, t); f.frequency.exponentialRampToValueAtTime(700, t + 0.18); f.frequency.exponentialRampToValueAtTime(2200, t + 0.3);
    const g = c.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.24, t + 0.05); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.32);
    let last = g;
    if (c.createStereoPanner) { const sp = c.createStereoPanner(); sp.pan.value = pan; g.connect(sp); last = sp; }
    src.connect(f); f.connect(g); last.connect(this.master);
    src.start(t, Math.random(), 0.4); src.stop(t + 0.36);
  }
  hitmarker(kind) {
    if (!this.ready) return; const t = this.ctx.currentTime;
    if (kind === 'kill') { this._tone(t, 1320, 1320, 0.05, { type: 'triangle', g: 0.16 }); this._tone(t + 0.055, 1760, 1980, 0.09, { type: 'triangle', g: 0.15 }); }
    else if (kind === 'head') { this._tone(t, 2100, 1900, 0.06, { type: 'triangle', g: 0.2 }); this._noiseBurst(t, 0.03, { type: 'bandpass', f: 4200, q: 2, g: 0.14 }); }
    else { this._tone(t, 1550, 1400, 0.035, { type: 'triangle', g: 0.13 }); }
  }
  hurt() {
    if (!this.ready) return; const t = this.ctx.currentTime;
    this._noiseBurst(t, 0.13, { type: 'lowpass', f: 320, q: 0.8, g: 0.42, buf: 'brown' });
    this._tone(t, 140, 70, 0.16, { type: 'sine', g: 0.3 });
  }
  heartbeat(intensity = 1) {
    if (!this.ready) return; const t = this.ctx.currentTime, g = 0.3 * intensity;
    this._tone(t, 62, 42, 0.12, { type: 'sine', g, a: 0.006 });
    this._tone(t + 0.16, 54, 36, 0.14, { type: 'sine', g: g * 0.75, a: 0.006 });
  }
  pin() {
    if (!this.ready) return; const t = this.ctx.currentTime;
    this._noiseBurst(t, 0.04, { type: 'bandpass', f: 3400, q: 3, g: 0.22 });
    this._tone(t + 0.05, 2400, 3100, 0.1, { type: 'triangle', g: 0.07 });
  }
  bounce(x, y, z, strength = 1) {
    if (!this.ready) return; const t = this.ctx.currentTime + this._distDelay(x, y, z);
    const p = this._pannerFor(x, y, z, 2, 1.4, 40);
    this._tone(t, 520 + Math.random() * 120, 300, 0.07, { type: 'triangle', g: 0.14 * strength, dest: p });
    this._noiseBurst(t, 0.04, { type: 'bandpass', f: 1800, q: 2, g: 0.1 * strength, dest: p });
  }
  whistle(duration = 1.6) {
    if (!this.ready) return; const c = this.ctx, t = c.currentTime;
    const osc = c.createOscillator(); osc.type = 'sine';
    osc.frequency.setValueAtTime(1900, t); osc.frequency.exponentialRampToValueAtTime(420, t + duration);
    const g = c.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.12, t + 0.15); g.gain.linearRampToValueAtTime(0.16, t + duration * 0.85); g.gain.exponentialRampToValueAtTime(0.0001, t + duration);
    const vib = c.createOscillator(); vib.frequency.value = 7; const vg = c.createGain(); vg.gain.value = 26; vib.connect(vg); vg.connect(osc.frequency); vib.start(t); vib.stop(t + duration + 0.1);
    osc.connect(g); g.connect(this.master); const s = c.createGain(); s.gain.value = 0.5; g.connect(s); s.connect(this.wetInput);
    osc.start(t); osc.stop(t + duration + 0.05);
  }
  pickup() { if (!this.ready) return; const t = this.ctx.currentTime; this._tone(t, 620, 930, 0.1, { type: 'triangle', g: 0.1 }); }
  enemyDown() { if (!this.ready) return; const t = this.ctx.currentTime + 0.02; this._noiseBurst(t, 0.18, { type: 'lowpass', f: 380, q: 0.6, g: 0.2 }); }
}

G.audio = new AudioSys();

/* 一些常用几何辅助（供世界与实体模块使用） */
function addBoxGeo(base, w, h, d, x, y, z, rx = 0, ry = 0, rz = 0) {
  const g = base.clone();
  const m = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(w, h, d));
  g.applyMatrix4(m); return g;
}
/* 将几何转为非索引、仅保留 position/normal/uv 的合并友好形态 */
function prepGeo(geom) {
  let g = geom.index ? geom.toNonIndexed() : geom.clone();
  g.clearGroups();
  for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv') g.deleteAttribute(k);
  if (!g.attributes.normal) g.computeVertexNormals();
  if (!g.attributes.uv) {
    const n = g.attributes.position.count; g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n * 2), 2));
  }
  return g;
}
