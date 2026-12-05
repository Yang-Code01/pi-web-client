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
/** 杯子的设计尺寸（viewBox 56×50）。 */
const CUP = { w: 56, h: 50 };
/** 杯口比杯心高多少（56×50 的杯子里杯口在 y=18，比杯心高 7px）。 */
const CUP_MOUTH = 8;
/**
 * 番茄与汁花的尺寸：按真机录到的帧量出来的比例 —— 番茄直径 ≈ 0.6×头像宽、
 * 汁花摊开 ≈ 0.8×，甩出去的汁丝再往外 0.6×。设计值再乘 `scene.s`。
 */
const TOMATO_W = 30;
const SPLAT_W = 40;
/** 壶的尺寸（viewBox 0 0 72 54）：算包围盒与壶嘴位置都要它。 */
const POT = { w: 72, h: 54 };
/** 壶嘴尖相对壶心的位置（72×54 的 viewBox 里嘴尖在 68,15）。 */
const SPOUT = { x: 32, y: -12 };
/** 壶倒咖啡时的倾角（照游戏里那口茶壶，斜过去让嘴朝下）。 */
const TILT = 58;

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

/** 白瓷杯 + 托碟（照 `chabei`）：杯口一圈金线，咖啡从底下涨上来。 */
function cupEl(): HTMLElement {
  const cup = h("div", "ddz-fx-cup");
  cup.innerHTML =
    '<svg class="ddz-fx-cup-svg" viewBox="0 0 56 50" aria-hidden="true">' +
    '<defs><linearGradient id="ddzCupBody" x1="0" y1="0" x2="0" y2="1">' +
    '<stop offset="0" stop-color="#fffdf8"></stop>' +
    '<stop offset="70%" stop-color="#f3ecdd"></stop>' +
    '<stop offset="100%" stop-color="#ded3be"></stop></linearGradient></defs>' +
    // 托碟（画在杯子之前，让杯身压住它）
    '<ellipse cx="28" cy="43" rx="22" ry="5.4" fill="#efe8d9" stroke="#c4b69e" stroke-width="1.2"></ellipse>' +
    '<ellipse cx="28" cy="42.4" rx="13" ry="3" fill="#e4dac6"></ellipse>' +
    // 杯把
    '<path d="M42.5 22c4.6 0 6.6 3.4 5.6 7.4s-4 6-8 6" fill="none" stroke="#c4b69e" stroke-width="2.4" stroke-linecap="round"></path>' +
    // 杯身
    '<path d="M12 18h32l-4 14.5a9 9 0 0 1-8.8 7.5h-6.4a9 9 0 0 1-8.8-7.5z" fill="url(#ddzCupBody)" stroke="#c4b69e" stroke-width="1.2"></path>' +
    // 杯口 + 金边
    '<ellipse cx="28" cy="18" rx="16" ry="3.3" fill="#fbf7ee" stroke="#c4b69e" stroke-width="1.2"></ellipse>' +
    '<ellipse cx="28" cy="18" rx="13.6" ry="2.4" fill="none" stroke="#c9a35b" stroke-width="1"></ellipse>' +
    // 高光
    '<path d="M17.5 22c.6 6 1.8 10 3.8 13" fill="none" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round" opacity=".85"></path>' +
    "</svg>" +
    '<div class="ddz-fx-fill"><i></i></div>' +
    '<div class="ddz-fx-mouth"></div>';
  return cup;
}

