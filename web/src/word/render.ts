/**
 * WPS 文字预览 · 每页 DOM 渲染（P3）：排版结果 → 分页 div + 行绝对定位。
 * 文本走行内 span（同页选词免费）；测量注入走离屏 canvas（px@96，与 layout 同空间）。
 * 页面尺寸/页边距来自 sectPr；zoom 由外层容器 transform 负责，这里不乘。
 */
import {
  type Measurer,
  type MeasuredRun,
  type PlacedFrag,
  type PlacedLine,
  type PlacedTable,
  type RunStyle,
  type WordPage,
} from "./layout.ts";
import type { WordColor, WordDoc } from "./model.ts";
import { isHexColor } from "./model.ts";
import { createEl as el } from "../chat.ts";

const PX_PER_PT = 96 / 72;

export function makeMeasurer(): Measurer {
  const cv = document.createElement("canvas");
  const ctx = cv.getContext("2d");
  if (!ctx) throw new Error("word measurer: canvas 2d 上下文不可用");
  const cache = new Map<string, MeasuredRun>();
  // 真实行盒（line-height:normal）canvas 测不到：TextMetrics 没有 lineGap，且 fontBoundingBoxAscent+descent
  // 系统性小于真实行盒（宋体每行小 ~2px、西文小到 7px），多行单元格的行高就逐行累加偏小、文字溢出
  // 单元格边框与相邻行。改用离屏 DOM 探针量，与渲染器 lineDiv 用同一份 fontCss（保证量的字体==渲染的
  // 字体），每个字体配置量一次即缓存。
  const lineHCache = new Map<string, number>();
  const fontLineH = (css: string, sizePt: number): number => {
    let h = lineHCache.get(css);
    if (h === undefined) {
      const s = document.createElement("div");
      s.style.font = css;
      s.style.lineHeight = "normal";
      s.style.whiteSpace = "nowrap";
      s.style.display = "inline-block";
      s.style.position = "fixed";
      s.style.left = "-99999px";
      s.style.top = "0";
      s.style.opacity = "0";
      s.style.pointerEvents = "none";
      // i18n-ignore-start 探针串是量行盒的字体度量代表字形（测量数据），非界面文案，不翻
      s.textContent = "国Aqpg";
      // i18n-ignore-end
      document.body.appendChild(s);
      h = s.getBoundingClientRect().height || sizePt * PX_PER_PT * 1.2;
      s.remove();
      lineHCache.set(css, h);
    }
    return h;
  };
  return {
    measure(text, style: RunStyle) {
      const key = `${style.family}|${style.bold ? 1 : 0}|${style.italic ? 1 : 0}|${style.sizePt}|${text}`;
      let m = cache.get(key);
      if (!m) {
        const css = fontCss(style);
        ctx.font = css;
        const tm = ctx.measureText(text);
        m = {
          widthPx: tm.width,
          lineH: fontLineH(css, style.sizePt),
          inkH: tm.actualBoundingBoxAscent + tm.actualBoundingBoxDescent,
        };
        cache.set(key, m);
      }
      return m;
    },
  };
}

function resolveColor(c: WordColor | undefined, doc: WordDoc): string {
  if (!c) return "#000000";
  // 色值只放行 6/8 位 hex（url() 等注入形态与畸形值丢弃）；主题色值同样校验
  const scheme = c.scheme ? doc.themeColors.get(c.scheme) : undefined;
  if (isHexColor(c.rgb)) return `#${c.rgb}`;
  if (isHexColor(scheme)) return `#${scheme}`;
  return "#000000";
}

/** 单元格填充色：解析不出（畸形/主题色缺）返回 undefined → 不设背景，而非整格涂黑。 */
function fillCss(c: WordColor | undefined, doc: WordDoc): string | undefined {
  if (!c) return undefined;
  const scheme = c.scheme ? doc.themeColors.get(c.scheme) : undefined;
  if (isHexColor(c.rgb)) return `#${c.rgb}`;
  if (isHexColor(scheme)) return `#${scheme}`;
  return undefined;
}

/** 安全 CSS 标识符（字母开头、字母/数字/连字符）；其余（CJK 字体名、带空格字体）必须加引号，
 *  否则整条 font 简写非法、浏览器静默忽略沿用旧字体。 */
