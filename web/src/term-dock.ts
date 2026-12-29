import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { clearGeom, type Geom, loadGeom, saveDockGeom, wireGripKeys } from "./dialoggeom.ts";
import { clampNum, shortDir } from "./ui-util.ts";
import { dragFloat, pinFloat } from "./floatwin.ts";
import { tr } from "./i18n/index.ts";
import { TOPBAR_ICON } from "./topbar-icon.ts";
import { type ChatView, createEl as el } from "./chat.ts";
import type { SurfaceKind, SurfaceOpts } from "./modal.ts";
import { prepareWindowZoom } from "./win-motion.ts";
import { openShellMenu } from "./term-shell-menu.ts";
import { isBusy, TermHead, type TermRowInfo } from "./term-head.ts";
import { icon } from "./icons.ts";
import { accentFor, TERM_THEMES } from "./theme.ts";
import { type Prefs } from "./prefs.ts";
import { type SessionState } from "./types.ts";
import { type IconName } from "./icons.ts";
import { type ServerFrameType } from "./frames.ts";

/** D70: one open shell — its xterm, its body, its tab button. */
/** AI 标签（#815）：term_run 开的单条命令，退出后留着。 */
export interface TermAi {
  running: boolean;
  exitCode: number | null;
  startedAt: number;
  endedAt: number | null;
  command: string;
}

export function termAiOf(msg: any): TermAi | undefined {
  if (msg?.ai !== true) return undefined;
  return {
    running: msg.running !== false,
    exitCode: typeof msg.exitCode === "number" ? msg.exitCode : null,
    startedAt: Number(msg.startedAt) || Date.now(),
    endedAt: typeof msg.endedAt === "number" ? msg.endedAt : null,
    command: String(msg.command ?? ""),
  };
}

export interface TermTab {
  id: string;
  shell: string;
  cwd: string;
  /** 卡片 / 标签上的名字（目录名，同名带 `#2`）。 */
  name: string;
  /** 最后一块输出到达的时刻；卡片上的「正在输出」靠它。 */
  lastDataAt: number;
  /** 用户标签退出后的退出码，活着是 null（AI 标签看 `ai.exitCode`）。 */
  exitCode: number | null;
  ai?: TermAi;
  /** 用 UAC 提权开的那一个（头部列表里挂「管理员」角标）。 */
  admin?: boolean;
  term: Terminal;
  fit: FitAddon;
  body: HTMLElement;
}

/** 桥发来的原始帧（`handleMsg` 拿到的就是 any）：卡片要的两个字段先窄化再用。 */
interface RawTermFrame {
  id?: string;
  data?: string;
  code?: number;
}

/** D93: 终端 dialog 的几何（布局 px），现在和每一扇窗口一起存在 `pi.dialogGeom.term`。 */
export type TermGeom = Geom;

export interface TermDockHost {
  send(msg: unknown): void;
  act(run: () => void): void;
  /** `term.error` 往对话里插一条错误提示。 */
  readonly chat: ChatView;
  compact(): boolean;
  readonly els: Record<string, HTMLElement>;
  flashToast(text: string, bad: boolean, ms: number, token?: string, onUndo?: () => void): void;
  overlay(node: HTMLElement, kind?: SurfaceKind, opts?: SurfaceOpts): void;
  readonly prefs: Prefs;
  raiseWindow(win: HTMLElement | null): void;
  readonly session: SessionState | null;
  setWideLabel(btn: HTMLElement, iconName: IconName, label: string): void;
  uiScale(): number;
  winFront: HTMLElement | null;
  wireWindowRaise(win: HTMLElement): void;
}

/**
 * xterm 在 Windows / Linux 把 Ctrl+V 按 C0 控制字符（^V = \x16）发给 pty 并 preventDefault，浏览器
 * 因此不会触发 paste —— 用户看到的就是「终端里黏贴不进去」。Ctrl+C 同理永远发 ^C，选中了字也复制
 * 不出来。把这两个键交回浏览器：Ctrl+V（macOS 的 ⌘V 本来就没被 xterm 拦，一起放行）触发 xterm 自己
 * 的 paste 监听；有选区时的 Ctrl+C 触发它的 copy 监听，没选区时照旧由 xterm 发中断。
 */
function wireTermClipboardKeys(term: Terminal): void {
  term.attachCustomKeyEventHandler((ev) => {
    if (ev.type !== "keydown" || ev.altKey || !(ev.ctrlKey || ev.metaKey)) return true;
    const key = ev.key.toLowerCase();
    if (key === "v") return false;
    if (key === "c" && term.hasSelection()) return false;
    return true;
  });
}

export class TermDock {
  private readonly host: TermDockHost;

  constructor(host: TermDockHost) {
    this.host = host;
  }

  /** Shells the bridge can open (term.list), for the ＋ menu (#23). */
  termShells: { id: string; label: string }[] = [];

