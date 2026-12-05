/**
 * 窗口几何（#755）：每扇 `window` 浮层右下角一只抓手，拖完记住、双击复原。
 *
 * 和「终端几何」（D93）的分工：窗口记宽高，**拖过顶栏之后也记位置**（D536），没拖过的窗位置仍由
 * 样式决定（居中窗居中、抽屉贴底）；dock（终端 / 表格 / 幻灯片 / 预览）本来就能被拖走，几何里的
 * `l` / `t` 从一开始就有。两者存在同一个键 `pi.dialogGeom` 里，`{ [id]: { w, h, l?, t? } }`，
 * 单位一律是**布局 px**（`#app` 的 zoom 之前的值）。
 *
 * 编辑器窗口开着的时候按住**顶栏**（面板的第一条横条）就能拖走：双击顶栏 / 回车复原，
 * Alt+方向键 ±16（Shift ±64）挪位置。**贴边满高的抽屉（`edge: "left"`）不拖** —— 它钉在边上，
 * 拖走就没有「贴边」这件事了。
 *
 * 几条刻意的选择：
 * - **抓手指向遮罩（`back`）而不是面板**：面板自己可能是滚动容器（新建会话就是 `overflow-y: auto`），
 *   `position: absolute; bottom: 0` 会跟着内容一起滚走；挂遮罩上就不会。代价是要按面板的 rect 摆位置，
 *   窗口开场的位移动画期间也得跟着（所以开场那十几帧用一个短 rAF 循环对齐）。
 * - **没拖过不写 inline 尺寸**：第一次打开时宽高还是样式表那套（抽屉满宽、居中窗 `min(720px, 96vw)`、
 *   高度贴内容），拖过一次才写死 —— 内容少的窗不会莫名多出一块空白。
 * - **窄屏不装**：布局宽 < 900 时窗口本就接近满屏，拉着只会把自己卡住（拖动也一样不装）。
 * - 双击 / Enter 复原、方向键 ±16（Shift ±64）调大小；Esc 不碰，留给窗口自己的 Esc 栈（D437 / 「逐层关闭」）。
 * - **拖动只改位置、不改宽度**：满宽的窗拖到中间还是满宽，想窄自己去拉右下角那只抓手（D536）。
 *   视口变小把窗夹回可视区时**只夹显示、不覆写存储**（D536 / D465），换回大屏位置还在原处。
 */

import { appZoom } from "./modal.ts";
import { clampNum, dragFloat, type FloatBox } from "./floatwin.ts";
import { attachWindowDrag } from "./windowdrag.ts";
import { tr } from "./i18n/index.ts";
import { isExempt, type DialogId } from "./dialoggeom-ids.ts";

export type { DialogId };

const KEY = "pi.dialogGeom";
/** 抓手边长的兜底值；真实值量自 `.win-grip` 的 `offsetWidth`（CSS 的 `--win-grip-size` 是真源）。 */
const GRIP_FALLBACK = 18;
/** 每扇窗的默认地板：再小就只剩标题栏了。调用处可以覆写。 */
const FLOOR_W = 320;
const FLOOR_H = 240;
/**
 * 给一只抓手装键盘操作：方向键 ±step（Shift ×4）、Enter 复原；抓手上自己吃掉方向键（别穿到窗里的列表 / 表格）。
 * 窗口的抓手与终端的那只共用这一份 —— 终端那只是手写的（`dragFloat`），以前只补了 role / tabIndex 却没有键盘
 * 操作，焦点落在一个动不了的控件上（评审打出来的）。
 */
export function wireGripKeys(
  grip: HTMLElement,
  hooks: { step: (dx: number, dy: number) => void; reset: () => void },
): void {
  grip.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      hooks.reset();
      return;
    }
    const step = ev.shiftKey ? 64 : 16;
    const [ux, uy] = KEY_STEP[ev.key] ?? [0, 0];
    const dx = ux * step;
    const dy = uy * step;
    if (!dx && !dy) return;
    ev.preventDefault();
    ev.stopPropagation();
    hooks.step(dx, dy);
  });
}

/** 方向键各挪一步（Shift 把步子放大 4 倍，见 `wireGripKeys`）。 */
const KEY_STEP: Readonly<Record<string, readonly [number, number]>> = {
  ArrowRight: [1, 0],
  ArrowLeft: [-1, 0],
  ArrowDown: [0, 1],
  ArrowUp: [0, -1],
};
/** 布局宽小于它就当作窄屏（与 `App.compact()` 同一个阈值）。 */
const COMPACT = 900;
/**
 * 开场动画演完之前，逐帧把抓手贴回角上；最多跟这么多毫秒。
 * **别再用帧数当预算**（旧值是 18 帧）：帧数不是时间 —— 60Hz 上 18 帧 = 300ms，弹簧早演完了；
 * 170Hz 上只有 106ms，动画才演到 23%，之后没人再摆，抓手就冻在「窗还小一圈、还偏上」的位置（D502）。
 */
