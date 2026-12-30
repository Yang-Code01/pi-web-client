/**
 * 外观偏好（`pi.prefs`）：类型、默认值、读写与旧值迁移，以及区域 / 全局字号倍率的夹取。
 * 从 app.ts 原样搬出（docs/PLAN-app-split.md），App 与显示设置弹层都用。
 */
import { type AccentTone, DEFAULT_ACCENT_TONE, DEFAULT_THEME, migrateThemePrefs, type ThemeId } from "./theme.ts";
import { detectLang, isLang, type Lang } from "./i18n/index.ts";
import { type LayoutId, layoutPref } from "./layout.ts";
import { DEFAULT_MAC_ACCENT } from "./palette.ts";

/** D441：五块区域各自的字号倍率。字段与 CSS 的 `--rs-*`、标签节点的 `data-region` 取值一一对应。 */
export type RegionId = "topbar" | "sessions" | "chat" | "composer" | "queue";

export type RegionScale = Record<RegionId, number>;

/** 画进设置面板的顺序（第一步只露 `chat` 一根，其余四块的变量已经在用、只是没有控件）。 */
export const REGION_IDS: readonly RegionId[] = ["topbar", "sessions", "chat", "composer", "queue"];

/** 区域倍率的默认值：1.0 = 跟原来一模一样（整页缩放仍然只由全局那根决定）。 */
export const REGION_DEFAULT_SCALE = 1;

/** 五块全 100%。**每次都要新拷一份**：`DEFAULT_PREFS` 会被展开复用到「恢复默认」/ 读不到偏好时的兜底，
 *  那三处都显式带上 `regionScale: regionScaleDefault()` —— 光展开一个共享的嵌套对象，谁哪天就地写一下
 *  就把模块级的 `DEFAULT_PREFS` 永久改了，而那种 bug 只在重启之后才看得见。 */
export const regionScaleDefault = (): RegionScale => ({
  topbar: REGION_DEFAULT_SCALE,
  sessions: REGION_DEFAULT_SCALE,
  chat: REGION_DEFAULT_SCALE,
  composer: REGION_DEFAULT_SCALE,
  queue: REGION_DEFAULT_SCALE,
});

/** 区域滑杆的磁吸档位（**只当磁吸，不当刻度**，刻度六行共用 `SIZE_MARKS`）：100% 是默认，另三档是「缩一点 / 放大一点 / 放大很多」。 */
export const REGION_STOPS = [0.9, 1, 1.15, 1.3];

export type Prefs = {
  scale: number;
  /** 整套外观（theme.ts 的稳定 id）；只剩 Mac 浅色 / 深色 / 午夜蓝三套（D353），默认浅色。 */
  theme: ThemeId;
  /** 强调色（palette.ts 的 MAC_ACCENT_IDS，macOS 八色）；默认系统蓝。 */
  macAccent: string;
  /** 强调色饱和度（D438）：vivid = macOS 原色，muted = 同色相压过 chroma；默认鲜艳。 */
  accentTone: AccentTone;
  lang: Lang;
  /** 收起的工作区（#790）：**展开过的**组 id 列表（空数组 = 全收起）。旧的 `wsCollapsed` 不再读。 */
  wsExpanded: string[];
  /** #790：左栏「正在工作」这一带收起着；默认展开。 */
  wsLiveFolded: boolean;
  /** 设置抽屉停在哪一页（样张 V2 定的）：只记选择，不参与「恢复默认」。 */
  settingsTab: "look" | "conn";
  /** 工作区布局（#97）：稳定 id（a/b/c/d），标签过 `tr()`；读口在 `layout.ts`。 */
  layout: LayoutId;
  /** #101 迁移预览只弹一次：用户点了「就这样开始」才写这个标记（取消不写，下次还弹）。 */
  wsIntroSeen: boolean;
  /** 第一次打开时的主题选择弹窗弹过没有（弹出即记，关掉也不再弹）。老用户（已有 pi.prefs、没这个键）当作弹过。 */
  themeIntroSeen: boolean;
  /** D365：输入框上方那一行「重讲」开着没有。默认开；关掉后整个不画（设置 → 对话里改）。 */
  retellHint: boolean;
  /** D653：输入框上方的命令进度条。默认开。 */
  cmdProgress: boolean;
  /** #661：聊天里的 GitHub 链接变卡片（主开关）。默认开；关掉后退回普通链接、右栏也不会被推开。 */
  githubCards: boolean;
  /** #666：AI 建完 PR 自动把右栏面板推开。默认关（只认显式 true）；主开关关掉时它跟着失效（`githubFeature()` 的连坐）。 */
  githubAutoPanel: boolean;
  /**
   * D421：哪几类超长条目收成摘要卡（收起占三行，点卡展开）。默认只开用户消息 ——
   * 一条黏满整屏的粘贴是光标时代最实在的痛，AI 回答和工具输出留给想要的人自己去开。
   */
  longCardUser: boolean;
  longCardAssistant: boolean;
  longCardTool: boolean;
  /**
   * D441：五块区域各自的字号倍率（叠在 `scale` 之上相乘）。新建的字段，没存过就是全 1.0 ——
   * 升级上来的用户第一眼完全不变。范围与全局同（0.8–2.0），乘积不另设上限。
   */
  regionScale: RegionScale;
  /**
   * D457：`.st-console` 那一族自己的倍率（同样叠在 `scale` 上）。以前控制台是「量尺」、刻意 1:1，
   * 结果 2.0 字号下设置页还是 10–12.5px 的小字。现在它整块跟着缩放，外框还能撑大（见
   * `paintRegionScales()` / settings-console.css 那条 `--st-frame`）。没存过＝1.0。
   */
  consoleScale: number;
  /** 弹窗「从触发按钮缩放展开 / 关闭缩回按钮」动效（默认开）。开关放在 设置 → 外观 → 工作区。 */
  dialogZoom: boolean;
  /**
   * D635：`dialogZoom` 是不是用户自己动过的。老版本默认关时，保存任何设置都会把 `false` 顺手落盘，
   * 没法跟「用户主动关掉」区分；没有这个标记的旧 `false` 一律按默认开处理。用户拨动开关后置 true。
   */
  dialogZoomSet: boolean;
};

