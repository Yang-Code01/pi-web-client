import { h } from "./dom.ts";

/**
 * 互动道具的动效：道具从发的人那儿飞出去，路上 / 落地自己演出（D521）。
 *
 * 为什么单独一个模块：`game-table.ts` 顶着 `max-lines` 800 的线（D498），而这里全是
 * 「画一个东西 + 排一串动画」，跟牌桌状态无关 —— 只认「毡面、两端头像、声像」。
 *
 * 原来的演法是「emoji 抛物线 + 落点溅一圈」，四样道具共用同一个落点，看不出是咖啡还是鸡蛋。
 * 现在四样各自有本体和落地方式：
 *   - 咖啡：壶飞过去，落在对方座位内侧，倾斜把咖啡浇进星巴克外带杯（杯里涨起来、冒汽）
 *   - 送花：一捧花飞过去炸成花瓣，座位上开一朵
 *   - 鸡蛋：蛋飞过去压扁 → 闪一道裂缝 → 壳裂成两瓣翻出去 + 碎壳 + 蛋清摊开 + 蛋黄
 *   - 番茄：番茄飞过去压扁 → 汁摊开 + 果皮碎片甩出去 + 籽撒开
 *
 * 坐标都相对毡面（和牌桌量座位的方式一致），尺寸按头像直径缩放：窗口变大、头像换尺寸，
 * 比例都还成立。纯演出，不改任何状态；每 500ms 的轮询推倒重画时，挂在毡面上的节点
 * 会跟着一起消失，这里的定时器都有 `isConnected` 兜底。
 */

interface Spot {
  x: number;
  y: number;
}

type Frames = Keyframe[];

export interface PropFxHost {
  /** 牌桌的毡面：道具都挂它上面，坐标相对它的外框。 */
  felt: HTMLElement;
  /** 发的人的圆头像（起飞点）。 */
  fromAv: HTMLElement;
  /** 收的人的圆头像（落点在它朝桌心的那一侧）。 */
  toAv: HTMLElement;
  /** 声像（-1 左 … 1 右）。 */
  pan: number;
  sfx: { whoosh(pan: number): void; splat(kind: string, pan: number): void };
}

interface Scene {
  felt: HTMLElement;
  /** 收的人在桌心的哪一侧：+1 他左边有地方、-1 往左落。 */
  dir: 1 | -1;
  /** 尺寸系数（头像按 48px 设计）。 */
  s: number;
  start: Spot;
  spot: Spot;
  /** 落地那一声（每样道具只响一次）。 */
  land(): void;
}

/** 设计尺寸下头像的直径：所有像素值都按「48px 头像」写的。 */
const AV = 48;
/** 杯口比杯心高多少（按 scale 1 算）。 */
const CUP_MOUTH = 24;
/** 壶嘴尖相对壶心的位置（60×44 的 viewBox：嘴尖在 58,8）。 */
const SPOUT = { x: 28, y: -14 };
/** 壶倒咖啡时的倾角。 */
const TILT = 55;

const sleep = (ms: number): Promise<void> => new Promise((done) => window.setTimeout(done, ms));

function anim(node: HTMLElement, frames: Frames, opts: KeyframeAnimationOptions = {}): Animation {
  return node.animate(frames, { fill: "forwards", ...opts });
}

function at(node: HTMLElement, spot: Spot): HTMLElement {
  node.style.left = `${spot.x}px`;
  node.style.top = `${spot.y}px`;
  return node;
}

function fadeOut(node: HTMLElement, ms = 320): Promise<void> {
  return new Promise((done) => {
    anim(node, [{ opacity: 1 }, { opacity: 0 }], { duration: ms }).onfinish = () => {
      node.remove();
      done();
    };
  });
}

/** 过一会儿再淡掉（不 await 的那种）。 */
function fadeLater(node: HTMLElement, wait: number, ms = 320): void {
  window.setTimeout(() => void fadeOut(node, ms), wait);
}