const SETTLE_MAX_MS = 2000;
/** 更老的「只有终端高度」那个键（Q-026 时代）。 */
const LEGACY_TERM_H = "pi.termH";

export interface Geom {
  w?: number;
  h?: number;
  l?: number;
  t?: number;
}

export interface AttachOpts {
  /** 遮罩（`position: fixed; inset: 0` 那个根）：抓手挂这儿。 */
  back: HTMLElement;
  /** 面板；不传就取 `back` 的第一个元素子节点。 */
  panel?: HTMLElement;
  /** 最小宽高（面板 px）。默认 320×240。 */
  min?: [number, number];
  /**
   * `"left"`：抽屉式窗口只拉宽 —— 抓手是**面板左缘**一条竖直的条（不是右下角那个角），
   * 横向拖改宽度，高度始终归样式表（抽屉是满高的）。默认宽高一起拉。
   */
  edge?: "left";
}

export interface WindowGeomHandle {
  grip: HTMLElement;
  /** 最大化之类的状态：true = 收起抓手、先别写 inline 尺寸（记忆留着）；false = 回到记过的大小。 */
  suspend: (on: boolean) => void;
  /**
   * 把记忆里的尺寸重新铺一遍、抓手重新贴角。给「收起 = `hidden`、不摘 DOM」的窗用：
   * 那种窗再打开时几何模块的 rAF 早就收工了，得由 `open()` 叫这一声。
   * 面板看不见时它是空操作（隐藏态 rect 全是 0，铺了也是错的）。
   */
  apply: () => void;
  /**
   * 这扇窗关掉了：当场断开 ResizeObserver、摘掉登记项。不调也行（下一次开窗 / resize 时会顺手收摊），
   * 但关得掉、又不想等的话 —— 比如面板不是 `retireOverlay` 摘掉、而是长期 `hidden` 的 —— 叫一声更干净。
   */
  dispose: () => void;
}

// ---------------------------------------------------------------- 存盘

function readAll(): Record<string, Geom> {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return {};
    const value = JSON.parse(raw) as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const out: Record<string, Geom> = {};
    for (const [id, geom] of Object.entries(value as Record<string, unknown>)) {
      const clean = sanitize(geom);
      if (clean) out[id] = clean;
    }
    return out;
  } catch {
    // 存坏了就当没存过：下一次拖动会重写
    return {};
  }
}

/** 写整张表；成功与否要告诉调用方 —— 迁移靠它决定「记不记已搬标记」（写失败还记就丢记忆）。 */
function writeAll(all: Record<string, Geom>): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(all));
    return true;
  } catch {
    // 存不下也不影响这一次使用
    return false;
  }
}

/** 只认有限的数字，且宽高得是正的：手改 localStorage 或者旧版本留下的脏值不该把窗口撑爆。 */
function sanitize(raw: unknown): Geom | null {
  if (!raw || typeof raw !== "object") return null;
  const src = raw as Record<string, unknown>;
  const geom: Geom = {};
  for (const k of ["w", "h", "l", "t"] as const) {
    // 先看 `typeof`：`Number(null)` 是 0、`Number("")` 也是 0 —— 手改坏的 `"w": null` 不该被当成 1px 的窗。
    const raw = src[k];
    if (typeof raw !== "number" || !Number.isFinite(raw)) continue;
    geom[k] = k === "w" || k === "h" ? Math.max(1, raw) : raw;
  }
  if (geom.w === undefined && geom.h === undefined && geom.l === undefined && geom.t === undefined) return null;
  return geom;
}

/**
 * `loadGeom()` 的缓存只在 **resize 那一帧** 里有效（那一帧每扇开着的窗都会问一遍，没必要每次都
 * `JSON.parse` 整张表）。帧外一律现读：`localStorage` 别处也会写（开发者工具、同源的另一个标签页、
 * 桥端某天要同步），一个常驻缓存会把旧尺寸当真 —— 这个坑是测试当场踩出来的。
 */
const geomCache = new Map<DialogId, Geom | null>();
/** 正在跑 resize 那一帧（`loadGeom()` 只在这期间走帧内缓存；别处常驻缓存会把旧尺寸当真）。 */
let resizeFrame = false;

export function loadGeom(id: DialogId): Geom | null {
  if (!resizeFrame) {
    // 不在 resize 帧里：现读，不缓存。
    return readAll()[id] ?? null;
  }
  if (geomCache.has(id)) return geomCache.get(id) ?? null;
  const geom = readAll()[id] ?? null;
  geomCache.set(id, geom);
  return geom;
}

export function saveGeom(id: DialogId, geom: Geom): void {
  const clean = sanitize(geom);
  if (!clean) return;
  const all = readAll();
  all[id] = clean;
  writeAll(all);
  geomCache.delete(id);
}

