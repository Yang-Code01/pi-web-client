/**
 * 自写 SVG 的安全线（#866）：模型画的图是不可信内容，进 DOM 之前先过这一层。
 *
 * 四步（`docs/PLAN-learning.md` §8.3）在这里合成一步纯字符串净化：
 * ① 脚本 / 样式表 / 外链图 / 内嵌 HTML / 链接元素整段删掉；② 事件属性、外部引用删掉，行内 `style`
 * 只留四个画图属性；③ 每张图的 id 加命名空间并改写引用（两张都叫 `arrow` 不许串）；
 * ④ 没有 `viewBox` 或超过 12KB 的直接拒，返回一句人话。
 *
 * 为什么先做字符串层、而不是「解析成 DOM 再清洗」：这一层不依赖 `document`，于是能在 node 里单测，
 * 也就能证明「同一个输入永远同一个输出」。挂节点是最后一步（`mountSvg`），它只认这里已经清干净的
 * markup —— 不拼 `innerHTML`，也不把未经净化的字符串交给浏览器。
 *
 * 它是**白名单**不是黑名单：不认识的标签与属性一律不输出。图上少画点东西远比多执行一行脚本好。
 */
import { tr } from "../i18n/index.ts";

export type SvgResult =
  | {
      ok: true;
      /** 清干净的 SVG markup（可以直接交给 `mountSvg`）。 */
      markup: string;
      /** `viewBox` 的宽，调用方用它夹显示宽度。 */
      width: number;
      /** `<style>` 里读出来的规则（原文已丢；不写进 markup，见 `mountSvg`）。 */
      css: string;
    }
  | { ok: false; reason: string };

/** 单张图的上限（计划里定的数）：超了不画，显示源码折叠。 */
const MAX_BYTES = 12 * 1024;

const SVG_NS = "http://www.w3.org/2000/svg";

/**
 * 根上由我们写死这一条：**模型几乎都不写 `xmlns`**，而 `DOMParser` 用 `image/svg+xml` 解析一段
 * 没写命名空间的 `<svg>` 时，得到的是**无命名空间的 `Element`** —— 没有 `.style`、浏览器也不把它
 * 当图渲染（`mountSvg` 实测撞 `Cannot set properties of undefined (setting 'maxWidth')`）。
 *
 * 模型自己写的那条也进不了输出：`xmlns` 不在属性白名单里（白名单只认画图属性），所以这里永远
 * 只有一条、且是我们这一条。
 */
const SVGNS = ` xmlns="${SVG_NS}"`;

/** 整段丢掉（连内容一起）。 */
const DROP = new Set(["script", "style", "image", "foreignobject"]);
/** 只拆标签、留下里面的东西（链接元素包着的字是图上的一部分）。 */
const UNWRAP = new Set(["a"]);

/**
 * 翻页约定（#867）：`data-step="N"` = 这个元素第 N 页才出现，`data-say` = 那一页要说的话。
 * 它们不是画图属性，但排版要用，所以单独放行。
 */
const STEP_ATTRS = new Set(["data-step", "data-say"]);

/** 认识的属性；不在表里的一律不输出。 */
const ATTRS = new Set([
  "viewbox",
  "preserveaspectratio",
  "d",
  "width",
  "height",
  "x",
  "y",
  "x1",
  "y1",
  "x2",
  "y2",
  "cx",
  "cy",
  "r",
  "rx",
  "ry",
  "fx",
  "fy",
  "fr",
  "points",
  "transform",
  "fill",
  "fill-opacity",
  "fill-rule",
  "stroke",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-dasharray",
  "stroke-dashoffset",
  "stroke-opacity",
  "stroke-miterlimit",
  "opacity",
  "color",
  "font-family",
  "font-size",
  "font-weight",
  "font-style",
  "letter-spacing",
  "text-anchor",
  "dominant-baseline",
  "alignment-baseline",
  "marker-start",
  "marker-mid",
  "marker-end",
  "markerwidth",
  "markerheight",
  "markerunits",
  "refx",
  "refy",
  "orient",
  "gradientunits",
  "patternunits",
  "spreadmethod",
  "maskunits",
  "offset",
  "stop-color",
  "stop-opacity",
  "clip-path",
  "clip-rule",
  "mask",
  "shape-rendering",
  "vector-effect",
  // 样式表里的规则靠它认元素（见下面 `readCss`）。类名本身没有画图含义，留着也不会执行什么。
  "class",
]);