/** 一把「从中心朝四周飞出去、边转边掉」的碎片：番茄皮、蛋壳屑都用它。 */
function scatter(opts: {
  parent: HTMLElement;
  cls: string;
  origin: Spot;
  count: number;
  size: [number, number];
  dist: [number, number];
  fall: [number, number];
  life: [number, number];
  clip?: string;
}): void {
  const { parent, cls, origin, count, size, dist, fall, life, clip } = opts;
  for (let i = 0; i < count; i += 1) {
    const node = h("div", cls);
    const w = rnd(size[0], size[1]);
    node.style.width = `${w}px`;
    node.style.height = `${w * rnd(0.55, 0.9)}px`;
    if (clip) node.style.clipPath = clip;
    at(node, origin);
    parent.append(node);
    const angle = rnd(-Math.PI * 0.92, -Math.PI * 0.08);
    const far = rnd(dist[0], dist[1]);
    const dx = Math.cos(angle) * far;
    const dy = Math.sin(angle) * far;
    anim(
      node,
      [
        { transform: "translate(-50%, -50%) scale(.7) rotate(0deg)", opacity: 1 },
        {
          transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px)) rotate(${rnd(-200, 200)}deg)`,
          opacity: 1,
          offset: 0.42,
        },
        {
          transform: `translate(calc(-50% + ${dx * 1.2}px), calc(-50% + ${rnd(fall[0], fall[1])}px)) rotate(${rnd(-320, 320)}deg)`,
          opacity: 0,
        },
      ],
      { duration: rnd(life[0], life[1]), delay: i * 16, easing: "cubic-bezier(.3,.6,.5,1)" },
    ).onfinish = () => node.remove();
  }
}

/** 朝四周散开的最远距离：不能超出毡面剩下的边，否则被 overflow 切掉（看着像穿出桌面）。 */
function reach(scene: Scene, spot: Spot, want: number): number {
  const roomX = Math.min(spot.x, scene.felt.clientWidth - spot.x) - 26;
  const roomY = Math.min(spot.y, scene.felt.clientHeight - spot.y) - 26;
  return Math.max(36, Math.min(want, Math.min(roomX, roomY)));
}

function rnd(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

/* ---------------------------------------------------------------- 本体：都是画的 */

const SIREN =
  '<svg viewBox="0 0 24 24" aria-hidden="true">' +
  '<circle cx="12" cy="12" r="12" fill="#0a4f34"></circle>' +
  '<path d="M12 12.6c-1.5 0-2.6-1-2.6-2.4 0-1 .6-1.7 1.2-2.2.4-.4.7-.7.7-1.2 0-.5-.3-.9-.7-1.2.5.1.9.4 1.2.7.3-.3.7-.6 1.2-.7-.4.3-.7.7-.7 1.2 0 .5.3.8.7 1.2.6.5 1.2 1.2 1.2 2.2 0 1.4-1.1 2.4-2.2 2.4z" fill="#fff"></path>' +
  '<path d="M9.8 13.6h4.4l.9 4.2a2.4 2.4 0 0 1-2.3 2.9h-1.6a2.4 2.4 0 0 1-2.3-2.9z" fill="#fff" opacity=".9"></path>' +
  "</svg>";

/** 星巴克外带杯：锥形白杯身 + 绿带 + 塞壬，杯口露一圈咖啡。 */
function cupEl(): HTMLElement {
  const cup = h("div", "ddz-fx-cup");
  cup.innerHTML =
    '<div class="ddz-fx-cup-body">' +
    '<div class="ddz-fx-fill"></div><div class="ddz-fx-foam"></div>' +
    `<div class="ddz-fx-band">${SIREN}</div>` +
    "</div>" +
    '<div class="ddz-fx-mouth"></div>';
  return cup;
}

/** 手绘咖啡壶（要能倒，emoji 做不到）。 */
function potEl(): HTMLElement {
  const pot = h("div", "ddz-fx-pot");
  pot.innerHTML =
    '<svg viewBox="0 0 60 44" width="60" height="44" aria-hidden="true">' +
    '<path d="M10 13h26a5 5 0 0 1 5 5v13a7 7 0 0 1-7 7H17a7 7 0 0 1-7-7z" fill="#f2ead9" stroke="#8e8377" stroke-width="2"></path>' +
    '<path d="M41 17 58 8 47 23z" fill="#e2d6c2" stroke="#8e8377" stroke-width="2" stroke-linejoin="round"></path>' +
    '<path d="M10 19c-7 3-7 10 0 13" fill="none" stroke="#8e8377" stroke-width="3" stroke-linecap="round"></path>' +
    '<path d="M14 13c2-7 20-7 22 0" fill="#e2d6c2" stroke="#8e8377" stroke-width="2" stroke-linejoin="round"></path>' +
    "</svg>";
  return pot;
}

/** 鸡蛋（有高光、斑点，砸下去之前看得出是蛋）。 */
function eggEl(): HTMLElement {
  const egg = h("div", "ddz-fx-egg");
  egg.innerHTML =
    '<svg width="40" height="52" viewBox="0 0 40 52" aria-hidden="true">' +
    '<defs><radialGradient id="ddzEggShade" cx="34%" cy="26%" r="76%">' +
    '<stop offset="0" stop-color="#ffffff"></stop><stop offset="62%" stop-color="#f6efe2"></stop>' +
    '<stop offset="100%" stop-color="#d9cdb6"></stop></radialGradient></defs>' +
    '<ellipse cx="20" cy="28" rx="16" ry="21" fill="url(#ddzEggShade)" stroke="#c8bba2" stroke-width="1.2"></ellipse>' +
    '<ellipse cx="13.5" cy="17" rx="5" ry="7" fill="#ffffff" opacity=".7"></ellipse>' +
    '<circle cx="26" cy="36" r="1.5" fill="#d8c9ac" opacity=".8"></circle>' +
    '<circle cx="18" cy="41" r="1.1" fill="#d8c9ac" opacity=".7"></circle>' +
    "</svg>";
  return egg;
}

/** 番茄（带蒂和高光）。 */
function tomatoEl(): HTMLElement {
  const tom = h("div", "ddz-fx-tomato");
  tom.innerHTML =
    '<svg width="46" height="42" viewBox="0 0 46 42" aria-hidden="true">' +
    '<defs><radialGradient id="ddzTomShade" cx="34%" cy="28%" r="78%">' +
    '<stop offset="0" stop-color="#ff7a63"></stop><stop offset="55%" stop-color="#e5342a"></stop>' +
    '<stop offset="100%" stop-color="#9e140f"></stop></radialGradient></defs>' +
    '<ellipse cx="23" cy="24" rx="20" ry="17" fill="url(#ddzTomShade)"></ellipse>' +
    '<ellipse cx="15" cy="16" rx="6" ry="4" fill="#ffb2a2" opacity=".55"></ellipse>' +
    '<path d="M23 8c-3 0-5-2-5-4 2 0 4 1 5 3 1-2 3-3 5-3 0 2-2 4-5 4z" fill="#3f9a4a"></path>' +
    '<path d="M23 8v5" stroke="#2f7a39" stroke-width="2.4" stroke-linecap="round"></path>' +
    "</svg>";
  return tom;
}

/* ---------------------------------------------------------------- 通用零件 */

/** 抛物线飞过去（跑完才算数）。 */
function flyTo(scene: Scene, node: HTMLElement, to: Spot, spin: number): Promise<void> {
  at(node, scene.start);
  scene.felt.append(node);
  const dx = to.x - scene.start.x;
  const dy = to.y - scene.start.y;
  return new Promise((done) => {
    anim(
      node,
      [
        { transform: "translate(-50%, -50%) scale(.85) rotate(0deg)", opacity: 0.9 },
        {
          transform: `translate(calc(-50% + ${dx * 0.5}px), calc(-50% + ${dy * 0.5 - 70 * scene.s}px)) scale(1.15) rotate(${spin * 0.45}deg)`,
          opacity: 1,
          offset: 0.55,
        },
        { transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px)) scale(1) rotate(${spin}deg)`, opacity: 1 },
      ],
      { duration: 600, easing: "cubic-bezier(.34,.5,.6,1)" },
    ).onfinish = () => done();
  });
}

