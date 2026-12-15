/**
 * 中八 3D 球台世界（Three.js）：静态场景、材质、灯光与球体工厂。
 * 几何/材质从样张移植（Poly Haven CC0 贴图随包内联），只负责「搭台」，不碰规则与输入。
 */
import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { PHYSICS, POCKETS } from "../../../peer/src/billiards/physics.ts";
import woodDiffUrl from "./billiards-assets/wood_diff.jpg";
import woodRoughUrl from "./billiards-assets/wood_rough.jpg";
import woodVDiffUrl from "./billiards-assets/wood_v_diff.jpg";
import clothDiffUrl from "./billiards-assets/cloth_diff.jpg";
import clothNorUrl from "./billiards-assets/cloth_nor.jpg";
import clothRoughUrl from "./billiards-assets/cloth_rough.jpg";

export const R = PHYSICS.R;
export const L = PHYSICS.L;
export const W = PHYSICS.W;
export const HALF_L = PHYSICS.HALF_L;
export const HALF_W = PHYSICS.HALF_W;
export const X_MAX = PHYSICS.X_MAX;
export const Z_MAX = PHYSICS.Z_MAX;
export const CUSH_D = 0.045;
export const RAIL_W = 0.115;
export const RAIL_H = 0.055;
export const OUT_X = HALF_L + CUSH_D + RAIL_W;
export const OUT_Z = HALF_W + CUSH_D + RAIL_W;

const COLORS: Record<number, string> = {
  1: "#f2c418",
  2: "#1c4fd8",
  3: "#d92b2b",
  4: "#7b2bbf",
  5: "#f07a1a",
  6: "#17934a",
  7: "#7a1e1e",
  8: "#141414",
  9: "#f2c418",
  10: "#1c4fd8",
  11: "#d92b2b",
  12: "#7b2bbf",
  13: "#f07a1a",
  14: "#17934a",
  15: "#7a1e1e",
};

export interface BilliardsWorld {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  canvas: HTMLCanvasElement;
  makeBallMesh(num: number): THREE.Mesh;
  dispose(): void;
}