export function clearGeom(id: DialogId): void {
  const all = readAll();
  if (!(id in all)) return;
  delete all[id];
  writeAll(all);
  geomCache.delete(id);
}

/**
 * 把四个旧键搬进新键：**读一次、不删旧键**。回滚到旧构建时终端与表格还认得原来的位置 ——
 * 这是刻意留的，不是忘了清理。
 */
/** 「已经搬过了」的标记：迁移只该发生一次，否则每次挂窗都会把刚被复原 / 还原掉的旧键又搬回来。 */
const MIGRATED = "pi.dialogGeom.migrated";

export function migrateOldGeom(): void {
  try {
    if (localStorage.getItem(MIGRATED) === "1") return;
  } catch {
    // 读不到标记（禁用站点数据）就当没搬过：下面的写入也会失败，不影响这一屏
  }
  const all = readAll();
  let dirty = false;
  const put = (id: DialogId, geom: Geom | null): void => {
    if (!geom || all[id]) return;
    const clean = sanitize(geom);
    if (!clean) return;
    all[id] = clean;
    dirty = true;
  };
  const parse = (key: string): Geom | null => {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return null;
      return sanitize(JSON.parse(raw));
    } catch {
      return null;
    }
  };

  /** 旧键里可能是个裸数字（`pi.viewerW` / `pi.termH` 就是），也可能读不到 —— 一律当没有。 */
  const num = (key: string): number => {
    try {
      const raw = Number(localStorage.getItem(key));
      return Number.isFinite(raw) ? raw : NaN;
    } catch {
      return NaN;
    }
  };

  put("term", parse("pi.termGeom"));
  // Q-026 时代只记了高度（`pi.termH`），没有位置；比它还老的机器上也可能是这个键。
  if (!all.term) {
    const h = num(LEGACY_TERM_H);
    if (h >= 140) put("term", { h });
  }
  // 文件预览只记宽度（`pi.viewerW`），高度由样式和视口决定。
  const viewerW = num("pi.viewerW");
  if (viewerW >= 320) put("preview", { w: viewerW });
  put("sheet", parse("pi.sheetGeom"));
  put("slides", parse("pi.slidesGeom"));

  if (!dirty) {
    // 没有要搬的（第一次用、或者早搬过）：记一下「搬过了」，下次不用再翻旧键。
    try {
      localStorage.setItem(MIGRATED, "1");
    } catch {
      // 写不进去就下次再翻一遍（幂等）
    }
    return;
  }
  if (!writeAll(all)) return; // 配额满了 / 被禁：**别**记标记 —— 否则旧键永远不会再被搬过来
  geomCache.clear();
  try {
    localStorage.setItem(MIGRATED, "1");
  } catch {
    // 写不进去就下次再搬一遍（幂等：目标 id 已存在的不覆盖）
  }
}

/**
 * 「还原所有窗口尺寸」：所有 id 一起忘掉（含 dock 的位置），**旧键也删掉**。
 *
 * 删旧键是刻意的例外（迁移本身「读一次、不删」，那是为了回滚）：用户既然说「全还原」，
 * 旧键留着就等于把「还没搬完的旧记忆」藏在地毯下面，回滚回去反而更困惑。
 */
export function resetAllWindowGeom(): void {
  writeAll({});
  geomCache.clear();
  for (const key of ["pi.termGeom", LEGACY_TERM_H, "pi.viewerW", "pi.sheetGeom", "pi.slidesGeom"]) {
    try {
      localStorage.removeItem(key);
    } catch {
      // 删不掉也只能这样
    }
  }
}

// ---------------------------------------------------------------- 尺寸数学

/** 遮罩的内边距：板子不能顶到遮罩边上去（`.sheet-back.center` 那圈 16px）。 */
function backdropPad(back: HTMLElement): [number, number] {
  const cs = getComputedStyle(back);
  const px = (Number.parseFloat(cs.paddingLeft) || 0) + (Number.parseFloat(cs.paddingRight) || 0);
  const py = (Number.parseFloat(cs.paddingTop) || 0) + (Number.parseFloat(cs.paddingBottom) || 0);
  return [px, py];
}

/**
 * 一处浮层里同时存在两套「缩放后的坐标」：
 * - **面板空间**：写进 `panel.style.width` 的那套。挂在 `#app` 里的窗口差一个 `--ui-scale`；
 *   `.st-console` 那一族（设置 / 模型 / 产物 / 评审 …）1:1 挂 body、但自己吃 `zoom: var(--st-zoom)`
 *   （D463），差的就是它。
 * - **遮罩空间**：抓手是遮罩的子元素，它的 `left/top` 在这套里。
 *
 * 两个都**实测**（rect ÷ offsetWidth），不猜 CSS 变量：字号、控制台倍率、以后再加的缩放层都自动算进去。
 * 量不到（面板还没挂上、`display: none`）才退回 `--ui-scale`。
 */