/** 落地那一压：先压扁再换成砸碎的样子，不能直接消失。 */
function squash(node: HTMLElement): Promise<void> {
  return new Promise((done) => {
    anim(
      node,
      [
        { transform: "translate(-50%, -50%) scale(1)" },
        { transform: "translate(-50%, -50%) scale(1.2, .82)" },
        { transform: "translate(-50%, -50%) scale(.96, .98)" },
      ],
      { duration: 170, easing: "cubic-bezier(.3,.8,.4,1)" },
    ).onfinish = () => done();
  });
}

function ripple(scene: Scene, spot: Spot, size: number): void {
  const node = h("div", "ddz-fx-ripple");
  node.style.width = `${size}px`;
  node.style.height = `${size}px`;
  scene.felt.append(at(node, spot));
  anim(
    node,
    [
      { transform: "translate(-50%, -50%) scale(.5)", opacity: 0.8 },
      { transform: "translate(-50%, -50%) scale(1.5)", opacity: 0 },
    ],
    { duration: 620, easing: "ease-out" },
  ).onfinish = () => node.remove();
}

/** 蒸汽：几缕往上飘，各飘各的。 */
function steam(scene: Scene, spot: Spot, count = 3, life = 1300): void {
  for (let i = 0; i < count; i += 1) {
    const node = h("div", "ddz-fx-steam");
    node.style.left = `${spot.x + rnd(-7, 7)}px`;
    node.style.top = `${spot.y}px`;
    scene.felt.append(node);
    anim(
      node,
      [
        { transform: "translate(-50%, 0) scale(.5)", opacity: 0 },
        { transform: "translate(-50%, -16px) scale(1)", opacity: 0.7, offset: 0.3 },
        { transform: `translate(calc(-50% + ${rnd(-12, 12)}px), -50px) scale(1.7)`, opacity: 0 },
      ],
      { duration: life, delay: i * 150, easing: "ease-out" },
    ).onfinish = () => node.remove();
  }
}