const SAFE_FONT = /^[A-Za-z][A-Za-z0-9-]*$/;

function fontCss(style: RunStyle): string {
  const fam = SAFE_FONT.test(style.family) ? style.family : JSON.stringify(style.family);
  return `${style.bold ? "bold " : ""}${style.italic ? "italic " : ""}${style.sizePt * PX_PER_PT}px ${fam}`;
}

/** w:highlight 的值是 ST_Highlight 色名（yellow 等），不是 CSS 色值："#" + 色名是非法 CSS、
 *  浏览器丢弃。映射到 Word 荧光笔调色板；表里没有的名字不画高亮。 */
const HIGHLIGHT_COLORS: Record<string, string> = {
  yellow: "FFFF00",
  green: "00FF00",
  cyan: "00FFFF",
  magenta: "FF00FF",
  red: "FF0000",
  blue: "0000FF",
  darkBlue: "000080",
  darkRed: "800000",
  darkGreen: "008000",
  darkCyan: "008080",
  darkYellow: "808000",
  brightGreen: "00FF00",
  lime: "00FF00",
  olive: "808000",
  teal: "008080",
  turquoise: "40E0D0",
  silver: "C0C0C0",
  orange: "FFA500",
  pink: "FFC0CB",
  white: "FFFFFF",
  black: "000000",
};

/** span 文本：tab 画成 spacer span（宽 = 排版口径 tabs）；浏览器 \t 展开（默认 tab-size）与排版制表位不一致。 */
function fillSpanText(s: HTMLElement, f: PlacedFrag): void {
  if (!f.tabs?.length || !f.text.includes("\t")) {
    s.textContent = f.text;
    return;
  }
  f.text.split("\t").forEach((seg, i) => {
    if (i > 0) {
      const sp = el("span");
      sp.style.cssText = `display:inline-block;width:${f.tabs?.[i - 1] ?? 0}px;`;
      s.append(sp);
    }
    if (seg) s.append(document.createTextNode(seg));
  });
}

function lineDiv(ln: PlacedLine, doc: WordDoc, urls: string[]): HTMLElement {
  const d = el("div", "word-line");
  const justify = ln.align === "justify";
  d.style.cssText = `position:absolute;left:${ln.xPx}px;top:${ln.yPx}px;width:${Math.max(ln.widthPx, 1)}px;height:${ln.heightPx}px;line-height:${ln.heightPx}px;white-space:${justify ? "pre-wrap" : "pre"};${justify ? "text-align:justify;text-align-last:justify;" : ""}`;
  for (const f of ln.frags) {
    if (f.image) {
      const img = document.createElement("img");
      const u = URL.createObjectURL(new Blob([f.image.blob as BlobPart]));
      urls.push(u);
      img.src = u;
      img.style.cssText = `width:${f.image.wPx}px;height:${f.image.hPx}px;vertical-align:top;`;
      d.append(img);
    } else {
      const s = el("span");
      fillSpanText(s, f);
      s.style.font = fontCss(f.style);
      s.style.color = resolveColor(f.style.color, doc);
      // 上/下标：升降 + 缩小（Word vertAlign 含尺寸；CSS 用 smaller 近似）
      if (f.style.vertAlign) {
        s.style.verticalAlign = f.style.vertAlign === "superscript" ? "super" : "sub";
        s.style.fontSize = "smaller";
      }
      const hl = f.style.highlight ? HIGHLIGHT_COLORS[f.style.highlight] : undefined;
      if (hl) s.style.backgroundColor = `#${hl}`;
      const deco: string[] = [];
      if (f.style.underline) deco.push("underline");
      if (f.style.strike) deco.push("line-through");
      if (deco.length) s.style.textDecoration = deco.join(" ");
      d.append(s);
    }
  }
  return d;
}

interface CellEdgePos {
  firstRow: boolean;
  lastRow: boolean;
  firstCol: boolean;
  lastCol: boolean;
}

