/**
 * 守卫：界面默认就是 macOS 风格（`docs/UI-STYLE.md` 的机器可判定部分）。
 *
 * 为什么要有：2026-11 盘点出 **995 处随手写的圆角、181 处自拼阴影、471 处脱离 token 的
 * 硬编码色值**。它们不是谁有意做错——是每次开发时「没有标准答案，那就随手写一个」。
 * 规范文档补标准答案，这个脚本让它不至于被下一次「就写个 7px 吧」冲掉。
 *
 * 两类规则：
 *  - **结构规则**（零容忍）：色值只能写在两个 token 文件；玻璃必须配 backdrop-filter；
 *    不许自写缓动曲线；`content:` 里不许 emoji；挪窗的顶栏不许出手形 / `move` 光标，
 *    也不许加 hover 提示（D544，清单在 `DRAG_HEAD_SELECTORS`）；CSS 选择器里不许用 `:has()`
 *    （V8 会在 DOM 每次变动时对含 `:has` 的祖先整棵重算样式，流式输出时会卡死主线程）。这些没有基线，违规即失败。
 *  - **刻度规则**（棘轮）：圆角 / 字号 / 阴影 / 时长必须是刻度上的值。存量登记在
 *    `web/ui-style-budget.json`，**只许变少**：新增一处就失败，减少后跑
 *    `node web/tests/ui-style-unit.mjs --tighten` 收紧基线。
 *
 * 刻度（真值在 `RADIUS_STEPS` / `FONT_STEPS` / `FONT_WEIGHTS` 三个常量里，这段是给人读的；
 * 改刻度先改 docs/UI-STYLE.md §3，再改常量，两边必须一致）：
 *  - 圆角 0 / 4 / 6 / 8 / 10 / 12 / 18 / 999px / 50%（多角写法每角都要在档上）
 *  - 字号 10 / 11 / 12 / 13 / 14 / 15 / 17（半像素一律不许新增；font-size 与 `font:` 简写都查，
 *    行尾标 `图标字号` 或 `展示型大字号` 注释的放过）
 *  - 阴影 var(--mac-shadow-control|panel|menu|window) / none，外加结构阴影（inset 高光、焦点环）
 *  - 时长 var(--dur-1) / var(--dur-spring) / var(--dur-2)；animation 不查；缓动 var(--mac-ease) / var(--mac-spring)
 *
 * Run: node web/tests/ui-style-unit.mjs            （已挂在 `npm --prefix web run typecheck`）
 *      node web/tests/ui-style-unit.mjs --tighten  （清理之后收紧基线）
 *      node web/tests/ui-style-unit.mjs --list     （列出每一处违规，不看基线）
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const WEB = path.resolve(import.meta.dirname, "..");
const SRC = path.join(WEB, "src");
const BUDGET = path.join(WEB, "ui-style-budget.json");
const TIGHTEN = process.argv.includes("--tighten");
const LIST = process.argv.includes("--list");

/** 唯一允许出现裸色值的两个文件（`docs/UI-STYLE.md` §1 + §11）。 */
const TOKEN_FILES = new Set(["theme-tokens.css", "mac-base.css"]);
/** 内容色例外：表格浮窗的数据配色，在文件顶部定义 `--sheet-*`（§11）。 */
const SHEET_FILE = "sheet/sheet.css";
/**
 * 整份豁免：牌桌皮肤（D517，§11）。它是照真实欢乐斗地主复刻的一张「游戏画面」，
 * 色值 / 阴影 / 字号 / 圆角 / 字重 / 缓动都来自那套皮肤本身，不是界面材质；
 * 想让牌桌跟主题走，等于让蓝灰绒布桌跟着 mac 主题变绿 —— D513 明确说它不跟主题。
 */
const FULL_EXEMPT = new Set([
  "peer/game.css",
  /* 天气面板（D542）：照 macOS 天气复刻的整份皮肤 —— 彩色天气符号、按天气变的天空、
     玻璃卡片上的自拼投影。三份文件是一套的：外壳 / 卡片 / 浮层与大地图。 */
  "weather/skin.css",
  "weather/cards.css",
  "weather/popover.css",
  /* WPS 放映复刻（2026-12 立项）：照 WPS Office 演示放映实拍复刻的一张「放映画面」——
     黑底画布、黑/白幕布、右键菜单的浅灰底与红叉「结束放映」都来自被复刻的程序本身，
     不是本项目界面材质；让它跟 mac 主题走等于让放映幕布跟着主题变绿（同 D517/D542 机制）。 */
  "slides/wps/wps.css",
]);

const RADIUS_STEPS = [0, 4, 6, 8, 10, 12, 18];
const FONT_STEPS = [10, 11, 12, 13, 14, 15, 17];
/** 字重四档：正文 / 控件 / 小标题 / 强调标题。`650` 是既有写法里最常用的强调档，收编成第四档。 */
const FONT_WEIGHTS = [400, 500, 600, 650];