/* ---------------------------------------------------------------- 咖啡 */

/** 壶嘴尖相对壶心（绕中心转 TILT 度之后），按壶的 scale 缩放。 */
function spoutOffset(potScale: number): Spot {
  const rad = (TILT * Math.PI) / 180;
  return {
    x: (SPOUT.x * Math.cos(rad) - SPOUT.y * Math.sin(rad)) * potScale,
    y: (SPOUT.x * Math.sin(rad) + SPOUT.y * Math.cos(rad)) * potScale,
  };
}

/** 壶转过 TILT 度之后的包围盒半边长：60×44 的盒子转完比原来大，夹边界要按它算。 */
function potBoxHalf(potScale: number): { w: number; h: number } {
  const rad = (TILT * Math.PI) / 180;
  return {
    w: ((60 * Math.abs(Math.cos(rad)) + 44 * Math.abs(Math.sin(rad))) / 2) * potScale,
    h: ((60 * Math.abs(Math.sin(rad)) + 44 * Math.abs(Math.cos(rad))) / 2) * potScale,
  };
}

/** 壶该停在哪儿，才能让嘴尖正好压在杯口上方 `gapPx` 处。 */
function potSpot(cup: Spot, s: number, gapPx: number, potScale = s): { pot: Spot; tip: Spot; mouthY: number } {
  const mouthY = cup.y - CUP_MOUTH * s;
  const tip = { x: cup.x, y: mouthY - gapPx };
  const off = spoutOffset(potScale);
  return { pot: { x: tip.x - off.x, y: tip.y - off.y }, tip, mouthY };
}

/**
 * 杯子该放哪儿：贴着人（座位朝桌心那一侧、头像高度），但顶上两排座位离毡面上沿只有 ~80px，
 * 壶在杯子上方要占掉一百多 —— 让不开就会被 `.ddz-felt` 的 overflow 切掉半截（穿出桌面）。
 * 所以杯子按「壶顶不出上沿」往下让，最多让到把整壶装下为止。
 */
function cupSpotFor(scene: Scene): { cup: Spot; cupScale: number; potScale: number } {
  const cupScale = scene.s * 1.25;
  const potScale = cupScale * 0.9;
  const gap = 26 * potScale;
  const potHalfH = potBoxHalf(potScale).h;
  const need = 10 + potHalfH + spoutOffset(potScale).y + gap + CUP_MOUTH * cupScale;
  return {
    cup: { x: scene.spot.x, y: Math.max(scene.spot.y, need) },
    cupScale,
    potScale,
  };
}

function streamFx(scene: Scene, from: Spot, to: Spot, dur: number): void {
  const node = h("div", "ddz-fx-stream");
  const len = Math.hypot(to.x - from.x, to.y - from.y);
  const deg = (Math.atan2(to.y - from.y, to.x - from.x) * 180) / Math.PI - 90;
  node.style.height = `${len}px`;
  scene.felt.append(at(node, from));
  anim(node, [{ transform: `rotate(${deg}deg) scaleY(0)` }, { transform: `rotate(${deg}deg) scaleY(1)` }], {
    duration: 140,
    easing: "cubic-bezier(.3,.7,.4,1)",
  });
  window.setTimeout(() => void fadeOut(node, 160), 140 + dur - 160);
}

