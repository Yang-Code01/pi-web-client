/**
 * WPS 风格放映控制器（第一阶段）：全屏黑底、方向键/翻页/空格/点击翻页、右键菜单照
 * WPS 实拍 19 项（.scratch/wps-ppt-preview/evidence/runtime/NOTES.md）、fade/push 转场
 * （WPS 实测 med 档 <300ms）、黑/白幕布、倒计时、Esc 结束放映。
 *
 * 浮层挂 body（不在 #app 里）：放映按物理全屏走，不跟界面字号缩放 —— 裸 vw/vh 带
 * 「不在 #app」标记，见 wps.css 与 docs/UI-STYLE.md。
 */
import type { Deck } from "./oxml.ts";
import { drawSlide, type RenderCache } from "./render.ts";
import { clampNum, dragFloat } from "../../floatwin.ts";
import { tr } from "../../i18n/index.ts";
import "./wps.css";

const SPD_MS: Record<string, number> = { slow: 700, med: 260, fast: 130 };

interface MenuItem {
  label: string;
  icon?: string;
  end?: boolean;
  disabled?: boolean;
  submenu?: () => MenuItem[];
  run?: () => void;
}

export interface ShowHandle {
  close: () => void;
}

/** 演讲者视图入口回调（open.ts 接 presenter.ts；show.ts 不认识它，避免循环）。 */
export interface PresenterHost {
  deck: Deck;
  cache: RenderCache;
  cur: () => number;
  goto: (i: number) => void;
  closeShow: () => void;
}

export interface ShowOpts {
  /** 返回演讲者视图句柄；放映关闭时 show 负责销毁（否则 tick/poll 定时器残留）。 */
  presenter?: (host: PresenterHost) => { destroy(): void } | void;
  /** dialog 标题栏右两颗：在文件管理器中显示 / 使用默认程序打开。 */
  onReveal?: () => void;
  onOpenSystem?: () => void;
  /** 容器形态：默认 dialog（浮窗查看），fullscreen 为全屏接管。 */
  mode?: "dialog" | "fullscreen";
  /** dialog 标题栏显示的文件名。 */
  name?: string;
}

interface Trans {
  type?: string;
  dir?: string;
  spd?: string;
}

/** 放映会话的可变状态 + 动作；菜单 / 事件 / 转场都围着它转。成员一律函数属性，避免 unbound-method。 */
interface ShowState {
  deck: Deck;
  cache: RenderCache;
  root: HTMLElement;
  canvas: HTMLCanvasElement;
  veil: HTMLElement;
  menu: HTMLElement;
  cur: number;
  closed: boolean;
  veilKind: "black" | "white" | null;
  /** dialog 形态只认焦点/最近点击在浮窗内的按键；fullscreen 整体接管键盘。 */
  dialog: boolean;
  pointerIn: () => boolean;
  fit: () => void;
  goto: (i: number, t?: Trans) => void;
  next: () => void;
  prev: () => void;
  first: () => void;
  last: () => void;
  veilToggle: (kind: "black" | "white") => void;
  close: () => void;
}

