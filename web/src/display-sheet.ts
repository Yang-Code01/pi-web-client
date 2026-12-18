import { icon, type IconName, isIconName } from "./icons.ts";
import {
  type ChromeContext,
  type ChromeId,
  isChromeVisible,
  isDefaultHidden,
  isSessionOnly,
  type PageUiPrefs,
} from "./chrome.ts";
import { isPanelTabRequired, isPanelTabVisible, type PanelTabId } from "./panel-tabs.ts";
import {
  clampScale,
  DEFAULT_PREFS,
  DEFAULT_SCALE,
  type Prefs,
  REGION_DEFAULT_SCALE,
  REGION_IDS,
  REGION_STOPS,
  type RegionId,
  regionScaleDefault,
  savePrefs,
  SIZE_MAX,
  SIZE_MIN,
} from "./prefs.ts";
import { activeLayout, type LayoutId, LAYOUTS, layoutSupported } from "./layout.ts";
import { createEl as el } from "./chat.ts";
import { errText, type Lang, LANGS, tr } from "./i18n/index.ts";
import { accentFor, type AccentTone, type ThemeId, themeInfo, type ThemeInfo, THEMES } from "./theme.ts";
import { type ConsolePeek, PEEK_MIN_PX, peekFor } from "./console-peek.ts";
import { stCards, stRow, stSection, stSwitch } from "./st-kit.ts";
import { githubFeature } from "./github-settings.ts";
import { attachWindowGeom, resetAllWindowGeom, resetOpenWindowGeom } from "./dialoggeom.ts";
import { openSysmanage } from "./sysmanage.ts";
import { openHotdeploy } from "./hotdeploy.ts";
import { api } from "./api.ts";
import { TABS_DEFAULT, TABS_MAX, TABS_MIN } from "./wstabs.ts";
import { type SheetHost, type SheetKind } from "./sheet-host.ts";
import { type Me, type TunnelState, type WorkspaceState } from "./types.ts";
import type { SettingsTab } from "./settings-view.ts";
/**
 * 输入框下沿那四颗按钮的图标（D469）。关掉「显示名称」之后它们只剩图标，所以这四枚是必须的；
 * 开着名称时也是「图标 + 文字」，切换只让文字进出，形状与位置不跳。
 */
export const HINT_ICON = {
  skills: "sparkle",
  context: "checklist",
  ext: "box",
  attach: "clip",
} as const satisfies Record<string, IconName>;

/** 表里有这个 id 才取图标；模型 chip 不在表里（它是一整条信息，不配图标）。 */
export function hintIcon(id: ChromeId): IconName | null {
  return Object.prototype.hasOwnProperty.call(HINT_ICON, id) ? HINT_ICON[id as keyof typeof HINT_ICON] : null;
}

/** 页签的文案表：`tr()` 在使用处调，id 才是稳定键。顺序就是从左到右。 */
export const PANEL_TABS: readonly { id: PanelTabId; label: string; help: string }[] = [
  { id: "needs", label: "需要你", help: "提问调度与等待确认" },
  { id: "exec", label: "执行", help: "工具调用、子代理与计划" },
  { id: "browser", label: "浏览器", help: "远程页面预览与操作" },
  { id: "review", label: "代码评审", help: "分支 / PR 的评审面板" },
  { id: "workflow", label: "工作流", help: "方法流程与下一步" },
];

/** 设置里「Mac 快捷键」那一行：按平台给出键帽。 */
export const MAC_KEY_HINTS: [(mac: boolean) => string[], string][] = [
  [(m) => (m ? ["⌘", ","] : ["Ctrl", ","]), "设置"],
  [(m) => (m ? ["⌘", "K"] : ["Ctrl", "K"]), "搜索"],
  [(m) => (m ? ["⌃", "⌘", "S"] : ["Ctrl", "Alt", "S"]), "收起 / 展开左栏"],
  [(m) => (m ? ["⌘", "."] : ["Ctrl", "."]), "中断当前回复"],
  [() => ["Esc"], "逐层关闭弹层"],
];

export const SIZE_STEP = 0.01;

export const SIZE_STOPS = [0.9, 1, 1.12, DEFAULT_SCALE];

/** 轨道上带数字的刻度：0.8 起每 0.2 一档。**六根滑杆共用这一套**（全局字号 + 五块），
 *  只放各自那几个档位的话数字全挤在轨道左半边，六根看着不像同一款；磁吸档位另算（`SIZE_STOPS` / `REGION_STOPS`）。 */
export const SIZE_MARKS: number[] = (() => {
  const out: number[] = [];
  for (let i = 0; i * 0.2 <= SIZE_MAX - SIZE_MIN + 1e-9; i++) out.push(SIZE_MIN + i * 0.2);
  return out;
})();

/** 磁吸半径：0.012 = 1.2%，在 480px 的轨上大约 5px。 */
export const SIZE_SNAP = 0.012;

/** 值 → 轨道位置 0..1（两端夹住，浮点误差不会把填充画到轨外）。 */
export const sizePct = (v: number): number => Math.min(1, Math.max(0, (v - SIZE_MIN) / (SIZE_MAX - SIZE_MIN)));

/**
 * 设置里每颗布局 chip 的那张小示意图（46×30，纯 CSS 画的块）。不引图片：设置面板要能离线
 * 打开，也不想为四张缩略图多一条资源路径。画的是「行 / 列怎么摆」，不追求像素级复刻。
 */
export function layoutDemo(id: LayoutId): HTMLElement {
  const box = el("span", `layout-demo layout-${id}`);
  box.setAttribute("aria-hidden", "true");
  const bar = (cls: string, cells = 0): HTMLElement => {
    const node = el("span", cls);
    for (let i = 0; i < cells; i += 1) node.append(el("span", "ld-cell"));
    box.append(node);
    return node;
  };
  bar("ld-top");
  if (id === "a") {
    bar("ld-row ld-row-tabs", 3);
    bar("ld-row ld-row-chips", 4);
    bar("ld-body");
  } else if (id === "b") {
    bar("ld-row ld-row-one", 4);
    bar("ld-body");
  } else if (id === "c") {
    bar("ld-rail", 3);
    bar("ld-body-wide");
  } else {
    bar("ld-icons", 4);
    for (let i = 0; i < 3; i += 1) box.append(el("span", "ld-line"));
    bar("ld-body-wide");
  }
  return box;
}

/**
 * 强调色只有 macOS 那一排八色（palette.ts，D353）：keys 是稳定 id，持久化在 `pi.prefs.macAccent` 里，
 * 不能翻译；tooltip 与 aria 走 `MAC_ACCENT_LABELS` + `tr()`。
 * D110 之前存的还是中文色名（那会儿是六色表）：`LEGACY_ACCENTS` 把它们换成旧 id，
 * 再由 `migrateThemePrefs()` 落成最近的那颗 macOS 色 —— 删掉它会把老用户的颜色静默清掉。
 */

/** Mac 那一排八色的显示名（macOS「系统设置 → 外观 → 强调色」的顺序）。 */
export const MAC_ACCENT_LABELS: [string, string][] = [
  ["blue", tr("蓝色")],
  ["purple", tr("紫色")],
  ["pink", tr("粉色")],
  ["red", tr("红色")],
  ["orange", tr("橙色")],
  ["yellow", tr("黄色")],
  ["green", tr("绿色")],
  ["graphite", tr("石墨色")],
];

/** D438：强调色的两档饱和度。id 存在 `pi.prefs.accentTone`，不能翻译；显示名走 `tr()`。 */
export const ACCENT_TONE_LABELS: [AccentTone, string][] = [
  ["vivid", tr("鲜艳")],
  ["muted", tr("柔和")],
];

/**
 * 带小样的主题 chip（设置抽屉与首跑弹窗共用一个，别再各抄一遍）：点一下立即换上并写回偏好。
 * `scope` 返回「哪些 chip 的亮着状态要一起改」—— 抽屉里是整张 sheet，弹窗里是那张弹窗。
 */
export function themeChipEl(
  t: ThemeInfo,
  current: ThemeId,
  scope: () => ParentNode | null,
  onPick: (id: ThemeId) => void,
): HTMLElement {
  const chip = el("button", `chip theme-chip${current === t.id ? " on" : ""}`) as HTMLButtonElement;
  chip.type = "button";
  chip.dataset.theme = t.id;
  chip.title = tr(t.label);
  const demo = el("span", "theme-demo");
  demo.style.setProperty("--td-bg", t.demo.bg);
  demo.style.setProperty("--td-panel", t.demo.panel);
  demo.style.setProperty("--td-text", t.demo.text);
  demo.style.setProperty("--td-line", t.demo.line);
  demo.append(el("span", "td-side"), el("span", "td-l1"), el("span", "td-l2"), el("span", "td-btn"));
  demo.classList.add("mac");
  demo.append(el("span", "td-lights"));
  chip.append(demo, el("span", "theme-chip-label", tr(t.label)));
  chip.onclick = () => {
    onPick(t.id);
    for (const other of scope()?.querySelectorAll<HTMLElement>(".theme-chip") ?? [])
      other.classList.toggle("on", other.dataset.theme === t.id);
  };
  return chip;
}