/** 青花瓷茶壶（照 `FX_ChaHu` 那把壶）：白瓷身 + 描金腰线 + 弯嘴 + 盖钮。 */
function potEl(): HTMLElement {
  const pot = h("div", "ddz-fx-pot");
  pot.innerHTML =
    `<svg viewBox="0 0 ${POT.w} ${POT.h}" width="${POT.w}" height="${POT.h}" aria-hidden="true">` +
    '<defs><radialGradient id="ddzPotBody" cx="34%" cy="22%" r="86%">' +
    '<stop offset="0" stop-color="#ffffff"></stop>' +
    '<stop offset="58%" stop-color="#f4eee0"></stop>' +
    '<stop offset="100%" stop-color="#ded2bb"></stop></radialGradient></defs>' +
    // 壶嘴（朝右上，尖端才是倒出来的地方）
    '<path d="M49 28c6.4-1.4 10.6-4.4 13.6-8.4 1.3-1.7 3.7-.5 2.8 1.4-2.6 5.6-8.4 9.2-14.8 10.4-2.2.4-3.2-2.8-1.6-3.4z" fill="#f2ebdc" stroke="#a89a83" stroke-width="1.4" stroke-linejoin="round"></path>' +
    // 壶身（圆一些：太扁会像盘子，不像茶壶）
    '<ellipse cx="33" cy="34" rx="18" ry="16" fill="url(#ddzPotBody)" stroke="#a89a83" stroke-width="1.5"></ellipse>' +
    // 盖与盖钮
    '<path d="M24 20.4c1.6-5 5.2-7 9-7s7.4 2 9 7" fill="#f8f3e8" stroke="#a89a83" stroke-width="1.4" stroke-linejoin="round"></path>' +
    '<circle cx="33" cy="13.6" r="2.4" fill="#f4eddc" stroke="#a89a83" stroke-width="1.3"></circle>' +
    // 提梁
    '<path d="M16 23c-3.6 3.4-3.6 10.4 0 13.6" fill="none" stroke="#a89a83" stroke-width="2.6" stroke-linecap="round"></path>' +
    // 描金：腰线 + 盖下一道 + 三颗点
    '<path d="M15 33c7 3 29 3 36 0" fill="none" stroke="#c9a35b" stroke-width="1.2"></path>' +
    '<path d="M25 20.8c3.4 1.2 12.6 1.2 16 0" fill="none" stroke="#c9a35b" stroke-width="1"></path>' +
    '<circle cx="33" cy="35.8" r="1" fill="#c9a35b"></circle>' +
    '<circle cx="25" cy="35.2" r=".8" fill="#c9a35b" opacity=".8"></circle>' +
    '<circle cx="41" cy="35.2" r=".8" fill="#c9a35b" opacity=".8"></circle>' +
    // 高光
    '<path d="M21 29c1.6-3 5.4-4.8 8.6-4.6" fill="none" stroke="#ffffff" stroke-width="2" stroke-linecap="round" opacity=".85"></path>' +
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

/**
 * 番茄（照真机那颗）：球面光照 —— 左上强高光、右下边缘反光、底部暖色反光，
 * 上面盖五瓣绿蒂和一小截带弯的梗。牌子一转起来能看出是个立体的球。
 */
function tomatoEl(): HTMLElement {
  const tom = h("div", "ddz-fx-tomato");
  // 尺寸照真机比例（番茄 ≈ 0.6×头像宽），`scene.s` 再按头像实际大小缩放
  tom.style.width = `${TOMATO_W}px`;
  tom.style.height = `${Math.round(TOMATO_W * 0.95)}px`;
  tom.innerHTML =
    '<svg width="48" height="46" viewBox="0 0 48 46" aria-hidden="true">' +
    "<defs>" +
    '<radialGradient id="ddzTomBody" cx="33%" cy="23%" r="78%">' +
    '<stop offset="0" stop-color="#ff9a7c"></stop>' +
    '<stop offset="34%" stop-color="#f04a32"></stop>' +
    '<stop offset="72%" stop-color="#c6221a"></stop>' +
    '<stop offset="100%" stop-color="#8b100a"></stop>' +
    "</radialGradient>" +
    '<radialGradient id="ddzTomSpec" cx="50%" cy="50%" r="50%">' +
    '<stop offset="0" stop-color="#ffffff" stop-opacity=".95"></stop>' +
    '<stop offset="65%" stop-color="#ffffff" stop-opacity=".35"></stop>' +
    '<stop offset="100%" stop-color="#ffffff" stop-opacity="0"></stop>' +
    "</radialGradient>" +
    '<radialGradient id="ddzTomBounce" cx="50%" cy="50%" r="50%">' +
    '<stop offset="0" stop-color="#ff8a5e" stop-opacity=".55"></stop>' +
    '<stop offset="100%" stop-color="#ff8a5e" stop-opacity="0"></stop>' +
    "</radialGradient>" +
    "</defs>" +
    '<ellipse cx="24" cy="26" rx="21" ry="17.5" fill="url(#ddzTomBody)"></ellipse>' +
    // 右下边缘反光 + 底部暖色反光：没有这两笔，球就是一张红纸
    '<path d="M7 32a20 16 0 0 0 30 8" fill="none" stroke="#ff8f6a" stroke-width="2.2" stroke-linecap="round" opacity=".35"></path>' +
    '<ellipse cx="28" cy="37" rx="10" ry="4.6" fill="url(#ddzTomBounce)"></ellipse>' +
    // 左上高光
    '<ellipse cx="15.5" cy="17" rx="8.5" ry="5.4" fill="url(#ddzTomSpec)"></ellipse>' +
    '<ellipse cx="14" cy="15.6" rx="3.4" ry="2" fill="#ffffff" opacity=".8"></ellipse>' +
    // 五瓣绿蒂（深浅各一片，蒂尖往外翻）+ 一小截弯梗
    '<path d="M24 11.6 28.4 6.6l-.9 4.6 4.9-.9-3.4 4.1 4.2 1.5-5 2.3z" fill="#4e9c3c"></path>' +
    '<path d="M24 11.6 19.6 6.6l.9 4.6-4.9-.9 3.4 4.1-4.2 1.5 5 2.3z" fill="#3c7d30"></path>' +
    '<path d="M24 12.4c-1.8 2-3 3.6-3.4 5.6 1.6-1 2.6-1.6 3.4-1.6s1.8.6 3.4 1.6c-.4-2-1.6-3.6-3.4-5.6z" fill="#5cae46"></path>' +
    '<path d="M24 11.4c-.6-2.4.6-4 2.6-4.4-.4 2-1.2 3.4-2.6 4.4z" fill="#3c7d30"></path>' +
    "</svg>";
  return tom;
}

/* ---------------------------------------------------------------- 通用零件 */

/** 抛物线飞过去（跑完才算数）。`spin` 是落地时转过的角度，`dur` 照游戏里的 `*_fly` 片段。 */
function flyTo(scene: Scene, node: HTMLElement, to: Spot, spin: number, dur = 600): Promise<void> {
  at(node, scene.start);
  scene.felt.append(node);
  const dx = to.x - scene.start.x;
  const dy = to.y - scene.start.y;
  // 抛物线拱起来的那一截要留出毡面上沿：从贴着上沿的座位起飞时，固定 70px 的拱顶会被 overflow 切掉
  const peak = Math.max(0, Math.min(70 * scene.s, Math.min(scene.start.y, to.y) - 46 * scene.s));
  return new Promise((done) => {
    anim(
      node,
      [
        { transform: "translate(-50%, -50%) scale(.85) rotate(0deg)", opacity: 0.9 },
        {
          transform: `translate(calc(-50% + ${dx * 0.5}px), calc(-50% + ${dy * 0.5 - peak}px)) scale(1.15) rotate(${spin * 0.45}deg)`,
          opacity: 1,
          offset: 0.55,
        },
        { transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px)) scale(1) rotate(${spin}deg)`, opacity: 1 },
      ],
      { duration: dur, easing: "cubic-bezier(.34,.5,.6,1)" },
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
      { duration: 90, easing: "cubic-bezier(.3,.8,.4,1)" },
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

/** 壶转过 TILT 度之后的包围盒半边长：72×54 的盒子转完比原来大，夹边界要按它算。 */
function potBoxHalf(potScale: number): { w: number; h: number } {
  const rad = (TILT * Math.PI) / 180;
  return {
    w: ((POT.w * Math.abs(Math.cos(rad)) + POT.h * Math.abs(Math.sin(rad))) / 2) * potScale,
    h: ((POT.w * Math.abs(Math.sin(rad)) + POT.h * Math.abs(Math.cos(rad))) / 2) * potScale,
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
  // 柱子默认朝下（+y），要指向 (dx,dy) 就是绕 +y 轴顺时针转 atan2(dx, dy)
  // ——用 atan2(dy, dx) - 90 会在 dx≠0 时把水浇到反方向去（壶一挪到杯子左边就露馅）
  const deg = (Math.atan2(to.x - from.x, to.y - from.y) * 180) / Math.PI;
  node.style.height = `${len}px`;
  scene.felt.append(at(node, from));
  anim(node, [{ transform: `rotate(${deg}deg) scaleY(0)` }, { transform: `rotate(${deg}deg) scaleY(1)` }], {
    duration: 140,
    easing: "cubic-bezier(.3,.7,.4,1)",
  });
  window.setTimeout(() => void fadeOut(node, 160), 140 + dur - 160);
}

/** 浇进杯口溅起来的小水珠（茶汤色）。 */
function splash(scene: Scene, spot: Spot, count = 3): void {
  const s = scene.s;
  for (let i = 0; i < count; i += 1) {
    const drop = h("div", "ddz-fx-molten");
    const r = rnd(1.4, 2.8);
    drop.style.width = `${r * 2 * s}px`;
    drop.style.height = `${r * 2 * s}px`;
    scene.felt.append(at(drop, spot));
    const dx = rnd(-15, 15) * s;
    anim(
      drop,
      [
        { transform: "translate(-50%, -50%) scale(.6)", opacity: 0.9 },
        {
          transform: `translate(calc(-50% + ${dx}px), calc(-50% - ${rnd(10, 20) * s}px)) scale(1)`,
          opacity: 1,
          offset: 0.45,
        },
        {
          transform: `translate(calc(-50% + ${dx * 1.2}px), calc(-50% + ${rnd(10, 18) * s}px)) scale(.8)`,
          opacity: 0,
        },
      ],
      { duration: rnd(360, 540), easing: "cubic-bezier(.3,.6,.6,1)" },
    ).onfinish = () => drop.remove();
  }
}

/**
 * 倒咖啡这整套（照 `FX_ChaHu`）：杯子先站好，茶壶飞过来、斜过去，
 * 茶汤从壶嘴浇进杯里涨满（边浇边溅、杯口涟漪），然后把壶撤走、杯子冒汽。
 * 三段时长照原特效的比例：飞过去短、浇的时间最长（那边 0.78s + 3.5s，这里压到 0.65 + 1.5）。
 */
async function coffeeFx(scene: Scene): Promise<void> {
  const s = scene.s;
  const { cup: cupAt, cupScale, potScale } = cupSpotFor(scene);
  const cup = cupEl();
  // 尺寸直接写在盒子上了，不用 `scale`：`scale` 会和 transform 里的 translate(-50%,-50%)
  // 叠在一起（translate 先被放大再位移），元素就偏离 at() 给的位置 —— 茶汤会浇偏
  cup.style.width = `${CUP.w * cupScale}px`;
  cup.style.height = `${CUP.h * cupScale}px`;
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
  pot.style.width = `${POT.w * potScale}px`;
  pot.style.height = `${POT.h * potScale}px`;
  // 落点就是最终的停放点：flyTo 的末帧带着 fill:forwards，下面那个倾斜动画会整体替换它，
  // 落点要是差一截、或者首帧不是当前角度，开始浇的那一帧就会瞬移 + 瞬转，看着是断帧。
  await flyTo(scene, pot, potAt, 0, 650);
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
    { duration: 260, easing: "cubic-bezier(.3,.7,.4,1)" },
  );
  await sleep(230);
  if (!cup.isConnected) return;
  cup.classList.add("full");
  // 茶汤比壶早一点收：壶都撤走了还挂着一根棕色水柱，看着像插了根吸管
  streamFx(scene, tip, { x: tip.x, y: mouthY + 2 }, 1180);
  // 边浇边溅：浇得久，不溅就像一根贴上去的棕色棍子
  for (let i = 0; i < 3; i += 1) {
    window.setTimeout(
      () => {
        if (!cup.isConnected) return;
        ripple(scene, { x: tip.x, y: mouthY }, (24 + i * 5) * s);
        splash(scene, { x: tip.x, y: mouthY }, 3);
      },
      90 + i * 430,
    );
  }
  await sleep(1160);
  if (!cup.isConnected) return;
  await fadeOut(pot, 260);
  steam(scene, { x: cupAt.x, y: mouthY - 4 * s }, 4, 1200);
  await sleep(880);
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

/**
 * 真机打撒那一帧的轮廓（f74，58fps 那段屏幕录像里描下来的）：近似圆、带五处浅瓣。
 * 直接把它当 path —— 用五个圆去拼的话，每瓣都自带一个高光，看起来是一把红珠子。
 */
const SPLAT_PATH =
  "M97.3 50.0 C97.2 52.7 96.7 55.6 95.8 58.1 C94.9 60.6 93.5 63.2 91.7 65.2 " +
  "C90.0 67.2 87.5 69.0 85.3 70.4 C83.1 71.8 80.2 72.3 78.4 73.8 C76.7 75.3 76.4 78.0 74.8 79.5 " +
  "C73.2 81.0 71.0 82.0 68.9 82.8 C66.8 83.6 64.6 84.0 62.4 84.2 C60.2 84.4 58.0 83.6 55.9 83.7 " +
  "C53.8 83.8 52.0 84.4 50.0 84.9 C48.0 85.4 45.8 86.3 43.6 86.5 C41.4 86.7 39.0 86.6 36.8 86.2 " +
  "C34.6 85.8 32.4 85.0 30.4 84.0 C28.4 83.0 26.4 81.6 24.8 80.1 C23.2 78.6 21.6 76.8 20.5 74.8 " +
  "C19.4 72.8 19.5 70.2 18.5 68.2 C17.5 66.2 15.8 64.8 14.5 62.9 C13.2 61.0 11.0 59.0 10.6 56.9 " +
  "C10.2 54.8 11.6 52.2 12.2 50.0 C12.8 47.8 13.2 45.7 14.2 43.7 C15.1 41.8 16.9 40.1 17.9 38.3 " +
  "C18.9 36.5 19.7 34.8 20.4 32.9 C21.1 30.9 21.3 28.7 22.1 26.6 C22.9 24.5 23.9 22.5 25.2 20.5 " +
  "C26.4 18.5 27.8 16.2 29.6 14.7 C31.4 13.2 33.9 12.4 36.1 11.7 C38.4 11.0 40.8 10.5 43.1 10.6 " +
  "C45.4 10.7 47.8 11.8 50.0 12.2 C52.2 12.6 54.4 12.7 56.6 12.8 C58.8 13.0 61.0 13.0 63.4 13.1 " +
  "C65.8 13.2 68.7 12.9 71.1 13.5 C73.5 14.1 75.7 15.4 78.0 16.6 C80.3 17.8 82.9 18.9 85.1 20.5 " +
  "C87.2 22.1 89.2 24.2 90.9 26.4 C92.6 28.6 94.1 31.0 95.1 33.6 C96.0 36.2 96.2 39.1 96.6 41.8 " +
  "C97.0 44.5 97.4 47.3 97.3 50.0 Z";

/** 番茄打撒：汁花先摊开（70ms 内），汁丝跟着甩出来（170~250ms），整段 0.7 秒内收干净。 */
function pulp(scene: Scene, spot: Spot): void {
  const s = scene.s;
  const splat = h("div", "ddz-fx-juice ddz-fx-splat");
  splat.style.width = `${SPLAT_W * s}px`;
  splat.style.height = `${SPLAT_W * s}px`;
  splat.innerHTML =
    '<svg viewBox="0 0 100 100" aria-hidden="true">' +
    '<defs><radialGradient id="ddzSplatShade" cx="38%" cy="30%" r="74%">' +
    '<stop offset="0" stop-color="#f0553a"></stop>' +
    '<stop offset="52%" stop-color="#cf2a1b"></stop>' +
    '<stop offset="88%" stop-color="#a8170f"></stop>' +
    '<stop offset="100%" stop-color="#7d0d08"></stop>' +
    "</radialGradient></defs>" +
    `<path d="${SPLAT_PATH}" fill="url(#ddzSplatShade)"></path>` +
    "</svg>";
  scene.felt.append(at(splat, { x: spot.x, y: spot.y + 6 * s }));
  anim(
    splat,
    [
      { transform: "translate(-50%, -50%) scale(.42, .3)", opacity: 0 },
      { transform: "translate(-50%, -50%) scale(.92, .84)", opacity: 1, offset: 0.55 },
      { transform: "translate(-50%, -50%) scale(1.04, .96)", opacity: 1, offset: 0.8 },
      { transform: "translate(-50%, -50%) scale(1.08, 1)", opacity: 0.96 },
    ],
    { duration: 460, easing: "cubic-bezier(.2,.85,.35,1)" },
  );
  fadeLater(splat, 900, 300);

  // 蒂：打撒之后它还在中间偏上（真机 f84 里那一小撮绿）
  const calyx = h("div", "ddz-fx-calyx");
  calyx.style.width = `${13 * s}px`;
  calyx.style.height = `${13 * s}px`;
  scene.felt.append(at(calyx, { x: spot.x, y: spot.y + 2 * s }));
  anim(
    calyx,
    [
      { transform: "translate(-50%, -50%) scale(1.5)", opacity: 0 },
      { transform: "translate(-50%, -50%) rotate(-16deg) scale(1)", opacity: 1, offset: 0.4 },
      { transform: "translate(-50%, -50%) rotate(8deg) scale(.9)", opacity: 1 },
    ],
    { duration: 480, easing: "cubic-bezier(.3,.7,.4,1)" },
  );
  fadeLater(calyx, 900, 300);
}

/** 汁丝：甩出去的一道细长「泪滴」，偏上（真机那段十几根几乎全朝左上/上/右）。 */
function juiceArcs(scene: Scene, spot: Spot): void {
  const s = scene.s;
  for (let i = 0; i < 10; i += 1) {
    const arc = h("div", "ddz-fx-arc");
    const len = rnd(17, 30) * s;
    arc.style.width = `${len}px`;
    arc.style.height = `${rnd(2.4, 4.2) * s}px`;
    scene.felt.append(at(arc, { x: spot.x, y: spot.y + 3 * s }));
    // -168°..-12° 之间平铺（屏幕坐标里 -90° 是正上方）
    const deg = -168 + (i / 9) * 156 + rnd(-6, 6);
    const far = rnd(16 * s, Math.min(34 * s, reach(scene, spot, 34 * s) / 1.2));
    const rad = (deg * Math.PI) / 180;
    const dx = Math.cos(rad) * far;
    const dy = Math.sin(rad) * far;
    anim(
      arc,
      [
        { transform: `translate(-50%, -50%) rotate(${deg}deg) scaleX(.12)`, opacity: 0 },
        {
          transform: `translate(calc(-50% + ${dx * 0.55}px), calc(-50% + ${dy * 0.55}px)) rotate(${deg}deg) scaleX(.7)`,
          opacity: 1,
          offset: 0.24,
        },
        {
          transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px)) rotate(${deg}deg) scaleX(1)`,
          opacity: 1,
          offset: 0.52,
        },
        {
          transform: `translate(calc(-50% + ${dx * 1.16}px), calc(-50% + ${(dy * 1.16 + rnd(4, 12)) * s}px)) rotate(${deg + rnd(-8, 8)}deg) scaleX(.86)`,
          opacity: 0,
        },
      ],
      { duration: rnd(380, 520), delay: i * 14, easing: "cubic-bezier(.2,.75,.4,1)" },
    ).onfinish = () => arc.remove();
  }
}