/** 煮咖啡这整套：杯先站好，壶飞过来倾斜，咖啡浇进杯里，冒汽，最后一起淡掉。 */
async function coffeeFx(scene: Scene): Promise<void> {
  const s = scene.s;
  const { cup: cupAt, cupScale, potScale } = cupSpotFor(scene);
  const cup = cupEl();
  cup.style.scale = String(cupScale);
  at(cup, cupAt);
  cup.style.opacity = "0";
  scene.felt.append(cup);
  const mouthY = cupAt.y - CUP_MOUTH * cupScale;
  const wanted = potSpot(cupAt, cupScale, 26 * potScale, potScale);
  const half = potBoxHalf(potScale);
  const potAt = {
    x: Math.min(Math.max(wanted.pot.x, half.w + 4), scene.felt.clientWidth - half.w - 4),
    y: Math.min(Math.max(wanted.pot.y, half.h + 4), scene.felt.clientHeight - half.h - 4),
  };
  const off = spoutOffset(potScale);
  const tip = { x: potAt.x + off.x, y: potAt.y + off.y };

  const pot = potEl();
  pot.style.scale = String(potScale);
  // 落点就是最终的停放点：flyTo 的末帧带着 fill:forwards，下面那个倾斜动画会整体替换它，
  // 落点要是差一截（原来这里 -26px）、或者首帧不是当前角度（原来从 24.75° 起步），
  // 开始浇咖啡的那一帧就会瞬移 + 瞬转，看着是断帧。
  await flyTo(scene, pot, potAt, 0);
  if (!cup.isConnected) return;
  scene.land();
  anim(
    cup,
    [
      { transform: "translate(-50%, -50%) scale(.4)", opacity: 0 },
      { transform: "translate(-50%, -50%) scale(1.08)", opacity: 1, offset: 0.7 },
      { transform: "translate(-50%, -50%) scale(1)", opacity: 1 },
    ],
    { duration: 280, easing: "cubic-bezier(.2,.8,.3,1)" },
  );
  ripple(scene, cupAt, 46 * s);

  at(pot, potAt);
  anim(
    pot,
    [{ transform: "translate(-50%, -50%) rotate(0deg)" }, { transform: `translate(-50%, -50%) rotate(${TILT}deg)` }],
    { duration: 280, easing: "cubic-bezier(.3,.7,.4,1)" },
  );
  await sleep(240);
  if (!cup.isConnected) return;
  cup.style.setProperty("--fill", `${14 * s}px`);
  cup.classList.add("full");
  streamFx(scene, tip, { x: tip.x, y: mouthY + 4 }, 460);
  window.setTimeout(() => {
    ripple(scene, { x: tip.x, y: mouthY }, 30 * s);
    cup.classList.add("foam");
  }, 350);
  await sleep(520);
  if (!cup.isConnected) return;
  await fadeOut(pot, 280);
  steam(scene, { x: cupAt.x, y: mouthY - 6 * s }, 3, 1300);
  await sleep(1100);
  await fadeOut(cup, 380);
}

/* ---------------------------------------------------------------- 送花 */

/** 一捧花飞过去，落地炸成一捧花瓣，座位上留一朵。 */
async function roseFx(scene: Scene): Promise<void> {
  const s = scene.s;
  const bunch = h("div", "ddz-fx-emoji", "💐");
  bunch.style.fontSize = `${38 * s}px`;
  await flyTo(scene, bunch, { x: scene.spot.x - scene.dir * 10 * s, y: scene.spot.y - 12 * s }, 18);
  bunch.remove();
  scene.land();

  const glow = h("div", "ddz-fx-glow");
  const glowR = Math.min(210 * s, reach(scene, scene.spot, 105 * s) * 1.5);
  glow.style.width = `${glowR}px`;
  glow.style.height = `${glowR}px`;
  scene.felt.append(at(glow, scene.spot));
  anim(
    glow,
    [
      { transform: "translate(-50%, -50%) scale(.3)", opacity: 0.9 },
      { transform: "translate(-50%, -50%) scale(1.2)", opacity: 0.5, offset: 0.5 },
      { transform: "translate(-50%, -50%) scale(1.6)", opacity: 0 },
    ],
    { duration: 900, easing: "ease-out" },
  ).onfinish = () => glow.remove();

  const petalReach = reach(scene, scene.spot, 190 * s) / 1.3; // 末帧还会再飘 1.25 倍
  for (let i = 0; i < 22; i += 1) {
    const petal = h("div", "ddz-fx-petal");
    const angle = (i / 22) * Math.PI * 2 + rnd(-0.3, 0.3);
    const far = rnd(petalReach * 0.4, petalReach);
    const tx = Math.cos(angle) * far;
    const ty = Math.sin(angle) * far * 0.62;
    petal.style.width = `${rnd(10, 17) * s}px`;
    petal.style.height = `${rnd(7, 12) * s}px`;
    scene.felt.append(at(petal, scene.spot));
    anim(
      petal,
      [
        { transform: "translate(-50%, -50%) scale(.4) rotate(0deg)", opacity: 0 },
        {
          transform: `translate(calc(-50% + ${tx}px), calc(-50% + ${ty}px)) rotate(${rnd(-260, 260)}deg)`,
          opacity: 1,
          offset: 0.4,
        },
        {
          transform: `translate(calc(-50% + ${tx * 1.25}px), calc(-50% + ${ty + rnd(40, 90) * s}px)) rotate(${rnd(-420, 420)}deg)`,
          opacity: 0,
        },
      ],
      { duration: rnd(1500, 2000), delay: i * 18, easing: "cubic-bezier(.2,.7,.4,1)" },
    ).onfinish = () => petal.remove();
  }

  const bloom = h("div", "ddz-fx-emoji", "🌹");
  bloom.style.fontSize = `${46 * s}px`;
  scene.felt.append(at(bloom, { x: scene.spot.x + scene.dir * 26 * s, y: scene.spot.y }));
  anim(
    bloom,
    [
      { transform: "translate(-50%, -50%) scale(.3) rotate(-24deg)", opacity: 0 },
      { transform: "translate(-50%, -50%) scale(1.2) rotate(6deg)", opacity: 1, offset: 0.6 },
      { transform: "translate(-50%, -50%) scale(1) rotate(0deg)", opacity: 1 },
    ],
    { duration: 460, easing: "cubic-bezier(.2,.8,.3,1)" },
  );
  fadeLater(bloom, 1500, 500);
}