export interface DisplayHost {
  sheet: SheetHost;
  /** 当前开着的面板（没有就是 null）。 */
  readonly currentSheet: HTMLElement | null;
  send(msg: unknown): void;
  act(run: () => void): void;
  applyPrefs(): void;
  readonly connected: boolean;
  readonly currentId: string | null;
  enablePush(): Promise<void>;
  flashSettings(text: string, bad?: boolean): void;
  flashToast(text: string, bad: boolean, ms: number, token?: string, onUndo?: () => void): void;
  foldsFrozen: boolean;
  readonly me: Me;
  openContextInsightSheet(): void;
  openSettingsSheet(tab: SettingsTab): void;
  paintConsoleFolds(con?: HTMLElement | null): void;
  paintRegionScales(): void;
  pickTheme(id: ThemeId): void;
  prefs: Prefs;
  renderChat(): void;
  renderPanes(): void;
  renderTop(): void;
  resetTermGeom(): void;
  setPrefLang(next: Lang): void;
  setTabsMax(next: number): void;
  sheetReturn: { kind: SheetKind; run: () => void } | null;
  syncCompact(): boolean;
  syncGithubCards(): void;
  syncLongCards(redraw?: boolean): void;
  tunnel: TunnelState;
  readonly uiPrefs: PageUiPrefs;
  readonly workspaces: WorkspaceState;
}

export class DisplaySheet {
  private readonly host: DisplayHost;

  constructor(host: DisplayHost) {
    this.host = host;
  }

  /** #123 设置面板的「标签行」那块（名额步进器）；快照回来时只重画这一个小面。 */
  wsPane: HTMLElement | null = null;

  /** #291 设置面板的「预览 + 开关墙」那块；`ui` 回执与断线时只重画这一个小面。 */
  chromePane: HTMLElement | null = null;

  /** 齿轮设置里每个大类上次停在哪个子类（只记这次打开的页面）。 */
  private displaySec: Partial<Record<Prefs["settingsTab"], string>> = {};

  /**
   * #291 预览的观察档（桌面 / 手机 390）。它只是这张画的宽度，不是偏好：不写盘、不进 `chrome`，
   * 也不改真窗口 —— 方块的两态拿它判，才不会在 1440 的表里「切了手机却什么都没变」。
   */
  private chromePreviewNarrow = false;