// ---------------------------------------------------------------- 收集文件
function walk(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p, out);
    else if (ent.name.endsWith(".css")) out.push(p);
  }
  return out;
}
const FILES = walk(SRC).sort();

/**
 * 去掉注释但保留行号（注释的换行留下，字符换成空格），
 * 这样报违规时给的行号与源文件对得上。
 */
function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
}

/** 位置 → 行号（一次建好行首偏移表，逐条二分）。 */
function lineIndex(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i += 1) if (text[i] === "\n") starts.push(i + 1);
  return (pos) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= pos) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
}

/** 逐条声明：`prop: value`（值里带 `;` 的不会出现，CSS 声明块不嵌套）。 */
function declarations(text) {
  const out = [];
  // 只认「声明块里」的 prop:value —— 前面必须是 `;` 或 `{`。
  // 否则 `.y:focus-visible` 会被读成 prop="y" value="focus-visible"、`@media (min-width: 600px)`
  // 被读成 prop="min-width"，而 bare-color 是唯一不看 prop 名的检查，选择器里出现 `black`
  // 或 `#hex`（如 `[data-theme="black"]`）就会被误报成硬编码色值。
  const re = /(?<=[;{])\s*([-a-z][-a-z0-9]*)\s*:\s*([^;{}]*)/gi;
  let m;
  // `at` / `end` 取「属性名第一个字符」与「值的最后一个字符之后」：匹配里前导的换行 + 缩进、冒号两侧的空白
  // 都不算。否则行号报到上一行，跨行 `font:` 的「行尾豁免注释」也会对不上行（#857 评审）。
  while ((m = re.exec(text))) {
    const at = m.index + (m[0].length - m[0].trimStart().length);
    const end = m.index + m[0].length - (m[2].length - m[2].trimEnd().length);
    out.push({ prop: m[1].toLowerCase(), value: m[2].trim(), at, end });
  }
  return out;
}

/** 规则块（最内层）：`selector { decls }`，用来判「玻璃有没有配 blur」这类同块规则。
 * `bodyAt` 是声明块的起点，块内再用 `declarations()` 时拿它加偏移量就能报对行号。 */
function blocks(text) {
  const out = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(text))) {
    out.push({ selector: m[1].trim(), body: m[2], at: m.index, bodyAt: m.index + m[0].indexOf("{") + 1 });
  }
  return out;
}

/**
 * 可拖窗口的顶栏（D506 终端 → D544 全窗）：这些选择器里出现手形 / 移动光标即违规。
 * 写成顶层常量而不是埋在规则里 —— `docs/UI-STYLE.md` §3.8 直接引用这个名字，
 * 下一个人加一扇可拖窗时至少要在两处对齐（这里 + 那条样式）。
 */
const DRAG_HEAD_SELECTORS = [".win-head-drag", ".sd-head", ".modal-drag", ".term-head", ".lan-publish-head"];
/** 拖动中的整页：`body.win-dragging` 也是这条规则的一部分（以前是 `grabbing`）。 */
const DRAG_STATE_SELECTOR = "body.win-dragging";
// 选择器里的 `.` 要转义（`body\.win-dragging` 这类），其余字符都安全。
const DRAG_HEAD_RE = new RegExp(
  [...DRAG_HEAD_SELECTORS, DRAG_STATE_SELECTOR].map((s) => s.replace(/\./g, "\\.")).join("|"),
);
/** 选择器最右边那一段（吃在谁身上）：尾巴上的伪类 / 伪元素不算主体。 */
const subjectOf = (part) => part.replace(/(::?[\w-]+(\([^)]*\))?)+\s*$/g, "");
/** 这一段选择器最右边的复合选择器（`.a > .b` 里的 `.b`）。 */
const lastCompound = (part) =>
  subjectOf(part)
    .split(/[\s>+~]+/)
    .pop() ?? "";
const HEAD_HOVER = DRAG_HEAD_SELECTORS.map((s) => `${s}:hover`);
/**
 * 这一段是不是给「可拖顶栏自己」设光标 —— 或把顶栏包进 `:is()` / `:where()` 来设。
 * `:not(...)` 不算：它是「除了这些」，命中它反而是反例。
 */
