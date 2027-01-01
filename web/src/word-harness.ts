/** 临时 harness（P2/P3 验证用）：parse → layout → 每页 DOM 渲染；探针截图目验。 */
import { parseWordDoc } from "./word/parse.ts";
import {
  layoutWord,
  type Measurer,
  type PlacedLine,
  type PlacedTable,
  type RunStyle,
  type WordPage,
} from "./word/layout.ts";
import type { WordColor, WordDoc, WordTable } from "./word/model.ts";

const PX_PER_PT = 96 / 72;

function makeMeasurer(): Measurer {
  const cv = document.createElement("canvas");
  const ctx = cv.getContext("2d")!;
  const cache = new Map<string, { widthPx: number; ascentPx: number; descentPx: number }>();
  return {
    measure(text, style: RunStyle) {
      const key = `${style.family}|${style.bold ? 1 : 0}|${style.italic ? 1 : 0}|${style.sizePt}|${text}`;
      let m = cache.get(key);
      if (!m) {
        ctx.font = `${style.bold ? "bold " : ""}${style.italic ? "italic " : ""}${style.sizePt * PX_PER_PT}px ${style.family}`;
        const tm = ctx.measureText(text);
        m = {
          widthPx: tm.width,
          ascentPx: tm.fontBoundingBoxAscent || tm.actualBoundingBoxAscent || style.sizePt * PX_PER_PT,
          descentPx: tm.fontBoundingBoxDescent || tm.actualBoundingBoxDescent || style.sizePt * PX_PER_PT * 0.2,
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
  const d = el("div", "wline");
  d.style.cssText = `position:absolute;left:${ln.xPx}px;top:${ln.yPx}px;width:${Math.max(ln.widthPx, 1)}px;height:${ln.heightPx}px;line-height:${ln.heightPx}px;white-space:pre;font:${fontCss(ln.frags[0]?.style ?? { family: "sans-serif", bold: false, italic: false, sizePt: 10.5 })};`;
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

function cellBorders(b: WordTable["borders"] | undefined, cd: HTMLElement): void {
  if (!b) return;
  // 逐边赋值：style.border  shorthand 塞不进多条声明
  if (b.top) cd.style.borderTop = `1px solid #${b.top}`;
  if (b.bottom) cd.style.borderBottom = `1px solid #${b.bottom}`;
  if (b.left) cd.style.borderLeft = `1px solid #${b.left}`;
  if (b.right) cd.style.borderRight = `1px solid #${b.right}`;
  if (b.insideH) cd.style.borderBottom = `1px solid #${b.insideH}`;
}

function renderTable(pd: HTMLElement, t: PlacedTable, doc: WordDoc): void {
  for (const row of t.rows) {
    for (const cell of row.cells) {
      const cd = el("div", "wcell");
      cd.style.cssText = `position:absolute;left:${cell.xPx}px;top:${cell.yPx}px;width:${cell.wPx}px;height:${cell.hPx}px;`;
      if (cell.fill) cd.style.background = resolveColor(cell.fill, doc);
      cellBorders(t.borders, cd);
      pd.append(cd);
      for (const ln of cell.lines) pd.append(lineDiv(ln, doc));
    }
  }
}

function renderDoc(doc: WordDoc, pages: WordPage[]): HTMLElement {
  const root = el("div", "wdocs");
  root.style.cssText = "display:flex;flex-direction:column;gap:18px;align-items:center;background:#888;padding:18px;";
  for (const page of pages) {
    const pd = el("div", "wpage");
    pd.style.cssText = `position:relative;width:${page.widthPx}px;height:${page.heightPx}px;background:#fff;box-shadow:0 2px 10px rgba(0,0,0,.4);flex:0 0 auto;`;
    for (const block of page.blocks) {
      if (block.kind === "para") {
        for (const ln of block.lines) pd.append(lineDiv(ln, doc));
      } else {
        renderTable(pd, block.table, doc);
      }
    }
    root.append(pd);
  }
  return root;
}

const w = window as unknown as Record<string, unknown>;
w.__render = async (name: string) => {
  const res = await fetch(`/tests/fixtures/${encodeURIComponent(name)}`);
  if (!res.ok) throw new Error(`fixture ${name}: ${res.status}`);
  const doc = await parseWordDoc(await res.arrayBuffer());
  const pages = layoutWord(doc, makeMeasurer());
  document.getElementById("app")!.replaceChildren(renderDoc(doc, pages));
  return {
    pages: pages.length,
    perPage: pages.map((p) => p.blocks.map((b) => (b.kind === "para" ? b.lines.length : b.table.rows.length))),
  };
};
document.title = "word-ready";