  /** D70: one shell per tab, all inside one dock; the bridge owns the processes. */
  termDock: HTMLElement | null = null;

  /** C′：头部两个主控（我的 / AI 的），各带一个下拉列表。 */
  private head: TermHead | null = null;

  /** 「关闭全部」的气泡与它的那颗按钮（D506：两边都有时三选一）。 */
  private closePop: HTMLElement | null = null;

  private closeAllBtn: HTMLButtonElement | null = null;

  private termBodies: HTMLElement | null = null;

  termTabs = new Map<string, TermTab>();

  /** 上一次落给终端的主题+强调色（`theme/accent`），一样的就不重复写 16 个色号。 */
  private termThemeKey = "";

  private termActive: string | null = null;

  /** D92: the dialog is on screen (not minimized). The shells themselves live in the bridge. */
  private termOpen = false;

  /** 没有终端时顶栏按钮的 title（build() 里那句能力说明），收起/打开态改标题之后就靠它退回。 */
  termIdleTitle = "";

  /** D93: dialog 的位置 / 大小（布局 px），null = 还没读过 localStorage。 */
  private termGeom: TermGeom | null = null;

  /** D92: 什么时候发出的 `term.open`（0 = 没有在飞），shell 到了 / 报错 / 超时都会清掉它。 */
  termWantAt = 0;

  /** 没存过几何时 dialog 的多大：底部居中，宽高跟着窗口（布局 px，已按缩放折算）。 */
  private termDefaults(): { w: number; h: number } {
    const s = this.host.uiScale();
    const vw = window.innerWidth / s;
    const vh = window.innerHeight / s;
    const narrow = this.host.compact();
    return {
      w: narrow ? vw - 16 : Math.min(1080, vw - 32),
      h: narrow ? Math.min(vh * 0.42, 340) : Math.min(vh * 0.46, 420),
    };
  }

  /** 底边至少要留出的空：桌面上是 margin，窄屏上还要让开底部三标签（不 56px 与 CSS 里的 bottom 一致）。 */
  private termInset(): number {
    return this.host.compact() ? 56 : 14;
  }

  /** 终端几何存在 `pi.dialogGeom.term`（D93 的那套；旧键由 `migrateOldGeom()` 读一次搬过来）。 */
  private loadTermGeom(): Geom {
    if (this.termGeom) return this.termGeom;
    this.termGeom = loadGeom("term") ?? {};
    return this.termGeom;
  }

  private saveTermGeom(dock: HTMLElement): void {
    const s = this.host.uiScale();
    const r = dock.getBoundingClientRect();
    saveDockGeom("term", { l: r.left / s, t: r.top / s, w: r.width / s, h: r.height / s });
    this.termGeom = loadGeom("term") ?? {};
  }

  /**
   * 把存过的位置 / 大小铺到 dialog 上。没存过位置就继续用 CSS 那套底部居中（只把宽高清成算好的
   * 默认值 —— CSS 里的 `vh`/`vw` 在 `#app` 的 zoom 下会被再乘一次，铺满会溢出屏幕）。
   */
  applyTermGeom(dock: HTMLElement): void {
    const s = this.host.uiScale();
    const base = this.termDefaults();
    const geom = this.loadTermGeom();
    const vw = window.innerWidth / s;
    const vh = window.innerHeight / s - this.termInset();
    const w = clampNum(geom.w ?? base.w, Math.min(280, vw), vw);
    const h = clampNum(geom.h ?? base.h, Math.min(140, vh), vh);
    dock.style.width = `${w}px`;
    dock.style.height = `${h}px`;
    if (geom.l === undefined || geom.t === undefined) return;
    pinFloat(dock, { l: geom.l, t: geom.t, w, h }, s, this.termInset());
  }

  resetTermGeom(): void {
    const dock = this.termDock;
    this.termGeom = {};
    clearGeom("term");
    if (!dock) return;
    dock.classList.remove("pinned");
    for (const prop of ["left", "top", "bottom", "transform", "width", "height"]) dock.style.removeProperty(prop);
    this.applyTermGeom(dock);
    this.fitActiveTerm();
  }

  /** 三处拖拽共用 `floatwin.ts` 的那套骨架（和表格 / 幻灯片浮窗、每一扇窗口同一份代码）。 */
  private termDragOpts() {
    return {
      scale: () => this.host.uiScale(),
      inset: () => this.termInset(),
      save: (dock: HTMLElement) => this.saveTermGeom(dock),
    };
  }