/** 甩出去的汁水点子：圆的、带一点高光和籽的影子。 */
function drops(scene: Scene, spot: Spot): void {
  const s = scene.s;
  for (let i = 0; i < 7; i += 1) {
    const drop = h("div", "ddz-fx-drop");
    const r = rnd(1.6, 3.2);
    drop.style.width = `${r * 2 * s}px`;
    drop.style.height = `${r * 1.8 * s}px`;
    scene.felt.append(at(drop, spot));
    const angle = rnd(-Math.PI * 0.94, -Math.PI * 0.06);
    const far = rnd(26 * s, Math.min(56 * s, reach(scene, spot, 56 * s) / 1.15));
    anim(
      drop,
      [
        { transform: "translate(-50%, -50%) scale(.3)", opacity: 0 },
        {
          transform: `translate(calc(-50% + ${Math.cos(angle) * far}px), calc(-50% + ${Math.sin(angle) * far}px)) scale(1)`,
          opacity: 1,
          offset: 0.42,
        },
        {
          transform: `translate(calc(-50% + ${Math.cos(angle) * far * 1.1}px), calc(-50% + ${rnd(30, 64) * s}px)) scale(.88)`,
          opacity: 0.9,
        },
      ],
      { duration: rnd(600, 820), delay: i * 24, easing: "cubic-bezier(.3,.6,.5,1)" },
    );
    fadeLater(drop, 1700, 400);
  }
}