/** 默认字号只在这里写一份：滑杆刻度 `SIZE_STOPS` 也引用它，改默认值不会漏掉刻度。 */
export const DEFAULT_SCALE = 1.25;

export const DEFAULT_PREFS: Prefs = {
  scale: DEFAULT_SCALE,
  theme: DEFAULT_THEME,
  macAccent: DEFAULT_MAC_ACCENT,
  accentTone: DEFAULT_ACCENT_TONE,
  lang: "zh-Hans",
  wsExpanded: [],
  wsLiveFolded: false,
  layout: "a",
  settingsTab: "look",
  wsIntroSeen: false,
  themeIntroSeen: false,
  retellHint: true,
  cmdProgress: true,
  githubCards: true,
  githubAutoPanel: false,
  longCardUser: true,
  longCardAssistant: false,
  longCardTool: false,
  regionScale: regionScaleDefault(),
  consoleScale: 1,
  dialogZoom: true,
  dialogZoomSet: false,
};

/**
 * 字号：一根连续滑杆（0.8–2.0，步长 1%），不再是四颗 chip。
 *
 * 老的四档没消失，改行「轨上的刻度」：`SIZE_STOPS` 既是刻度字的位置，也是磁吸点 ——
 * 指针拖到 ±1.2% 以内会吸上去，点刻度直接落档。键盘不吃磁吸（每按一下是 1%，吸了会永远卡在刻度上）。
 * 取舍与样张见 `.scratch/font-slider/`，D 记录见 docs/DECISIONS.md。
 */
export const SIZE_MIN = 0.8;

export const SIZE_MAX = 2;

/** 夹进 0.8–2.0 并取两位小数：prefs 里只存得下这种值（滑杆的 step 就是 1%）。 */
export const clampScale = (v: number): number => Math.round(Math.min(SIZE_MAX, Math.max(SIZE_MIN, v)) * 100) / 100;

/** D110 之前 `pi.prefs.accent` 存的是中文色名（六色那套），读到就换成旧 id（再由迁移表落成 macOS 八色）。 */
export const LEGACY_ACCENTS: Record<string, string> = {
  冰蓝: "ice",
  青绿: "teal",
  紫: "violet",
  琥珀: "amber",
  玫瑰: "rose",
  银灰: "slate",
};

/** 读取一个字号值：滑杆是连续的，只夹范围、留两位小数（老的 0.9 / 1 / 1.12 / 1.25 原样还能读回来）。 */
export function prefScale(raw: unknown): number {
  const scale = Number(raw);
  return Number.isFinite(scale) && scale > 0 ? clampScale(scale) : DEFAULT_PREFS.scale;
}

/**
 * D457：控制台倍率。与分区倍率同一套夹取（0.8–2.0，两位小数），缺字段 / 脏值回 1.0。
 */
export function prefConsoleScale(raw: unknown): number {
  const v = Number(raw);
  return Number.isFinite(v) && v > 0 ? clampScale(v) : 1;
}

/**
 * D441：区域倍率逐块归一化。缺字段（老版本升上来 / 手改 localStorage）一律回 1.0，
 * 不让一条脏记录把某一块弄成 0 或 NaN —— 那会让 `zoom` 失效、整块内容消失。
 */