  /** 标题栏空白处：拖走。双击复原（位置 + 大小一起忘掉）。 */
  private wireTermMove(head: HTMLElement, dock: HTMLElement): void {
    dragFloat(
      head,
      dock,
      "move",
      (box, dx, dy, view) => {
        dock.style.left = `${clampNum(box.l + dx, 0, Math.max(0, view.vw - box.w))}px`;
        dock.style.top = `${clampNum(box.t + dy, 0, Math.max(0, view.vh - box.h))}px`;
      },
      this.termDragOpts(),
    );
    head.ondblclick = (ev) => {
      if ((ev.target as HTMLElement).closest("button")) return;
      this.resetTermGeom();
    };
  }

  /**
   * 右下角：宽 + 高一起拖；键盘与每一扇窗口的抓手同一套（方向键 ±16 / Shift ±64、Enter 复原）——
   * 这只抓手是可聚焦的 `role=separator`，不给键盘操作的话焦点会落在一个动不了的控件上。
   */
  private wireTermResize(handle: HTMLElement, dock: HTMLElement): void {
    dragFloat(
      handle,
      dock,
      "size",
      (box, dx, dy, view) => {
        dock.style.width = `${clampNum(box.w + dx, 320, Math.max(320, view.vw - box.l))}px`;
        dock.style.height = `${clampNum(box.h + dy, 140, Math.max(140, view.vh - box.t))}px`;
      },
      this.termDragOpts(),
    );
    handle.ondblclick = () => this.resetTermGeom();
    const step = (dx: number, dy: number): void => {
      // 与拖拽那条同一套夹法：上限是「视口（扣掉底部 tab 那条）− 左上角在哪」，拖走过的 dock 左上角不一定是 0。
      const s = this.host.uiScale();
      const r = dock.getBoundingClientRect();
      const l = r.left / s;
      const t = r.top / s;
      const view = { vw: window.innerWidth / s, vh: window.innerHeight / s - this.termInset() };
      dock.style.width = `${clampNum(dock.offsetWidth + dx / s, 320, Math.max(320, view.vw - l))}px`;
      dock.style.height = `${clampNum(dock.offsetHeight + dy / s, 140, Math.max(140, view.vh - t))}px`;
      this.saveTermGeom(dock);
      this.fitActiveTerm();
    };
    wireGripKeys(handle, { step, reset: () => this.resetTermGeom() });
  }

  /**
   * Q-026 的老手势：顶边那条抓取带只改高度（宽不动）。底边钉住 —— 拖动改的是上边缘，双击复原。
   */
  private wireTermGrip(grip: HTMLElement, dock: HTMLElement): void {
    dragFloat(
      grip,
      dock,
      "grip",
      (box, _dx, dy) => {
        const bottom = box.t + box.h;
        const h = clampNum(box.h - dy, 140, bottom);
        dock.style.top = `${clampNum(bottom - h, 0, bottom)}px`;
        dock.style.height = `${h}px`;
      },
      this.termDragOpts(),
    );
    grip.ondblclick = () => this.resetTermGeom();
  }

  /** 拖过大小之后要重算 xterm 的列数行数（ResizeObserver 也会追一次，这里是为了拖动时就对上）。 */
  private fitActiveTerm(): void {
    const view = (this.termActive && this.termTabs.get(this.termActive)) || [...this.termTabs.values()][0];
    if (view) this.fitTerm(view);
  }

  // ---------------------------------------------------------------- terminal (Q-007 · D70 · D92)
  /**
   * 终端是一个浮在页面上的 dialog（D92）：一个 dock、多个标签，每个标签一个真的 shell（桥里
   * 不再限数量，D501）。顶栏那颗「终端」按钮只负责把它拿出来 / 把焦点带回当前标签；它被「－」收起来
   * 之后，桥里的 shell 和这里的 xterm 都还在跑，再打开看到的还是同一个进程。
   */
  openTerminal(): void {
    if (this.termTabs.size) {
      const active = (this.termActive && this.termTabs.get(this.termActive)) || [...this.termTabs.values()][0];
      this.showTermDock();
      if (active) this.activateTerm(active.id);
      return;
    }
    // 还没有 shell：先要一个，`term.opened` 到了再开 dialog。连点两下不该开出两个 shell——
    // 刚发出去 6 秒内算「正在开」；超时就当没开成，否则漏一个 frame 这颗按钮就永远不响应了。
    if (Date.now() - this.termWantAt < 6000) return;
    this.termWantAt = Date.now();
    this.requestTerminal();
  }

  /** 工具卡「在终端里看」（#815）：把那个 AI 标签切到前台、打开终端。只有这里会把终端弹出来。 */
  showAiTerm(q: { id?: string; command?: string }): void {
    let view = q.id ? this.termTabs.get(q.id) : undefined;
    if (!view && q.command) {
      view = [...this.termTabs.values()]
        .filter((t) => t.ai?.command === q.command)
        .sort((a, b) => b.ai!.startedAt - a.ai!.startedAt)[0];
    }
    if (!view) {
      this.host.flashToast(tr("这个终端标签已经关掉了"), false, 3000);
      return;
    }
    this.showTermDock();
    this.activateTerm(view.id);
  }