function cellBorders(b: PlacedTable["borders"], cd: HTMLElement, pos: CellEdgePos): void {
  if (!b) return;
  // 逐边赋值：style.border shorthand 塞不进多条声明。
  // OOXML 语义：外四边来自表的 top/bottom/left/right，内边来自 insideH/insideV，
  // 由单元格网格位置定（旧代码 insideH 无条件盖 bottom，末行外底边色丢）。
  const top = pos.firstRow ? b.top : b.insideH;
  const bottom = pos.lastRow ? b.bottom : b.insideH;
  const left = pos.firstCol ? b.left : b.insideV;
  const right = pos.lastCol ? b.right : b.insideV;
  if (top) cd.style.borderTop = `1px solid #${top}`;
  if (bottom) cd.style.borderBottom = `1px solid #${bottom}`;
  if (left) cd.style.borderLeft = `1px solid #${left}`;
  if (right) cd.style.borderRight = `1px solid #${right}`;
}

function renderTable(pd: HTMLElement, t: PlacedTable, doc: WordDoc, urls: string[]): void {
  const totalW = t.colWidthsPx.reduce((a, b) => a + b, 0);
  const lastIdx = t.rows.length - 1;
  for (let ri = 0; ri < t.rows.length; ri++) {
    const row = t.rows[ri];
    for (const cell of row.cells) {
      const cd = el("div", "word-cell");
      cd.style.cssText = `position:absolute;left:${cell.xPx}px;top:${cell.yPx}px;width:${cell.wPx}px;height:${cell.hPx}px;`;
      const bg = fillCss(cell.fill, doc);
      if (bg) cd.style.background = bg;
      cellBorders(t.borders, cd, {
        // 跨页拆 block 后 block 内行下标 ≠ 整表行下标：用行级标记画边框
        firstRow: row.tableFirst ?? ri === 0,
        lastRow: row.tableLast ?? ri === lastIdx,
        firstCol: cell.xPx <= t.xPx + 0.5,
        lastCol: cell.xPx + cell.wPx >= t.xPx + totalW - 0.5,
      });
      pd.append(cd);
      for (const ln of cell.lines) pd.append(lineDiv(ln, doc, urls));
    }
  }
}

/** blob URL 生命周期：按视图根登记；丢弃时回收，防泄漏。 */
const viewUrls = new WeakMap<HTMLElement, string[]>();

/** GC 回收：视图根被收集（关查看器且无引用）时 revoke URL。
 *  替代旧的 body 全子树 MutationObserver——没有常驻 DOM 删除开销。 */
const urlRegistry =
  typeof FinalizationRegistry === "undefined"
    ? null
    : new FinalizationRegistry<string[]>((urls) => {
        for (const u of urls) URL.revokeObjectURL(u);
      });

export function revokeWordViewUrls(root: HTMLElement): void {
  const urls = viewUrls.get(root);
  if (!urls) return;
  urlRegistry?.unregister(root);
  for (const u of urls) URL.revokeObjectURL(u);
  viewUrls.delete(root);
}

/** 分页结果 → 页面容器（每页一张白纸，纵向排列；外层负责滚动与 zoom）。 */
export function buildWordView(doc: WordDoc, pages: WordPage[]): HTMLElement {
  const urls: string[] = [];
  const root = el("div", "word-pages");
  root.style.cssText = "display:flex;flex-direction:column;gap:18px;align-items:center;flex:0 0 auto;";
  for (const page of pages) {
    const pd = el("div", "word-page");
    pd.style.cssText = `position:relative;width:${page.widthPx}px;height:${page.heightPx}px;background:#fff;box-shadow:0 2px 10px rgba(0,0,0,.4);flex:0 0 auto;`;
    for (const block of page.blocks) {
      if (block.kind === "para") {
        for (const ln of block.lines) pd.append(lineDiv(ln, doc, urls));
        // 段落底边框（pBdr bottom，如 Title 样式横线）：贴末行下方 space≈4px，横跨版心宽。
        const last = block.lines[block.lines.length - 1];
        if (block.border && last) {
          const b = el("div", "word-pbdr");
          // block.border 在 parse 层（pBdrBottomOf）已校验为 hex，这里直接拼安全
          b.style.cssText = `position:absolute;left:${page.leftPx}px;top:${last.yPx + last.heightPx + 4}px;width:${page.rightPx - page.leftPx}px;height:1px;background:#${block.border};`;
          pd.append(b);
        }
      } else {
        renderTable(pd, block.table, doc, urls);
      }
    }
    root.append(pd);
  }
  viewUrls.set(root, urls);
  urlRegistry?.register(root, urls, root);
  return root;
}