/** 属性名的规范写法：XML 是大小写敏感的，一律小写输出会把 `viewBox` 变成不认识的 `viewbox`。 */
const ATTR_CANON: Record<string, string> = {
  viewbox: "viewBox",
  preserveaspectratio: "preserveAspectRatio",
  markerwidth: "markerWidth",
  markerheight: "markerHeight",
  markerunits: "markerUnits",
  refx: "refX",
  refy: "refY",
  gradientunits: "gradientUnits",
  patternunits: "patternUnits",
  spreadmethod: "spreadMethod",
  maskunits: "maskUnits",
  // 没有 `clippath`：`<clipPath>` 是元素名（见 ELEM_CANON），属性那边只有 `clip-path`，
  // 写在这里只会让一个不存在的属性永远匹配不上。
};

/** 元素名的规范写法（同上）。 */
const ELEM_CANON: Record<string, string> = {
  clippath: "clipPath",
  lineargradient: "linearGradient",
  radialgradient: "radialGradient",
  textpath: "textPath",
};

/** 行内 `style` 只许这四个：别的（position / z-index / background…）在 SVG 里没有画的含义。 */
const STYLE_OK = new Set(["fill", "stroke", "stroke-width", "opacity"]);

/**
 * `<style>` 里认的声明：只认画图的属性。位置、动画、滤镜一律不进 DOM —— 那些要么没有画的含义，
 * 要么就是能拿去做事的东西（`position:fixed` 能把一张「图」铺到整个页面上）。
 */
const CSS_PROPS = new Set([
  "fill",
  "fill-opacity",
  "fill-rule",
  "stroke",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-dasharray",
  "stroke-opacity",
  "opacity",
  "color",
  "font-family",
  "font-size",
  "font-weight",
  "font-style",
  "letter-spacing",
  "text-anchor",
  "dominant-baseline",
  "stop-color",
  "stop-opacity",
  "clip-path",
  "shape-rendering",
  "vector-effect",
  "paint-order",
  "visibility",
]);