  /** 把 dialog 拿出来并重新 fit：它 display:none 的时候 xterm 量不出尺寸。 */
  private showTermDock(): void {
    const dock = this.ensureTermDock();
    const was = this.termOpen;
    dock.hidden = false;
    // 首次显示：按刚才那颗触发按钮重算源点缩放（开关没开时这行会清掉旧变量、退回 term-pop）。
    // 已经被顶栏 / 工具卡点开时只 raise + fit，不重播入场。
    if (!was) prepareWindowZoom(dock);
    // 点顶栏「终端」= 激活它：盖过旁边开着的文件预览，然后才轮到预览里的下一次点击把它压回去。
    this.host.raiseWindow(dock);
    this.termOpen = true;
    this.paintTermButton();
    this.paintHead();
    this.head?.show(true);
    if (was) return;
    requestAnimationFrame(() => {
      const view = (this.termActive && this.termTabs.get(this.termActive)) || [...this.termTabs.values()][0];
      if (!view) return;
      this.fitTerm(view);
      view.term.focus();
    });
  }

  /** D92「－」：收起，不是结束。桥里的 shell 与这里的 xterm 都还活着，再点顶栏就回到原样。快捷键开 ↔ 关也走这里。 */
  collapse(): void {
    if (!this.termDock) return;
    this.termDock.hidden = true;
    this.termOpen = false;
    this.head?.show(false);
    this.paintTermButton();
  }

  /**
   * 顶栏那颗按钮的字：几个 shell 在跑就写几个，收起状态也看得到。
   *
   * 三种状态要一眼分得清（#756）：「没有终端」「开着」「收起来了」以前只有明暗一档差别，收起来与
   * 关掉看着一样。现在收起态在字后面挂三根小音柱（音乐 / 播客那个「正在播放」的记号）—— 柱子在动就
   * 说明 shell 还在跑，点一下就回来；关掉之后音柱消失，按钮回灰色。状态同时写进 `data-term-state`，
   * CSS 与探针都按它取。
   *
   * `paintChrome()` 会用 `setWideLabel()` 把按钮的子节点整个换掉（切会话 / 改语言 / 换壳都经过它），
   * 所以那边重画之后必须再调一次这个方法，否则数量与 AI 徽标就没了。
   */
  paintTermButton(): void {
    const btn = this.host.els.term;
    if (!btn) return;
    const n = this.termTabs.size;
    const state = n === 0 ? "off" : this.termOpen ? "open" : "min";
    this.host.setWideLabel(btn, TOPBAR_ICON.terminal, n > 1 ? tr("终端 {p1}", { p1: n }) : tr("终端"));
    // #815：AI 在终端里跑着几条命令，按钮上挂个计数（不弹出终端，用户想看再点）。
    const aiRunning = [...this.termTabs.values()].filter((t) => t.ai?.running).length;
    btn.dataset.aiRunning = String(aiRunning);
    if (aiRunning > 0) {
      const badge = el("span", "term-ai-count", `AI ${aiRunning}`);
      badge.title = tr("AI 在终端里跑着 {p1} 条命令", { p1: aiRunning });
      btn.append(badge);
    }
    btn.classList.toggle("term-live", n > 0);
    btn.dataset.termState = state;
    // 不嵌套三元：三个状态三条句子，日后加状态往上加一行就行。
    if (state === "min") {
      btn.title = n > 1 ? tr("{p1} 个终端还在后台跑，点一下收回来", { p1: n }) : tr("终端还在后台跑，点一下收回来");
    } else if (state === "open") {
      btn.title = tr("终端已打开，点一下回到当前标签");
    } else {
      btn.title = this.termIdleTitle || tr("终端");
    }
    btn.setAttribute("aria-label", btn.title);
    if (state === "min") {
      // 三根音柱而不是一枚贴在图标角上的圆点：圆点要贴住图标才能看出属于它，一贴就成了贴纸；
      // 音柱排在字后面、跟着基线走，深浅两套主题都干净，动静也够看得见。
      const bars = el("span", "term-bars");
      bars.setAttribute("aria-hidden", "true");
      for (let i = 0; i < 3; i += 1) bars.append(el("i"));
      btn.append(bars);
    }
  }

  /** Ask the bridge for one more shell, starting in the session's cwd. */
  private requestTerminal(shell?: string): void {
    const cwd = this.host.session?.cwd ?? undefined;
    this.host.send({ type: "term.open", cols: 100, rows: 26, cwd, ...(shell ? { shell } : {}) });
  }