/* ---------------------------------------------------------------- 鸡蛋 */

/** 蛋壳上先闪一道裂缝：没有这一下，看起来像「蛋直接变成了两瓣壳」。 */
function crackFlash(scene: Scene, spot: Spot): void {
  const s = scene.s;
  const crack = h("div", "ddz-fx-crack");
  crack.innerHTML =
    '<svg width="54" height="46" viewBox="0 0 54 46" aria-hidden="true">' +
    '<path d="M27 3 l-5 9 6 5 -7 7 6 5 -5 8" fill="none" stroke="#4a4034" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"></path>' +
    '<path d="M44 14 l-6 6 7 6" fill="none" stroke="#5a4f40" stroke-width="1.6" stroke-linecap="round"></path>' +
    '<path d="M10 16 l6 5 -6 7" fill="none" stroke="#5a4f40" stroke-width="1.6" stroke-linecap="round"></path>' +
    "</svg>";
  crack.style.scale = String(s);
  scene.felt.append(at(crack, { x: spot.x, y: spot.y - 4 * s }));
  anim(
    crack,
    [
      { opacity: 0, transform: "translate(-50%, -50%) scale(.9)" },
      { opacity: 1, transform: "translate(-50%, -50%) scale(1)", offset: 0.35 },
      { opacity: 1, transform: "translate(-50%, -50%) scale(1.04)", offset: 0.7 },
      { opacity: 0, transform: "translate(-50%, -50%) scale(1.1)" },
    ],
    { duration: 420 },
  ).onfinish = () => crack.remove();
}

/** 裂口是锯齿的两瓣壳：各自朝自己那侧翻出去，边转边落到桌上。 */
function shellsFly(scene: Scene, spot: Spot): void {
  const s = scene.s;
  for (const side of [-1, 1] as const) {
    const shell = h("div", "ddz-fx-shell");
    shell.style.width = `${34 * s}px`;
    shell.style.height = `${26 * s}px`;
    shell.style.clipPath =
      side < 0
        ? "polygon(0 0, 100% 0, 100% 58%, 74% 78%, 52% 56%, 30% 82%, 0 62%)"
        : "polygon(0 0, 100% 0, 100% 62%, 70% 82%, 48% 58%, 26% 78%, 0 56%)";
    shell.style.transformOrigin = side < 0 ? "100% 60%" : "0% 60%";
    scene.felt.append(at(shell, { x: spot.x, y: spot.y - 6 * s }));
    anim(
      shell,
      [
        { transform: "translate(-50%, -50%) rotate(0deg)" },
        {
          transform: `translate(calc(-50% + ${side * 34 * s}px), calc(-50% - ${14 * s}px)) rotate(${side * 28}deg)`,
          offset: 0.45,
        },
        {
          transform: `translate(calc(-50% + ${side * 46 * s}px), calc(-50% + ${32 * s}px)) rotate(${side * 68}deg)`,
          opacity: 0.9,
        },
      ],
      { duration: 620, easing: "cubic-bezier(.3,.6,.5,1)" },
    );
    fadeLater(shell, 1500, 320);
  }
}