function dragHeadSubject(part) {
  if (DRAG_HEAD_RE.test(lastCompound(part))) return true;
  return /:is\(|:where\(/.test(part) && DRAG_HEAD_RE.test(part);
}

// ---------------------------------------------------------------- 违规收集
/** @type {{rule:string, file:string, line:number, text:string}[]} */
const violations = [];
const add = (rule, file, line, text) => violations.push({ rule, file, line, text: text.trim().slice(0, 110) });

/** 这个值是不是「引用 token」——`var(…)` / `color-mix(in …, var(…) …)` / `inherit` 等。 */
const isTokenRef = (v) => /var\(--/.test(v) || /^(inherit|initial|unset|revert|auto|none)$/i.test(v.trim());

/** 拆多角值（`4px 12px 12px 12px` / `4px 12px`）与斜杠写法。 */
function splitShorthand(v) {
  return v
    .split(/[\s/]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** 单个长度值是否落在圆角刻度上（允许 var() / 0 / 50% / 999px）。 */
function radiusOk(token) {
  if (/var\(--/.test(token)) return true;
  if (/^(0|50%)$/.test(token)) return true;
  const m = /^(\d+(?:\.\d+)?)px$/.exec(token);
  if (!m) return token === "inherit" || token === "unset";
  const n = Number(m[1]);
  if (n === 999) return true; // 胶囊（99 / 100 不是档位，别拿它当 999 的简写）
  return RADIUS_STEPS.includes(n);
}

/**
 * emoji：界面里的图标一律手绘线性 SVG（D394），CSS content 里不许拿字符当图标。
 * 只认「会被渲染成彩色 emoji」的码点：`✓` `✗` 这类 Unicode 排版符号（U+2713 / U+2717）不算 ——
 * 它们跟字体走、是黑白字形，当勾选记号是排版常规；`✅` `⭐` 那种才是问题。
 */
const EMOJI = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{2B00}-\u{2BFF}]/u;

/** 排版符号：黑白字形、跟字体走，不算 emoji。 */
const TEXT_SYMBOL = /^[\s"']*[\u2713\u2714\u2717\u2718\u2022\u00b7\u2014\u2026]+[\s"']*$/u;

/** 去掉 `!important`：它是修饰符，不是长度值（不清洗的话 `12.5px !important` 会静默通过）。 */
const stripImportant = (value) => value.replace(/!\s*important/gi, "").trim();

/** 按顶层逗号拆：`A, color-mix(in srgb, X, Y), B` 要拆成 3 段，而不是 5 段。 */
function splitTopLevel(value) {
  const out = [];
  let depth = 0;
  let cur = "";
  for (const ch of value) {
    if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    if (ch === "," && depth === 0) {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

const BARE_COLOR = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|oklch|lab|lch|hwb)\(\s*[\d.]|\b(?:white|black)\b/;

/**
 * 阴影的白名单：主题预览里那三颗交通灯是用 box-shadow 画的三个圆点
 * （`.theme-demo.mac .td-lights`），跟「抬起」「描边」都不是一回事。
 */
const SHADOW_EXEMPT = [/^\d+(?:\.\d+)?px 0 var\(--mac-traffic-/];

for (const abs of FILES) {
  const rel = path.relative(SRC, abs).replaceAll(path.sep, "/");
  const raw = fs.readFileSync(abs, "utf8");
  const text = stripComments(raw);
  const lineOf = lineIndex(text);

  // ---- 结构规则 8：选择器里不许用 `:has()`（零容忍，整份豁免的文件也查）
  // 浏览器为了算出「谁包含匹配的子元素」，DOM 每动一下都要把带 `:has` 的祖先整棵子树
  // 重新算样式；流式输出 / 终端回放这种高频 DOM 更新下会把主线程吃满（整页「此页面没有响应」）。
  // 改成在 JS 里按状态挂类（`has-…`），选择器只认类。
  {
    const HAS = /:has\s*\(/g;
    let hm;
    while ((hm = HAS.exec(text))) {
      add("css-has", rel, lineOf(hm.index), "CSS 选择器用了 :has()（改成 JS 挂 has-… 类，见 docs/UI-STYLE.md §7）");
    }
  }

  // 整份豁免的文件连结构规则也不查（上面 `:has()` 除外）：见文件头的 FULL_EXEMPT（§11 的登记表里有理由）。
  if (FULL_EXEMPT.has(rel)) continue;
  const isTokenFile = TOKEN_FILES.has(rel);
  // ---- 结构规则 1：裸色值只在两个 token 文件里（下面按声明逐条判，自定义属性算局部 token）
  const checkColors = !isTokenFile && rel !== SHEET_FILE;
  // 表格浮窗只豁免「内容尺度」：色值 / 阴影 / 字号 / 圆角（单元格长什么样，§11）。
  // 结构规则（emoji / 自写缓动 / 玻璃缺 blur）照样查 —— 那不是「数据」，是写法。
  const isSheet = rel === SHEET_FILE;

  // ---- 结构规则 2：玻璃必须配 blur（同一选择器的所有状态块合并看）
  // 只看「真的当底色用」的玻璃：`--mac-glass-solid` 是 92% 不透明，本来就不需要模糊；
  // 出现在 box-shadow / border 里的玻璃色是拿它当描边色，不算背景。
  // 合并看的原因：`.chip` 在基础块里写了 blur、`:hover` 只改底色，分开判会把正常的级联当成违规。
  const glassBySelector = new Map();
  for (const b of blocks(text)) {
    // 长词必须排在 `focus` 前面：`\b` 在 `focus` 与 `-visible` 之间成立，
    // 短词在前会把 `:focus-visible` 削成 `-visible`，与基础块 `.x` 归不到同一个 key。
    const base = b.selector.replace(/:(focus-visible|focus-within|hover|active|focus|disabled|checked)\b/g, "");
    const prev = glassBySelector.get(base) ?? { glass: false, blur: false, at: b.at, selector: b.selector };
    if (/(?:^|;)\s*background(?:-color)?\s*:[^;]*var\(--mac-glass(-strong)?\)/.test(b.body)) prev.glass = true;
    if (/backdrop-filter\s*:/.test(b.body)) prev.blur = true;
    prev.at = Math.min(prev.at, b.at);
    glassBySelector.set(base, prev);
  }
  for (const g of glassBySelector.values()) {
    if (g.glass && !g.blur) add("glass-no-blur", rel, lineOf(g.at), `${g.selector} 用了玻璃底色却没有 backdrop-filter`);
  }

  // ---- 刻度规则 5：容器边框不许 ≥2px（要看选择器，所以放块级）
  // 只查四边（`border` / `border-width`）。单边是引用条 / 缩进线（`border-left: 2px`），macOS 里本来就有；
  // `currentColor` / `transparent` 是用边框画形状（叉号、占位）；滚动条的内缩与 spinner 的线宽也不是边框。
  for (const b of blocks(text)) {
    if (/scrollbar|spin/i.test(b.selector)) continue;
    for (const m of b.body.matchAll(/(?:^|;)\s*border(?:-width)?\s*:\s*([^;]+)/g)) {
      const value = m[1];
      const w = /(\d+(?:\.\d+)?)px/.exec(value);
      if (w && Number(w[1]) >= 2 && !/transparent|currentColor/.test(value)) {
        add("border-heavy", rel, lineOf(b.at), `${b.selector} 的容器边框 ${w[1]}px（上限 1px）`);
      }
    }
  }

  // ---- 刻度规则 7：hover 时按钮 / 卡片 / 节点不位移、不放大
  // 色块和图标指示器（swatch / chev / chip / dot）是例外：它们靠放大或滑动告诉人「这里能点」，
  // 跟「按钮浮起来」不是一回事。`transform: none` 是复位，不算。
  for (const b of blocks(text)) {
    if (!/:hover/.test(b.selector)) continue;
    if (/swatch|chev|chip|dot|indicator/i.test(b.selector)) continue;
    // Capy 立体按压按钮（mac.css / peer-mac.css）：hover 把硬阴影收归 0 并复位热区，按用户要求统一复刻。
    if (
      (rel === "mac.css" || rel === "peer/peer-mac.css") &&
      (/var\(--capy-shadow-flat\)/.test(b.body) ||
        (/:hover.*::before/.test(b.selector) && /translate:\s*0 0/.test(b.body)))
    ) {
      continue;
    }
    const body = b.body.replace(/transform\s*:\s*none/gi, "");
    const motion = /(?:^|;)\s*(?:transform\s*:\s*(?!none\b)|scale\s*:|translate\s*:|rotate\s*:)/.test(body);
    if (motion) add("hover-motion", rel, lineOf(b.at), `${b.selector} 在 hover 里改形体`);
  }

  // ---- 结构规则 3：自写缓动（只有 mac-base.css / theme-tokens.css 能定义曲线）
  // 不只是 cubic-bezier：`ease` / `linear` / `ease-in-out` 这些关键字同样是「自己挑了一条曲线」，
  // 而且比 cubic-bezier 更容易混进来（`transition: opacity var(--dur-1) ease` 就这么漏了很久）。
  if (rel !== "mac-base.css" && rel !== "theme-tokens.css") {
    let cm;
    const CB = /cubic-bezier\(/g;
    while ((cm = CB.exec(text))) {
      add("raw-ease", rel, lineOf(cm.index), "自写 cubic-bezier（用 var(--mac-ease) / var(--mac-spring)）");
    }
    for (const d of declarations(text)) {
      if (!/^transition(-timing-function)?$/.test(d.prop)) continue;
      const kw = d.value.match(/(?<![\w-])(ease-in-out|ease-in|ease-out|ease|linear|step-start|step-end)(?![\w-])/g);
      if (kw && !/var\(--(?:mac-)?ease/.test(d.value)) {
        add("raw-ease", rel, lineOf(d.at), `裸缓动关键字 ${kw.join(" / ")}（用 var(--mac-ease)）`);
      }
    }
  }

  // ---- 结构规则 7：挪窗的顶栏不许出现「手」（D506 终端 → D544 所有窗）
  // 拖动靠手势，不靠光标暗示：悬停与拖动全程普通箭头，**也不许换成 `move` 或加 hover 变色**
  // （D544 决策 2：和终端一样不给替代提示）。`grab` / `grabbing` 只留给「拖内容」的手势
  // （排序 grip / 页签 / 胶囊、看图平移），它们不在 `DRAG_HEAD_SELECTORS` 里。
  // 清单只在顶层写一遍（`DRAG_HEAD_SELECTORS`），`docs/UI-STYLE.md` §3.8 引用同一个名字。
  for (const b of blocks(text)) {
    for (const part of b.selector.split(",").map((s) => s.trim())) {
      if (!dragHeadSubject(part)) continue;
      const hoverSelf = HEAD_HOVER.includes(part.replace(/\s+/g, ""));
      // 块体前面补一个 `{`：`declarations()` 只认 `;` / `{` 后面的声明，否则块里第一条漏查。
      for (const d of declarations(`{${b.body}`)) {
        const line = lineOf(b.bodyAt + d.at - 1);
        if (d.prop === "cursor" && /^(grab|grabbing|move)\b/i.test(d.value)) {
          add("drag-hand", rel, line, `${part} 的 cursor: ${d.value}（D544：全程普通箭头，悬停也不换提示）`);
        }
        if (hoverSelf && /^(background|background-color|color|box-shadow|border-color)$/.test(d.prop)) {
          add("drag-hand", rel, line, `${part} 在 hover 里换 ${d.prop}（D544：与终端一样不加提示）`);
        }
      }
    }
  }

  for (const d of declarations(text)) {
    const at = lineOf(d.at);

    // 自定义属性里的色值不算违规：那是把颜色「提升成局部 token」（`--ci-sys: #6366f1`
    // 这种图例配色），定义一次、正文处处 `var()`。正是规范鼓励的做法。
    const isCustomProp = d.prop.startsWith("--");

    // 但**圆角类**的自定义属性逃不过刻度：`--turn-r: 16px` / `--mk-radius-xl: 20px` 一样是
    // 「随手一个值」，只是藏进了变量里 —— 运行时它就是 border-radius。
    if (!isSheet && isCustomProp && /radius|(^|-)r$/.test(d.prop)) {
      const bad = splitShorthand(stripImportant(d.value)).filter((t) => !radiusOk(t));
      if (bad.length) add("radius", rel, at, `圆角变量不在刻度上：${d.prop}: ${d.value}`);
    }

    // ---- 结构规则 1：裸色值（只许写在两个 token 文件）
    // 裸色值：只挖掉 `var(--名字` 这一截，**兜底值留在射程内** —— 变量缺失时浏览器用的就是它，
    // `var(--x, rgba(…))` 不查的话任何硬编码色都能套一层 var 混过去（#857 评审）。
    // 真要降级值，就把它提升成自定义属性（照 peer.css 的 `--pi-scrim-strong`）。
    // 同一条声明里别处的硬编码色值也在射程内：不能「混进去一个 token 就免疫」，
    // `box-shadow: 0 1px 3px color-mix(… var(--accent) …), inset 0 0.5px 0 rgba(255,255,255,.3)`。
    if (checkColors && !isCustomProp) {
      const stripped = d.value.replace(/var\(\s*--[\w-]+\s*,?/g, "V(");
      const hit = stripped.match(BARE_COLOR);
      if (hit) add("bare-color", rel, at, `硬编码色值 ${hit[0]}（只许 var(--…)）`);
    }

    // ---- 刻度规则 1：圆角
    if (!isCustomProp && !isSheet && (d.prop === "border-radius" || /^border-[a-z]+-radius$/.test(d.prop))) {
      // 逐段查：`border-radius: 7px var(--r)` 里的 7px 也要报（整条跳过会让 var 变成通行证）。
      const bad = splitShorthand(stripImportant(d.value)).filter((t) => !radiusOk(t));
      if (bad.length) add("radius", rel, at, `圆角不在刻度上：${d.value}`);
    }

    // ---- 刻度规则 2：字号（font-size 与 font 简写都查）
    // 只查 px：em / rem 是相对单位，本来就跟着基准走，不是「随手定的一个数」。
    // 两类合法例外要在行尾写明理由：
    //   `/* 图标字号 */`     —— 拿字符当图形（头像首字母、‹ › 箭头），字号就是图形尺寸；
    //   `/* 展示型大字号 */` —— 大数字 / 插画里的字号，不是正文文字。
    if (!isCustomProp && !isSheet && /^(font-size|font)$/.test(d.prop)) {
      const sizes = [];
      // font-size 可以直接是 token（`var(--fs)`），整条跳过。
      // font 简写不行：它必然带字族 token（`var(--mono)`），拿 isTokenRef 整条跳过，
      // 简写就成了绕开字号的通道 —— `font: 12.5px var(--mono)` 一路无声通过。
      const direct =
        d.prop === "font-size" && !isTokenRef(d.value) ? /^(\d+(?:\.\d+)?)px$/.exec(stripImportant(d.value)) : null;
      if (direct) sizes.push(direct[1]);
      // `font: [style] [weight] <size>[/<line-height>] family` —— 只认 <size> 那一段，
      // 漏掉它等于给「简写」留一条永远查不到的绕行路（历史上真发生过：#PR857 一轮清理后
      // `.cx-md pre` 的 `font: 9.5px` 原地不动）。
      else if (d.prop === "font") {
        const m = /(?:^|\s)(\d+(?:\.\d+)?)px(?:\s*\/|\s)/.exec(d.value);
        if (m) sizes.push(m[1]);
      }
      // 注释可能在声明的最后一行（`font:` 简写经常跨行），所以取到「值结束那一行的行尾」为止。
      // 不能多取几百字：那会越过本条声明，把下一条带注释的声明也算进来，一个注释豁免一片。
      const valueEnd = d.end;
      const nl = raw.indexOf("\n", valueEnd);
      const restOfLine = raw.slice(valueEnd, nl === -1 ? raw.length : nl);
      const exempt = /\/\*\s*(图标字号|展示型大字号)/.test(restOfLine);
      for (const s of sizes) {
        const n = Number(s);
        if (Math.abs(n - Math.round(n)) > 0.001) add("font-half", rel, at, `半像素字号：${n}px`);
        else if (!FONT_STEPS.includes(n) && !exempt) add("font-size", rel, at, `字号不在七档上：${n}px`);
      }
    }

    // ---- 刻度规则 3：阴影
    // 不能因为值里出现 `var(--…)` 就整条放过：`0 2px 8px color-mix(… var(--accent) …)` 是自拼的
    // 彩色光晕，照样该走四档。把函数调用剥掉后，只要还剩 px 就说明偏移/模糊是自己写的。
    // 按逗号分段判，每段只许三种形态：
    //   ① 整段就是一个阴影 token（`var(--mac-shadow-menu)`）；
    //   ② 环（`0 0 0 3px …`）—— 用阴影画描边，是结构不是抬起；
    //   ③ `inset …` —— 内高光 / 内凹槽，也是结构。
    // 其余一律是自拼阴影，包括 `0 2px 8px color-mix(… var(--accent) …)` 这种彩色光晕：
    // 只要值里出现 var 就整条放过，等于给「混一个 token 就免疫」开绿灯。
    if (!isCustomProp && rel !== SHEET_FILE && d.prop === "box-shadow") {
      const parts = splitTopLevel(d.value);
      const isNone = (part) => part === "none";
      // 允许 `var(--mac-shadow-menu)`，也允许带兜底的 `var(--x, 0 2px 8px …)`：
      // 兜底只是降级值，不是「自己又写了一层阴影」。
      const isShadowToken = (part) =>
        /^var\(--[a-z-]*shadow[a-z-]*\)$/.test(part) || /^var\(--[a-z-]*shadow[a-z-]*,\s/.test(part);
      const isRing = (part) => /^0\s+0\s+0\s+(?:0|[\d.]+px)\s/.test(part);
      const isInset = (part) => /^inset\s/.test(part);
      const bad = parts.filter(
        (p) => !isNone(p) && !isShadowToken(p) && !isRing(p) && !isInset(p) && !SHADOW_EXEMPT.some((re) => re.test(p)),
      );
      if (bad.length) add("shadow", rel, at, `自拼阴影：${bad[0]}`);
    }

    // ---- 结构规则 6：自引用兜底 `var(--x, var(--x))`
    // 兜底值等于被兜底项，等于没有兜底；而且变量缺失时整条声明是 invalid at computed-value time，
    // 会被**丢掉**（不是退回默认值）—— 比不写兜底更糟。上一轮把 `var(--ease, ease)` 的
    // `ease` 批量换成 `var(--ease)` 时就是这么造出来的。
    if (/(--[a-z0-9-]+)\s*,\s*var\(\s*\1\s*\)/i.test(d.value)) {
      add("self-ref", rel, at, `自引用兜底：${d.value.trim()}`);
    }

    // ---- 刻度规则 5：容器边框不许 ≥2px（要看选择器，放到下面块级循环里判）

    // ---- 刻度规则 6：字重只许 400 / 500 / 600 / 650
    // 只拦 `>= 700` 是不够的：`650` / `550` / `620` 这些「看着像 600」的值会一路溜过去，
    // 而 `bolder` / `bold` 关键字连数字都匹配不上。这里连关键字一起判。
    if (!isCustomProp && !isSheet && /^(font-weight|font)$/.test(d.prop)) {
      const keyword = /^\s*(bolder|bold|lighter)\s*$/i.exec(d.value);
      const m = d.prop === "font-weight" ? /^\s*(\d{3})\b/.exec(d.value) : /(?:^|\s)(\d{3})(?=\s)/.exec(d.value);
      if (keyword) add("font-weight", rel, at, `字重关键字 ${keyword[1]}（用 400/500/600/650）`);
      else if (m && !FONT_WEIGHTS.includes(Number(m[1]))) {
        add("font-weight", rel, at, `字重 ${m[1]}（只许 ${FONT_WEIGHTS.join("/")}）`);
      }
    }

    // ---- 结构规则 4：拿 emoji 当图标（CSS 的 content:）
    if (d.prop === "content" && EMOJI.test(d.value) && !TEXT_SYMBOL.test(d.value)) {
      add("emoji-icon", rel, at, `content 里的 emoji：${d.value}（图标用线性 SVG，见 §6）`);
    }

    // ---- 刻度规则 4：过渡时长（只查 transition）
    // animation 不查：循环动画有它自己的节奏（加载指示器 1.2s、呼吸 1.6s），不该塞进两档。
    // 分的是**段**不是声明：`transition: color var(--dur-1) var(--ease), border-color 3s ease`
    // 里前一段合规、后一段裸写，整条豁免就把它放过去了 —— 和 box-shadow / 裸色值同一条原则。
    if (!isCustomProp && /^transition(-duration|-delay)?$/.test(d.prop)) {
      const bare = [];
      for (const part of splitTopLevel(d.value)) {
        if (/var\(--dur/.test(part)) continue;
        for (const x of part.match(/(?<![\w.-])(?<!\b0)(\d+(?:\.\d+)?)m?s\b/g) ?? []) {
          if (!/^0m?s$/.test(x) && !/^1ms$/.test(x)) bare.push(x); // 0s = 无延迟；1ms = 「立刻」
        }
      }
      if (bare.length) add("duration", rel, at, `裸时长 ${bare.join(" / ")}（用 var(--dur-1/2)）`);
    }
  }
}

// ---------------------------------------------------------------- 汇总
export const RULES = {
  "bare-color": { label: "裸色值", ratchet: false },
  "glass-no-blur": { label: "玻璃缺 blur", ratchet: false },
  "raw-ease": { label: "自写缓动", ratchet: false },
  "emoji-icon": { label: "emoji 图标", ratchet: false },
  radius: { label: "圆角越档", ratchet: true },
  "font-half": { label: "半像素字号", ratchet: true },
  "font-size": { label: "字号越档", ratchet: true },
  shadow: { label: "自拼阴影", ratchet: true },
  duration: { label: "裸时长", ratchet: true },
  "border-heavy": { label: "容器边框过粗", ratchet: true },
  "font-weight": { label: "字重过重", ratchet: true },
  "hover-motion": { label: "hover 改形体", ratchet: true },
  "self-ref": { label: "自引用兜底", ratchet: false },
  "drag-hand": { label: "拖顶栏出手", ratchet: false },
  "css-has": { label: ":has() 选择器", ratchet: false },
};

/**
 * 棘轮判定（纯函数，`web/tests/ui-style-ratchet-unit.mjs` 直接测它）。
 * 返回：
 *  - `missing-clean`  基线里没有这一项，且现在是 0（补登记即可，不算违规）
 *  - `missing-dirty`  基线里没有这一项，但已有存量 —— 等于「靠删 key 绕过」，必须失败
 *  - `relaxed`        比基线多（新增违规）
 *  - `tighter`        比基线少（清理了，该收紧基线）
 *  - `same`
 */
export function ruleStatus(now, base) {
  if (base === undefined) return now === 0 ? "missing-clean" : "missing-dirty";
  if (now > base) return "relaxed";
  if (now < base) return "tighter";
  return "same";
}

/**
 * `--tighten` 该不该拒绝（纯函数）。两种「放宽」都算：
 *  ① 基线里有的项涨上去了；② 基线里没有这一项却有存量（删 key / 删整个文件都属于这一类）。
 */
export function tightenRefusal(counts, baseline) {
  return Object.keys(RULES).filter((k) => (typeof baseline[k] === "number" ? counts[k] > baseline[k] : counts[k] > 0));
}

function main() {
  const counts = Object.fromEntries(Object.keys(RULES).map((k) => [k, 0]));
  for (const v of violations) counts[v.rule] += 1;

  const baseline = fs.existsSync(BUDGET) ? JSON.parse(fs.readFileSync(BUDGET, "utf8")).counts : {};

  if (TIGHTEN) {
    // 棘轮的方向性要由工具保证，不能靠自觉：踩了新增违规、CI 红着，跑一次 --tighten 就能把
    // 基线抬上去 —— 那 ui-style-budget.json 的「只许变少」等于没有。确需放宽要显式 --force。
    const relaxed = tightenRefusal(counts, baseline);
    if (relaxed.length && !process.argv.includes("--force")) {
      for (const k of relaxed) {
        // 缺 key（删 key / 删文件）时 baseline[k] 是 undefined，直接插值只印出「基线 undefined → N」，
        // 看不出这一项本来是 0 —— 恰好是要拦的那条路径，所以缺项单独说。
        const from = typeof baseline[k] === "number" ? baseline[k] : "无基线（缺项）";
        console.log(` FAIL ${RULES[k].label}：基线 ${from} → ${counts[k]}（--tighten 只能收紧）`);
      }
      console.log("\n先修掉新增的违规；确实要放宽基线时显式加 --force，并在 PR 里写清理由。\n");
      process.exit(1);
    }
    const next = {
      note: "UI 风格存量基线：只许变少。清理后跑 `node web/tests/ui-style-unit.mjs --tighten` 收紧。规则见 docs/UI-STYLE.md。",
      counts: Object.fromEntries(Object.keys(RULES).map((k) => [k, counts[k]])),
    };
    fs.writeFileSync(BUDGET, `${JSON.stringify(next, null, 2)}\n`);
    console.log(`\n基线已收紧：${JSON.stringify(next.counts)}`);
    process.exit(0);
  }

  let failed = 0;
  const fail = (msg) => {
    console.log(` FAIL ${msg}`);
    failed += 1;
  };
  const ok = (msg) => console.log(`  ok   ${msg}`);

  console.log(`UI 风格守卫（${FILES.length} 个 css，规则见 docs/UI-STYLE.md）\n`);

  for (const [rule, meta] of Object.entries(RULES)) {
    const now = counts[rule];
    const base = baseline[rule];
    if (!meta.ratchet) {
      // 结构规则：零容忍
      if (now === 0) {
        ok(`${meta.label} 0 处`);
        continue;
      }
      fail(`${meta.label} ${now} 处（零容忍）`);
      for (const v of violations.filter((x) => x.rule === rule).slice(0, LIST ? Infinity : 8))
        console.log(`        ${v.file}:${v.line}  ${v.text}`);
      if (!LIST && now > 8) console.log(`        …另有 ${now - 8} 处，加 --list 看全部`);
      continue;
    }
    // 基线里没有这一项不能当成「还没登记，先放过」：删掉 ui-style-budget.json（或删掉某个 key）
    // 就能让所有刻度规则回到放行状态，等于把棘轮变成建议。缺项就是缺项。
    switch (ruleStatus(now, base)) {
      case "missing-clean":
        ok(`${meta.label} 0 处（基线缺这一项，跑 --tighten 补上）`);
        break;
      case "missing-dirty":
        fail(`${meta.label} ${now} 处，但基线里没有这一项（跑 --tighten 登记；不要靠删 key 过关）`);
        for (const v of violations.filter((x) => x.rule === rule).slice(0, LIST ? Infinity : 8))
          console.log(`        ${v.file}:${v.line}  ${v.text}`);
        break;
      case "relaxed":
        fail(`${meta.label} ${now} 处 > 基线 ${base}（新增 ${now - base} 处）`);
        for (const v of violations.filter((x) => x.rule === rule).slice(0, LIST ? Infinity : 10))
          console.log(`        ${v.file}:${v.line}  ${v.text}`);
        if (!LIST && now > 10) console.log(`        …另有 ${now - 10} 处，加 --list 看全部`);
        break;
      case "tighter":
        ok(`${meta.label} ${now} 处（基线 ${base}，已变少 —— 跑 --tighten 收紧）`);
        break;
      default:
        ok(`${meta.label} ${now} 处（与基线一致）`);
    }
  }

  console.log("");
  if (failed) {
    console.log(`${failed} 项不合格。规则见 docs/UI-STYLE.md；清理后跑 --tighten 收紧基线。\n`);
    process.exit(1);
  }
  console.log("全部通过。\n");
}

// 只在被直接运行时跑主流程：`ui-style-ratchet-unit.mjs` import 这个文件拿纯函数。
// 注意文件枚举（walk(SRC)）在模块顶层就已经跑了 —— import 时也会读一遍 25 个 css，
// 所以单测那边别指望「什么都没发生」，只是不打印、不退出进程而已。
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) main();