/** 果皮碎片：外红内白的薄片，翻着落下。 */
function peel(scene: Scene, spot: Spot): void {
  const s = scene.s;
  scatter({
    parent: scene.felt,
    cls: "ddz-fx-skin",
    origin: spot,
    count: 9,
    size: [8 * s, 17 * s],
    dist: [32 * s, Math.min(88 * s, reach(scene, spot, 88 * s) / 1.25)],
    fall: [36 * s, 76 * s],
    life: [780, 1100],
    clip: "polygon(0 14%, 46% 0, 100% 24%, 84% 100%, 20% 88%)",
  });
}

/** 籽：比汁水点子小，落得慢一点。 */
function seeds(scene: Scene, spot: Spot): void {
  const s = scene.s;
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

/**
 * 扔番茄（照 `FX_ThrowTomato` 的 in 0.33 / fly 0.5 / hit 1.5）：
 * 转着飞过去 → 落地压扁 → 汁滩摊开 + 汁水点子 + 果汁丝 + 果皮碎片 + 籽。
 * 落地后要留一段「摊在那儿」的时间，不然一落地就没了，看不出打撒了。
 */
async function tomatoFx(scene: Scene): Promise<void> {
  const s = scene.s;
  const tom = tomatoEl();
  tom.style.scale = String(s);
  await flyTo(scene, tom, scene.spot, -180, 300);
  await squash(tom);
  tom.remove();
  scene.land();

  const spot = scene.spot;
  pulp(scene, spot);
  juiceArcs(scene, spot);
  drops(scene, spot);
  peel(scene, spot);
  seeds(scene, spot);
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