  // ---------------------------------------------------------------- appearance
  /**
   * 「外观 → 语言与字号」里那根连续滑杆（D441）：全局「字号」与五块区域字号共用这一套控件与交互。
   *
   * - 值只往外递：`onLive` 拖动中每帧一次（不回写 localStorage），`onCommit` 松手 / 落档时一次。
   * - `snaps` 是磁吸档位，`marksAt` 是轨道上带数字那几颗。六根都用同一套刻度（0.8 起每 0.2，
   *   `SIZE_MARKS`）：只放各自那几个档位的话数字会全挤在轨道左半边；磁吸档位才分全局 / 区域两套。
   * - 键盘不吃磁吸：步长 1% 比吸附半径 1.2% 小，吸上就再也出不来。
   * - 拖动时把轨道盒子冻住：`#app` 上是整棵树的 zoom，页一放大轨道跟着变宽变位，交给浏览器
   *   按新几何算就会「手一直往右、读数却越来越迟钝」（2.0 拖不到）。
   */
  private fontSliderRow(o: {
    label: string;
    hint: string;
    value: number;
    /** 双击轨道回到这里。 */
    reset: number;
    snaps: readonly number[];
    marksAt: readonly number[];
    onLive: (v: number) => void;
    onCommit: () => void;
    /**
     * 拖动时要不要把控制台让开（#742）。默认要。
     * 只有「设置与控制台」那根关掉（D458）：它改的就是面板自己的框，再把面板淡成 0.03
     * 等于「拖一下就关掉了设置面板」，看不到自己在调什么。
     */
    peek?: boolean;
  }): HTMLElement {
    const peekOn = o.peek !== false;
    const read = el("span", "size-read");
    const rail = el("div", "size-rail");
    const range = document.createElement("input");
    range.type = "range";
    range.min = String(SIZE_MIN);
    range.max = String(SIZE_MAX);
    range.step = String(SIZE_STEP);
    range.value = String(o.value);
    range.setAttribute("aria-label", o.label);

    // 标尺：每 0.1 一格，每 0.2 一格长的（和下面带数字的那几条对齐）。
    const ticks = el("div", "ticks");
    for (let i = 0; i * 0.1 <= SIZE_MAX - SIZE_MIN + 1e-9; i++) {
      const v = SIZE_MIN + i * 0.1;
      const tick = el("span", `tick${i % 2 === 0 ? " named" : " thin"}`);
      tick.dataset.v = v.toFixed(2);
      tick.style.left = `${sizePct(v) * 100}%`;
      ticks.append(tick);
    }
    rail.append(range, ticks);

    // #742：拖动时把控制台让开（视觉在 console-peek.ts + settings-console.css）。
    // 胶囊是**指示器**，不接指针 —— 拖动继续用冻住的轨道盒子换算，视觉变化不回读几何。
    // 宿主与 `overlayHost()` / CSS 那条复位认的是同两种外壳：只写 `.st-back` 的话，
    // 滑杆哪天落进 `.sheet-back` 那扇控制台，拖动就永远不让开、也不露胶囊。
    const peekHost = (): HTMLElement | null => rail.closest<HTMLElement>(".st-back, .sheet-back");
    let peeking: ConsolePeek | null = null;
    const readout = (v: number): { text: string; fill: number } => ({
      text: `${Math.round(v * 100)}%`,
      fill: sizePct(v),
    });
    /**
     * 收起让开。按**宿主**收，不是按这一根滑杆：胶囊与 `peeking` 类是六根共用的，
     * 按自己那一份收会漏掉「A 的键盘读数还挂着、B 已经在拖」这种情况。
     */
    const hidePeek = (): void => {
      const host = peekHost();
      if (host) peekFor(host).hide();
      peeking = null;
    };
    /** 露出来。`key` = 键盘调值那一下（自带 400ms 自动收起，计时器在 ConsolePeek 里按宿主一份）。 */
    const showPeek = (v: number, key = false): void => {
      const host = peekHost();
      if (!host) return;
      const pk = peekFor(host);
      if (key) pk.keyPeek(o.label, readout(v));
      else pk.show(o.label, readout(v));
      peeking = pk;
    };

    /** 把值抹到控件上（轨道填充 / 读数 / 刻度的「已过」状态 / 刻度字的高亮）。 */
    const paint = (v: number): void => {
      range.value = String(v);
      range.style.setProperty("--fill", `${sizePct(v) * 100}%`);
      range.setAttribute("aria-valuetext", `${Math.round(v * 100)}%`);
      read.textContent = `${Math.round(v * 100)}%`;
      read.classList.toggle("moved", Math.abs(v - o.reset) > 0.001);
      for (const t of ticks.children) {
        t.classList.toggle("past", Number((t as HTMLElement).dataset.v) < v - 0.001);
      }
      for (const m of marks.children) {
        m.classList.toggle("on", Math.abs(Number((m as HTMLElement).dataset.v) - v) < 0.001);
      }
      peeking?.set(readout(v));
    };

    // 一帧只抹一次：值一变就是整块 zoom 重排，input 事件比帧还密。
    let frame = 0;
    let next = o.value;
    // 「有没有还没落盘的值」只能另记一笔：`land` 自己就把 prefs 改掉了，拿值比永远相等。
    let dirty = false;
    /** 上一次**真的抹到界面上**的值。`next` 可能还差一帧没落，Esc 要回的是这个。 */
    let applied = o.value;

    /** 落实一个值：写 prefs（调用方的事）+ 抹控件。 */
    const land = (raw: number): void => {
      // 夹进 0.8–2.0 并取两位小数，一个都别省：拖动出的是连续浮点，刻度是 `0.8 + i * 0.2` 算出来的
      // （1.2000000000000002）。原样写进 prefs / `--ui-scale` 的话，刷新时 `prefScale()` 又夹回两位小数，
      // 同一个档存前存后不是一个数；`range.value`（step 0.01）也会与 `--ui-scale` 差一档，方向键再按就跳。
      const v = clampScale(raw);
      next = v;
      applied = v;
      dirty = true;
      o.onLive(v);
      paint(v);
    };
    const queue = (v: number): void => {
      next = v;
      dirty = true;
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        // 抽屉中途被关掉（Esc / ✕）时这一帧还没跑：直接丢掉，别对着已摘掉的控件改偏好。
        if (!range.isConnected) return;
        land(next);
      });
    };

    /** 落盘：先把还没抹的那一帧落实，再交给调用方写 pref + 落外观。 */
    const commit = (v?: number): void => {
      if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
      // 值只能从 next 拿：单击轨道时那一帧可能还没跑，读 range.value 等于把刚才那一下丢掉（存进去的是旧值）。
      if (v === undefined && !dirty) return;
      land(v ?? next);
      dirty = false;
      o.onCommit();
    };

    const marks = el("div", "size-marks");
    o.marksAt.forEach((v, i) => {
      const mark = el(
        "button",
        `mark${i === 0 ? " first" : ""}${i === o.marksAt.length - 1 ? " last" : ""}`,
        String(Math.round(v * 100)),
      );
      mark.dataset.v = v.toFixed(2);
      mark.style.left = `${sizePct(v) * 100}%`;
      mark.title = `${Math.round(v * 100)}%`;
      mark.setAttribute("aria-label", `${Math.round(v * 100)}%`);
      mark.onclick = () => commit(v);
      marks.append(mark);
    });

    const smallAa = el("span", "size-end s", "Aa");
    const bigAa = el("span", "size-end b", "Aa");
    smallAa.setAttribute("aria-hidden", "true");
    bigAa.setAttribute("aria-hidden", "true");
    const ctl = el("div", "size-ctl");
    ctl.append(smallAa, rail, bigAa, marks);

    const row = stRow(o.label, o.hint, ctl);
    row.classList.add("wide");
    row.querySelector(".settings-label")?.append(read);

    /** 拖的时候不交给浏览器算值，松手才写盘。 */
    let dragBox: { x: number; w: number } | null = null;
    /**
     * 按下那一刻的指针位置与值：前者判「真的拖起来了没有」，后者给 Esc 取消用。
     * 取 `applied` 而不是 `next` —— 上次 `queue()` 那帧可能还没落，`next` 已经是新值了，
     * 拿它还原等于把「用户还没看到的一步」当成起点（那一帧再被 commit 落盘就串了）。
     */
    let dragFrom: { x: number; y: number } | null = null;
    let dragValue = o.value;
    /**
     * 指针 → 值：用**按下那一刻**量到的轨道盒子换算。
     *
     * 为什么不每帧重量一次：拖「字号」「设置与控制台」时面板自己就在缩放，轨道宽度随 zoom 变小
     * （1400 窗口、字号 125%→195% 实测 954 → 740px），而值又反过来决定 zoom —— 每帧拿新宽度换算
     * 就成了一条正反馈回路：同样的 55px 一步，读数从 40% 一路冲到 200%（2026-11-29 实测）。
     * 冻结盒子换来的是约 3% 的不对称（指针在轨道 55.3% 处时读数是 58.3%），比回路稳定得多。
     * 跨 900/720/640 那一次轨道整个跳位则由 `foldsFrozen` 挡住了。
     */
    const valueAt = (clientX: number): number => {
      if (!dragBox || dragBox.w <= 0) return Number(range.value);
      const p = Math.min(1, Math.max(0, (clientX - dragBox.x) / dragBox.w));
      return SIZE_MIN + p * (SIZE_MAX - SIZE_MIN);
    };
    /** 拖到档位附近就吸上去（只给指针拖动用，见上）。 */
    const snapTo = (v: number): number => {
      for (const s of o.snaps) if (Math.abs(v - s) < SIZE_SNAP) return s;
      return v;
    };

    rail.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0) return;
      // 键盘要能接着用：preventDefault 会把焦点拦下来，鼠标拖完再按方向键就没反应了。
      // 先自己把焦点给 range，再拦浏览器那套（它算的是放大后的坐标）。
      range.focus({ preventScroll: true });
      // 上一次要是还有没落盘的值（最典型：方向键还按着就去抓轨道，`keyup` 的 commit 还没发生），
      // 先把它落干净再定起点 —— 否则 Esc 的「回到起点」会回到一个**界面上看着在、却从没存过**的值。
      if (dirty) commit();
      const r = range.getBoundingClientRect();
      dragBox = { x: r.left, w: r.width };
      dragFrom = { x: ev.clientX, y: ev.clientY };
      dragValue = applied;
      this.host.foldsFrozen = true;
      hidePeek();
      rail.classList.add("dragging");
      read.classList.add("dragging");
      rail.setPointerCapture(ev.pointerId);
      ev.preventDefault();
      window.addEventListener("keydown", onDragKey, true);
      window.addEventListener("blur", endDrag);
      queue(snapTo(valueAt(ev.clientX)));
    });
    rail.addEventListener("pointermove", (ev) => {
      if (!dragBox) return;
      queue(snapTo(valueAt(ev.clientX)));
      // 阈值：#742 —— 单击轨道跳档 / 点刻度数字不该闪一下，只有真的拖起来了才让开。
      if (
        peekOn &&
        !peeking &&
        dragFrom &&
        Math.hypot(ev.clientX - dragFrom.x, ev.clientY - dragFrom.y) >= PEEK_MIN_PX
      ) {
        showPeek(next);
      }
    });
    /** 收尾的共同那一半：拖动状态、两个监听、让开，一次收干净（落不落盘由调用方决定）。 */
    const stopDrag = (): void => {
      if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
      dragBox = null;
      dragFrom = null;
      this.host.foldsFrozen = false;
      rail.classList.remove("dragging");
      read.classList.remove("dragging");
      window.removeEventListener("keydown", onDragKey, true);
      window.removeEventListener("blur", endDrag);
      hidePeek();
    };
    /** 收尾（松手 / 被打断）：收干净之后值照旧落盘。 */
    const endDrag = (): void => {
      if (!dragBox) return;
      stopDrag();
      commit();
    };
    /**
     * 拖动中按 Esc = 撤掉这一次拖动（#742）：值回拖动起点、不落盘、面板不关。
     * 捕获阶段先于 `modal.ts` 的 Esc 层（那是 document 上的冒泡监听），拦下来才不会把面板关掉。
     */
    const cancelDrag = (): void => {
      if (!dragBox) return;
      stopDrag();
      dirty = false;
      next = dragValue;
      o.onLive(dragValue);
      paint(dragValue);
    };
    const onDragKey = (ev: KeyboardEvent): void => {
      if (ev.key !== "Escape" || !dragBox) return;
      ev.preventDefault();
      ev.stopPropagation();
      cancelDrag();
    };
    rail.addEventListener("pointerup", endDrag);
    rail.addEventListener("pointercancel", endDrag);

    // 键盘：一下 1%，不吸附（吸附半径 1.2% 比步长大，吸上就再也出不来）。
    range.oninput = () => {
      if (dragBox) return;
      queue(Number(range.value));
      // 纯键盘也得看得见：调值就露一下，400ms 没再动就自己回来（连按合并计时，计时器在胶囊里）。
      // 设置与控制台那根不露（`peekOn = false`）：它改的就是面板自己的框。
      if (peekOn) showPeek(next, true);
    };
    range.addEventListener("keyup", () => {
      if (!dragBox) commit();
    });
    range.addEventListener("blur", () => {
      if (!dragBox) commit();
    });
    // 双击轨道回默认：轨上没有「标准」这颗字了，得留一条回到原点的路。
    rail.addEventListener("dblclick", () => commit(o.reset));

    paint(o.value);
    return row;
  }

  open(): void {
    this.host.sheet.begin("display");
    // 外壳同 pi 设置 / 本机管理（.st-console）：左栏分组目录，右边一页「统计卡 + 小节 + 面板」。
    // 两大类（外观 / 连接与设置）是标题旁的页签；左栏只列当前大类的子类，每个子类单独一页（只切显隐，不重建）。
    const back = el("div", "st-back");

    const sheet = el("section", "st-console settings-sheet display-sheet");
    sheet.setAttribute("role", "dialog");
    sheet.setAttribute("aria-modal", "true");
    sheet.setAttribute("aria-label", tr("设置"));
    const head = el("header", "st-head");
    const headMain = el("div", "st-head__main");
    const title = el("h2", "st-title");
    title.dataset.role = "dtitle";
    const sub = el("div", "st-sub");
    sub.dataset.role = "dsub";
    headMain.append(el("div", "st-eyebrow", tr("设置")), title, sub);
    const tabs = el("div", "st-tabs");
    tabs.setAttribute("role", "tablist");
    for (const g of this.displayGroups()) {
      const b = el("button", "st-tabs__btn", g.label) as HTMLButtonElement;
      b.type = "button";
      b.dataset.tab = g.tab;
      b.setAttribute("role", "tab");
      b.onclick = () => this.setDisplayTab(g.tab);
      tabs.append(b);
    }
    const actions = el("div", "st-head__actions");
    const reset = el("button", "btn ghost", tr("恢复默认")) as HTMLButtonElement;
    reset.type = "button";
    reset.dataset.role = "dreset";
    reset.title = tr("字号、主题、强调色与饱和度、布局回到默认；语言与界面元素不动");
    reset.onclick = () => {
      // 恢复默认只恢复字号/主题/颜色/布局：语言是「我是谁」，不该被配色重置带走；迁移预览也别再来一遍；
      // 停在哪一页同样是「我的选择」，不一起重置（否则一点恢复默认就被弹回外观页）。
      this.host.prefs = {
        ...DEFAULT_PREFS,
        regionScale: regionScaleDefault(),
        lang: this.host.prefs.lang,
        wsIntroSeen: this.host.prefs.wsIntroSeen,
        themeIntroSeen: this.host.prefs.themeIntroSeen,
        settingsTab: this.host.prefs.settingsTab,
        wsExpanded: this.host.prefs.wsExpanded,
        wsLiveFolded: this.host.prefs.wsLiveFolded,
      };
      savePrefs(this.host.prefs);
      this.host.applyPrefs();
      this.open();
    };
    const close = el("button", "btn ghost", tr("关闭")) as HTMLButtonElement;
    close.type = "button";
    close.onclick = () => this.host.sheet.close();
    actions.append(reset, close);
    head.append(headMain, tabs, actions);

    const main = el("div", "st-main");
    const nav = el("nav", "st-nav");
    nav.setAttribute("aria-label", tr("设置"));
    nav.dataset.role = "dnav";
    const pane = el("div", "st-pane");
    pane.dataset.role = "pane";
    main.append(nav, pane);
    const foot = el("footer", "st-foot");
    foot.append(
      el("span", "st-foot__hint", tr("改了立即生效：外观存在这个浏览器里，标签行与界面元素存在桥上")),
      el("span", "st-foot__meta", "pi-web-client"),
    );
    sheet.append(head, main, foot);
    const lookPage = el("div", "set-page");
    lookPage.dataset.page = "look";
    const connPage = el("div", "set-page");
    connPage.dataset.page = "conn";
    pane.append(lookPage, connPage);

    const lookCards = el("div", "st-cards");
    lookCards.dataset.role = "look-cards";
    lookPage.append(lookCards);
    /** 一个子类：单独一页（.set-sub），里面一块面板；左栏点哪项就只显示哪一页。 */
    const section = (sec: string): HTMLElement => {
      const sub = el("div", "set-sub");
      sub.dataset.sec = sec;
      const panel = el("div", "settings-panel");
      sub.append(panel);
      lookPage.append(sub);
      return panel;
    };

    // 语言放第一组：换语言是「整页立刻变样」的事，比字号更需要一眼找到（D110）。
    const langPanel = section("lang");
    const langChips = el("div", "chips");
    for (const [code, label] of LANGS) {
      const chip = el("button", `chip${this.host.prefs.lang === code ? " on" : ""}`, label);
      chip.setAttribute("lang", code === "zh-Hans" ? "zh-Hans" : code);
      chip.onclick = () => this.host.setPrefLang(code);
      langChips.append(chip);
    }
    langPanel.append(stRow(tr("语言"), tr("界面文字、推送标题都跟着换"), langChips));

    // D365：重讲那一行是纯前端的东西，开关不放桥端 settings，进 `pi.prefs`（换浏览器就没了，
    // 但它本来就是「这台机器的输入区多不多一行」，跟着设备走更合理）。关掉时整个不画。
    const chatPanel = section("chat");
    const hintBox = document.createElement("input");
    hintBox.checked = this.host.prefs.retellHint;
    hintBox.onchange = () => {
      this.host.prefs = { ...this.host.prefs, retellHint: hintBox.checked };
      savePrefs(this.host.prefs);
      this.host.renderChat();
    };
    chatPanel.append(
      stRow(
        tr("输入框上方的「重讲」"),
        tr("先提供上下文，再用简体技术中文说明。默认开；关掉后输入框上面那一行不再出现"),
        stSwitch(hintBox),
      ),
    );

    // D421：超长条目收成摘要卡。三档各自一个开关，动一下就把当前会话就地重画一遍（不重开会话）。
    const longCardBox = (key: "longCardUser" | "longCardAssistant" | "longCardTool"): HTMLInputElement => {
      const box = document.createElement("input");
      box.checked = this.host.prefs[key];
      box.onchange = () => {
        this.host.prefs = { ...this.host.prefs, [key]: box.checked };
        savePrefs(this.host.prefs);
        this.host.syncLongCards();
      };
      return box;
    };
    chatPanel.append(
      stRow(
        tr("长用户消息收成卡片"),
        tr(
          "默认开。占满一屏的粘贴收成一张卡（长消息 · 多少行 · 多少字），点一下在卡里铺开；关掉退回原来露 240px 的折叠",
        ),
        stSwitch(longCardBox("longCardUser")),
      ),
      stRow(
        tr("长回答收成卡片"),
        tr("默认关。管的是 AI 的正文：同样先收成卡，点开在卡里读；关着用回答右上那颗折叠钮"),
        stSwitch(longCardBox("longCardAssistant")),
      ),
      stRow(
        tr("长的工具输出收成卡片"),
        tr("默认关。管的是工具卡的输出：关着是 260px 的内滚窗口，开着收成一张卡"),
        stSwitch(longCardBox("longCardTool")),
      ),
    );

    // #661：GitHub 通道的两个开关。主开关关掉时第二条跟着灰掉 —— 自动弹面板建立在「有卡」之上，
    // 允许「弹了面板但聊天里一张卡都没有」只会让人以为坏了。
    const cardsBox = document.createElement("input");
    cardsBox.checked = this.host.prefs.githubCards;
    cardsBox.onchange = () => {
      this.host.prefs = { ...this.host.prefs, githubCards: cardsBox.checked };
      savePrefs(this.host.prefs);
      // 灰不灰只看**主开关**：用 autoPanel 判会把「自动打开」自己关掉的人永久锁在关（它算出来的就是 false）。
      autoBox.disabled = !githubFeature(this.host.prefs).cards;
      this.host.syncGithubCards();
      this.host.renderChat();
    };
    const autoBox = document.createElement("input");
    autoBox.checked = this.host.prefs.githubAutoPanel;
    autoBox.disabled = !githubFeature(this.host.prefs).cards;
    autoBox.onchange = () => {
      this.host.prefs = { ...this.host.prefs, githubAutoPanel: autoBox.checked };
      savePrefs(this.host.prefs);
    };
    chatPanel.append(
      stRow(
        tr("GitHub 链接变卡片"),
        tr("默认开。关掉后聊天里的 PR / issue / commit 链接退回普通链接：不认、不挂卡、右栏也不会被推开"),
        stSwitch(cardsBox),
      ),
      stRow(
        tr("建完 PR 自动打开面板"),
        tr("默认关。打开后建完 PR 右栏自己推开面板；关着就只挂一张卡，等你点它 —— 不抢栏位"),
        stSwitch(autoBox),
      ),
    );

    // D441：「字号」是整页的基准，下面那组是分区倍率 —— 两层 zoom 相乘。五块各一根，顺序照界面上
    // 从上到下、从左到右：顶栏 → 会话列表 → 对话正文 → 输入框 → 右栏面板。
    langPanel.append(
      this.fontSliderRow({
        label: tr("字号"),
        hint: tr("整页一起缩放；拖动时设置面板自动让开，松手回来；点刻度跳档，双击轨道回 100%"),
        value: this.host.prefs.scale,
        reset: DEFAULT_PREFS.scale,
        snaps: SIZE_STOPS,
        marksAt: SIZE_MARKS,
        onLive: (v) => {
          this.host.prefs = { ...this.host.prefs, scale: v };
          document.documentElement.style.setProperty("--ui-scale", String(v));
          // D457：控制台自己也吃 `--st-zoom = 字号 × 设置与控制台`，只写 `--ui-scale` 的话它要等到松手
          // （`applyPrefs()`）才更新 —— 拖动中面板的缩放与下面 `paintConsoleFolds()` 判档位用的倍率
          // 就不是同一个，档位和看到的框会脱节。这句很便宜：六个 CSS 变量加一次 `clientWidth` 读，
          // 不再读 computed padding（`.st-back` 用基准值、`.sheet-back` 有缓存）。
          this.host.paintRegionScales();
          // 拖动中也要判窄版：不判的话预告是假的（1.0 拖到 2.0 的路上一直是三栏，松手才突然变一栏），
          // 而抽屉的宽度不跟着窄版变（min(560px,100%)），所以冻住的轨道盒子不会在手指底下跑。
          // 跨过 900 的那一刻三栏已经换成单列，但 pane 的 hidden 是 JS 状态，必须顺手重排，
          // 否则松手前看到的是「三栏挤进一列」。
          if (this.host.syncCompact()) this.host.renderPanes();
        },
        onCommit: () => {
          savePrefs(this.host.prefs);
          // 整页换完再落一次（applyPrefs 顺带重夹终端几何、判窄版），只在松手/落档时跑。
          this.host.applyPrefs();
        },
      }),
    );

    // 五块的分组头：叠乘关系说一次，五行各自的 hint 只讲「这一块是哪一块」，不重复念乘法。
    // 用 stSection 而不是手拼三层 —— 小节头只有一处样式的真源。
    langPanel.append(stSection(tr("分区字号"), tr("各自叠在「字号」上相乘；拖动轨道时让开看真页面；双击轨道回 100%")));

    const regionLabels: Record<RegionId, string> = {
      topbar: tr("顶栏"),
      sessions: tr("会话列表"),
      chat: tr("对话正文"),
      composer: tr("输入框"),
      queue: tr("右栏面板"),
    };
    const regionHints: Record<RegionId, string> = {
      topbar: tr("顶部三行：顶栏按钮、工作区标签行、置顶会话行"),
      sessions: tr("左栏那列会话卡片"),
      chat: tr("聊天记录这一块"),
      composer: tr("底部输入区（含提示行与工具行）"),
      queue: tr("右栏的执行 / 计划等面板"),
    };
    for (const id of REGION_IDS) {
      langPanel.append(
        this.fontSliderRow({
          label: regionLabels[id],
          hint: regionHints[id],
          value: this.host.prefs.regionScale[id],
          reset: REGION_DEFAULT_SCALE,
          snaps: REGION_STOPS,
          // 刻度跟全局那根同一套（80…200），五行都照抄：只放各自那几个档位的话数字会全挤在轨道左半边，
          // 六根滑杆看着不像同一款。
          marksAt: SIZE_MARKS,
          onLive: (v) => {
            this.host.prefs = { ...this.host.prefs, regionScale: { ...this.host.prefs.regionScale, [id]: v } };
            // 区域倍率只动一个 CSS 变量：不碰壳、不判窄版（栏宽与 900px 判据只认全局那根）。
            this.host.paintRegionScales();
          },
          onCommit: () => savePrefs(this.host.prefs),
        }),
      );
    }

    // D457：第六根 —— 设置控制台自己那层。拖它时面板**不让开**：用户要看的正是它当场长大，
    // 让开（`console-peek`）只留给改「面板背后那片页面」的五根分区轨道。
    langPanel.append(
      this.fontSliderRow({
        label: tr("设置与控制台"),
        hint: tr("面板里的字和它自己的框一起放大（最多吃满窗口）；拖动时面板不收起，方便对照"),
        value: this.host.prefs.consoleScale,
        reset: REGION_DEFAULT_SCALE,
        snaps: REGION_STOPS,
        marksAt: SIZE_MARKS,
        peek: false,
        onLive: (v) => {
          this.host.prefs = { ...this.host.prefs, consoleScale: v };
          // 只改面板自己的倍率：外框尺寸与 `data-st-*` 要重算，壳的宽窄（`compact()`）没变 ——
          // 别调 `syncCompact()`，那会每帧白跑 placeNowChip / renderQueue。
          this.host.paintRegionScales();
          this.host.paintConsoleFolds(this.host.currentSheet);
        },
        onCommit: () => savePrefs(this.host.prefs),
      }),
    );

    // #755：几十扇窗各自的宽高都记在这台浏览器里，这里给一颗「都回到默认」——
    // 一扇一扇双击抓手太累，而且有些窗要开到那一步才点得到。
    const winReset = el("button", "btn ghost", tr("还原所有窗口尺寸与位置")) as HTMLButtonElement;
    winReset.type = "button";
    winReset.title = tr("把所有窗口拉过的大小、拖过的位置都忘掉（终端与表格浮窗也算），下次打开各自回到默认");
    winReset.onclick = () => {
      resetAllWindowGeom();
      // 开着的窗**当场**回到默认（不是「保持现在的样子」）：只清记忆的话，面板上拖过的 inline 尺寸还在，
      // 用户下一次碰抓手就又把老尺寸写回盘 —— 那就不叫「还原」。终端 dock 与其它窗口同一个规矩。
      resetOpenWindowGeom();
      this.host.resetTermGeom();
      this.host.flashSettings(tr("窗口尺寸与位置已全部还原：开着的窗也当场回到默认"));
    };
    langPanel.append(
      stRow(tr("窗口尺寸与位置"), tr("拉过的大小、拖顶栏挪的位置都记着；双击抓手清大小、双击顶栏清位置"), winReset),
    );

    // 主题：带小样的 chip。小样的强调色跟着当前选的强调色走，换强调色时这里一起重画。
    // 外观只剩 Mac 风格三套（D353）：它们写的是同一个 `prefs.theme`，点一颗立即换上。
    // #591：主题与强调色同住一页 —— 用户要换的是「样子」，这两项是一件事的两半。
    const themeChips = el("div", "chips theme-chips");
    for (const t of THEMES)
      themeChips.append(
        themeChipEl(
          t,
          this.host.prefs.theme,
          () => this.host.currentSheet,
          (id) => this.host.pickTheme(id),
        ),
      );
    const themePanel = section("theme");
    const themeRow = stRow(
      tr("外观主题"),
      tr("整套换成 macOS 的观感：毛玻璃、悬浮侧栏、圆角气泡、弹簧动效"),
      themeChips,
    );
    themeRow.classList.add("wide");
    themePanel.append(themeRow);
    // Mac 主题下多出来的几颗快捷键（installShortcuts 里的 MAC_KEYS）：Mac 上显示 ⌘，别处显示 Ctrl。
    const onMac = /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent);
    const keys = el("ul", "mac-keys");
    for (const [combo, label] of MAC_KEY_HINTS) {
      const li = el("li", "");
      for (const k of combo(onMac)) li.append(el("kbd", "", k));
      li.append(tr(label));
      keys.append(li);
    }

    // 强调色只有 macOS 那一排八色（D353：六色表随「配色主题」一起删了）。
    // 紧跟在主题 chip 下面（D356）：点主题 chip 不会重建这一行，选中的那颗与 hover 都留在原地。
    const macSwatches = el("div", "swatches mac-swatches");
    for (const [id, label] of MAC_ACCENT_LABELS) {
      const sw = el("button", `swatch${this.host.prefs.macAccent === id ? " on" : ""}`);
      sw.dataset.macAccent = id;
      sw.title = tr(label);
      sw.setAttribute("aria-label", tr(label));
      sw.onclick = () => {
        this.host.prefs = { ...this.host.prefs, macAccent: id };
        savePrefs(this.host.prefs);
        this.host.applyPrefs();
        for (const other of macSwatches.querySelectorAll(".swatch")) other.classList.toggle("on", other === sw);
      };
      macSwatches.append(sw);
    }
    const accentRow = stRow(tr("强调色"), tr("照 macOS「系统设置 → 外观」的八色；默认系统蓝"), macSwatches);
    accentRow.dataset.role = "accent-row";
    themePanel.append(accentRow);

    // D438：八色再分两档饱和度 —— 「鲜艳」是 macOS 原色，「柔和」是同一颗色相压过 chroma 的表。
    // 只多这一行，色块仍是八颗；tone 只决定它们取哪张表，点一下换变量与高亮，不重建面板。
    const toneChips = el("div", "chips tone-chips");
    for (const [id, label] of ACCENT_TONE_LABELS) {
      const chip = el("button", `chip tone-chip${this.host.prefs.accentTone === id ? " on" : ""}`) as HTMLButtonElement;
      chip.type = "button";
      chip.dataset.accentTone = id;
      chip.title = id === "vivid" ? tr("macOS 原色") : tr("色相不变，只压低饱和度");
      chip.append(el("span", "", tr(label)));
      chip.onclick = () => {
        if (this.host.prefs.accentTone === id) return;
        this.host.prefs = { ...this.host.prefs, accentTone: id };
        savePrefs(this.host.prefs);
        this.host.applyPrefs();
        for (const other of toneChips.querySelectorAll(".tone-chip")) other.classList.toggle("on", other === chip);
      };
      toneChips.append(chip);
    }
    const toneRow = stRow(tr("饱和度"), tr("同一颗色相，只把饱和度压低一档；色相不变"), toneChips);
    toneRow.dataset.role = "tone-row";
    themePanel.append(toneRow);

    const keysRow = stRow(tr("Mac 快捷键"), tr("系统式快捷键，⌘ 与 Ctrl 都认；你在「快捷键」里绑过的组合优先"), keys);
    keysRow.classList.add("wide");
    themePanel.append(keysRow);

    // #97：工作区布局。四颗 chip 各带一张 CSS 画的小示意图（不引图片：设置面板要能离线打开，
    // 一张 png 就得多一条资源路径）。这一票只点亮 A，其余三颗置灰 + 悬停说明「下一步补上」——
    // 画不出来的壳让人点进去只会看到「什么都没变」，那比置灰更让人困惑。
    const layoutPanel = section("layout");
    const layoutChips = el("div", "chips layout-chips");
    const shown = activeLayout(this.host.prefs);
    for (const { id, label } of LAYOUTS) {
      const supported = layoutSupported(id);
      const chip = el("button", `chip layout-chip${shown === id ? " on" : ""}${supported ? "" : " off"}`);
      chip.dataset.layout = id;
      chip.append(layoutDemo(id), el("span", "layout-chip-label", tr(label)));
      if (supported) {
        chip.title = tr(label);
        chip.onclick = () => {
          this.host.prefs = { ...this.host.prefs, layout: id };
          savePrefs(this.host.prefs);
          // #98：applyPrefs → paintLayout → paintShell，浮层 / 竖列 / 色点条 / 横栏一次全摆好。
          this.host.applyPrefs();
          for (const other of layoutChips.querySelectorAll(".chip")) other.classList.toggle("on", other === chip);
        };
      } else {
        // 真 disabled（不只是 aria-disabled）：键盘也进不去、点了不冒事件，省得在半成品上留个洞。
        chip.disabled = true;
        chip.title = tr("{p1}：下一步补上", { p1: tr(label) });
        chip.setAttribute("aria-label", chip.title);
      }
      layoutChips.append(chip);
    }
    const layoutRow = stRow(tr("工作区布局"), tr("会话列表、对话与侧栏怎么摆；灰的几种还没做好"), layoutChips);
    layoutRow.classList.add("wide");
    layoutPanel.append(layoutRow);

    // #123：标签行的名额。名额存在桥端（`ws.tabs`），不进 `pi.prefs` ——
    // 换浏览器打开还是同一个 N。改完即发，不等「确定」。
    this.wsPane = el("div", "ws-tabs-pane");
    const wsRow = stRow(tr("标签行"), tr("存在桥上：换浏览器打开还是同一套"), this.wsPane);
    wsRow.classList.add("wide");
    layoutPanel.append(wsRow);
    this.paintWsTabsPane();

    // #291：预览 + 开关墙。预览是「点一下就能关掉」的那张画，开关墙是找不到按钮时的兜底；
    // 两处写的是同一份 `chrome`，都走 `ui.set`，等桥的广播回来再重画。
    const chromePanel = section("chrome");
    this.chromePane = el("div", "chrome-pane");
    chromePanel.classList.add("pad");
    chromePanel.append(this.chromePane);
    this.paintChromePane();

    back.append(sheet);
    attachWindowGeom("display", {
      back,
      panel: sheet,
      min: [560, 420],
    });
    this.host.sheet.mount(back);
    this.paintSwatches();
    this.paintLookCards();
    this.setDisplayTab(this.host.prefs.settingsTab);
  }

  /** 齿轮设置的两大类与各自的子类（顺序就是左栏顺序；「连接与设置」里工具排第一，最常用）。 */
  private displayGroups(): {
    tab: Prefs["settingsTab"];
    label: string;
    items: { sec: string; label: string; sub: string }[];
  }[] {
    return [
      {
        tab: "look",
        label: tr("外观"),
        items: [
          { sec: "lang", label: tr("语言与字号"), sub: tr("界面语言与整页缩放；改了立即生效") },
          { sec: "chat", label: tr("对话"), sub: tr("「重讲」那一行、超长消息的卡片") },
          { sec: "theme", label: tr("主题与强调色"), sub: tr("三套 macOS 观感，加一组强调色") },
          { sec: "layout", label: tr("工作区"), sub: tr("工作区布局与标签行") },
          { sec: "chrome", label: tr("界面元素"), sub: tr("顶栏、输入框下沿与右栏页签；点预览里的按钮就收起 / 放回") },
        ],
      },
      {
        tab: "conn",
        label: tr("连接与设置"),
        items: [
          { sec: "tools", label: tr("工具"), sub: tr("pi 设置、本机管理、热部署、上下文洞察") },
          { sec: "chan", label: tr("通道"), sub: tr("Web Push 与公网隧道") },
          { sec: "about", label: tr("关于"), sub: tr("版本与会话目录；点一下复制") },
        ],
      },
    ];
  }

  /**
   * 强调色块换表：浅底主题用亮色模式那一档（深饱和）、深底用深色模式那一档（亮粉彩）；
   * 饱和度（D438）再选一张表。只改色块自己的 `--sw`，不动选中的那颗、也不重建这一行 ——
   * 重建会把焦点和 hover 丢掉。
   */
  paintSwatches(): void {
    for (const sw of this.host.currentSheet?.querySelectorAll<HTMLElement>(".swatch[data-mac-accent]") ?? []) {
      const id = sw.dataset.macAccent;
      if (id) sw.style.setProperty("--sw", accentFor(this.host.prefs.theme, id, this.host.prefs.accentTone).accent);
    }
  }

  /** 外观各子类顶上那排卡（语言与字号 / 主题与强调色 / 工作区；界面元素没有卡）。applyPrefs 之后跟着重画。 */
  paintLookCards(): void {
    const box = this.host.currentSheet?.querySelector<HTMLElement>('[data-role="look-cards"]');
    if (!box) return;
    const sec = this.displaySec.look ?? "lang";
    const lang = LANGS.find(([code]) => code === this.host.prefs.lang)?.[1] ?? this.host.prefs.lang;
    const accent = MAC_ACCENT_LABELS.find(([id]) => id === this.host.prefs.macAccent)?.[1] ?? this.host.prefs.macAccent;
    const tone =
      ACCENT_TONE_LABELS.find(([id]) => id === this.host.prefs.accentTone)?.[1] ?? this.host.prefs.accentTone;
    const layoutId = activeLayout(this.host.prefs);
    const layout = LAYOUTS.find((l) => l.id === layoutId)?.label ?? layoutId;
    const scale = Math.round(this.host.prefs.scale * 100);
    const items =
      sec === "lang"
        ? [
            { label: tr("语言"), value: lang, sub: tr("界面与推送") },
            {
              label: tr("字号"),
              value: `${scale}%`,
              sub: scale === Math.round(DEFAULT_PREFS.scale * 100) ? tr("默认") : tr("已调整"),
            },
          ]
        : sec === "theme"
          ? [
              {
                label: tr("外观主题"),
                value: tr(themeInfo(this.host.prefs.theme).label),
                sub: this.host.prefs.theme === DEFAULT_PREFS.theme ? tr("默认") : tr("已调整"),
              },
              { label: tr("强调色"), value: `${tr(accent)} · ${tr(tone)}`, sub: tr("按钮与选中项") },
            ]
          : sec === "layout"
            ? [{ label: tr("工作区布局"), value: tr(layout), sub: tr("会话与侧栏的摆法") }]
            : [];
    const cards = stCards(items);
    cards.dataset.role = "look-cards";
    cards.hidden = items.length === 0;
    box.replaceWith(cards);
  }

  /**
   * 换大类 / 子类：只切显隐，不重建（重建会丢掉滑块拖到一半的手感）。停在哪个大类记进 `pi.prefs`，
   * 每个大类上次停在哪个子类只记在这次打开的页面里；`persist=false` 只用于 URL 深链，
   * 看一眼工具页、不改用户上次停留的外观页签（评审 #10）。
   */
  setDisplayTab(tab: Prefs["settingsTab"], sec?: string, persist = true): void {
    if (persist && this.host.prefs.settingsTab !== tab) {
      this.host.prefs = { ...this.host.prefs, settingsTab: tab };
      savePrefs(this.host.prefs);
    }
    const sheet = this.host.currentSheet;
    if (!sheet) return;
    const group = this.displayGroups().find((g) => g.tab === tab) ?? this.displayGroups()[0];
    const item = group.items.find((i) => i.sec === (sec ?? this.displaySec[tab])) ?? group.items[0];
    // 深链（persist=false）不写用户上次停留的子页签（评审 #13）。
    if (persist) this.displaySec[tab] = item.sec;
    for (const page of sheet.querySelectorAll<HTMLElement>(".set-page")) page.hidden = page.dataset.page !== tab;
    if (tab === "conn") this.paintConnPage();
    for (const sub of sheet.querySelectorAll<HTMLElement>(`.set-page[data-page="${tab}"] .set-sub`))
      sub.hidden = sub.dataset.sec !== item.sec;
    if (tab === "look") this.paintLookCards();
    const title = sheet.querySelector<HTMLElement>('[data-role="dtitle"]');
    const sub = sheet.querySelector<HTMLElement>('[data-role="dsub"]');
    if (title) title.textContent = item.label;
    if (sub) sub.textContent = item.sub;
    for (const b of sheet.querySelectorAll<HTMLElement>(".st-tabs__btn")) {
      const on = b.dataset.tab === tab;
      b.classList.toggle("on", on);
      b.setAttribute("aria-selected", String(on));
    }
    const reset = sheet.querySelector<HTMLElement>('[data-role="dreset"]');
    if (reset) reset.hidden = tab !== "look";
    const nav = sheet.querySelector<HTMLElement>('[data-role="dnav"]');
    if (nav) {
      nav.replaceChildren(el("div", "st-nav__group", group.label));
      for (const it of group.items) {
        const b = el("button", `st-nav__item${it.sec === item.sec ? " on" : ""}`) as HTMLButtonElement;
        b.type = "button";
        b.dataset.tab = tab;
        b.dataset.sec = it.sec;
        if (it.sec === item.sec) b.setAttribute("aria-current", "true");
        b.append(el("span", "st-nav__label", it.label));
        b.onclick = () => this.setDisplayTab(tab, it.sec);
        nav.append(b);
      }
    }
    const pane = sheet.querySelector<HTMLElement>('[data-role="pane"]');
    if (pane) pane.scrollTop = 0;
  }

  /**
   * 「连接与设置」：工具、通道、关于三个子类，各自一页（.set-sub），由 setDisplayTab 切显隐。
   *
   * 这三块以前在左栏底部，隧道一开一关会顺带重画整栏；搬进抽屉之后没有 `renderQueue()` 那条路了，
   * 所以隧道点完要自己重画（抽屉没开时 `paintConnPage` 直接返回）。
   */
  paintConnPage(): void {
    const page = this.host.currentSheet?.querySelector<HTMLElement>('.set-page[data-page="conn"]');
    if (!page) return;
    page.replaceChildren();
    const active = this.displaySec.conn ?? "tools";
    const section = (sec: string, cards?: HTMLElement): HTMLElement => {
      const sub = el("div", "set-sub");
      sub.dataset.sec = sec;
      sub.hidden = sec !== active;
      const panel = el("div", "settings-panel");
      if (cards) sub.append(cards);
      sub.append(panel);
      page.append(sub);
      return panel;
    };

    const tools = section("tools");
    const tool = (name: string, desc: string, run: () => void): void => {
      const open = el("button", "btn", tr("打开")) as HTMLButtonElement;
      open.type = "button";
      open.setAttribute("aria-label", name);
      open.onclick = run;
      tools.append(stRow(name, desc, open));
    };
    // 从哪里来回哪里去：这里打开的面板关掉之后回到齿轮设置的「工具」这一页，而不是整个关掉。
    const back = (): void => this.reopenDisplaySheet();
    tool(tr("pi 设置"), tr("pi 的 settings.json（全局 / 项目）、项目信任、两个更新日志（/settings）"), () => {
      this.host.openSettingsSheet("global");
      this.host.sheetReturn = { kind: "settings", run: back };
    });
    tool(tr("本机管理"), tr("本机信息、网卡与 DNS、端口与服务"), () => {
      this.host.sheet.close();
      openSysmanage({ onClose: back });
    });
    tool(tr("热部署"), tr("把这条桥换成某条分支上的构建：编译、换进程、等健康检查（会切断正在跑的会话）"), () => {
      this.host.sheet.close();
      openHotdeploy({ onClose: back });
    });
    tool(tr("上下文洞察"), tr("跨会话的上下文统计：全体与分项目的 Token、费用、技能、工具与命令"), () => {
      this.host.openContextInsightSheet();
      this.host.sheetReturn = { kind: "context-insights", run: back };
    });

    const up = this.host.tunnel.status === "up";
    const chan = section(
      "chan",
      stCards([
        { label: tr("Web Push"), value: String(this.host.me.pushCount), sub: tr("台设备已订阅") },
        {
          label: tr("公网隧道"),
          value: up ? tr("已开") : tr("未开"),
          sub: this.host.tunnel.error ? tr("上次出错") : up ? tr("外网可访问") : tr("只在局域网"),
          cls: this.host.tunnel.error ? "warn" : undefined,
        },
      ]),
    );
    const push = el("button", "btn", tr("开启 Web Push")) as HTMLButtonElement;
    push.type = "button";
    push.onclick = () => void this.host.enablePush();
    const test = el("button", "btn", tr("发测试通知")) as HTMLButtonElement;
    test.type = "button";
    test.onclick = async () => {
      const res = await api.notifyTest().catch((e) => ({ push: 0, wechat: String(e.message ?? e) }));
      alert(tr("Web Push 送达 {p1} 台；微信：{p2}", { p1: res.push, p2: res.wechat }));
    };
    chan.append(stRow(tr("Web Push"), tr("Web Push 订阅 {p1} 台设备", { p1: this.host.me.pushCount }), [push, test]));
    const tun = el("button", "btn", up ? tr("关掉公网隧道") : tr("开公网隧道")) as HTMLButtonElement;
    tun.type = "button";
    tun.onclick = async () => {
      // 从公网页面点「关掉」时回包可能死在正在拆的隧道上（Cloudflare 502）：以前这里
      // `.catch(() => null)` 把错误吞了，用户看到的就是「点了没反应」。失败必须说出来。
      const wasUp = this.host.tunnel.status === "up";
      if (tun.disabled) return;
      tun.disabled = true;
      try {
        const res = await api.tunnel(wasUp ? "stop" : "start");
        this.host.tunnel = res.tunnel;
      } catch (err) {
        this.host.flashToast(
          wasUp && this.host.me.public
            ? tr("没收到回包：隧道可能已经关了，这个页面也就断了")
            : tr("隧道操作失败：{p1}", { p1: errText(err) }),
          true,
          8000,
        );
      } finally {
        this.host.renderTop();
        this.paintConnPage();
      }
    };
    const tunRow = stRow(tr("公网隧道"), up ? "" : tr("开了之后手机不在局域网也能连上这条桥"), tun);
    if (this.host.tunnel.url) {
      const link = el("a", "set-link", this.host.tunnel.url);
      link.href = this.host.tunnel.url;
      link.target = "_blank";
      tunRow.append(link);
      tunRow.classList.add("has-link");
    }
    chan.append(tunRow);
    if (this.host.tunnel.error) chan.append(el("div", "notice warn", errText(this.host.tunnel)));

    // 关于：两行都能点一下复制（版本、会话目录），报问题时直接粘。
    const about = section(
      "about",
      stCards([{ label: tr("bridge"), value: this.host.me.version, sub: `pi ${this.host.me.pi}` }]),
    );
    about.classList.add("set-about");
    about.append(this.copyRow(tr("版本"), `pi ${this.host.me.pi} · bridge ${this.host.me.version}`));
    about.append(this.copyRow(tr("会话目录"), this.host.me.sessionsRoot));
    about.append(this.licensesRow());
  }

  /** 子面板关掉后回到齿轮设置：那时已经有别的面板开着（用户顺手开了别的）就不抢。 */
  private reopenDisplaySheet(): void {
    if (this.host.currentSheet) return;
    this.open();
  }

  /** 点一下复制一行（关于里的版本 / 会话目录）。 */
  private copyRow(label: string, value: string): HTMLElement {
    const row = el("button", "set-copy") as HTMLButtonElement;
    row.title = tr("点一下复制");
    row.append(el("span", "k", label), el("span", "v", value));
    const done = el("span", "done", tr("复制"));
    row.append(done);
    row.onclick = () => {
      // `navigator.clipboard` 在局域网 http 地址下不存在，可选链要包住调用而不是属性；
      // 拿不到就退化成「选中让用户自己按 Ctrl+C」，绝不假报一句「已复制」。
      const copy = navigator.clipboard?.writeText(value);
      if (!copy) {
        const range = document.createRange();
        range.selectNodeContents(row.querySelector(".v") ?? row);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
        this.host.flashToast(tr("这个地址拿不到剪贴板（http 的局域网地址浏览器不给）"), true, 6000);
        return;
      }
      void copy
        .then(() => {
          done.textContent = tr("已复制");
          done.classList.add("on");
          setTimeout(() => {
            done.textContent = tr("复制");
            done.classList.remove("on");
          }, 1200);
        })
        .catch(() => this.host.flashToast(tr("复制失败：手动选中它复制"), true, 6000));
    };
    return row;
  }

  /**
   * 设置 → 关于里的「开源许可」：把 `THIRD-PARTY-NOTICES.md` 原地展开。
   *
   * 清单不塞进产物：内容由桥按**当前安装的依赖**给（`/api/notices`），换一份依赖不用重发前端，
   * 也不会出现「产物里的清单跟装的不一样」。展开而不是弹层：它是给人选取、Ctrl+F 的文本。
   */
  private licensesRow(): HTMLElement {
    const wrap = el("div", "set-notices");
    const row = el("button", "set-copy") as HTMLButtonElement;
    row.append(el("span", "k", tr("开源许可")), el("span", "v", tr("第三方组件的版权与许可声明")));
    const pre = el("pre", "notices-text");
    pre.hidden = true;
    let state: "idle" | "loading" | "ready" = "idle";
    row.onclick = () => {
      if (state === "ready") {
        pre.hidden = !pre.hidden;
        return;
      }
      if (state === "loading") return;
      state = "loading";
      row.classList.add("loading");
      void fetch("/api/notices", { credentials: "same-origin" })
        .then(async (r) => {
          if (!r.ok) throw new Error(`${r.status}`);
          return r.text();
        })
        .then((text) => {
          pre.textContent = text;
          state = "ready";
          pre.hidden = false;
          row.classList.remove("loading");
        })
        .catch((err) => {
          state = "idle";
          row.classList.remove("loading");
          this.host.flashToast(tr("读不到许可清单：{p1}", { p1: errText(err) }), true, 6000);
        });
    };
    wrap.append(row, pre);
    return wrap;
  }

  /**
   * #291：设置 → 外观里的实时预览 + 开关墙。
   *
   * 预览是顶栏 / 下沿的一张缩略画：胶囊亮不亮、方块实线还是虚线，全问 `isChromeVisible()`；
   * 宽度用**这张画自己的**档（桌面 / 手机 390），不是真窗口 —— 只影响这张画的排版，不再影响可见性
   * （D332 之后窄屏不再把哪颗按钮变成默认不画）。写状态只走 `ui.set`（`null` = 删键，回默认），
   * 等桥的 `ui` 广播回来再重画，本地不留副本。
   *
   * 预览活在「开了会话」的假设里：没开会话时产物 / 文件管理器本来就不长，跟着灭会让人以为点不亮，
   * 所以把原因写进方块的 title。断桥时整块置灰、按钮真 `disabled`。
   */
  paintChromePane(): void {
    const pane = this.chromePane;
    if (!pane) return;
    // 重画会把刚按的那颗换掉：按 data-act 把焦点找回去，键盘用户不至于掉回 body。
    const active = document.activeElement;
    const key = active instanceof HTMLElement && pane.contains(active) ? (active.dataset.act ?? "") : "";
    const focusable = new Map<string, HTMLElement>();
    const keep = (node: HTMLElement): HTMLElement => {
      if (node.dataset.act) focusable.set(node.dataset.act, node);
      return node;
    };
    pane.replaceChildren();
    const offline = !this.host.connected;
    pane.classList.toggle("offline", offline);
    // 会话事实照实给：没开会话时产物 / 文件管理器在真顶栏里也不画，预览不该比真顶栏多一颗。
    const ctx: ChromeContext = { hasSession: !!this.host.currentId };
    const chrome = this.host.uiPrefs.chrome;
    const lit = (id: ChromeId): boolean => isChromeVisible(id, chrome, ctx);
    const set = (id: ChromeId, on: boolean): void => {
      if (!this.host.connected) return;
      this.host.act(() => this.host.send({ type: "ui.set", chrome: { [id]: on } }));
    };
    const head = el("div", "chrome-head");
    head.append(el("span", "levels-label", tr("顶栏 / 下沿预览")));
    pane.append(head);
    // ---- 上半：实时预览。点胶囊就是关掉那颗，和真顶栏同一个 `hidden` 语义。
    const pv = el("div", `chrome-pv${this.chromePreviewNarrow ? " narrow" : ""}`);
    const pvTop = el("div", "chrome-pv-top");
    pvTop.append(el("span", "chrome-pv-title", tr("会话名")));
    const topItems: [ChromeId, IconName, string][] = [
      ["artifacts", "layers", tr("产物")],
      ["terminal", "terminal", tr("终端")],
      ["files", "folder", tr("文件管理器|顶栏按钮")],
      ["notes", "bug", "bug"],
      ["peer", "users", tr("内网通")],
      ["learning", "book", tr("Learning")],
      ["scratch", "bubble", tr("随手问")],
      ["jira", "lozenge", "Jira"],
      ["mail", "mail", tr("邮箱")],
      ["filesearch", "search", tr("Everything|顶栏按钮")],
      ["ssh", "ssh", "SSH"],
    ];
    for (const [id, iconName, name] of topItems) {
      const btn = el("button", "chrome-pv-btn") as HTMLButtonElement;
      btn.type = "button";
      btn.dataset.chrome = id;
      btn.dataset.act = `pv-${id}`;
      const ic = el("span", "ic");
      ic.append(icon(iconName, { size: 11 }));
      btn.append(ic, el("span", "pv-name", name));
      btn.hidden = !lit(id);
      btn.disabled = offline;
      btn.title = tr("点一下隐藏「{p1}」", { p1: name });
      btn.setAttribute("aria-label", btn.title);
      btn.onclick = () => set(id, false);
      pvTop.append(keep(btn));
    }
    // `Aa` 就在这颗位置上，但它不在 `CHROME_IDS` 里：这张表靠它进来，关掉就再也打不开了。
    const gear = el("button", "chrome-pv-btn chrome-pv-gear") as HTMLButtonElement;
    gear.type = "button";
    gear.disabled = true;
    gear.append(icon("gear", { size: 11 }));
    gear.title = tr("关不掉：这张表靠它进来");
    pvTop.append(gear);
    pv.append(pvTop);

    const bottomItems: [ChromeId, string][] = [
      ["skills", tr("技能")],
      ["context", tr("上下文")],
      ["ext", tr("插件")],
      ["attach", tr("文件")],
      ["model", tr("模型")],
    ];
    const pvComp = el("div", "chrome-pv-comp");
    pvComp.append(el("span", "chrome-pv-in"), el("div", "chrome-pv-dock"));
    for (const [id, name] of bottomItems) {
      const btn = el("button", `chrome-pv-tool${id === "model" ? " chrome-pv-model" : ""}`) as HTMLButtonElement;
      btn.type = "button";
      btn.dataset.chrome = id;
      btn.dataset.act = `pv-${id}`;
      btn.hidden = !lit(id);
      btn.disabled = offline;
      btn.title = tr("点一下隐藏「{p1}」", { p1: name });
      btn.setAttribute("aria-label", btn.title);
      // D469：真下沿那四颗带图标，预览得跟着 —— 否则关了名称的预览跟真下沿对不上。
      const ic = hintIcon(id);
      if (ic) {
        const box = el("span", "ic");
        box.append(icon(ic, { size: 9 }));
        btn.append(box);
      }
      btn.append(el("span", "pv-name", name));
      btn.onclick = () => set(id, false);
      pvComp.lastElementChild?.append(keep(btn));
    }
    pv.append(pvComp);
    pane.append(pv);

    const bar = el("div", "chrome-pv-bar");
    bar.append(el("span", "chrome-pv-bar-label", tr("预览宽度")));
    const seg = el("span", "chrome-seg");
    for (const [width, label] of [
      ["wide", tr("桌面")],
      ["narrow", tr("手机 390")],
    ] as ["wide" | "narrow", string][]) {
      const btn = el(
        "button",
        (width === "narrow") === this.chromePreviewNarrow ? "on" : "",
        label,
      ) as HTMLButtonElement;
      btn.type = "button";
      btn.dataset.width = width;
      btn.dataset.act = `width-${width}`;
      btn.setAttribute("aria-pressed", String((width === "narrow") === this.chromePreviewNarrow));
      btn.onclick = () => {
        if (this.chromePreviewNarrow === (width === "narrow")) return;
        this.chromePreviewNarrow = width === "narrow";
        this.paintChromePane();
      };
      seg.append(keep(btn));
    }
    bar.append(seg);
    /**
     * D469：名称（`labels`）显不显示是**单独一个布尔**，不在这张开关墙里（那片管的是「哪颗显不显示」）。
     * 点一下当场写 `ui.set`，等桥的广播回来再重画 —— 和点亮方块同一条路，本地不留副本。
     */
    const names = el("input", "") as HTMLInputElement;
    names.dataset.act = "labels";
    names.checked = this.host.uiPrefs.labels;
    names.disabled = offline;
    names.setAttribute("aria-label", tr("显示名称"));
    names.onchange = () => {
      // 复选框是浏览器自己翻的，所以两条「不会广播回来」的路要各自收尾：
      // 断桥时这颗是真 `disabled`（点不动）；公网关门被取消时由 `askStepUp()` 的取消分支重画这块，
      // 让拨杆回到桥那份真值。别在这里同步拨回 —— 那样点击永远等不到选中状态。
      if (!this.host.connected) return;
      this.host.act(() => this.host.send({ type: "ui.set", labels: names.checked }));
    };
    const namesRow = el("label", "chrome-labels");
    namesRow.title = tr("关掉后顶栏与输入框下沿只显示图标；角标与模型名不变");
    namesRow.append(el("span", "chrome-pv-bar-label", tr("显示名称")), stSwitch(names));
    keep(names);
    bar.append(namesRow, el("span", "chrome-pv-hint", tr("点预览里的按钮可以直接关掉")));
    pane.append(bar);

    // ---- 下半：开关墙。每块「全部显示」= 把这组键删掉（回默认），不是写 true。
    const wall = el("div", "chrome-wall");
    wall.append(el("div", "levels-label", tr("点一下就收起来，再点一下放回来")));
    const groups: [string, string, [ChromeId, string, string][]][] = [
      [
        "top",
        tr("顶栏按钮"),
        topItems.map(([id, iconName, name]) => [id, iconName, name] as [ChromeId, IconName, string]),
      ],
      ["bottom", tr("输入框下沿"), bottomItems.map(([id, name]) => [id, "·", name] as [ChromeId, string, string])],
    ];
    for (const [group, label, items] of groups) {
      const box = el("div", "chrome-group");
      const ghead = el("div", "chrome-head");
      ghead.append(el("span", "levels-label", label));
      const all = el("button", "chrome-all", tr("全部显示")) as HTMLButtonElement;
      all.type = "button";
      all.dataset.group = group;
      all.dataset.act = `all-${group}`;
      all.disabled = offline;
      all.title = tr("把这组按钮全部放回来（回到默认）");
      all.onclick = () => {
        if (!this.host.connected) return;
        const patch: Record<string, null> = {};
        for (const [id] of items) patch[id] = null;
        this.host.act(() => this.host.send({ type: "ui.set", chrome: patch }));
      };
      ghead.append(keep(all));
      box.append(ghead);

      const tiles = el("div", "chrome-tiles");
      for (const [id, ic, name] of items) {
        const on = lit(id);
        const tile = el("button", `chrome-tile${on ? "" : " off"}`) as HTMLButtonElement;
        tile.type = "button";
        tile.dataset.chrome = id;
        tile.dataset.act = `tile-${id}`;
        tile.disabled = offline;
        tile.setAttribute("aria-pressed", String(on));
        const tileIc = el("span", "chrome-tile-ic");
        if (isIconName(ic)) tileIc.append(icon(ic, { size: 12 }));
        else tileIc.textContent = ic || "·";
        tile.append(tileIc, el("span", "chrome-tile-name", name), el("span", "chrome-tile-eye", on ? "●" : "○"));
        // 虚着的方块要说清「为什么虚」：会话限定与「默认不显示」都不在 `chrome` 里，光看键看不出来。
        const why: string[] = [];
        if (isSessionOnly(id)) why.push(tr("没开会话时不显示"));
        if (isDefaultHidden(id)) why.push(tr("默认不显示"));
        const hint = on ? tr("点一下隐藏「{p1}」", { p1: name }) : tr("点一下显示「{p1}」", { p1: name });
        tile.title = [hint, ...why].join(" · ");
        tile.setAttribute("aria-label", tile.title);
        tile.onclick = () => set(id, !on);
        tiles.append(keep(tile));
      }
      box.append(tiles);
      wall.append(box);
    }
    pane.append(wall);

    // ---- 右栏面板：需要你 / 执行常驻，另外三颗可关（浏览器默认关）。
    const ptBox = el("div", "chrome-group panel-tabs-group");
    const ptHead = el("div", "chrome-head");
    ptHead.append(el("span", "levels-label", tr("右栏面板")));
    const ptReset = el("button", "chrome-all", tr("恢复默认")) as HTMLButtonElement;
    ptReset.type = "button";
    ptReset.dataset.act = "pt-reset";
    ptReset.disabled = offline;
    ptReset.title = tr("浏览器关、代码评审与工作流开");
    ptReset.onclick = () => {
      if (!this.host.connected) return;
      this.host.act(() =>
        this.host.send({ type: "ui.set", panelTabs: { browser: null, review: null, workflow: null } }),
      );
    };
    ptHead.append(keep(ptReset));
    ptBox.append(ptHead);
    const ptList = el("div", "panel-tabs-list");
    for (const tab of PANEL_TABS) {
      const row = el("div", "panel-tab-row");
      const text = el("div", "panel-tab-text");
      text.append(el("span", "panel-tab-name", tr(tab.label)), el("span", "panel-tab-help", tr(tab.help)));
      row.append(text);
      if (isPanelTabRequired(tab.id)) {
        row.append(el("span", "panel-tab-lock", tr("常驻")));
      } else {
        const input = el("input", "") as HTMLInputElement;
        input.dataset.act = `pt-${tab.id}`;
        input.checked = isPanelTabVisible(tab.id, this.host.uiPrefs.panelTabs);
        input.disabled = offline;
        input.setAttribute("aria-label", tr("显示「{p1}」", { p1: tr(tab.label) }));
        input.onchange = () => {
          if (!this.host.connected) return;
          this.host.act(() => this.host.send({ type: "ui.set", panelTabs: { [tab.id]: input.checked } }));
        };
        row.append(stSwitch(input));
        keep(input);
      }
      ptList.append(row);
    }
    ptBox.append(ptList);
    const ptPreview = el("div", "panel-tab-preview");
    for (const tab of PANEL_TABS) {
      const on = isPanelTabVisible(tab.id, this.host.uiPrefs.panelTabs);
      ptPreview.append(el("span", `panel-tab-pill${on ? "" : " off"}`, tr(tab.label)));
    }
    ptBox.append(ptPreview, el("div", "panel-tab-hint", tr("浏览器默认关闭；隐藏当前页签会回到「需要你」。")));
    pane.append(ptBox);

    if (offline) {
      pane.append(el("div", "chrome-offline", tr("连上桥才能改可见性：现在点了不会有反应")));
    }
    if (key) focusable.get(key)?.focus();
  }

  /**
   * #123 设置面板的「标签行」：只剩「最多显示」步进器（顺序由标签行 / 左栏共用的一份 `order`
   * 说了算；#176 起范围 1–12、默认 6）。桥的每份快照都重画这一块 —— 页面
   * 不另存一份可能说错的副本。
   */
  paintWsTabsPane(): void {
    const pane = this.wsPane;
    if (!pane) return;
    // 重画会把刚按的那颗按钮换掉：按 data-act 把焦点找回去，键盘用户不至于掉回 body。
    const active = document.activeElement;
    const key = active instanceof HTMLElement && pane.contains(active) ? (active.dataset.act ?? "") : "";
    const focusable = new Map<string, HTMLElement>();
    const keep = (node: HTMLButtonElement) => {
      focusable.set(node.dataset.act ?? "", node);
      return node;
    };
    pane.replaceChildren();
    const max = this.host.workspaces.max ?? TABS_DEFAULT;

    const row = el("div", "ws-max-row");
    row.append(el("span", "ws-max-label", tr("最多显示")));
    const step = (act: string, text: string, title: string, delta: number, off: boolean) => {
      const btn = el("button", "ws-max-btn", text) as HTMLButtonElement;
      btn.type = "button";
      btn.dataset.act = act;
      btn.disabled = off;
      btn.title = title;
      btn.setAttribute("aria-label", title);
      btn.onclick = () => this.host.setTabsMax(max + delta);
      row.append(keep(btn));
    };
    // 到边界的那一颗真置灰（disabled）：点得动却没反应，比灰着更让人怀疑。
    step("ws-max-down", tr("－"), tr("最多显示减一"), -1, max <= TABS_MIN);
    const num = el("span", "ws-max-n", String(max));
    num.dataset.act = "ws-max-n";
    row.append(num);
    step("ws-max-up", tr("＋"), tr("最多显示加一"), 1, max >= TABS_MAX);
    pane.append(row);
    // 旁注随当前值变：名额只决定画几颗，装不下的仍在 ＋N 里（#176）。
    pane.append(el("div", "ws-max-hint", tr("横条最多放 {p1} 个，装不下的收进 ＋N", { p1: max })));
    if (key) focusable.get(key)?.focus();
  }
}