  /** The dialog is created once and shared by every tab; `term.opened` / `term.replay` fill it. */
  private ensureTermDock(): HTMLElement {
    if (this.termDock) return this.termDock;
    const dock = el("section", "term-dock");
    // 收起态起步：有没有 shell 在跑，由顶栏那颗按钮说。
    dock.hidden = true;
    const grip = el("div", "term-grip");
    grip.title = tr("拖动调整终端高度（双击复原）");
    const head = el("div", "term-head");
    const title = el("div", "term-head-title");
    title.append(icon(TOPBAR_ICON.terminal), el("span", "term-head-name", tr("终端")));
    const more = el("button", "term-new", tr("＋")) as HTMLButtonElement;
    more.title = tr("再开一个终端，可选 shell");
    more.onclick = () => openShellMenu(more, this.termShells, (shell) => this.requestTerminal(shell));
    const admin = el("button", "term-btn term-admin", tr("管理员")) as HTMLButtonElement;
    admin.title = tr("在这里再开一个管理员终端标签（弹一次 UAC，点「是」后就在网页里用）");
    admin.onclick = () => {
      const active = this.termActive ? this.termTabs.get(this.termActive) : null;
      // 管理员终端也是网页里的一个标签：桥用 UAC 拉起提权的中转进程，经管道把 shell 转回来，
      // 不再在桌面上另开一个窗口。沿用当前标签的 shell 与目录。
      const shell = active ? this.termShells.find((s) => s.label === active.shell)?.id : undefined;
      const cwd = active?.cwd || this.host.session?.cwd || "";
      this.host.act(() => {
        this.termWantAt = Date.now();
        this.host.send({ type: "term.open", admin: true, cols: 100, rows: 26, cwd, ...(shell ? { shell } : {}) });
        this.host.flashToast(tr("等你在 UAC 里点「是」……管理员终端会作为新标签出现在这里"), false, 6000);
      });
    };
    // D92: 收起 ≠ 关掉。这颗把视图藏起来，shell 继续跑；要真结束，用标签上的 × 或「关闭」。
    const min = el("button", "term-btn min-btn", tr("－")) as HTMLButtonElement;
    min.title = tr("最小化：收回顶栏的「终端」按钮，shell 继续在后台跑（标签上的 × 才结束它）");
    min.onclick = () => this.collapse();
    // D506：一颗「关闭全部」，点开先说清要关哪一边（人开的 / AI 开的 / 全关）。
    const close = el("button", "term-btn term-close-all", tr("关闭全部")) as HTMLButtonElement;
    close.title = tr("一次关掉多个终端（可以只关人开的，或只关 AI 开的）");
    close.setAttribute("aria-haspopup", "dialog");
    close.setAttribute("aria-expanded", "false");
    close.onclick = () => this.openCloseAll(close);
    this.closeAllBtn = close;
    // C′：两个主控自己管分组、chip、下拉、清退与 12 个的提醒；dock 只把它插进标题栏。
    const bar = new TermHead({
      snapshot: () => this.termRows(),
      activate: (id) => this.activateTerm(id),
      close: (id) => this.closeTermTab(id, true),
      newTerminal: (anchor) => openShellMenu(anchor, this.termShells, (shell) => this.requestTerminal(shell)),
      hintTooMany: (n) => this.host.flashToast(tr("已经有 {p1} 个终端在跑，关掉不用的会更顺", { p1: n }), false, 6000),
      toast: (text, bad) => this.host.flashToast(text, bad, 2500),
    });
    this.head = bar;
    head.append(title, bar.el, more, el("div", "spacer"), admin, min, close);
    const bodies = el("div", "term-bodies");
    // D93: 右下角那颗抓取带拖宽 + 拖高；标题栏空白处拖走整个 dialog。
    const resize = el("div", "win-grip");
    // 可访问性与 `attachWindowGeom` 装出来的抓手一致（role / 名字 / 可聚焦），别让终端那只成为例外。
    resize.setAttribute("role", "separator");
    resize.setAttribute("aria-label", tr("拖动调整终端大小（双击复原）"));
    resize.tabIndex = 0;
    resize.title = tr("拖动调整终端大小（双击复原）");
    dock.append(grip, head, bar.tray, bodies, resize);
    this.host.wireWindowRaise(dock);
    // 浮在页面上（overlay 进 #app，跟着外观缩放）：终端不再占对话栏的宽度，也就没有 Q-026 里
    // 「先折叠右栏」那件事了。
    this.host.overlay(dock, "dock");
    this.wireTermGrip(grip, dock);
    this.wireTermMove(head, dock);
    this.wireTermResize(resize, dock);
    this.applyTermGeom(dock);
    // 窗口变小了，别把 dialog 留在屏幕外面。
    window.addEventListener("resize", () => {
      if (this.termDock) this.applyTermGeom(this.termDock);
    });
    this.termDock = dock;
    this.termBodies = bodies;
    return dock;
  }