/** 样式表里绝不能出现的值：外链、脚本、表达式。 */
const CSS_BAD_VALUE = /url\(|expression|javascript:|@import|[<>]/i;

const escapeAttr = (value: string): string => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;");

/** `url(#arrow)` → `url(#d3-arrow)`；别的 url(…) 原样留着（值本身已被白名单挡住）。 */
function rewriteUrls(value: string, prefix: string): string {
  return value.replace(/url\(\s*#([^)\s]+)\s*\)/g, (_whole, id: string) => `url(#${prefix}${id})`);
}

function filterStyle(value: string, prefix: string): string {
  const kept: string[] = [];
  for (const part of value.split(";")) {
    const at = part.indexOf(":");
    if (at < 0) continue;
    const name = part.slice(0, at).trim().toLowerCase();
    const raw = part.slice(at + 1).trim();
    if (!STYLE_OK.has(name) || !raw) continue;
    kept.push(`${name}:${withVarFallback(rewriteUrls(raw, prefix))}`);
  }
  return kept.join(";");
}

interface AttrCtx {
  prefix: string;
  isRoot: boolean;
  onViewBox: (value: string) => void;
}

const REF_ATTRS = new Set(["href", "xlink:href"]);

/**
 * 图里能认的变量名（主站 token + 学习页那套别名 + 18 档页色）。模型偶尔会写一个不存在的名字
 * （用户报过「深色模式看不清」：整张图用 `var(--fg)`，那名字主站没有，fill 落回 initial 黑）。
 * 认不出来的给 `currentColor` 兜底 —— 至少跟正文同色，看得见；不会留一条无效声明变成黑块。
 */
const KNOWN_VARS = new Set([
  "bg",
  "panel",
  "panel-2",
  "panel-3",
  "line",
  "line-soft",
  "line-strong",
  "line-lit",
  "text",
  "dim",
  "accent",
  "accent-hover",
  "accent-bg",
  "accent-dim",
  "accent-ink",
  "ok",
  "ok-bg",
  "ok-dim",
  "ok-ink",
  "warn",
  "warn-bg",
  "warn-dim",
  "warn-ink",
  "danger",
  "danger-bg",
  "danger-dim",
  "danger-ink",
  "marker",
  "ink",
  "ink-2",
  "rule",
  "sheet",
  "surface",
  "card",
  "background",
  "border",
  "divider",
  "muted",
  "subtle",
  "faint",
  "bad",
  "accent-soft",
  "r-causes",
  "r-contrast",
  "fg",
  "text-2",
  "text-muted",
  "stroke",
  "outline",
  "paper",
  "primary",
  "secondary",
]);

/** 不在名单里的 `var(--x)` 补一个 `currentColor` 兜底（已有 fallback 的原样留着）。 */
function withVarFallback(value: string): string {
  return value.replace(/var\(\s*--([\w-]+)\s*\)/g, (all: string, name: string) => {
    if (KNOWN_VARS.has(name) || name.startsWith("tone-")) return all;
    return `var(--${name}, currentColor)`;
  });
}

/** 事件属性与取外部资源的那两个：一个不留。 */
const isDroppedAttr = (name: string): boolean => name.startsWith("on") || name === "src" || name === "srcset";

/**
 * 这个属性要不要改写成行内样式；`null` = 照常当属性处理。
 *
 * 两种情况：① 本来就是 `style`（只留四个画图属性）；② 值里有 `var()` —— 变量只在 CSS 语境里解释得开。
 * 白名单外的属性不留，也就没有「搬进样式」这一说；带外链 `url()` 的整条不要（行内样式同样会去取）。
 */
function asDecl(name: string, value: string, prefix: string): string[] | null {
  if (name === "style") {
    const style = filterStyle(value, prefix);
    return style ? style.split(";") : [];
  }
  if (!value.includes("var(") || isDroppedAttr(name) || name === "id") return null;
  if (!ATTRS.has(name) || !safeDecl(value)) return null;
  return [`${name}:${withVarFallback(rewriteUrls(value, prefix))}`];
}

/** `url(…)` 只许指本文档里的 id（`url(#a)`）；其它 url( 一律算外链。 */
function localUrlsOnly(value: string): boolean {
  return !value.replace(/url\(\s*#[^)]*\)/g, "").includes("url(");
}

/** 行内样式的值：不许外链、不许脚本、不许把属性和别的声明隔断的字符。 */
function safeDecl(value: string): boolean {
  return localUrlsOnly(value) && !/javascript:|expression/i.test(value) && !/["';]/.test(value);
}

/** 白名单 + 根节点上的尺寸不要（尺寸由 viewBox 决定）。 */
const isKeptAttr = (name: string, isRoot: boolean): boolean =>
  ATTRS.has(name) && !(isRoot && (name === "width" || name === "height"));

/**
 * 一个属性该不该留、留成什么样。返回 `null` = 丢掉。
 *
 * `href` 只留「指向本文档里某个 id」的那种，外链（http / data: / 相对路径）一律丢。
 */
function pickAttr(name: string, value: string, ctx: AttrCtx): string | null {
  if (isDroppedAttr(name)) return null;
  // 翻页用的两个属性（#867）：白名单只认画图属性，这两条不收的话，模型标了也会被删掉 ——
  // 图就成了「一整张」，一步一页的样子再也出不来。
  if (STEP_ATTRS.has(name)) return stepAttr(name, value);
  if (REF_ATTRS.has(name)) {
    return value.startsWith("#") ? `${name}="#${ctx.prefix}${value.slice(1)}"` : null;
  }
  if (name === "id") return `id="${escapeAttr(`${ctx.prefix}${value}`)}"`;
  if (!isKeptAttr(name, ctx.isRoot)) return null;
  // 外链 url() 一个都不留：浏览器真会照着去取（fill="url(https://…)" 也是一次请求）。
  if (!localUrlsOnly(value)) return null;
  if (name === "viewbox") ctx.onViewBox(value);
  return `${ATTR_CANON[name] ?? name}="${escapeAttr(rewriteUrls(value, ctx.prefix))}"`;
}

/**
 * 放行那两个属性，值也要收窄：`data-step` 只认 1..999 的整数（`"两"`、`"0"`、`"-3"` 当没写），
 * `data-say` 是一句话，只做属性转义。
 */
function stepAttr(name: string, value: string): string | null {
  if (name === "data-say") {
    const said = value.trim();
    return said ? `data-say="${escapeAttr(said)}"` : null;
  }
  const n = Number.parseInt(value.trim(), 10);
  return Number.isFinite(n) && n >= 1 && n <= 999 ? `data-step="${n}"` : null;
}

interface AttrResult {
  text: string;
  viewBox: string | null;
}

function sanitizeAttrs(rest: string, prefix: string, isRoot: boolean): AttrResult {
  const out: string[] = [];
  let viewBox: string | null = null;
  const ctx: AttrCtx = {
    prefix,
    isRoot,
    onViewBox: (v) => {
      viewBox = v;
    },
  };
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*("([^"]*)"|'([^']*)')/g;
  const decls: string[] = [];
  for (let m = re.exec(rest); m; m = re.exec(rest)) {
    const name = m[1].toLowerCase();
    const value = m[3] ?? m[4] ?? "";
    // `style` 与「带 var() 的属性」都落进同一个 style 属性：presentation attribute 不认 CSS 变量，
    // `fill="var(--surface)"` 留在属性里就是解析失败 → fill 回到 initial（黑块），模型连想修都没得改。
    const decl = asDecl(name, value, prefix);
    if (decl) {
      decls.push(...decl);
      continue;
    }
    const kept = pickAttr(name, value, ctx);
    if (kept) out.push(kept);
  }
  if (decls.length) out.push(`style="${escapeAttr(decls.join(";"))}"`);
  return { text: out.length ? ` ${out.join(" ")}` : "", viewBox };
}

/** 找到这个标签的 `>` —— 引号里的 `>` 不算（`d="M0 0 L1 1"` 里可能有）。 */
function tagEnd(text: string, from: number): number {
  let quote = "";
  for (let i = from + 1; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === ">") return i;
  }
  return -1;
}

type Token =
  | { kind: "skip" }
  | { kind: "open"; name: string; rest: string; selfClosing: boolean }
  | { kind: "close"; name: string };

/** 读一个 `<…>` / `<!--…-->` / `<!…>`；结构不完整返回 `null`。 */
function readToken(text: string, lt: number): { token: Token; next: number } | null {
  if (text.startsWith("<!--", lt)) {
    const end = text.indexOf("-->", lt + 4);
    return end < 0 ? null : { token: { kind: "skip" }, next: end + 3 };
  }
  if (text.startsWith("<?", lt) || text.startsWith("<!", lt)) {
    const end = text.indexOf(">", lt);
    return end < 0 ? null : { token: { kind: "skip" }, next: end + 1 };
  }
  const gt = tagEnd(text, lt);
  if (gt < 0) return null;
  const raw = text.slice(lt + 1, gt);
  if (raw.startsWith("/")) return { token: { kind: "close", name: raw.slice(1).trim().toLowerCase() }, next: gt + 1 };
  const selfClosing = raw.endsWith("/");
  const body = selfClosing ? raw.slice(0, -1) : raw;
  const name = (/^([a-zA-Z][-a-zA-Z0-9:]*)/.exec(body)?.[1] ?? "").toLowerCase();
  if (!name) return null;
  return { token: { kind: "open", name, rest: body.slice(name.length), selfClosing }, next: gt + 1 };
}

/** 扫描途中的可变状态（一个函数一个 state，省得七八个参数互相传）。 */
interface Scan {
  out: string;
  stack: string[];
  seenRoot: boolean;
  width: number | null;
  dropping: string | null;
  dropDepth: number;
  prefix: string;
  /** `<style>` 里抄出来的原文（最后只在 `mountSvg` 里按规则逐条搬成行内样式）。 */
  css: string;
  /** 正在 `<style>` 里面：这期间的内容不当作标签解析。 */
  inStyle: boolean;
}

/**
 * 整段不要的标签：脚本 / 样式表 / 外链图 / 内嵌 HTML 及其内部内容，还有拆掉只留字的 `<a>`。
 * 返回 `true` 表示这条标签已经处理掉了（`emitOpen` 什么都不用再写）。
 */
function skipTag(scan: Scan, tok: { name: string; selfClosing: boolean }): boolean {
  if (scan.dropping) {
    if (!tok.selfClosing && tok.name === scan.dropping) scan.dropDepth += 1;
    return true;
  }
  // `<style>`：内容抄进 `scan.css`（不写进 markup）。模型很爱用「类 + 样式表」画填充色，
  // 整段当成没说就等于把它们的盒子画成黑块（用户报过：整张图一团黑）。
  if (tok.name === "style") {
    if (!tok.selfClosing) scan.inStyle = true;
    return true;
  }
  if (DROP.has(tok.name)) {
    if (!tok.selfClosing) {
      scan.dropping = tok.name;
      scan.dropDepth = 1;
    }
    return true;
  }
  // 拆掉的标签（`<a>`）开的一半也不写、也不进栈：关标签那边同样跳过，否则产出的是
  // `<a …>` 配一个不存在的 `</a>` —— 不平衡的 markup 过不了 `mountSvg` 的 XML 解析。
  return UNWRAP.has(tok.name);
}

/** 开标签；返回错误文案或 `null`（成功）。 */
function emitOpen(scan: Scan, tok: { name: string; rest: string; selfClosing: boolean }): string | null {
  if (skipTag(scan, tok)) return null;
  if (!scan.seenRoot && tok.name !== "svg") return tr("这个块不是一张 SVG");
  const isRoot = !scan.seenRoot;
  const attrs = sanitizeAttrs(tok.rest, scan.prefix, isRoot);
  if (isRoot) {
    scan.seenRoot = true;
    scan.width = attrs.viewBox ? Number(attrs.viewBox.trim().split(/[\s,]+/)[2]) : null;
  }
  scan.out += `<${ELEM_CANON[tok.name] ?? tok.name}${isRoot ? SVGNS : ""}${attrs.text}${tok.selfClosing ? "/>" : ">"}`;
  if (!tok.selfClosing) scan.stack.push(tok.name);
  return null;
}

/** 关标签；返回错误文案或 `null`（成功）。 */
function emitClose(scan: Scan, name: string): string | null {
  if (scan.dropping) {
    if (name === scan.dropping) {
      scan.dropDepth -= 1;
      if (scan.dropDepth === 0) scan.dropping = null;
    }
    return null;
  }
  if (name === "style") {
    scan.inStyle = false;
    return null;
  }
  // 拆掉的标签没进栈（见 emitOpen），它的关标签也不该去弹别人的栈。
  if (UNWRAP.has(name)) return null;
  if (scan.stack.pop() !== name) return tr("这张图不完整（标签没闭合）");
  scan.out += `</${ELEM_CANON[name] ?? name}>`;
  return null;
}

/** 三个硬门槛：空的、太大的、根不是 svg。拒得早，后面就不用防负数了。 */
function refuseReason(text: string): string | null {
  if (!text) return tr("这张图是空的");
  if (new TextEncoder().encode(text).length > MAX_BYTES) {
    return tr("这张图太大了（超过 {n}KB），先不画", { n: MAX_BYTES / 1024 });
  }
  if (!/^<svg[\s>]/i.test(text)) return tr("这个块不是一张 SVG");
  return null;
}

const isUsableWidth = (width: number | null): width is number => width !== null && Number.isFinite(width) && width > 0;

/** 扫完整段文本，往 `scan.out` 上拼；出错返回错误文案。 */
function scanInto(scan: Scan, text: string): string | null {
  let i = 0;
  while (i < text.length) {
    if (scan.inStyle) {
      const end = text.toLowerCase().indexOf("</style", i);
      if (end < 0) return tr("这张图不完整（标签没闭合）");
      scan.css += text.slice(i, end);
      scan.inStyle = false;
      i = end;
      continue;
    }
    const lt = text.indexOf("<", i);
    if (lt < 0) {
      if (!scan.dropping) scan.out += text.slice(i);
      return null;
    }
    if (lt > i && !scan.dropping) scan.out += text.slice(i, lt);
    const read = readToken(text, lt);
    if (!read) return tr("这张图不完整（标签没闭合）");
    i = read.next;
    if (read.token.kind === "skip") continue;
    const err = read.token.kind === "open" ? emitOpen(scan, read.token) : emitClose(scan, read.token.name);
    if (err) return err;
  }
  return null;
}

/** 把一段模型写的 SVG 清成能安全挂进 DOM 的 markup。`ns` 是这个块的命名空间（`d1`、`d2`…）。 */
export function prepareSvg(source: string, ns: string): SvgResult {
  const text = String(source ?? "").trim();
  const refused = refuseReason(text);
  if (refused) return { ok: false, reason: refused };

  const scan: Scan = {
    out: "",
    stack: [],
    seenRoot: false,
    width: null,
    dropping: null,
    dropDepth: 0,
    prefix: `${ns.replace(/[^a-zA-Z0-9-]/g, "")}-`,
    css: "",
    inStyle: false,
  };
  const err = scanInto(scan, text);
  if (err) return { ok: false, reason: err };
  if (scan.dropping || scan.stack.length) return { ok: false, reason: tr("这张图不完整（标签没闭合）") };
  if (!scan.seenRoot) return { ok: false, reason: tr("这个块不是一张 SVG") };
  const width = scan.width;
  if (!isUsableWidth(width)) return { ok: false, reason: tr("这张图没有可用的 viewBox，不知道有多大") };
  return { ok: true, markup: scan.out, width, css: scan.css.trim() };
}

interface CssRule {
  selectors: string[];
  decls: [string, string][];
}

/**
 * 把模型写在 `<style>` 里的规则读出来（纯字符串层，可在 node 里单测）。
 *
 * 认不出的整条丢掉：这里既不是「把 CSS 原样交给浏览器」，也不是「猜它想干什么」——
 * 只把白名单里的属性搬成行内样式，选择器认不出来最多是那一块没上色。
 */
export function readCss(css: string): CssRule[] {
  const rules: CssRule[] = [];
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf("{", i);
    if (open < 0) break;
    // 前面的 `@import url(...);` 之类没有花括号、以分号结尾：一并当成这条规则的「头」的话，
    // 这条本来该留的规则会被认成 at-rule 整条丢掉。
    const head = text.slice(i, open).split(";").pop()?.trim() ?? "";
    let depth = 1;
    let j = open + 1;
    for (; j < text.length && depth > 0; j += 1) {
      if (text[j] === "{") depth += 1;
      else if (text[j] === "}") depth -= 1;
    }
    const body = text.slice(open + 1, Math.max(open + 1, j - 1));
    i = j;
    if (head.startsWith("@")) continue;
    const selectors = head
      .split(",")
      .map((sel) => sel.trim())
      .filter(usableSelector);
    const decls = readDecls(body);
    if (selectors.length && decls.length) rules.push({ selectors, decls });
  }
  return rules;
}

/** 只在自家子树里 select 的选择器才收：带 url(、@ 或反斜杠转义的整条不要。 */
function usableSelector(selector: string): boolean {
  return (
    Boolean(selector) &&
    selector.length <= 120 &&
    !/url\(|@|\\/.test(selector) &&
    /^[a-zA-Z0-9\s.#>+~:*=()[\]"'-]+$/.test(selector)
  );
}

function readDecls(body: string): [string, string][] {
  const out: [string, string][] = [];
  for (const part of body.split(";")) {
    const at = part.indexOf(":");
    if (at < 0) continue;
    const name = part.slice(0, at).trim().toLowerCase();
    const value = part
      .slice(at + 1)
      .replace(/!important/i, "")
      .trim();
    if (!CSS_PROPS.has(name) || !value || value.length > 160 || CSS_BAD_VALUE.test(value)) continue;
    out.push([name, withVarFallback(value)]);
  }
  return out;
}

/**
 * 把样式表搬成行内样式：浏览器看到的只有我们逐条 `setProperty` 的声明，CSS 原文一个字节都不进 DOM。
 *
 * 顺序近似层叠（后写的赢），行内已有同一条时不动（行内样式本来就比样式表硬）。
 * `var(--ink)` 这类值留在这里才解释得开 —— 塞进 presentation attribute 是不认变量的。
 */
function applyCss(svg: SVGSVGElement, css: string): void {
  for (const rule of readCss(css)) {
    for (const selector of rule.selectors) {
      for (const node of nodesFor(svg, selector)) {
        for (const [prop, value] of rule.decls) {
          if (!node.style.getPropertyValue(prop)) node.style.setProperty(prop, value);
        }
      }
    }
  }
}

/** 选择器命中的节点；`svg` / `:root` 要额外把根自己算进去（它不在 `querySelectorAll` 的结果里）。 */
function nodesFor(svg: SVGSVGElement, selector: string): SVGElement[] {
  const rootHit = /^(svg|:root)\s*$/.test(selector) ? [svg] : [];
  try {
    const found = Array.from(svg.querySelectorAll(selector)).filter(
      (node): node is SVGElement => node instanceof SVGElement,
    );
    return [...rootHit, ...found];
  } catch {
    return rootHit;
  }
}

/**
 * 把清干净的 markup 挂进一个 SVG 节点。浏览器侧的最后一步：走 `DOMParser`，不拼 `innerHTML`。
 *
 * 进来的串已经过 `prepareSvg`（根上有 xmlns）；这里再解析一次是为了拿到真节点（`<text>` 之类也要能进
 * DOM）。只有这一路：`prepareSvg` 保证根上写了 xmlns，XML 解析成功就一定拿到 SVG 命名空间的节点；
 * 解析失败（浏览器给出的根是 `<parsererror>`）就当没有 —— 页面降级成「这张图没画出来」，不要抛给调用方。
 */
export function mountSvg(markup: string, width = 0, css = ""): SVGSVGElement | null {
  const doc = new DOMParser().parseFromString(markup, "image/svg+xml");
  if (doc.documentElement?.nodeName.toLowerCase() !== "svg") return null;
  if (doc.querySelector("parsererror")) return null;
  const svg = adoptSvg(document.importNode(doc.documentElement, true));
  if (!svg) return null;
  // `<style>` 里的规则在这里落地（逐条搬成行内样式，CSS 原文不注入）。
  if (css) applyCss(svg, css);
  // 宽度夹到 `viewBox` 那一档（计划 §8.3 第 4 步）：比它窄的栏里铺满，比它宽的栏里不许继续放大 ——
  // 「正文 viewBox 宽 720」是排版约定，撑成整屏就不是那张图了。`width` 为 0（老调用方）时才退回 100%。
  svg.style.maxWidth = width > 0 ? `min(100%, ${width}px)` : "100%";
  svg.style.height = "auto";
  svg.dataset.fixed = "1";
  return svg;
}

/** 根元素是不是真的在 SVG 命名空间里；是就交回类型。 */
function adoptSvg(node: Element): SVGSVGElement | null {
  // SAFETY: 同一个节点名在 HTML / XML 里可以属于任意命名空间（`<foo:svg>`）——只有 namespaceURI
  // 对得上才真的是 SVG 根元素；对得上时运行时的构造器就是 SVGSVGElement，TS 只看到 Element。
  return node.namespaceURI === SVG_NS ? (node as unknown as SVGSVGElement) : null;
}