export function prefRegionScale(raw: unknown): RegionScale {
  const src = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const out = regionScaleDefault();
  for (const id of REGION_IDS) {
    const v = Number(src[id]);
    if (Number.isFinite(v) && v > 0) out[id] = clampScale(v);
  }
  return out;
}

/**
 * 登录页在 `App` 之前就画出来了：先把已存或默认字号挂到 `#app` 上，
 * 否则新设备第一眼的登录页会停在 CSS 兜底的 100%。
 */
export function bootScale(): number {
  try {
    const raw = localStorage.getItem("pi.prefs");
    return raw ? prefScale(JSON.parse(raw)?.scale) : DEFAULT_PREFS.scale;
  } catch {
    return DEFAULT_PREFS.scale;
  }
}

export function readPrefs(): Prefs {
  try {
    const raw = localStorage.getItem("pi.prefs");
    if (!raw) return { ...DEFAULT_PREFS, regionScale: regionScaleDefault(), lang: detectLang() };
    const p = JSON.parse(raw);
    const dz = p as { dialogZoom?: unknown; dialogZoomSet?: unknown; cmdProgress?: unknown } | null;
    // 中文色名（D110 前）→ 旧六色 id，剩下的一并交给纯函数（旧主题按明暗、旧强调色按最近色）。
    const legacyName = LEGACY_ACCENTS[String(p?.accent)];
    const next: Prefs = {
      scale: prefScale(p?.scale),
      ...migrateThemePrefs({ ...p, accent: legacyName ?? p?.accent }),
      // 没存过语言（第一次打开、或老版本升上来）就跟着浏览器走。
      lang: isLang(p?.lang) ? p.lang : detectLang(),
      wsExpanded: Array.isArray(p?.wsExpanded)
        ? p.wsExpanded.filter((x: unknown): x is string => typeof x === "string")
        : [],
      wsLiveFolded: p?.wsLiveFolded === true,
      // #97：布局走 layout.ts 的读口（它自己处理乱值 / 大小写），这里不再写一遍白名单。
      layout: layoutPref(p),
      settingsTab: p?.settingsTab === "conn" ? "conn" : "look",
      wsIntroSeen: p?.wsIntroSeen === true,
      // 只有明确写着 false 的（新用户第一次存盘）才算没弹过；升级上来的老用户已经在用自己的主题，不打扰。
      themeIntroSeen: p?.themeIntroSeen !== false,
      // D365：只有明确写着 false 的才算关（老版本升上来没这个键＝开着）。
      retellHint: p?.retellHint !== false,
      // D653：同上，没这个键＝开着。
      cmdProgress: dz?.cmdProgress !== false,
      // #661：同上 —— 老版本升上来没有这个键，当作开着。
      githubCards: p?.githubCards !== false,
      // #666：这个反过来了 —— 老版本升上来没有这个键按**关**（默认值翻了，只有显式 true 才算开）。
      githubAutoPanel: p?.githubAutoPanel === true,
      // D421：同样没有「旧版本没这个键」的问题 —— 三档都按默认值来（只有用户自己动过才有这个键）。
      longCardUser: p?.longCardUser !== false,
      longCardAssistant: p?.longCardAssistant === true,
      longCardTool: p?.longCardTool === true,
      // D441：五块区域倍率（叠在 scale 上相乘）。没存过就全 1.0。
      regionScale: prefRegionScale(p?.regionScale),
      // D457：控制台自己那层倍率，同上。
      consoleScale: prefConsoleScale(p?.consoleScale),
      // 默认开：只有用户在设置里拨过关（带 dialogZoomSet 标记）才认存下来的 false；
      // 老版本默认关时顺手落盘的 false 没有标记，升级上来仍按默认开。
      dialogZoom: dz?.dialogZoomSet === true ? dz?.dialogZoom === true : true,
      dialogZoomSet: dz?.dialogZoomSet === true,
    };
    // 迁移过的老值当场写回：不然 `pi.prefs` 会永远停在旧 id 上，每开一次都要现算一次。
    if (
      p?.theme !== next.theme ||
      p?.macAccent !== next.macAccent ||
      p?.accentTone !== next.accentTone ||
      p?.accent !== undefined ||
      p?.text !== undefined
    )
      savePrefs(next);
    return next;
  } catch {
    return { ...DEFAULT_PREFS, regionScale: regionScaleDefault(), lang: detectLang() };
  }
}

export function savePrefs(prefs: Prefs): void {
  try {
    localStorage.setItem("pi.prefs", JSON.stringify(prefs));
  } catch {
    // private mode: settings just won't be remembered.
  }
}