interface Spaces {
  /** 视觉 px ÷ 面板 px。 */
  panel: number;
  /** 视觉 px ÷ 遮罩 px。 */
  host: number;
}

/**
 * 一个元素「视觉 px ÷ 自己的 CSS px」的倍率 = 从它到文档根之间所有祖先 `zoom` 的乘积。
 *
 * **为什么不用 `rect ÷ offsetWidth`**：那个比值把 `transform` 也算进去了。面板入场动画正是
 * `scale: 0.94 → 1`（`mac-window-in`，460ms 弹簧），量在动画中间就是错的；而 `apply()` 只在
 * 挂载那一刻跑一次，错的尺寸要等到下一次窗口 resize 才被纠正。按祖先链上的 `zoom` 算与动画无关：
 * `zoom` 是布局属性，不受 transform 影响，隐藏时（`display: none`）也照样读得到。
 *
 * 读 computed style 要走整条祖先链。同一个同步任务里 `apply()` 会调它好几次（`narrow()` 两次、
 * `viewBox()` 一次、`place()` 一次），所以结果**按「调度轮次」缓存**：同一轮里同一个元素只读一遍。
 *
 * 「轮次」= 一次同步的几何计算：`apply()` / `place()` / 拖拽的一步 / resize 的那一帧，各自是一个入口，
 * 入口处把轮次号 +1。轮次号**不**挂在 window resize 上 —— 字号滑杆改的是 `--ui-scale` / `--st-zoom`，
 * 那不会触发 window resize；只认 resize 的话开着的窗在改完字号后会一直拿旧倍率铺尺寸、摆抓手
 * （评审打出来的）。每个入口都是「用户做了什么之后才算一次几何」，之间一定隔着任务边界。
 * 用 WeakMap：窗口摘掉之后缓存项跟着元素被回收，不用谁去清。
 */
const zoomCache = new WeakMap<Element, { tick: number; zoom: number }>();
let tickNo = 0;

/** 开一轮新的几何计算：之后到下一次调用之前，同一个元素只读一遍 computed style。 */
function newTick(): number {
  tickNo += 1;
  return tickNo;
}

function zoomOf(el: HTMLElement): number {
  const tick = tickNo;
  const hit = zoomCache.get(el);
  if (hit && hit.tick === tick) return hit.zoom;
  // 元素不在文档里（祖先链断在半路）时不拿半截乘积当真：退回 `--ui-scale`，那是它挂上去之后的倍率。
  // 这种值**不缓存** —— 挂上去之后倍率会变，缓存了就得等下一次失效（评审打出来的）。
  if (!el.isConnected) return appZoom();
  let zoom = 1;
  for (let node: Element | null = el; node; node = node.parentElement) {
    const raw = Number.parseFloat(getComputedStyle(node).zoom);
    if (Number.isFinite(raw) && raw > 0) zoom *= raw;
  }
  zoomCache.set(el, { tick, zoom });
  return zoom;
}

function spacesOf(back: HTMLElement, panel: HTMLElement): Spaces {
  return { host: zoomOf(back), panel: zoomOf(panel) };
}

/** 面板空间里能用多大：视口（÷ 面板缩放）再扣掉遮罩留白（也要换算成面板空间）。 */
function viewBox(sp: Spaces, back: HTMLElement): { vw: number; vh: number } {
  const [padX, padY] = backdropPad(back);
  const toPanel = sp.host / sp.panel;
  return {
    vw: window.innerWidth / sp.panel - padX * toPanel,
    vh: window.innerHeight / sp.panel - padY * toPanel,
  };
}

/**
 * 铺尺寸。顺手把 `max-height` 让开：样式表里那几条盖子（`.sheet` 78vh、`.context-sheet` 92%）
 * 是为了「没拖过时别顶满」，用户既然拖了就该由指针说了算 —— 不摘的话往下拖到 78vh 就卡住、
 * 爪子还跟着手指走，像坏了。上限仍由 `viewBox()` 夹在视口里。
 */
function setBox(panel: HTMLElement, w: number, h: number): void {
  panel.style.width = `${Math.round(w)}px`;
  panel.style.height = `${Math.round(h)}px`;
  panel.style.maxHeight = "none";
}

/** 摘掉「拖过之后才写」的那几样 inline 尺寸，回到样式表说了算。 */
function clearBox(panel: HTMLElement): void {
  for (const prop of ["width", "height", "max-height"]) panel.style.removeProperty(prop);
}

