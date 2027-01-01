/**
 * WPS 文字预览 · 每页 DOM 渲染（P3）：排版结果 → 分页 div + 行绝对定位。
 * 文本走行内 span（同页选词免费）；测量注入走离屏 canvas（px@96，与 layout 同空间）。
 * 页面尺寸/页边距来自 sectPr；zoom 由外层容器 transform 负责，这里不乘。
 */
import {
  type Measurer,
  type MeasuredRun,
  type PlacedLine,
  type PlacedTable,
  type RunStyle,
  type WordPage,
} from "./layout.ts";
import type { WordColor, WordDoc } from "./model.ts";

const PX_PER_PT = 96 / 72;

export function makeMeasurer(): Measurer {
  const cv = document.createElement("canvas");
  const ctx = cv.getContext("2d")!;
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
  if (c.rgb) return "#" + c.rgb;
  if (c.scheme) return "#" + (doc.themeColors.get(c.scheme) ?? "000000");
  return "#000000";
}

function fontCss(style: RunStyle): string {
  return `${style.bold ? "bold " : ""}${style.italic ? "italic " : ""}${style.sizePt * PX_PER_PT}px ${style.family}`;
}

function el(tag: string, cls?: string): HTMLElement {
  const d = document.createElement(tag);
  if (cls) d.className = cls;
  return d;
}

function lineDiv(ln: PlacedLine, doc: WordDoc): HTMLElement {
  const d = el("div", "word-line");
  const justify = ln.align === "justify";
  d.style.cssText = `position:absolute;left:${ln.xPx}px;top:${ln.yPx}px;width:${Math.max(ln.widthPx, 1)}px;height:${ln.heightPx}px;line-height:${ln.heightPx}px;white-space:${justify ? "pre-wrap" : "pre"};${justify ? "text-align:justify;" : ""}`;
  for (const f of ln.frags) {
    if (f.image) {
      const img = document.createElement("img");
      img.src = URL.createObjectURL(new Blob([f.image.blob as BlobPart]));
      img.style.cssText = `width:${f.image.wPx}px;height:${f.image.hPx}px;vertical-align:top;`;
      d.append(img);
    } else {
      const s = el("span");
      s.textContent = f.text;
      s.style.font = fontCss(f.style);
      s.style.color = resolveColor(f.style.color, doc);
      if (f.style.highlight) s.style.backgroundColor = "#" + f.style.highlight;
      const deco: string[] = [];
      if (f.style.underline) deco.push("underline");
      if (f.style.strike) deco.push("line-through");
      if (deco.length) s.style.textDecoration = deco.join(" ");
      d.append(s);
    }
  }
  return d;
}

function cellBorders(b: PlacedTable["borders"], cd: HTMLElement): void {
  if (!b) return;
  // 逐边赋值：style.border shorthand 塞不进多条声明
  if (b.top) cd.style.borderTop = `1px solid #${b.top}`;
  if (b.bottom) cd.style.borderBottom = `1px solid #${b.bottom}`;
  if (b.left) cd.style.borderLeft = `1px solid #${b.left}`;
  if (b.right) cd.style.borderRight = `1px solid #${b.right}`;
  if (b.insideH) cd.style.borderBottom = `1px solid #${b.insideH}`;
}

function renderTable(pd: HTMLElement, t: PlacedTable, doc: WordDoc): void {
  for (const row of t.rows) {
    for (const cell of row.cells) {
      const cd = el("div", "word-cell");
      cd.style.cssText = `position:absolute;left:${cell.xPx}px;top:${cell.yPx}px;width:${cell.wPx}px;height:${cell.hPx}px;`;
      if (cell.fill) cd.style.background = resolveColor(cell.fill, doc);
      cellBorders(t.borders, cd);
      pd.append(cd);
      for (const ln of cell.lines) pd.append(lineDiv(ln, doc));
    }
  }
}

/** 分页结果 → 页面容器（每页一张白纸，纵向排列；外层负责滚动与 zoom）。 */
export function buildWordView(doc: WordDoc, pages: WordPage[]): HTMLElement {
  const root = el("div", "word-pages");
  root.style.cssText = "display:flex;flex-direction:column;gap:18px;align-items:center;flex:0 0 auto;";
  for (const page of pages) {
    const pd = el("div", "word-page");
    pd.style.cssText = `position:relative;width:${page.widthPx}px;height:${page.heightPx}px;background:#fff;box-shadow:0 2px 10px rgba(0,0,0,.4);flex:0 0 auto;`;
    for (const block of page.blocks) {
      if (block.kind === "para") {
        for (const ln of block.lines) pd.append(lineDiv(ln, doc));
        // 段落底边框（pBdr bottom，如 Title 样式横线）：贴末行下方 space≈4px，横跨版心宽。
        const last = block.lines[block.lines.length - 1];
        if (block.border && last) {
          const b = el("div", "word-pbdr");
          b.style.cssText = `position:absolute;left:${page.leftPx}px;top:${last.yPx + last.heightPx + 4}px;width:${page.rightPx - page.leftPx}px;height:1px;background:#${block.border};`;
          pd.append(b);
        }
      } else {
        renderTable(pd, block.table, doc);
      }
    }
    root.append(pd);
  }
  return root;
}