export const fmtClock = (s: number) =>
  `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;

/** 倒计时浮层：点一下取消、重复点替换（之前一旦打开取消不了、重复点会叠多个）。 */
let countOv: HTMLElement | null = null;
function countdownShow(st: ShowState): void {
  countOv?.remove();
  const ov = document.createElement("div");
  ov.className = "wps-count";
  ov.title = tr("点击取消");
  ov.addEventListener("click", () => ov.remove());
  let left = 5 * 60;
  const tick = () => {
    ov.textContent = fmtClock(left);
    if (left > 0 && ov.isConnected) {
      left--;
      setTimeout(tick, 1000);
    }
  };
  countOv = ov;
  st.root.append(ov);
  tick();
}

function helpShow(st: ShowState): void {
  const ov = document.createElement("div");
  ov.className = "wps-help";
  ov.textContent = [
    tr("下一页：→ / ↓ / 空格 / PageDown / 单击"),
    tr("上一页：← / ↑ / PageUp / Backspace"),
    tr("第一页 / 最后一页：Home / End"),
    tr("黑屏 / 白屏：B / W"),
    tr("结束放映：Esc"),
  ].join("\n");
  // 挂放映根上：close() 移除 root 时一并带走（之前挂 body，结束放映后还留 6 秒）；
  // 捕获阶段监听：翻页键/Esc 被放映捕获监听 stopPropagation 后冒泡阶段收不到
  st.root.append(ov);
  const kill = () => ov.remove();
  setTimeout(kill, 6000);
  window.addEventListener("keydown", kill, { capture: true, once: true });
}

function menuItems(st: ShowState): MenuItem[] {
  const lastIdx = st.deck.slides.length - 1;
  return [
    { label: tr("下一页(N)"), icon: "›", run: st.next },
    { label: tr("上一页(P)"), icon: "‹", run: st.prev },
    { label: tr("第一页(F)"), icon: "|‹", disabled: st.cur === 0, run: st.first },
    { label: tr("最后一页(L)"), icon: "›|", disabled: st.cur === lastIdx, run: st.last },
    { label: "", disabled: true },
    {
      label: tr("定位(G)"),
      icon: "»",
      submenu: () => st.deck.slides.map((_, i) => ({ label: tr("第 {p1} 张", { p1: i + 1 }), run: () => st.goto(i) })),
    },
    { label: "", disabled: true },
    { label: tr("图片预览(Q)"), disabled: true },
    { label: "", disabled: true },
    { label: tr("墨迹画笔(O)"), icon: "✎", disabled: true, submenu: () => [] },
    { label: tr("演示焦点(S)"), icon: "◎", disabled: true, submenu: () => [] },
    {
      label: tr("屏幕(C)"),
      icon: "▭",
      submenu: () => [
        { label: tr("黑屏"), run: () => st.veilToggle("black") },
        { label: tr("白屏"), run: () => st.veilToggle("white") },
      ],
    },
    { label: tr("放大幻灯片(U)"), disabled: true },
    { label: tr("演讲备注(N)"), disabled: true },
    { label: "", disabled: true },
    { label: tr("倒计时"), icon: "⏱", run: () => countdownShow(st) },
    { label: tr("幻灯片放映帮助(H)"), icon: "?", run: () => helpShow(st) },
    { label: "", disabled: true },
    { label: tr("结束放映(E)"), icon: "⊗", end: true, run: st.close },
  ];
}

/** 子菜单 fixed 定位 + 视口钳位：靠右/靠下右键时不超出屏幕（主菜单钳位管不到子菜单）。 */
function placeSub(sub: HTMLElement, row: HTMLElement): void {
  // 子菜单 absolute 在行内（.wps-menu-item 是 position:relative，即它的包含块）：
  // 视口算好坐标后减行 rect 换算（行无边框，border 盒即参照系）
  const r = row.getBoundingClientRect();
  const mw = sub.offsetWidth || 180;
  const mh = sub.offsetHeight || 200;
  const left = r.right + mw > window.innerWidth - 8 ? Math.max(8, r.left - mw) : r.right;
  const top = Math.min(Math.max(8, r.top - 6), Math.max(8, window.innerHeight - mh - 8));
  sub.style.left = `${left - r.left}px`;
  sub.style.top = `${top - r.top}px`;
}

function buildRow(
  it: MenuItem,
  into: HTMLElement,
  closeMenu: () => void,
  openSub: (l: MenuItem[]) => HTMLElement,
): void {
  const row = document.createElement("div");
  row.className = "wps-menu-item" + (it.disabled ? " disabled" : "");
  const ic = document.createElement("span");
  ic.className = "wps-menu-ic" + (it.end ? " end" : "");
  ic.textContent = it.icon ?? "";
  const tx = document.createElement("span");
  tx.textContent = it.label;
  row.append(ic, tx);
  if (it.submenu && !it.disabled) {
    const ar = document.createElement("span");
    ar.className = "wps-menu-ar";
    ar.textContent = "›";
    row.append(ar);
    row.addEventListener("click", (ev) => {
      ev.stopPropagation();
      row
        .closest(".wps-show-menu")
        ?.querySelectorAll(".wps-menu-sub")
        .forEach((n) => n.remove());
      const sub = openSub(it.submenu!());
      row.append(sub);
      placeSub(sub, row);
    });
  } else if (!it.disabled) {
    row.addEventListener("click", (ev) => {
      ev.stopPropagation();
      it.run?.();
      closeMenu();
    });
  }
  into.append(row);
}

function buildList(
  list: MenuItem[],
  into: HTMLElement,
  closeMenu: () => void,
  openSub: (l: MenuItem[]) => HTMLElement,
): void {
  for (const it of list) {
    if (!it.label) {
      const sep = document.createElement("div");
      sep.className = "wps-menu-sep";
      into.append(sep);
      continue;
    }
    buildRow(it, into, closeMenu, openSub);
  }
}

function openMenuAt(st: ShowState, x: number, y: number): void {
  const menu = st.menu;
  menu.replaceChildren();
  const closeMenu = () => {
    menu.hidden = true;
  };
  const openSub = (list: MenuItem[]) => {
    const sub = document.createElement("div");
    sub.className = "wps-menu-sub";
    buildList(list, sub, closeMenu, openSub);
    return sub;
  };
  buildList(menuItems(st), menu, closeMenu, openSub);
  menu.hidden = false;
  const mw = menu.offsetWidth || 230;
  const mh = menu.offsetHeight || 430;
  menu.style.left = Math.min(x, window.innerWidth - mw - 8) + "px";
  menu.style.top = Math.min(y, window.innerHeight - mh - 8) + "px";
}

/** 按键 → 动作查表（switch 摊平，复杂度可控）。 */
const KEY_ACTIONS: [string[], (st: ShowState) => void][] = [
  [["ArrowRight", "ArrowDown", " ", "PageDown", "n", "N"], (st) => st.next()],
  [["ArrowLeft", "ArrowUp", "PageUp", "Backspace", "p", "P"], (st) => st.prev()],
  [["Home"], (st) => st.first()],
  [["End"], (st) => st.last()],
  [["b", "B", "."], (st) => st.veilToggle("black")],
  [["w", "W", ","], (st) => st.veilToggle("white")],
];

/** 放映浮窗或演讲者视图（挂 body、不在 root 内）里的点击/焦点都算「在内」；
 *  右键菜单也挂 body，同样算在内，否则用菜单翻页/黑幕后键盘失灵。 */
function inShowEl(root: HTMLElement, el: Element | null): boolean {
  return (
    el !== null && (root.contains(el) || el.closest(".wps-pres") !== null || el.closest(".wps-show-menu") !== null)
  );
}

function keyAllowed(st: ShowState): boolean {
  if (!st.dialog) return true;
  const ae = document.activeElement;
  return inShowEl(st.root, ae instanceof Element ? ae : null) || st.pointerIn();
}

function onKeyDown(ev: KeyboardEvent, st: ShowState): void {
  if (st.closed) return;
  // 关菜单优先于 keyAllowed：焦点移到应用里时 Esc 也应能关掉右键菜单；
  // stopPropagation 同下面裸 Esc 的理由：不拦截会把同一次 Esc 继续传给应用其他 Esc 处理器（连带关下层弹窗）
  if (!st.menu.hidden && ev.key === "Escape") {
    st.menu.hidden = true;
    ev.preventDefault();
    ev.stopPropagation();
    return;
  }
  if (!keyAllowed(st)) return;
  // 浮窗是非模态的：修饰键（Ctrl+N/P/W 等）与应用输入框里的按键不归放映管，不能吞。
  if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
  if (
    ev.target instanceof HTMLElement &&
    (ev.target.tagName === "INPUT" || ev.target.tagName === "TEXTAREA" || ev.target.isContentEditable)
  )
    return;
  if (ev.key === "Escape") {
    // 监听挂 window 捕获：不拦截会把同一次 Esc 继续传给应用其他 Esc 处理器（连带关下层弹窗）
    ev.preventDefault();
    ev.stopPropagation();
    st.close();
    return;
  }
  for (const [keys, act] of KEY_ACTIONS) {
    if (keys.includes(ev.key)) {
      act(st);
      ev.preventDefault();
      ev.stopPropagation();
      return;
    }
  }
}

/** 缩略图栏：每页一张小画布，点哪页跳哪页（WPS 编辑视图左窗格的放映版）。
 *  CSS 尺寸按稿面宽高比显式写死 + flex-shrink 0：之前高度缺省吃位图尺寸、又被 flex 列压缩，稿面比例就坏了。 */
function renderThumbs(host: HTMLElement, deck: Deck, cache: RenderCache, goto: (i: number) => void): void {
  const dpr = window.devicePixelRatio || 1;
  const thW = 104;
  const thH = Math.max(2, Math.round((thW * deck.cy) / deck.cx));
  deck.slides.forEach((_, i) => {
    const c = document.createElement("canvas");
    c.className = "wps-show-thumb";
    c.style.width = `${thW}px`;
    c.style.height = `${thH}px`;
    c.width = Math.round(thW * dpr);
    c.height = Math.round(thH * dpr);
    drawSlide(c.getContext("2d")!, deck, i, c.width, c.height, cache);
    c.addEventListener("click", () => goto(i));
    host.append(c);
  });
}

interface ShowDom {
  root: HTMLElement;
  canvas: HTMLCanvasElement;
  menu: HTMLElement;
  veil: HTMLElement;
  entry: HTMLElement;
  present: HTMLElement;
  closeBtn: HTMLElement;
  revealBtn: HTMLElement;
  systemBtn: HTMLElement;
  thumbBtn: HTMLElement;
  row: HTMLElement;
  thumbs: HTMLElement;
  backBtn: HTMLElement;
  presBtn: HTMLElement;
}

function hbtn(text: string): HTMLElement {
  const b = document.createElement("button");
  b.className = "wps-pres-hbtn";
  b.textContent = text;
  return b;
}

function buildShowDom(dialogMode: boolean, name: string): ShowDom {
  const root = document.createElement("div");
  root.className = dialogMode ? "wps-show wps-dlg" : "wps-show";
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-label", name);
  const body = document.createElement("div");
  body.className = "wps-show-body";
  const canvas = document.createElement("canvas");
  const veil = document.createElement("div");
  veil.className = "wps-show-veil";
  veil.hidden = true;
  body.append(canvas, veil);
  const menu = document.createElement("div");
  menu.className = "wps-show-menu";
  menu.hidden = true;
  const entry = document.createElement("button");
  entry.className = "wps-pres-entry";
  entry.textContent = tr("演讲者视图");
  const present = hbtn(tr("放映"));
  const closeBtn = hbtn(tr("关闭"));
  const revealBtn = hbtn(tr("在文件管理器中显示"));
  const systemBtn = hbtn(tr("使用默认程序打开"));
  const thumbBtn = hbtn(tr("缩略图"));
  // 全屏档隐藏整条标题栏（含「放映」回钮与演讲者入口），浮条补同动作两颗
  const fullbar = document.createElement("div");
  fullbar.className = "wps-full-bar";
  const presBtn = hbtn(tr("演讲者视图"));
  const backBtn = hbtn(tr("返回窗口"));
  fullbar.append(presBtn, backBtn);
  root.append(fullbar);
  const row = document.createElement("div");
  row.className = "wps-show-row";
  const thumbs = document.createElement("div");
  thumbs.className = "wps-show-thumbs";
  thumbs.hidden = true;
  row.append(thumbs, body);
  if (dialogMode) {
    const head = document.createElement("div");
    head.className = "wps-dlg-head";
    const nameEl = document.createElement("span");
    nameEl.className = "wps-dlg-name";
    nameEl.textContent = name;
    head.append(thumbBtn, nameEl);
    // 右侧动作钮包成分段控件容器（跟右栏「需要你 / 执行」同一套 macOS 分段样式）
    const tools = document.createElement("div");
    tools.className = "wps-dlg-tools";
    tools.append(present, entry, revealBtn, systemBtn, closeBtn);
    head.append(tools);
    root.append(head, row);
  } else {
    root.append(row, entry);
  }
  // 全屏档隐藏标题栏，浮条两颗委托标题栏同动作钮（钮本身还在）
  presBtn.addEventListener("click", () => entry.click());
  backBtn.addEventListener("click", () => present.click());
  return {
    root,
    canvas,
    menu,
    veil,
    entry,
    present,
    closeBtn,
    revealBtn,
    systemBtn,
    thumbBtn,
    row,
    thumbs,
    backBtn,
    presBtn,
  };
}

/** dialog 形态：画面中央打开，可拖（标题栏空白处）、可缩（右下角抓手）；返回复原居中的回调。 */
function wireDialogChrome(root: HTMLElement, fit: () => void): () => void {
  const centerDialog = () => {
    const w = Math.min(920, Math.round(window.innerWidth * 0.64));
    const h = Math.min(600, Math.round(window.innerHeight * 0.66));
    root.style.width = `${w}px`;
    root.style.height = `${h}px`;
    root.style.left = `${Math.round((window.innerWidth - w) / 2)}px`;
    root.style.top = `${Math.round((window.innerHeight - h) / 2)}px`;
    fit();
  };
  const dragOpts = { scale: () => 1, inset: () => 0, save: () => undefined };
  const head = root.querySelector<HTMLElement>(".wps-dlg-head");
  if (head) {
    dragFloat(
      head,
      root,
      "move",
      (box, dx, dy, view) => {
        root.style.left = `${clampNum(box.l + dx, 0, Math.max(0, view.vw - box.w))}px`;
        root.style.top = `${clampNum(box.t + dy, 0, Math.max(0, view.vh - box.h))}px`;
      },
      dragOpts,
    );
    head.ondblclick = (ev: MouseEvent) => {
      if ((ev.target as HTMLElement).closest("button")) return;
      centerDialog();
    };
  }
  const resize = document.createElement("div");
  resize.className = "wps-dlg-resize";
  resize.title = tr("拖动改大小（双击复原）");
  root.append(resize);
  dragFloat(
    resize,
    root,
    "size",
    (box, dx, dy, view) => {
      root.style.width = `${clampNum(box.w + dx, 480, Math.max(480, view.vw - box.l))}px`;
      root.style.height = `${clampNum(box.h + dy, 300, Math.max(300, view.vh - box.t))}px`;
      fit();
    },
    dragOpts,
  );
  resize.ondblclick = centerDialog;
  centerDialog();
  return centerDialog;
}

/** 当前页高亮：轮询比给 goto 加回调便宜，且转场动画期间也能跟。 */
function startThumbHighlight(st: ShowState, thumbs: HTMLElement, root: HTMLElement): void {
  const hl = window.setInterval(() => {
    if (st.closed || !root.isConnected) {
      window.clearInterval(hl);
      return;
    }
    Array.from(thumbs.children).forEach((c, i) => c.classList.toggle("cur", i === st.cur));
  }, 300);
}

/** 非模态浮窗：不主动拿焦点，keyAllowed 会判「在外」而按键全无效。 */
function focusShow(root: HTMLElement): void {
  root.tabIndex = -1;
  root.focus();
}

/** 滚轮翻页：缩略图栏 / 菜单自己的滚动不翻幻灯片；250ms 节流。 */
function wireWheel(root: HTMLElement, st: ShowState): void {
  let wheelAt = 0;
  root.addEventListener(
    "wheel",
    (ev) => {
      if (
        ev.target instanceof Element &&
        (ev.target.closest(".wps-show-thumbs") || ev.target.closest(".wps-show-menu"))
      )
        return;
      const t = performance.now();
      if (t - wheelAt < 250) return;
      wheelAt = t;
      if (ev.deltaY > 0) st.next();
      else if (ev.deltaY < 0) st.prev();
    },
    { passive: true },
  );
}

export function openWpsShow(deck: Deck, cache: RenderCache, onExit: () => void, opts: ShowOpts = {}): ShowHandle {
  const dialogMode = opts.mode !== "fullscreen";
  const dom = buildShowDom(dialogMode, opts.name ?? tr("演示文稿"));
  const root = dom.root;
  const { canvas, veil, menu, entry, present, closeBtn, revealBtn, systemBtn, thumbBtn, thumbs } = dom;
  document.body.append(root);
  // 右键菜单挂 body、不进 root：浮窗形态 root 有 backdrop-filter（成了 fixed 后代的包含块）
  // 和 overflow:hidden，菜单进 root 会按浮窗偏移错位、还被裁掉；子菜单是 absolute 跟菜单走
  document.body.append(menu);
  if (dialogMode) focusShow(root);
  let pres: { destroy(): void } | null = null;
  const { st, key } = createState(
    root,
    canvas,
    veil,
    menu,
    deck,
    cache,
    () => {
      pres?.destroy();
      onExit();
    },
    dialogMode,
  );
  const centerDialog = dialogMode ? wireDialogChrome(root, () => st.fit()) : () => undefined;
  thumbBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    thumbs.hidden = !thumbs.hidden;
    thumbBtn.classList.toggle("on", !thumbs.hidden);
    if (!thumbs.hidden && !thumbs.childElementCount) {
      renderThumbs(thumbs, deck, cache, (i) => st.goto(i));
    }
    // 开关缩略图栏改变画布显示宽：不重 fit 的话位图被 CSS 拉伸变形，直到下次翻页才恢复
    st.fit();
  });
  startThumbHighlight(st, thumbs, root);

  entry.addEventListener("click", (ev) => {
    ev.stopPropagation();
    // 连点先销毁旧的：直接覆盖引用会泄旧 DOM/定时器/resize 监听
    pres?.destroy();
    pres = opts.presenter?.({ deck, cache, cur: () => st.cur, goto: (i) => st.goto(i), closeShow: st.close }) ?? null;
  });
  present.addEventListener("click", (ev) => {
    ev.stopPropagation();
    const full = root.classList.toggle("wps-full");
    if (full) {
      // 内联样式压过 CSS 的 inset:0：dragFloat 的 pinFloat 还写过 bottom/transform，得一起清
      for (const p of ["left", "top", "right", "bottom", "width", "height", "transform"] as const) root.style[p] = "";
    } else {
      centerDialog();
    }
    st.fit();
  });
  revealBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    opts.onReveal?.();
  });
  systemBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    opts.onOpenSystem?.();
  });
  closeBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    st.close();
  });

  root.addEventListener("mousedown", (ev) => {
    // 只有按在画面区（body）才翻页：标题栏按钮 / 缩略图栏 / 右键菜单 / 演讲者视图钮都不算。
    // 菜单开着时左键只是取消菜单，不翻页（否则取消菜单也丢当前页）。
    if (ev.button === 0 && ev.target instanceof Element && ev.target.closest(".wps-show-body")) {
      const wasOpen = !menu.hidden;
      menu.hidden = true;
      if (!wasOpen) st.next();
    }
  });
  root.addEventListener("contextmenu", (ev) => {
    ev.preventDefault();
    openMenuAt(st, ev.clientX, ev.clientY);
  });
  wireWheel(root, st);
  window.addEventListener("keydown", key, true);
  window.addEventListener("resize", st.fit);
  st.fit();
  return { close: st.close };
}

function createState(
  root: HTMLElement,
  canvas: HTMLCanvasElement,
  veil: HTMLElement,
  menu: HTMLElement,
  deck: Deck,
  cache: RenderCache,
  onExit: () => void,
  dialog: boolean,
): { st: ShowState; key: (ev: KeyboardEvent) => void } {
  const animBox: { id: number | null } = { id: null };
  let pointerIn = false;
  const onDocDown = (ev: MouseEvent) => {
    const el = ev.target instanceof Element ? ev.target : null;
    pointerIn = el !== null && inShowEl(root, el);
    // 菜单外（画面区除外——那归 root mousedown 管关菜单或翻页）的点击关菜单：
    // 否则浮窗形态点标题栏/缩略图/应用别处菜单一直悬着，焦点移走后 Esc 也关不掉
    if (el !== null && !menu.hidden && !el.closest(".wps-show-menu") && !el.closest(".wps-show-body")) {
      menu.hidden = true;
    }
  };
  // dragFloat 在 pointerdown 里 preventDefault，随后的 mousedown 不派发：听 pointerdown 标题栏点击也更新
  document.addEventListener("pointerdown", onDocDown, true);
  const st: ShowState = {
    deck,
    cache,
    root,
    canvas,
    veil,
    menu,
    cur: 0,
    closed: false,
    veilKind: null,
    dialog,
    pointerIn: () => pointerIn,
    fit: () => {
      const dpr = window.devicePixelRatio || 1;
      const w = Math.max(2, Math.round(canvas.clientWidth * dpr));
      const h = Math.max(2, Math.round(canvas.clientHeight * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      drawSlide(canvas.getContext("2d")!, deck, st.cur, canvas.width, canvas.height, cache);
    },
    goto: (i, t) => transitionTo(st, i, t, animBox, () => st.fit()),
    next: () => {
      if (st.cur < deck.slides.length - 1) st.goto(st.cur + 1, deck.slides[st.cur + 1].transition);
    },
    prev: () => {
      if (st.cur > 0) st.goto(st.cur - 1);
    },
    first: () => st.goto(0),
    last: () => st.goto(deck.slides.length - 1),
    veilToggle: (kind) => {
      st.veilKind = st.veilKind === kind ? null : kind;
      veil.hidden = st.veilKind === null;
      veil.className = "wps-show-veil" + (st.veilKind ? " " + st.veilKind : "");
    },
    close: () => {
      if (st.closed) return;
      st.closed = true;
      if (animBox.id) cancelAnimationFrame(animBox.id);
      document.removeEventListener("pointerdown", onDocDown, true);
      window.removeEventListener("keydown", keyFn, true);
      window.removeEventListener("resize", st.fit);
      menu.remove();
      root.remove();
      onExit();
    },
  };
  function keyFn(ev: KeyboardEvent) {
    onKeyDown(ev, st);
  }
  return { st, key: keyFn };
}

/** 转场：fade = 新页淡入；push = 新页按方向推入。WPS 实测 med 档很快，这里同量级。 */
function transitionTo(
  st: ShowState,
  next: number,
  t: Trans | undefined,
  box: { id: number | null },
  done: () => void,
): void {
  const dur = SPD_MS[t?.spd ?? "med"] ?? 260;
  const from = st.cur;
  st.cur = next;
  const t0 = performance.now();
  const g = st.canvas.getContext("2d")!;
  const W = st.canvas.width;
  const H = st.canvas.height;
  const off = document.createElement("canvas");
  off.width = W;
  off.height = H;
  const og = off.getContext("2d")!;
  const step = (now: number) => {
    if (st.closed) return;
    const k = Math.min(1, Math.max(0, (now - t0) / dur));
    drawSlide(g, st.deck, from, W, H, st.cache);
    if (t?.type === "push") {
      g.save();
      // OOXML dir = 当前页被推走的方向：l 新页从右进 / u 从下进；缺省 l
      const dir = t.dir ?? "l";
      const dx = dir === "l" ? W * (1 - k) : dir === "r" ? -W * (1 - k) : 0;
      const dy = dir === "u" ? H * (1 - k) : dir === "d" ? -H * (1 - k) : 0;
      g.translate(dx, dy);
      drawSlide(g, st.deck, next, W, H, st.cache);
      g.restore();
    } else {
      // fade：新页先完整画到离屏画布再整体按 alpha 叠；drawSlide 逐层半透明叠会闪灰
      drawSlide(og, st.deck, next, W, H, st.cache);
      g.save();
      g.globalAlpha = k;
      g.drawImage(off, 0, 0);
      g.restore();
    }
    if (k < 1) box.id = requestAnimationFrame(step);
    else {
      box.id = null;
      done();
    }
  };
  if (box.id) cancelAnimationFrame(box.id);
  box.id = requestAnimationFrame(step);
}