  /** One tab = one shell: its own xterm, its own body, its own socket id. */
  /** 终端配色：主题那套 16 色 + 当前强调色当光标（浅底主题下已经是亮色模式那一档，饱和度跟设置走）。 */
  private termPalette(): { [key: string]: string } {
    return {
      ...TERM_THEMES[this.host.prefs.theme],
      cursor: accentFor(this.host.prefs.theme, this.host.prefs.macAccent, this.host.prefs.accentTone).accent,
    };
  }

  /** 主题/强调色/饱和度变了就把配色写给所有已开的终端；同一组（`theme/accent/tone`）只写一次。 */
  paintTermThemes(): void {
    const key = `${this.host.prefs.theme}/${this.host.prefs.macAccent}/${this.host.prefs.accentTone}`;
    if (key === this.termThemeKey) return;
    this.termThemeKey = key;
    const palette = this.termPalette();
    for (const view of this.termTabs.values()) view.term.options.theme = palette;
  }

  addTermTab(id: string, shell: string, cwd: string, admin = false, ai?: TermAi): TermTab {
    const existing = this.termTabs.get(id);
    if (existing) return existing;
    const dock = this.ensureTermDock();
    // D92: 标签可能在 dialog 收起时到达（刷新后接管上一个页面留下的 shell）。xterm 在挂载时就量
    // 字符宽，display:none 的容器量出来是 0 —— 所以先让它可见再挂，没人在等就同一个任务里收回去。
    // AI 标签（#815）从不把终端弹出来：用户在干别的，命令在后台跑，想看再点。
    const keep = !ai && (this.termWantAt > 0 || this.termOpen);
    const wasOpen = this.termOpen;
    dock.hidden = false;
    // The tab shows the directory (the dock is obviously a shell; the shell name lives in the title),
    // plus an ordinal — two shells in the same cwd would otherwise read identically, and "…#2" appended
    // to `powershell · …` is exactly what the ellipsis eats first.
    const base = cwd ? shortDir(cwd) : shell;
    const twins = [...this.termTabs.values()].filter((t) => (t.cwd ? shortDir(t.cwd) : t.shell) === base).length;
    const name = twins ? `${base} #${twins + 1}` : base;
    const body = el("div", "term-body");
    body.dataset.id = id;
    paintAdminMark(body, admin);
    this.termBodies!.append(body);

    const term = new Terminal({
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
      fontSize: 13,
      cursorBlink: true,
      scrollback: 4000,
      theme: this.termPalette(),
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(body);

    const view: TermTab = {
      id,
      shell,
      cwd,
      name,
      lastDataAt: 0,
      exitCode: null,
      admin,
      term,
      fit,
      body,
      ...(ai ? { ai } : {}),
    };
    this.termTabs.set(id, view);
    if (ai) this.paintAiTab(view);
    this.paintTermButton();
    wireTermClipboardKeys(term);
    term.onData((data) => this.host.send({ type: "term.input", id, data }));
    term.onResize(({ cols, rows }) => this.host.send({ type: "term.resize", id, cols, rows }));
    // A hidden body has no measurable size, so only the visible tab is worth fitting here.
    new ResizeObserver(() => {
      if (this.termOpen && this.termActive === id) this.fitTerm(view);
    }).observe(body);
    // AI 标签不抢当前标签：已有别的标签在前台时只挂上去，不切过去（也就不抢焦点）。
    const steal = !ai || !this.termActive || !this.termTabs.has(this.termActive);
    if (steal) this.activateTerm(id);
    else body.hidden = true;
    if (ai && wasOpen) {
      // dock 本来就开着：保持开着，焦点留在用户原来的标签上。
      dock.hidden = false;
      this.termOpen = true;
      this.paintHead();
      return view;
    }
    // `keep` was read before mounting: the tab may have arrived for a minimized dialog, and a
    // terminal nobody asked for must not pop up on its own.
    if (keep) {
      this.termWantAt = 0;
      this.showTermDock();
    } else {
      dock.hidden = true;
      this.termOpen = false;
    }
    this.paintHead();
    return view;
  }

  private fitTerm(view: TermTab): void {
    try {
      view.fit.fit();
    } catch {
      // the panel can be hidden mid-layout; the next resize event retries
    }
  }

  /** 关闭全部：两边都有时三选一，只有一边时一句确认（D506）。 */
  private openCloseAll(anchor: HTMLButtonElement): void {
    this.dropClosePop();
    const rows = this.termRows();
    if (!rows.length) {
      this.disposeTermDock();
      return;
    }
    const mine = rows.filter((row) => !row.ai).length;
    const ai = rows.length - mine;
    const pop = el("div", "term-close-pop");
    pop.setAttribute("role", "dialog");
    pop.append(el("div", "term-close-pop-head", mine && ai ? tr("关掉哪一部分？") : tr("确认关闭？")));
    const add = (label: string, pick: "mine" | "ai" | "all" | null, bad = false): void => {
      const btn = el("button", `term-close-pop-btn${bad ? " bad" : ""}${pick ? "" : " cancel"}`, label);
      btn.type = "button";
      btn.onclick = () => {
        this.dropClosePop();
        if (pick) this.closeAllPick(pick);
      };
      pop.append(btn);
    };
    if (mine && ai) {
      add(tr("只关「我开的」 {p1} 个", { p1: mine }), "mine");
      add(tr("只关「AI 开的」 {p1} 个", { p1: ai }), "ai");
      add(tr("全部关掉 {p1} 个", { p1: rows.length }), "all", true);
    } else {
      add(tr("关掉这 {p1} 个", { p1: rows.length }), "all", true);
    }
    add(tr("取消"), null);
    const dock = this.termDock;
    if (!dock) return;
    dock.append(pop);
    this.closePop = pop;
    anchor.setAttribute("aria-expanded", "true");
    document.addEventListener("mousedown", this.closePopAway, true);
    document.addEventListener("keydown", this.closePopEsc);
  }

  private readonly closePopAway = (ev: MouseEvent): void => {
    const target = ev.target as Node;
    if (this.closePop?.contains(target) || this.closeAllBtn?.contains(target)) return;
    this.dropClosePop();
  };

  private readonly closePopEsc = (ev: KeyboardEvent): void => {
    if (ev.key === "Escape") this.dropClosePop();
  };

  private dropClosePop(): void {
    this.closePop?.remove();
    this.closePop = null;
    document.removeEventListener("mousedown", this.closePopAway, true);
    document.removeEventListener("keydown", this.closePopEsc);
    this.closeAllBtn?.setAttribute("aria-expanded", "false");
  }

  /** 选了哪一边：关掉这一边的全部 shell；还有剩下的就收回顶栏，一个不剩就自然关窗。 */
  private closeAllPick(pick: "mine" | "ai" | "all"): void {
    const ids = this.termRows()
      .filter((row) => pick === "all" || (pick === "mine") === (row.ai === null))
      .map((row) => row.id);
    for (const id of ids) this.closeTermTab(id, true);
    const left = this.termTabs.size;
    if (left > 0) {
      this.collapse();
      this.host.flashToast(tr("关掉了 {p1} 个终端，还剩 {p2} 个", { p1: ids.length, p2: left }), false, 4000);
    } else {
      this.host.flashToast(tr("关掉了 {p1} 个终端", { p1: ids.length }), false, 2500);
    }
  }

  /** AI 标签的状态改了：头部按快照重画（运行中 / 退出码），顶栏的计数也跟着刷。 */
  paintAiTab(view: TermTab): void {
    if (!view.ai) return;
    this.paintHead();
    this.paintTermButton();
  }

  private activateTerm(id: string): void {
    const view = this.termTabs.get(id);
    if (!view) return;
    this.termActive = id;
    for (const [tid, other] of this.termTabs) {
      other.body.hidden = tid !== id;
    }
    this.paintHead();
    this.head?.reveal(id);
    // 收起的时候不 fit 也不抢焦点：容器是 display:none，量出来的尺寸没有意义（showTermDock 补）。
    if (!this.termOpen) return;
    requestAnimationFrame(() => {
      this.fitTerm(view);
      view.term.focus();
    });
  }

  /** `kill` = also tell the bridge to end the process (false when the bridge said it is already gone). */
  closeTermTab(id: string, kill: boolean): void {
    const view = this.termTabs.get(id);
    if (!view) return;
    if (kill) {
      this.host.send({ type: "term.close", id });
      // 桥关标签不广播任何帧：命令进度条靠这个事件撤掉那一行（#1183）。
      window.dispatchEvent(new CustomEvent("pi-term-closed", { detail: { id } }));
    }
    view.term.dispose();
    view.body.remove();
    this.termTabs.delete(id);
    this.paintTermButton();
    this.paintHead();
    if (this.termActive !== id) return;
    this.termActive = null;
    const next = [...this.termTabs.keys()][0];
    if (next) this.activateTerm(next);
    else this.disposeTermDock();
  }

  private disposeTermDock(): void {
    this.dropClosePop();
    for (const id of [...this.termTabs.keys()]) this.closeTermTab(id, false);
    if (this.termDock && this.host.winFront === this.termDock) this.host.winFront = null;
    this.head?.dispose();
    this.termDock?.remove();
    this.termDock = null;
    this.head = null;
    this.termBodies = null;
    this.termActive = null;
    this.termOpen = false;
    this.termWantAt = 0;
    this.paintTermButton();
  }

  /** 头部快照：两个主控自己不存真相，每次重画都从这里取。 */
  private termRows(): TermRowInfo[] {
    return [...this.termTabs.values()].map((t) => ({
      id: t.id,
      name: t.name,
      cwd: t.cwd,
      active: t.id === this.termActive,
      exitCode: t.exitCode,
      admin: t.admin === true,
      ai: t.ai ? { running: t.ai.running, exitCode: t.ai.exitCode, command: t.ai.command } : null,
      lastDataAt: t.lastDataAt,
    }));
  }

  private paintHead(): void {
    this.head?.refresh();
  }

  /** 输出到了：记下时间（卡片上的「正在输出」），再写进 xterm。 */
  private onTermData(msg: RawTermFrame): void {
    const view = msg.id ? this.termTabs.get(msg.id) : undefined;
    if (!view) return;
    const now = Date.now();
    const wasBusy = isBusy(view.lastDataAt, now);
    view.lastDataAt = now;
    if (typeof msg.data === "string") view.term.write(msg.data);
    // 只在「空闲 → 正在输出」这条边上重画头部：之后由 TermHead 的 500ms 时钟接住，1.5s 后自己停。
    // 以前这里一次都不画，时钟也就永远等不到第一下（头部状态点从不亮）。
    if (!wasBusy) this.paintHead();
  }

  /** 进程退了：页面上写一行提示，标签留着；用户标签记下退出码（卡片上画 ✓ / ✗N）。 */
  private onTermExit(msg: RawTermFrame): void {
    const exited = msg.id ? this.termTabs.get(msg.id) : undefined;
    const code = typeof msg.code === "number" ? msg.code : 0;
    exited?.term.write(tr("\r\n[进程已退出，exit {p1}]\r\n", { p1: code }));
    if (exited && !exited.ai) exited.exitCode = code;
    if (exited?.ai) {
      exited.ai = { ...exited.ai, running: false, exitCode: code, endedAt: Date.now() };
      this.paintAiTab(exited);
    }
    this.paintHead();
  }

  /** 桥发来的 `term.*` 帧（从 App.onMessage 搬来，docs/PLAN-app-split.md 第 2 阶段）；认领了返回 true，否则交回 App。 */
  handleMsg(msg: any): boolean {
    switch (msg.type as ServerFrameType) {
      case "term.opened": {
        this.addTermTab(
          String(msg.id ?? ""),
          String(msg.shell ?? "shell"),
          String(msg.cwd ?? ""),
          msg.admin === true,
          termAiOf(msg),
        );
        break;
      }
      case "term.list": {
        if (Array.isArray(msg.shells))
          this.termShells = msg.shells.map((x: { id?: unknown; label?: unknown }) => ({
            id: String(x.id ?? ""),
            label: String(x.label ?? x.id ?? ""),
          }));
        // D70: the shells outlive the page. Adopt whatever the bridge still has, then replay each.
        const items = Array.isArray(msg.items) ? (msg.items as { id?: unknown }[]) : [];
        for (const item of items) if (item?.id) this.host.send({ type: "term.attach", id: String(item.id) });
        break;
      }
      case "term.replay": {
        const id = String(msg.id ?? "");
        const view =
          this.termTabs.get(id) ??
          this.addTermTab(id, String(msg.shell ?? "shell"), String(msg.cwd ?? ""), msg.admin === true, termAiOf(msg));
        const ai = termAiOf(msg);
        if (ai && view.ai) {
          view.ai = ai;
          this.paintAiTab(view);
        }
        // Replay is the whole buffer: reset first or a reconnect appends the history twice.
        view.term.reset();
        view.term.write(String(msg.data ?? ""));
        break;
      }
      case "term.data": {
        this.onTermData(msg as RawTermFrame);
        break;
      }
      case "term.exit": {
        this.onTermExit(msg as RawTermFrame);
        break;
      }
      case "term.gone": {
        this.closeTermTab(String(msg.id ?? ""), false);
        break;
      }
      case "term.error": {
        // 那个 shell 没开成：把在飞的标记清掉，不然按钮会以为还有一次在启动中。
        this.termWantAt = 0;
        this.host.chat.add({
          id: `n:${Date.now()}`,
          kind: "notice",
          text: String(msg.message ?? tr("终端启动失败")),
          level: "error",
        });
        break;
      }
      default:
        return false;
    }
    return true;
  }
}

/**
 * 提权终端在正文最左边、路径开始的地方挂一枚「管理员」（D506）。
 *
 * 头部不再单独挂旗：谁提权的，看它自己那屏的提示符左边就知道。标记是正文里的绝对定位元素，
 * `.term-body.is-admin` 的左边距给出一条窄槽，路径从标记右边开始，不压字。
 */
function paintAdminMark(body: HTMLElement, admin: boolean): void {
  if (!admin) return;
  body.classList.add("is-admin");
  const tag = el("span", "term-admin-tag", tr("管理员"));
  tag.title = tr("管理员模式");
  tag.setAttribute("aria-hidden", "true");
  body.append(tag);
}