function makeBallTexture(renderer: THREE.WebGLRenderer, num: number): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 512;
  c.height = 256;
  const g = c.getContext("2d");
  if (!g) throw new Error("2D canvas unavailable");
  if (num === 0) {
    g.fillStyle = "#f6f4ec";
    g.fillRect(0, 0, 512, 256);
    g.fillStyle = "#d83b33";
    g.beginPath();
    g.arc(128, 128, 13, 0, Math.PI * 2);
    g.arc(384, 128, 13, 0, Math.PI * 2);
    g.fill();
  } else {
    const color = COLORS[num] ?? "#cccccc";
    const stripe = num > 8;
    g.fillStyle = stripe ? "#f6f4ec" : color;
    g.fillRect(0, 0, 512, 256);
    if (stripe) {
      g.fillStyle = color;
      g.fillRect(0, 66, 512, 124);
    }
    for (const cx of [128, 384]) {
      g.fillStyle = "#fbfbf8";
      g.beginPath();
      g.arc(cx, 128, 39, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = "#111";
      g.font = "bold 46px -apple-system, 'Segoe UI', Arial, sans-serif";
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText(String(num), cx, 132);
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return tex;
}

function makeFrameShape(): THREE.Shape {
  const WOOD_CUT = 0.088;
  const s = new THREE.Shape();
  const rr = 0.06;
  const hx = OUT_X;
  const hz = OUT_Z;
  s.moveTo(-hx + rr, -hz);
  s.lineTo(hx - rr, -hz);
  s.absarc(hx - rr, -hz + rr, rr, -Math.PI / 2, 0, false);
  s.lineTo(hx, hz - rr);
  s.absarc(hx - rr, hz - rr, rr, 0, Math.PI / 2, false);
  s.lineTo(-hx + rr, hz);
  s.absarc(-hx + rr, hz - rr, rr, Math.PI / 2, Math.PI, false);
  s.lineTo(-hx, -hz + rr);
  s.absarc(-hx + rr, -hz + rr, rr, Math.PI, Math.PI * 1.5, false);

  const a = CUSH_D;
  const w = Math.sqrt(WOOD_CUT * WOOD_CUT - a * a);
  const dirs: [number, number][] = [
    [1, 0],
    [0, 1],
    [-1, 0],
    [0, -1],
  ];
  const normals = dirs.map(([dx, dz]) => [dz, -dx] as [number, number]);
  const corners: [number, number][] = [
    [-HALF_L, -HALF_W],
    [HALF_L, -HALF_W],
    [HALF_L, HALF_W],
    [-HALF_L, HALF_W],
  ];
  const pts: THREE.Vector2[] = [];
  const arc = (cx: number, cz: number, v0: [number, number], v1: [number, number]): void => {
    const a0 = Math.atan2(v0[1], v0[0]);
    let d = Math.atan2(v1[1], v1[0]) - a0;
    while (d <= 1e-4) d += Math.PI * 2;
    const n = Math.max(10, Math.ceil(d / (Math.PI / 28)));
    for (let i = 0; i <= n; i++) {
      const ang = a0 + (d * i) / n;
      pts.push(new THREE.Vector2(cx + Math.cos(ang) * WOOD_CUT, cz + Math.sin(ang) * WOOD_CUT));
    }
  };
  for (let e = 0; e < 4; e++) {
    const d = dirs[e];
    const n = normals[e];
    const dp = dirs[(e + 3) % 4];
    const np = normals[(e + 3) % 4];
    const [cx, cz] = corners[e];
    arc(cx, cz, [np[0] * a - dp[0] * w, np[1] * a - dp[1] * w], [d[0] * w + n[0] * a, d[1] * w + n[1] * a]);
    if (e === 0 || e === 2) {
      const pcz = e === 0 ? -HALF_W : HALF_W;
      arc(0, pcz, [n[0] * a - d[0] * w, n[1] * a - d[1] * w], [n[0] * a + d[0] * w, n[1] * a + d[1] * w]);
    }
  }
  const hole = new THREE.Path();
  hole.setFromPoints(pts);
  s.holes.push(hole);
  return s;
}

function addCushions(scene: THREE.Scene, mat: THREE.Material): void {
  const POCKET_CUT = 0.082;
  const CUSH_PROFILE: [number, number][] = [
    [0, 0],
    [0, 0.023],
    [0.001, 0.031],
    [0.004, 0.036],
    [0.012, 0.0395],
    [0.03, 0.041],
    [CUSH_D, 0.042],
    [CUSH_D, 0],
  ];
  const profile = new THREE.Shape();
  CUSH_PROFILE.forEach(([u, v], i) => (i ? profile.lineTo(u, v) : profile.moveTo(u, v)));
  profile.closePath();
  const geoFor = (len: number): THREE.ExtrudeGeometry =>
    new THREE.ExtrudeGeometry(profile, { depth: len, bevelEnabled: false, steps: 1, curveSegments: 1 });
  const addLong = (x0: number, x1: number, zs: number): void => {
    const len = x1 - x0;
    const cx = (x0 + x1) / 2;
    const m = new THREE.Mesh(geoFor(len), mat);
    m.rotation.y = zs > 0 ? -Math.PI / 2 : Math.PI / 2;
    m.position.set(zs > 0 ? cx + len / 2 : cx - len / 2, 0, zs * HALF_W);
    m.castShadow = true;
    m.receiveShadow = true;
    scene.add(m);
  };
  const addShort = (z0: number, z1: number, xs: number): void => {
    const m = new THREE.Mesh(geoFor(z1 - z0), mat);
    if (xs > 0) m.position.set(HALF_L, 0, z0);
    else {
      m.rotation.y = Math.PI;
      m.position.set(-HALF_L, 0, z1);
    }
    m.castShadow = true;
    m.receiveShadow = true;
    scene.add(m);
  };
  for (const zs of [1, -1]) {
    addLong(-HALF_L + POCKET_CUT, -POCKET_CUT, zs);
    addLong(POCKET_CUT, HALF_L - POCKET_CUT, zs);
  }
  for (const xs of [1, -1]) addShort(-HALF_W + POCKET_CUT, HALF_W - POCKET_CUT, xs);
}

function addPockets(scene: THREE.Scene): void {
  const holeMat = new THREE.MeshStandardMaterial({ color: "#050506", roughness: 1 });
  const funnelMat = new THREE.MeshStandardMaterial({
    color: "#1a1410",
    roughness: 0.62,
    metalness: 0.04,
    side: THREE.DoubleSide,
  });
  const rimMat = new THREE.MeshStandardMaterial({ color: "#6b5137", roughness: 0.36, metalness: 0.62 });
  const funnelGeo = new THREE.CylinderGeometry(0.089, 0.062, RAIL_H, 48, 1, true);
  const rimGeo = new THREE.TorusGeometry(0.077, 0.0095, 16, 48);
  const holeDiscGeo = new THREE.CircleGeometry(0.064, 40);
  for (const p of POCKETS) {
    const disc = new THREE.Mesh(holeDiscGeo, holeMat);
    disc.rotation.x = -Math.PI / 2;
    disc.position.set(p.x, 0.0015, p.z);
    scene.add(disc);
    const funnel = new THREE.Mesh(funnelGeo, funnelMat);
    funnel.position.set(p.x, RAIL_H / 2, p.z);
    scene.add(funnel);
    const rim = new THREE.Mesh(rimGeo, rimMat);
    rim.rotation.x = Math.PI / 2;
    rim.position.set(p.x, RAIL_H + 0.0015, p.z);
    rim.castShadow = true;
    scene.add(rim);
  }
}

function addLegs(scene: THREE.Scene, apronMat: THREE.Material, legMat: THREE.Material): void {
  const apronH = 0.16;
  const apron = new THREE.Mesh(new THREE.BoxGeometry(2 * (OUT_X - 0.012), apronH, 2 * (OUT_Z - 0.012)), apronMat);
  apron.position.set(0, -0.006 - apronH / 2, 0);
  apron.castShadow = true;
  apron.receiveShadow = true;
  scene.add(apron);
  const trim = new THREE.Mesh(new THREE.BoxGeometry(2 * (OUT_X - 0.004), 0.02, 2 * (OUT_Z - 0.004)), apronMat);
  trim.position.set(0, -0.006 - apronH - 0.006, 0);
  scene.add(trim);

  const FLOOR_Y = -0.72;
  const LEG_H = 0.555;
  const profile: [number, number][] = [
    [0.001, 0],
    [0.058, 0],
    [0.062, 0.012],
    [0.063, 0.045],
    [0.055, 0.09],
    [0.047, 0.14],
    [0.045, 0.22],
    [0.048, 0.28],
    [0.062, 0.305],
    [0.068, 0.325],
    [0.056, 0.345],
    [0.046, 0.37],
    [0.045, 0.42],
    [0.052, 0.46],
    [0.066, 0.49],
    [0.07, 0.52],
    [0.07, LEG_H],
    [0.001, LEG_H],
  ];
  const legGeo = new THREE.LatheGeometry(
    profile.map(([r, y]) => new THREE.Vector2(r, y)),
    28,
  );
  const LEG_X = OUT_X - 0.19;
  const LEG_Z = OUT_Z - 0.17;
  for (const sx of [1, -1]) {
    for (const sz of [1, -1]) {
      const leg = new THREE.Mesh(legGeo, legMat);
      leg.position.set(sx * LEG_X, FLOOR_Y, sz * LEG_Z);
      leg.castShadow = true;
      leg.receiveShadow = true;
      scene.add(leg);
    }
  }
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(18, 18),
    new THREE.MeshStandardMaterial({ color: "#14151a", roughness: 0.9 }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = FLOOR_Y;
  floor.receiveShadow = true;
  scene.add(floor);
}

function addSights(scene: THREE.Scene): void {
  const sightMat = new THREE.MeshStandardMaterial({ color: "#efe6cf", roughness: 0.32, metalness: 0.05 });
  const sightGeo = new THREE.CylinderGeometry(0.0068, 0.0068, 0.0014, 24);
  const y = RAIL_H + 0.0054;
  const longRailZ = HALF_W + CUSH_D + RAIL_W / 2;
  const shortRailX = HALF_L + CUSH_D + RAIL_W / 2;
  const add = (x: number, z: number): void => {
    const m = new THREE.Mesh(sightGeo, sightMat);
    m.position.set(x, y, z);
    scene.add(m);
  };
  for (const zs of [1, -1]) for (const x of [0.3175, 0.635, 0.9525]) add(x * zs, zs * longRailZ);
  for (const xs of [1, -1]) for (const z of [-0.3175, 0, 0.3175]) add(xs * shortRailX, z);
}

function addLights(scene: THREE.Scene): void {
  const key = new THREE.DirectionalLight("#fff4e2", 2.5);
  key.position.set(1.4, 3.2, 1.8);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.camera.left = -1.8;
  key.shadow.camera.right = 1.8;
  key.shadow.camera.top = 1.4;
  key.shadow.camera.bottom = -1.4;
  key.shadow.camera.near = 0.2;
  key.shadow.camera.far = 8;
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.002;
  scene.add(key);
  const fill = new THREE.DirectionalLight("#9fc2ff", 0.55);
  fill.position.set(-2, 2.2, -1.6);
  scene.add(fill);
  const rim = new THREE.PointLight("#ffd9a0", 6, 6, 2);
  rim.position.set(0, 1.5, 0);
  scene.add(rim);
}

function buildTable(scene: THREE.Scene, renderer: THREE.WebGLRenderer): void {
  const loader = new THREE.TextureLoader();
  const maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const pbr = (url: string, srgb = false, rx = 1, ry = 1): THREE.Texture => {
    const t = loader.load(url);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(rx, ry);
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = maxAniso;
    return t;
  };
  const woodMat = new THREE.MeshStandardMaterial({
    map: pbr(woodDiffUrl, true, 0.55, 0.55),
    roughnessMap: pbr(woodRoughUrl, false, 0.55, 0.55),
    roughness: 0.44,
    metalness: 0.04,
    envMapIntensity: 1.0,
  });
  const clothMatFor = (rx: number, ry: number): THREE.MeshStandardMaterial =>
    new THREE.MeshStandardMaterial({
      map: pbr(clothDiffUrl, true, rx, ry),
      normalMap: pbr(clothNorUrl, false, rx, ry),
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughnessMap: pbr(clothRoughUrl, false, rx, ry),
      roughness: 0.97,
      metalness: 0,
      envMapIntensity: 0.45,
    });
  const tile = 0.34;
  const cloth = new THREE.Mesh(new THREE.PlaneGeometry(L, W), clothMatFor(L / tile, W / tile));
  cloth.rotation.x = -Math.PI / 2;
  cloth.receiveShadow = true;
  scene.add(cloth);

  const frameGeo = new THREE.ExtrudeGeometry(makeFrameShape(), {
    depth: RAIL_H,
    bevelEnabled: true,
    bevelThickness: 0.005,
    bevelSize: 0.005,
    bevelSegments: 3,
    curveSegments: 1,
  });
  frameGeo.rotateX(-Math.PI / 2);
  const frame = new THREE.Mesh(frameGeo, woodMat);
  frame.castShadow = true;
  frame.receiveShadow = true;
  scene.add(frame);

  addCushions(scene, clothMatFor(1 / tile, 1 / tile));
  addPockets(scene);
  const apronMat = new THREE.MeshStandardMaterial({
    map: pbr(woodDiffUrl, true, 4.2, 0.3),
    roughnessMap: pbr(woodRoughUrl, false, 4.2, 0.3),
    roughness: 0.5,
    metalness: 0.04,
  });
  const legMat = new THREE.MeshStandardMaterial({
    map: pbr(woodVDiffUrl, true),
    roughness: 0.5,
    metalness: 0.04,
  });
  addLegs(scene, apronMat, legMat);
  addSights(scene);
  addLights(scene);
}

export function createBilliardsWorld(stage: HTMLElement): BilliardsWorld {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.02;
  stage.appendChild(renderer.domElement);
  const canvas = renderer.domElement;
  canvas.classList.add("bl-canvas");

  const scene = new THREE.Scene();
  scene.background = new THREE.Color("#0c0e12");
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.55;
  const camera = new THREE.PerspectiveCamera(42, 1, 0.05, 60);

  buildTable(scene, renderer);

  const ballGeo = new THREE.SphereGeometry(R, 40, 28);
  const matCache = new Map<number, THREE.MeshPhysicalMaterial>();
  const matFor = (num: number): THREE.MeshPhysicalMaterial => {
    const hit = matCache.get(num);
    if (hit) return hit;
    const mat = new THREE.MeshPhysicalMaterial({
      map: makeBallTexture(renderer, num),
      roughness: 0.16,
      metalness: 0,
      clearcoat: 0.75,
      clearcoatRoughness: 0.1,
      envMapIntensity: 0.85,
    });
    matCache.set(num, mat);
    return mat;
  };

  return {
    renderer,
    scene,
    camera,
    canvas,
    makeBallMesh(num: number): THREE.Mesh {
      const mesh = new THREE.Mesh(ballGeo, matFor(num));
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      return mesh;
    },
    dispose(): void {
      renderer.dispose();
      pmrem.dispose();
      canvas.remove();
    },
  };
}