/** 蛋壳裂开：闪一道缝 → 两瓣壳翻出去 + 碎壳屑，蛋清摊开、蛋黄压出来。 */
async function eggFx(scene: Scene): Promise<void> {
  const s = scene.s;
  const spot = scene.spot;
  const egg = eggEl();
  egg.style.scale = String(s);
  await flyTo(scene, egg, spot, 300);
  await squash(egg);
  egg.remove();
  scene.land();

  crackFlash(scene, spot);

  const white = h("div", "ddz-fx-eggwhite");
  white.style.width = `${40 * s}px`;
  white.style.height = `${40 * s}px`;
  scene.felt.append(at(white, { x: spot.x, y: spot.y + 8 * s }));
  anim(
    white,
    [
      { transform: "translate(-50%, -50%) scale(.4, .2)", opacity: 0 },
      { transform: "translate(-50%, -50%) scale(1.15, .9)", opacity: 1, offset: 0.35 },
      { transform: "translate(-50%, -50%) scale(1.7, 1.15)", opacity: 1 },
    ],
    { duration: 420, easing: "cubic-bezier(.2,.8,.4,1)" },
  );

  const yolk = h("div", "ddz-fx-yolk");
  yolk.style.width = `${26 * s}px`;
  yolk.style.height = `${22 * s}px`;
  scene.felt.append(at(yolk, { x: spot.x + 2 * s, y: spot.y + 8 * s }));
  anim(
    yolk,
    [
      { transform: "translate(-50%, -70%) scale(.3, .5)", opacity: 0 },
      { transform: "translate(-50%, -50%) scale(1.1, .92)", opacity: 1, offset: 0.4 },
      { transform: "translate(-50%, -46%) scale(1, .86)", opacity: 1 },
    ],
    { duration: 380, easing: "cubic-bezier(.2,.8,.4,1)" },
  );

  shellsFly(scene, spot);
  scatter({
    parent: scene.felt,
    cls: "ddz-fx-shard",
    origin: spot,
    count: 7,
    size: [4 * s, 8 * s],
    dist: [26 * s, Math.min(60 * s, reach(scene, spot, 60 * s) / 1.25)],
    fall: [26 * s, 52 * s],
    life: [700, 1000],
    clip: "polygon(0 0, 100% 22%, 72% 100%, 18% 78%)",
  });

  fadeLater(white, 1500, 420);
  fadeLater(yolk, 1500, 420);
}

/* ---------------------------------------------------------------- 番茄 */

/** 番茄摔烂：汁摊开一大块、果皮碎片甩出去、籽撒一地。 */
async function tomatoFx(scene: Scene): Promise<void> {
  const s = scene.s;
  const tom = tomatoEl();
  tom.style.scale = String(scene.s);
  await flyTo(scene, tom, scene.spot, 380);
  await squash(tom);
  tom.remove();
  scene.land();

  const spot = scene.spot;
  // 水渍先炸、汁再摊上来：反过来的话汁上会浮着一个圆环，看着像靶子
  ripple(scene, { x: spot.x, y: spot.y + 6 * s }, 54 * s);
  juiceSplat(scene, spot);

  scatter({
    parent: scene.felt,
    cls: "ddz-fx-skin",
    origin: spot,
    count: 11,
    size: [9 * s, 18 * s],
    dist: [36 * s, Math.min(96 * s, reach(scene, spot, 96 * s) / 1.25)],
    fall: [40 * s, 80 * s],
    life: [760, 1100],
    clip: "polygon(0 12%, 48% 0, 100% 26%, 82% 100%, 22% 86%)",
  });

  for (let i = 0; i < 9; i += 1) {
    const seed = h("div", "ddz-fx-seed");
    scene.felt.append(at(seed, spot));
    const angle = rnd(-Math.PI * 0.9, -Math.PI * 0.1);
    const far = rnd(18, 54) * s;
    anim(
      seed,
      [
        { transform: "translate(-50%, -50%) scale(.6)" },
        {
          transform: `translate(calc(-50% + ${Math.cos(angle) * far}px), calc(-50% + ${Math.sin(angle) * far}px)) scale(1)`,
          offset: 0.45,
        },
        {
          transform: `translate(calc(-50% + ${Math.cos(angle) * far * 1.1}px), calc(-50% + ${rnd(20, 46) * s}px)) scale(1)`,
        },
      ],
      { duration: rnd(680, 900), delay: i * 26, easing: "cubic-bezier(.3,.7,.6,1)" },
    );
    fadeLater(seed, 1700, 300);
  }
}