/**
 * 面板现在的宽高（面板自己的 px）。用 `offsetWidth / offsetHeight`，**不用** `getBoundingClientRect()`：
 * rect 把 `transform`（入场动画的 `scale: 0.94 → 1`）也算进去，而 CSS `zoom` 链里没那一层、除不掉 ——
 * 动画中途拖一下 / 敲一下方向键，量到的就是缩小后的尺寸，存盘跟着错（233px 那种）。
 * `offsetWidth` 是布局尺寸：不吃 transform、已经是面板空间的 px，也不用再除。
 */
function measureBox(panel: HTMLElement): { w: number; h: number } {
  return { w: panel.offsetWidth, h: panel.offsetHeight };
}

// ---------------------------------------------------------------- 窗口

/**
 * 开着的窗口登记表。**一个 window 的 resize 监听管全部窗口**（不是每扇挂一个：窗口开开关关，
 * 每扇挂一个就是一条只增不减的监听器泄漏）。每次 resize 顺手把已经从文档里摘掉的收摊。
 */
interface LiveWindow {
  apply: () => void;
  place: () => void;
  drop: () => void;
  /** 这扇窗自己复原：忘掉它的记忆、摘掉拖出来的 inline 尺寸（「还原所有」时逐扇调）。 */
  reset: () => void;
}

const live = new Map<HTMLElement, LiveWindow>();
let resizeBound = false;

function bindWindowResize(): void {
  if (resizeBound) return;
  resizeBound = true;
  window.addEventListener("resize", onWindowResize);
}

/**
 * 「还原所有窗口尺寸」的第二半：`resetAllWindowGeom()` 只清存储，这里让**正开着**的窗也当场回到默认
 * （每一扇各自 `reset()`：忘记忆 + 摘 inline + 抓手复位）。不叫的话面板上拖过的尺寸还留着，
 * 用户下一次碰抓手又把它写回盘 —— 那就不叫还原。隐藏着的（`hidden` 收起）窗跳过，显示出来自然铺默认。
 */
export function resetOpenWindowGeom(): void {
  for (const [panel, win] of live) {
    if (!panel.isConnected) continue;
    win.reset();
  }
}

/** 把已经从文档里摘掉的窗口收摊（观察器断开、登记项删掉）。开窗与 resize 时各跑一次。 */
function pruneDeadWindows(): void {
  for (const [panel, win] of live) {
    if (panel.isConnected) continue;
    win.drop();
    live.delete(panel);
  }
}

/**
 * resize 事件在拖浏览器窗口时一帧来好几次；每扇开着的窗都要 `apply + place`，而那里面要读祖先链的
 * computed style 与整张 `pi.dialogGeom`。所以**一帧只做一次**（rAF 合并），并把帧号 +1：
 * 帧内 `zoomOf()` / `loadGeom()` 的缓存到这一刻统一失效 —— 每扇窗、每帧，两样各只读一遍。
 */
let resizeQueued = false;
function onWindowResize(): void {
  if (resizeQueued) return;
  resizeQueued = true;
  requestAnimationFrame(() => {
    resizeQueued = false;
    newTick();
    geomCache.clear();
    resizeFrame = true;
    try {
      pruneDeadWindows();
      for (const [panel, win] of live) {
        if (!panel.isConnected) continue;
        // 缩放之后把尺寸夹回视口、窄屏收起 / 宽屏装回来 —— 这两件事都在 `apply()` 里，
        // 别在外面再补一句 `grip.hidden = false`（会跟窄屏那一支打架）。
        win.apply();
        win.place();
      }
    } finally {
      resizeFrame = false;
      geomCache.clear();
    }
  });
}