/** 番茄汁：三瓣摊开的汁 + 甩出去的水珠（一整颗圆看着像个红球，不是「打撒了」）。 */
function juiceSplat(scene: Scene, spot: Spot): void {
  const s = scene.s;
  const lobes: { dx: number; dy: number; r: number }[] = [
    { dx: 0, dy: 0, r: 30 },
    { dx: -22, dy: 9, r: 19 },
    { dx: 20, dy: 7, r: 16 },
  ];
  for (const [i, lobe] of lobes.entries()) {
    const node = h("div", "ddz-fx-juice");
    node.style.width = `${lobe.r * 2 * s}px`;
    node.style.height = `${lobe.r * 1.5 * s}px`;
    scene.felt.append(at(node, { x: spot.x + lobe.dx * s, y: spot.y + 8 * s + lobe.dy * s }));
    anim(
      node,
      [
        { transform: "translate(-50%, -50%) scale(.35)", opacity: 0 },
        { transform: `translate(-50%, -50%) scale(${1.16 + i * 0.04})`, opacity: 1, offset: 0.3 },
        { transform: "translate(-50%, -50%) scale(1.45)", opacity: 1 },
      ],
      { duration: 380 + i * 40, easing: "cubic-bezier(.2,.8,.4,1)" },
    );
    fadeLater(node, 1700 + i * 90, 460);
  }
  for (let i = 0; i < 5; i += 1) {
    const drop = h("div", "ddz-fx-juice");
    const r = rnd(3, 6);
    drop.style.width = `${r * 2 * s}px`;
    drop.style.height = `${r * 1.4 * s}px`;
    scene.felt.append(at(drop, { x: spot.x, y: spot.y }));
    const angle = rnd(-Math.PI, 0);
    const far = rnd(46 * s, Math.min(92 * s, reach(scene, spot, 92 * s) / 1.15));
    anim(
      drop,
      [
        { transform: "translate(-50%, -50%) scale(.4)", opacity: 0 },
        {
          transform: `translate(calc(-50% + ${Math.cos(angle) * far}px), calc(-50% + ${Math.sin(angle) * far}px)) scale(1)`,
          opacity: 1,
          offset: 0.55,
        },
        {
          transform: `translate(calc(-50% + ${Math.cos(angle) * far * 1.1}px), calc(-50% + ${rnd(30, 64) * s}px)) scale(.9)`,
          opacity: 0.9,
        },
      ],
      { duration: rnd(560, 760), delay: i * 24, easing: "cubic-bezier(.3,.6,.5,1)" },
    );
    fadeLater(drop, 1700, 350);
  }
}

/* ---------------------------------------------------------------- 入口 */

/** 四样道具共用的量法：毡面坐标、朝桌心的方向、按头像缩放的系数。 */
function sceneOf(kind: string, host: PropFxHost): Scene {
  const fr = host.felt.getBoundingClientRect();
  const from = host.fromAv.getBoundingClientRect();
  const to = host.toAv.getBoundingClientRect();
  const dir: 1 | -1 = to.left + to.width / 2 < fr.left + fr.width / 2 ? 1 : -1;
  const s = Math.min(1.3, Math.max(0.8, to.width / AV));
  const toC = { x: to.left + to.width / 2 - fr.left, y: to.top + to.height / 2 - fr.top };
  return {
    felt: host.felt,
    dir,
    s,
    start: { x: from.left + from.width / 2 - fr.left, y: from.top + from.height / 2 - fr.top - 6 },
    // 落在座位朝桌心的那一侧、和头像齐高：贴着人，碎片也摊得开
    spot: { x: toC.x + dir * to.width * 2, y: toC.y + to.height * 0.2 },
    land: () => host.sfx.splat(kind, host.pan),
  };
}

/** 演出入口：`kind` 是道具（`EMOTES[].prop`：coffee / rose / egg / tomato）。 */
export function playProp(kind: string, host: PropFxHost): void {
  const scene = sceneOf(kind, host);
  host.sfx.whoosh(host.pan);
  const run = (): Promise<void> => {
    if (kind === "coffee") return coffeeFx(scene);
    if (kind === "rose") return roseFx(scene);
    if (kind === "egg") return eggFx(scene);
    return tomatoFx(scene);
  };
  void run();
}