export function attachWindowGeom(id: DialogId, opts: AttachOpts): WindowGeomHandle | null {
  if (isExempt(id)) return null;
  const back = opts.back;
  const panel = opts.panel ?? (back.firstElementChild as HTMLElement | null);
  if (!panel) return null;
  const [minW, minH] = opts.min ?? [FLOOR_W, FLOOR_H];
  const edgeX = opts.edge === "left";
  const spaces = (): Spaces => spacesOf(back, panel);
  /** 窄不窄看**遮罩空间**（视口 ÷ 宿主缩放）：与控制台自己的折叠档位（按面板宽）是两件事。 */
  const narrow = (): boolean => window.innerWidth / spaces().host < COMPACT;

  const grip = document.createElement("div");
  grip.className = edgeX ? "win-grip win-grip-x" : "win-grip";
  grip.setAttribute("role", "separator");
  if (edgeX) grip.setAttribute("aria-orientation", "vertical");
  grip.tabIndex = 0;
  // 屏幕阅读器与悬停提示说同一句话：这是什么、怎么用。
  const label = edgeX ? tr("拖动左缘调整宽度（双击复原）") : tr("拖动调整窗口大小（双击复原）");
  grip.setAttribute("aria-label", label);
  grip.title = label;
  panel.classList.add("win-grip-panel");
  back.append(grip);

  let suspended = false;
  /**
   * 面板「真的看得见」：挂在文档里，而且有 client rect。隐藏态（`hidden` / `display: none`）下
   * rect 全是 0 —— 铺尺寸没意义（显示出来 CSS 自己会铺），摆位置更是错的（爪子会落到遮罩左上角）。
   * 所以 `apply()` / `place()` 只在看得见时跑；看不见的那次跳过，显示出来之后由
   * ResizeObserver（`display: none → 可见` 会触发一次回调）与下面的 rAF 补上。
   */
  const shown = (): boolean => panel.isConnected && panel.getClientRects().length > 0;
  // 窄屏（布局宽 < 900）起步就收起；转宽屏时由 `apply()` 装回来（那次 resize 会调它）。
  if (narrow()) {
    grip.hidden = true;
    grip.tabIndex = -1;
  }

  /** 把爪子贴到面板右下角。面板开场有位移 / 缩放动画，所以登场那几帧要反复对。
   *  面板看不见（`hidden`）时 rect 全是 0，摆了等于摆到左上角 —— 那一下跳过，等显示出来再摆。 */
  const place = (): void => {
    if (!shown()) return;
    newTick();
    if (edgeX) {
      // 左缘一条与面板等高的竖条：`left/top/height` 都在遮罩空间，rect 差要除以遮罩缩放；
      // 宽度由 CSS 的 `--win-grip-x` 说了算。
      const pr = panel.getBoundingClientRect();
      const br = back.getBoundingClientRect();
      const host = spaces().host;
      grip.style.left = `${(pr.left - br.left) / host}px`;
      grip.style.top = `${(pr.top - br.top) / host}px`;
      grip.style.height = `${(pr.bottom - pr.top) / host}px`;
      return;
    }
    // 抓手是遮罩的直接子元素，`left/top` 在**遮罩空间**里（控制台窗口的遮罩与面板不是一个缩放）。
    // 边长用它**自己在这个空间里的布局尺寸**（offsetWidth）：两边同一套单位，所以面板右缘减掉它正好落在角上；
    // 别先 `Math.round` 再减 —— 缩放不是整数时（1.5×）视觉边缘落在小数上，四舍五入会差 1px。
    const size = grip.offsetWidth || GRIP_FALLBACK;
    const pr = panel.getBoundingClientRect();
    const br = back.getBoundingClientRect();
    const host = spaces().host;
    grip.style.left = `${(pr.right - br.left) / host - size}px`;
    grip.style.top = `${(pr.bottom - br.top) / host - size}px`;
  };

  /**
   * 只拉宽（`edge: "left"`）：高度永远归样式表，inline 高度一缕不留 —— 抽屉是 `height: 100%`，
   * 写死一个高度就成了半截悬在半空。旧版本在这扇窗上存过的 `h` 不必迁移：`apply()` 只认 `w`，
   * 那条记录不生效，等下一次真拖出宽度时被 `{ w }` 整条覆盖掉。
   */
  const fitWidth = (w: number): void => {
    const { vw } = viewBox(spaces(), back);
    clearBox(panel);
    panel.style.width = `${Math.round(clampNum(w, Math.min(minW, vw), vw))}px`;
  };

  const apply = (): void => {
    if (!shown()) return;
    newTick();
    // 窄屏不装、最大化期间不装：抓手收起，inline 尺寸与位置一并交回样式表（记忆留着）。
    const off = narrow() || suspended;
    grip.hidden = off;
    grip.tabIndex = off ? -1 : 0;
    if (off) {
      clearBox(panel);
      drag?.clearPos();
      place();
      return;
    }
    const geom = loadGeom(id);
    // 尺寸先铺、位置后铺：夹回视口要量最终宽高。
    if (edgeX) {
      if (geom?.w === undefined) clearBox(panel);
      else fitWidth(geom.w);
    } else if (geom?.w === undefined || geom.h === undefined) {
      // 没拖过尺寸：一次 inline 都不写，完全交给样式表（高度贴内容、抽屉满宽）。
      clearBox(panel);
    } else {
      fitBox(geom.w, geom.h);
    }
    drag?.applyPos();
    place();
  };

  /**
   * 把宽高夹进「这扇窗在当前视口里能占的范围」。下限是 `min`，**但视口本身比 `min` 还小时下限跟着视口缩**
   * （横过来的手机高度不到 240px：硬守 `minH` 窗口就溢出屏幕了 —— 拖拽与键盘原先这么干，
   * 与 `apply()` 的夹法不一致，评审打出来的）。上限是视口扣掉遮罩留白。
   */
  const fitBox = (w: number, h: number): void => {
    const { vw, vh } = viewBox(spaces(), back);
    setBox(panel, clampNum(w, Math.min(minW, vw), vw), clampNum(h, Math.min(minH, vh), vh));
  };

  const save = (): void => {
    // 只拉宽的窗：宽度没变过（抓手上一按一松、纯纵向拖、↑/↓）就不落盘 —— 量到的要么是样式表
    // 给的默认宽度、要么是 `apply()` 被视口夹过的值，记下来就是拿它覆盖用户原本的记忆。
    if (edgeX) {
      const pressed = pressW;
      pressW = undefined;
      const inline = panel.style.width;
      const w = Math.round(panel.offsetWidth);
      if (pressed !== undefined && w === pressed) return;
      panel.style.width = "";
      const base = Math.round(panel.offsetWidth); // 这一下顺带强制回流
      panel.style.width = inline;
      if (!inline) return;
      // 拉回样式表那个宽度 = 用户把记忆“拉没了”：清掉条目，下次照样式表铺，
      // 而不是把默认宽度记下来（那样一改样式表，抽屉就不跟了）。
      if (w === base) {
        clearGeom(id);
        return;
      }
      saveGeom(id, { w });
      return;
    }
    const { w, h } = measureBox(panel);
    // 与位置合并：拖过顶栏的窗，这扇窗的 `l` / `t` 不能被一次拉大小抹掉。
    saveGeom(id, { ...(loadGeom(id) ?? {}), w: Math.round(w), h: Math.round(h) });
  };

  const reset = (): void => {
    // 最大化期间抓手是收起的（看不见、tabIndex -1），但焦点可能还停在它身上：这一下 Enter / 双击
    // 不该清掉这扇窗的记忆 —— `apply()` 在 suspended 时本来也不铺尺寸，清了就是白丢。
    if (suspended) return;
    clearGeom(id);
    apply();
  };

  /** 只把**大小**忘掉（双击抓手 / 抓手上按 Enter），拖过的位置留着（D536）。 */
  const resetSize = (): void => {
    if (suspended) return;
    const geom = loadGeom(id);
    if (!geom || (geom.w === undefined && geom.h === undefined)) return;
    const { l, t } = geom;
    if (l === undefined && t === undefined) clearGeom(id);
    else saveGeom(id, { l, t });
    apply();
  };

  // 拖动位置（D536）：**顶栏当拖动条**，面板空白处不接 —— 对话正文里拖选文字不该把整扇窗挪走。
  // 贴边满高的抽屉（`edge: "left"`）没有顶栏拖动条：钉在边上就没有「位置」可言。
  const drag = edgeX
    ? null
    : attachWindowDrag({
        panel,
        back,
        scale: () => spaces().panel,
        blocked: () => narrow() || suspended,
        frozen: () => suspended,
        tick: () => newTick(),
        load: () => loadGeom(id),
        save: (geom) => saveGeom(id, geom),
        clear: () => clearGeom(id),
        reapply: () => apply(),
        onMove: place,
      });

  const suspend = (on: boolean): void => {
    suspended = on;
    grip.hidden = on || narrow();
    grip.tabIndex = on || narrow() ? -1 : 0;
    // 最大化靠 CSS 的 `width/height: 100%`，inline 尺寸与位置都会盖住它 —— 先摘掉，退出最大化时再铺回来。
    if (on) {
      clearBox(panel);
      drag?.clearPos();
    } else {
      apply();
    }
    place();
  };

  // 已经挂进文档且看得见就当场铺尺寸、当场摆位置（不能等下一帧：第一帧会看见抓手闪在窗中间）。
  // 还没挂上（多数调用点是 `back.append(sheet)` 之后、`overlay()` 之前）就等挂上再说 ——
  // 遮罩的内边距要挂进文档才量得到。
  let booted = false;
  /** 抓手按下那一刻的宽度（`save()` 用来判断「拖动」还是「点一下」）；用完即清。 */
  let pressW: number | undefined;
  if (shown()) {
    booted = true;
    apply();
    place();
  }
  /** 面板自己身上还在演的动画（入场动画、`apply()` 写的尺寸过渡）。子元素的不算：与本壳位置无关。 */
  const playing = (): boolean => panel.getAnimations().some((a) => a.playState === "running");
  // 入场动画（抽屉推进 / 窗口落下）期间 rect 一直在动，而 ResizeObserver 只认尺寸变化，看不到位移，
  // 所以先逐帧跟一遍。跟到动画**演完**为止，不是跟固定帧数：帧数在 60Hz 和 170Hz 上差三倍，
  // 按帧数收工就会在半路上停手（D502）。窗口立刻被关掉的极端情况下 `SETTLE_MAX_MS` 兜底，
  // 别留下一个永远转下去的 rAF。
  let settleToken = 0;
  const settle = (): void => {
    const token = ++settleToken;
    const startedAt = performance.now();
    const tick = (): void => {
      if (token !== settleToken) return; // 又开了一轮新的（收起再打开），这轮作废
      if (panel.isConnected) {
        if (!booted && shown()) {
          booted = true;
          apply();
        }
        place();
        if (playing() && performance.now() - startedAt < SETTLE_MAX_MS) {
          requestAnimationFrame(tick);
          return;
        }
      }
      // 收工了：最后一帧的 rect 就是动画的终值 —— 但动画如果比 `SETTLE_MAX_MS` 还长（或者被
      // 别处改了时长），收工时它还在半路。那就交给下面的 `animationend` 再摆一次。
    };
    requestAnimationFrame(tick);
  };
  settle();

  // 兜底：入场动画什么时候结束就什么时候再摆一次。`settle()` 只跟有限的一段时间，动画比它长
  // （或帧率低到追不上）时，这里是唯一的重摆时机；`place()` 幂等，多摆一次不花钱。
  const onPanelAnimEnd = (ev: AnimationEvent | TransitionEvent): void => {
    if (ev.target === panel) place();
  };
  panel.addEventListener("animationend", onPanelAnimEnd);
  panel.addEventListener("transitionend", onPanelAnimEnd);

  // 按下那一刻的宽度：`save()` 靠它分辨「用户真拉了」与「只是点了一下抓手」（后者宽度是
  // `apply()` 铺的，可能已经被视口夹小，拿它存回去就是永久丢掉了用户原来的记忆）。
  grip.addEventListener("pointerdown", () => {
    pressW = Math.round(panel.offsetWidth);
  });
  dragFloat(
    grip,
    panel,
    "size",
    (box, dx, dy) => {
      newTick();
      // 左缘往左拖 = 更宽，所以位移取反。`dx === 0` 也要走：`fitWidth` 写的是**绝对值**，
      // 拖出去再拖回原处时这一帧不重写，宽度就停在上一帧那个值上了。
      if (edgeX) fitWidth(box.w - dx);
      else fitBox(box.w + dx, box.h + dy);
      place();
    },
    // `dragFloat` 的 `scale` 是「视觉 px → 面板 px」，与存盘同一套。
    // 入场动画由 `dragFloat` 在按下时先演完，起点 rect 就是面板尺寸，不用另给布局尺寸（D463）。
    { scale: () => spaces().panel, inset: () => 0, pin: false, save },
  );

  grip.addEventListener("dblclick", resetSize);
  wireGripKeys(grip, {
    step: (dx, dy) => {
      // 抽屉的抓手只认左右：↑/↓、Shift+↑/↓ 的 `dx` 都是 0，直接当没按过 —— 不然下面那句
      // `save()` 会把「当前（样式表给的）宽度」当成用户选的宽度存下来，抽屉从此不再跟样式表。
      if (edgeX && dx === 0) return;
      newTick();
      const now = measureBox(panel);
      if (edgeX) fitWidth(now.w - dx);
      else fitBox(now.w + dx, now.h + dy);
      save();
      place();
    },
    reset: resetSize,
  });

  // 拖动位置（D536）：**顶栏当拖动条**，面板空白处不接 —— 对话正文里拖选文字不该把整扇窗挪走。
  // 接线在 `windowdrag.ts`（与上面那段 `attachWindowDrag` 是同一份），这里只剩「贴边抽屉不拖」的口径。

  // 面板自己变尺寸（内容变多、字号变了）时爪子跟着走。面板从文档里被摘掉（关窗）之后这一步
  // 由下面的常驻登记表收摊 —— 一扇窗一个 ResizeObserver，不摘就是几十个僵尸观察者。
  let wasShown = shown();
  const ro = new ResizeObserver(() => {
    if (!shown()) {
      wasShown = false;
      return;
    }
    // 从看不见到看得见（随手问 / 选文件浮层是 `hidden = true` 收起、不摘 DOM）：铺一遍，并且
    // 把「开场那十几帧」重新跟一遍 —— 显示出来那一刻入场动画照样会演，而首次挂载那一轮早就收工了。
    if (!wasShown) {
      wasShown = true;
      apply();
      settle();
      return;
    }
    place();
  });
  ro.observe(panel);

  pruneDeadWindows();
  live.set(panel, { apply, place, drop: () => ro.disconnect(), reset });
  bindWindowResize();

  const dispose = (): void => {
    const win = live.get(panel);
    if (win) win.drop();
    live.delete(panel);
    panel.removeEventListener("animationend", onPanelAnimEnd);
    panel.removeEventListener("transitionend", onPanelAnimEnd);
    grip.remove();
  };
  return { grip, suspend, apply, dispose };
}

/**
 * 给 dock 用的低层入口：量一块「布局 px」的盒子并写盘（`l` / `t` 只有 dock 写）。
 * 终端 / 表格 / 幻灯片各自的手势照旧，只把存储换成这一个键。
 */
export function saveDockGeom(id: DialogId, box: FloatBox): void {
  saveGeom(id, { l: Math.round(box.l), t: Math.round(box.t), w: Math.round(box.w), h: Math.round(box.h) });
}
