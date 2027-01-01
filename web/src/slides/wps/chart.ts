/**
 * 图表（c:chart）→ 中间模型 + Canvas 2D 绘制。对齐 WPS/PowerPoint 的默认观感：
 * 簇状柱图、折线图（带标记）、饼图/环形图。坐标轴刻度按 Excel 的自动规则定：
 * 数据离 0 不远（(max-min)/max < 1/6）时坐标轴不从 0 起，与 WPS 的截图一致。
 *
 * 不取的（差分校准清单）：面积/散点/雷达等其它图表类型（解析为 null，整图不画）、
 * 横向条形图（按柱图竖着画）、图表标题的富文本格式、自定义数据标签位置。
 *
 * 本文件不 import oxml.ts：颜色用同形的 ChartColor，避免 chart ↔ oxml 循环依赖。
 */

const A = "http://schemas.openxmlformats.org/drawingml/2006/main";
const C = "http://schemas.openxmlformats.org/drawingml/2006/chart";

/** 颜色引用（与 oxml 的 Color 结构兼容）。 */
export interface ChartColor {
  rgb?: string;
  scheme?: string;
  lumMod?: number;
  lumOff?: number;
  tint?: number;
}

export interface ChartSeries {
  name: string;
  cats: string[];
  vals: (number | null)[];
  color?: ChartColor;
  pointColors: Record<number, ChartColor>;
  labels: boolean;
  marker: string;
}

export interface ChartGroup {
  type: "bar" | "line" | "pie";
  gap: number;
  doughnut: boolean;
  showPercent: boolean;
  series: ChartSeries[];
}

export interface ChartModel {
  groups: ChartGroup[];
  /** c:legendPos（b/t/l/r/tr）；无图例时不写。 */
  legend?: string;
  min?: number;
  max?: number;
  major?: number;
  /** 数据标签的 numFmt（第一个出现的）。 */
  fmt?: string;
  title?: string;
}

const TYPES: Record<string, ChartGroup["type"]> = {
  barChart: "bar",
  lineChart: "line",
  pieChart: "pie",
  doughnutChart: "pie",
};

function kids(el: Element | null | undefined, name: string): Element[] {
  return el ? Array.from(el.children).filter((c) => c.localName === name) : [];
}

function kid(el: Element | null | undefined, name: string): Element | undefined {
  return kids(el, name)[0];
}

function valOf(el: Element | null | undefined, name: string): string | undefined {
  return kid(el, name)?.getAttribute("val") ?? undefined;
}

function numOf(el: Element | null | undefined, name: string): number | undefined {
  const v = valOf(el, name);
  if (v === undefined || v === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

/** host 的直接 a:solidFill 取色（spPr 或 a:ln 或 c:dPt 的 spPr）。 */
function colorOfFill(host: Element | undefined): ChartColor | undefined {
  const c = kid(host, "solidFill")?.firstElementChild;
  if (!c) return undefined;
  const mod = (n: string): number | undefined => {
    const v = valOf(c, n);
    return v === undefined ? undefined : Number(v) / 100000;
  };
  const out: ChartColor = { lumMod: mod("lumMod"), lumOff: mod("lumOff"), tint: mod("tint") };
  if (c.localName === "srgbClr") out.rgb = c.getAttribute("val") ?? undefined;
  else if (c.localName === "schemeClr") out.scheme = c.getAttribute("val") ?? undefined;
  else return undefined;
  return out;
}

/** 数据缓存（strCache / numCache）→ 按 idx 排好的值数组，缺的点为 null。 */
function cacheVals(holder: Element | undefined): (string | null)[] {
  const cache = holder?.getElementsByTagNameNS(C, "strCache")[0] ?? holder?.getElementsByTagNameNS(C, "numCache")[0];
  if (!cache) return [];
  const n = Number(valOf(cache, "ptCount") ?? 0);
  const out: (string | null)[] = Array.from({ length: n }, () => null);
  for (const pt of kids(cache, "pt")) out[Number(pt.getAttribute("idx"))] = kid(pt, "v")?.textContent ?? null;
  return out;
}

function showOn(d: Element | undefined, name: string): boolean {
  return valOf(d, name) === "1";
}

function seriesOf(ser: Element, line: boolean, groupLbls: Element | undefined): ChartSeries {
  const lbls = kid(ser, "dLbls") ?? groupLbls;
  const deleted = valOf(lbls, "delete") === "1";
  const pointColors: Record<number, ChartColor> = {};
  for (const dPt of kids(ser, "dPt")) {
    const c = colorOfFill(kid(dPt, "spPr"));
    const idx = numOf(dPt, "idx");
    if (c && idx !== undefined) pointColors[idx] = c;
  }
  const spPr = kid(ser, "spPr");
  const marker = valOf(kid(ser, "marker"), "symbol") ?? (line ? "circle" : "none");
  return {
    name: ser.getElementsByTagNameNS(C, "v")[0]?.textContent ?? "",
    cats: cacheVals(kid(ser, "cat")).map((s) => s ?? ""),
    vals: cacheVals(kid(ser, "val")).map((s) =>
      s === null || s === "" || !Number.isFinite(Number(s)) ? null : Number(s),
    ),
    color: colorOfFill(line ? kid(spPr, "ln") : spPr),
    pointColors,
    labels: !deleted && (showOn(lbls, "showVal") || showOn(lbls, "showPercent")),
    marker,
  };
}

function groupOf(el: Element, type: ChartGroup["type"]): ChartGroup {
  const lbls = kid(el, "dLbls");
  return {
    type,
    gap: numOf(el, "gapWidth") ?? 150,
    doughnut: el.localName === "doughnutChart",
    showPercent: showOn(lbls, "showPercent"),
    series: kids(el, "ser").map((s) => seriesOf(s, type === "line", lbls)),
  };
}

function titleOf(chart: Element | undefined): string | undefined {
  const t = kid(chart, "title");
  if (!t) return undefined;
  const text = Array.from(t.getElementsByTagNameNS(A, "t"))
    .map((x) => x.textContent ?? "")
    .join("");
  return text || undefined;
}

/** c:chartSpace 的 DOM → 中间模型；无受支持的图表类型时返回 null（整图不画）。 */
export function chartOf(doc: Document): ChartModel | null {
  const chart = doc.getElementsByTagNameNS(C, "chart")[0];
  const plot = kid(chart, "plotArea");
  if (!plot) return null;
  const groups: ChartGroup[] = [];
  for (const el of Array.from(plot.children)) {
    const type = TYPES[el.localName];
    if (type) groups.push(groupOf(el, type));
  }
  if (!groups.length) return null;
  const valAx = kid(plot, "valAx");
  const sc = kid(valAx, "scaling");
  const fmt = doc.getElementsByTagNameNS(C, "numFmt")[0]?.getAttribute("formatCode") ?? undefined;
  return {
    groups,
    legend: kid(chart, "legend") ? (valOf(kid(chart, "legend"), "legendPos") ?? "r") : undefined,
    min: numOf(sc, "min"),
    max: numOf(sc, "max"),
    major: numOf(valAx, "majorUnit"),
    fmt,
    title: titleOf(chart),
  };
}

/** 数据标签 / 坐标轴数字格式：0、0.0、#,##0、0"%"、0.0%（%未加引号时×100）。 */
export function fmtNum(v: number, code?: string): string {
  if (!code || code === "General") return String(Math.round(v * 100) / 100);
  const body = (code.split(";")[0] ?? code).replace(/"([^"]*)"/g, "$1");
  const bare = code.replace(/"[^"]*"/g, "");
  const scaled = bare.includes("%") ? v * 100 : v;
  const dec = /\.(0+)/.exec(bare)?.[1]?.length ?? 0;
  const num = Math.abs(scaled).toLocaleString("en-US", {
    minimumFractionDigits: dec,
    maximumFractionDigits: dec,
    useGrouping: bare.includes(","),
  });
  const sign = scaled < 0 ? "-" : "";
  return body.replace(/[0#?][0#?.,]*/, sign + num);
}

/** 刻度步长：取 [1,2,5,10]×10^n 中不小于 raw 的最小值（Excel 式的「好看」数）。 */
function niceStep(raw: number): number {
  const e = 10 ** Math.floor(Math.log10(raw));
  for (const m of [1, 2, 5, 10]) if (m * e >= raw) return m * e;
  return 10 * e;
}

export interface ScaleOut {
  lo: number;
  hi: number;
  step: number;
}

/** 值轴范围：显式 min/max/majorUnit 优先；否则按 Excel 规则自动定。 */
export function scaleOf(m: ChartModel, vals: number[]): ScaleOut {
  const dMin = Math.min(...vals);
  const dMax = Math.max(...vals);
  const range = dMax - dMin || Math.abs(dMax) || 1;
  // majorUnit 为 0 或负数时当作未给（否则绘制循环不前进）
  const step = m.major !== undefined && m.major > 0 ? m.major : niceStep(range / 6);
  const nearZero = dMin < 0 || dMax <= 0 || (dMax - dMin) / dMax >= 1 / 6;
  const lo =
    m.min ?? (nearZero ? Math.min(0, Math.floor(dMin / step) * step) : Math.floor((dMin - range / 2) / step) * step);
  let hi = m.max ?? Math.ceil(dMax / step) * step;
  if (hi <= lo) hi = lo + step;
  return { lo, hi, step };
}

export interface ChartBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ChartPaint {
  /** 颜色引用 → CSS 色（由渲染器接 resolveColor，含 clrMap 与主题色）。 */
  color: (c: ChartColor) => string;
  /** 文字用的字体族（CSS font-family 片段）。 */
  font: string;
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const ink: ChartColor = { scheme: "tx1" };
const accent = (i: number): ChartColor => ({ scheme: `accent${(i % 6) + 1}` });
const GRID = "#868686";

function colorAt(s: ChartSeries, si: number): ChartColor {
  return s.color ?? accent(si);
}

function allSeries(m: ChartModel): ChartSeries[] {
  return m.groups.flatMap((g) => g.series);
}

function drawText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  align: CanvasTextAlign,
  base: CanvasTextBaseline,
): void {
  ctx.textAlign = align;
  ctx.textBaseline = base;
  ctx.fillText(text, x, y);
}

/** 图例：水平（b/t）或竖排（l/r）；饼图的图例项是类别，其它是系列。 */
function drawLegend(
  ctx: CanvasRenderingContext2D,
  m: ChartModel,
  rect: Rect,
  fs: number,
  paint: ChartPaint,
  pie: boolean,
): void {
  const items: { label: string; color: ChartColor }[] = pie
    ? (allSeries(m)[0]?.cats ?? []).map((label, i) => ({ label, color: allSeries(m)[0]?.pointColors[i] ?? accent(i) }))
    : allSeries(m).map((s, si) => ({ label: s.name, color: colorAt(s, si) }));
  ctx.font = `${fs}px ${paint.font}`;
  const sw = fs * 0.8;
  const gap = fs * 0.4;
  const vertical = m.legend === "l" || m.legend === "r" || m.legend === "tr";
  const widths = items.map((it) => sw + gap + ctx.measureText(it.label).width + fs * 1.2);
  const total = widths.reduce((a, b) => a + b, 0);
  let x = rect.x + (rect.w - total) / 2;
  let y = rect.y + rect.h / 2 - (items.length * fs * 1.4) / 2;
  items.forEach((it, i) => {
    const ix = vertical ? rect.x : x;
    const iy = vertical ? y : rect.y + rect.h / 2 - sw / 2;
    ctx.fillStyle = paint.color(it.color);
    ctx.fillRect(ix, iy, sw, sw);
    ctx.fillStyle = paint.color(ink);
    drawText(ctx, it.label, ix + sw + gap, vertical ? y + sw / 2 : rect.y + rect.h / 2, "left", "middle");
    x += widths[i] ?? 0;
    y += fs * 1.4;
  });
}

function drawGrid(
  ctx: CanvasRenderingContext2D,
  plot: Rect,
  s: ScaleOut,
  fs: number,
  paint: ChartPaint,
  yOf: (v: number) => number,
): void {
  ctx.lineWidth = 1;
  ctx.strokeStyle = GRID;
  ctx.fillStyle = paint.color(ink);
  ctx.font = `${fs}px ${paint.font}`;
  for (let v = s.lo; v <= s.hi + s.step * 1e-6; v += s.step) {
    const y = yOf(v);
    ctx.beginPath();
    ctx.moveTo(plot.x, y);
    ctx.lineTo(plot.x + plot.w, y);
    ctx.stroke();
    drawText(ctx, fmtNum(v), plot.x - fs * 0.5, y, "right", "middle");
  }
  ctx.beginPath();
  ctx.moveTo(plot.x, plot.y);
  ctx.lineTo(plot.x, plot.y + plot.h);
  ctx.lineTo(plot.x + plot.w, plot.y + plot.h);
  ctx.stroke();
}

function drawBars(
  ctx: CanvasRenderingContext2D,
  g: ChartGroup,
  m: ChartModel,
  plot: Rect,
  n: number,
  base: number,
  yOf: (v: number) => number,
  fs: number,
  paint: ChartPaint,
): void {
  const slot = plot.w / n;
  const bars = g.series.length;
  const bw = slot / (1 + g.gap / 100) / bars;
  g.series.forEach((s, si) => {
    s.vals.forEach((v, i) => {
      if (v === null) return;
      const x = plot.x + slot * i + slot / 2 - (bw * bars) / 2 + bw * si;
      const y1 = yOf(v);
      ctx.fillStyle = paint.color(colorAt(s, si));
      ctx.fillRect(x, Math.min(base, y1), bw, Math.abs(base - y1));
      if (s.labels)
        labelAt(
          ctx,
          fmtNum(v, m.fmt),
          x + bw / 2,
          v >= 0 ? y1 - fs * 0.3 : y1 + fs * 0.3,
          v >= 0 ? "bottom" : "top",
          fs,
          paint,
        );
    });
  });
}

function labelAt(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  base: CanvasTextBaseline,
  fs: number,
  paint: ChartPaint,
): void {
  ctx.font = `${fs}px ${paint.font}`;
  ctx.fillStyle = paint.color(ink);
  drawText(ctx, text, x, y, "center", base);
}

function markerPath(ctx: CanvasRenderingContext2D, symbol: string, x: number, y: number, r: number): void {
  ctx.beginPath();
  if (symbol === "diamond") {
    ctx.moveTo(x, y - r);
    ctx.lineTo(x + r, y);
    ctx.lineTo(x, y + r);
    ctx.lineTo(x - r, y);
  } else if (symbol === "square") ctx.rect(x - r, y - r, 2 * r, 2 * r);
  else ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.closePath();
}

function drawLines(
  ctx: CanvasRenderingContext2D,
  g: ChartGroup,
  m: ChartModel,
  plot: Rect,
  n: number,
  yOf: (v: number) => number,
  fs: number,
  paint: ChartPaint,
): void {
  const slot = plot.w / n;
  g.series.forEach((s, si) => {
    const color = paint.color(colorAt(s, si));
    const pts = s.vals.map((v, i) => (v === null ? null : { x: plot.x + slot * (i + 0.5), y: yOf(v), v }));
    ctx.strokeStyle = color;
    ctx.lineWidth = fs * 0.19;
    ctx.beginPath();
    let pen = false;
    for (const p of pts) {
      if (!p) pen = false;
      else if (pen) ctx.lineTo(p.x, p.y);
      else {
        ctx.moveTo(p.x, p.y);
        pen = true;
      }
    }
    ctx.stroke();
    for (const p of pts) {
      if (!p || s.marker === "none") continue;
      markerPath(ctx, s.marker, p.x, p.y, fs * 0.3);
      ctx.fillStyle = color;
      ctx.fill();
      if (s.labels) labelAt(ctx, fmtNum(p.v, m.fmt), p.x, p.y - fs * 0.8, "alphabetic", fs, paint);
    }
  });
}

/** 饼图 / 环形图：从 12 点方向顺时针；标签放在扇区中线上。 */
function drawPie(
  ctx: CanvasRenderingContext2D,
  g: ChartGroup,
  m: ChartModel,
  rect: Rect,
  fs: number,
  paint: ChartPaint,
): void {
  const s = g.series[0];
  if (!s) return;
  const total = s.vals.reduce<number>((a, v) => a + (v && v > 0 ? v : 0), 0);
  if (total <= 0) return;
  const r = Math.min(rect.w, rect.h) / 2;
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  const hole = g.doughnut ? r * 0.5 : 0;
  let a = -Math.PI / 2;
  s.vals.forEach((v, i) => {
    if (!v || v <= 0) return;
    const da = (v / total) * Math.PI * 2;
    ctx.beginPath();
    ctx.arc(cx, cy, r, a, a + da);
    if (hole) ctx.arc(cx, cy, hole, a + da, a, true);
    else ctx.lineTo(cx, cy);
    ctx.closePath();
    ctx.fillStyle = paint.color(s.pointColors[i] ?? accent(i));
    ctx.fill();
    if (s.labels) {
      const mid = a + da / 2;
      const lr = hole ? (r + hole) / 2 : r * 0.7;
      const text = g.showPercent ? `${Math.round((v / total) * 100)}%` : fmtNum(v, m.fmt);
      labelAt(ctx, text, cx + Math.cos(mid) * lr, cy + Math.sin(mid) * lr, "middle", fs, paint);
    }
    a += da;
  });
}

interface Layout {
  plot: Rect;
  legend?: Rect;
}

/** 绘图区与图例区：标题、图例、坐标轴标签各占一圈边距。 */
function layoutOf(m: ChartModel, box: ChartBox, fs: number, pie: boolean): Layout {
  const pad = fs * 0.6;
  const side = m.legend === "l" || m.legend === "r" || m.legend === "tr";
  const left = m.legend === "l";
  const legendH = m.legend && !side ? fs * 2 : 0;
  const legendW = side ? fs * 9 : 0;
  const titleH = m.title ? fs * 2 : 0;
  const legendT = m.legend === "t";
  const axisW = pie ? 0 : fs * 3.2;
  const axisH = pie ? 0 : fs * 1.8;
  const plot: Rect = {
    x: box.x + pad + (left ? legendW : 0) + axisW,
    y: box.y + pad + titleH + (legendT ? legendH : 0) + fs * 0.6,
    w: box.w - 2 * pad - legendW - axisW,
    h: box.h - 2 * pad - titleH - legendH - axisH - fs * 0.6,
  };
  if (!m.legend) return { plot };
  const legend: Rect = side
    ? { x: left ? box.x + pad : box.x + box.w - pad - legendW, y: box.y + pad, w: legendW, h: box.h - 2 * pad }
    : {
        x: box.x + pad,
        y: legendT ? box.y + pad + titleH : box.y + box.h - pad - legendH,
        w: box.w - 2 * pad,
        h: legendH,
      };
  return { plot, legend };
}

/** 柱/线共用的直角坐标系：网格与值轴、分类轴标签、再叠各组。 */
function drawCartesian(ctx: CanvasRenderingContext2D, m: ChartModel, plot: Rect, fs: number, paint: ChartPaint): void {
  const all = allSeries(m);
  const vals = all.flatMap((s) => s.vals.filter((v): v is number => v !== null));
  if (!vals.length) return;
  const sc = scaleOf(m, vals);
  const yOf = (v: number) => plot.y + plot.h * (1 - (v - sc.lo) / (sc.hi - sc.lo));
  const n = Math.max(1, ...all.map((s) => s.cats.length), ...all.map((s) => s.vals.length));
  drawGrid(ctx, plot, sc, fs, paint, yOf);
  drawCats(ctx, all[0]?.cats ?? [], plot, n, fs, paint);
  const base = yOf(Math.max(sc.lo, 0));
  for (const g of m.groups) {
    if (g.type === "bar") drawBars(ctx, g, m, plot, n, base, yOf, fs, paint);
    else if (g.type === "line") drawLines(ctx, g, m, plot, n, yOf, fs, paint);
  }
}

/** 绘制一张图表（box 为画布像素坐标；ptPx 为 1pt 的像素数）。 */
export function drawChart(
  ctx: CanvasRenderingContext2D,
  m: ChartModel,
  box: ChartBox,
  paint: ChartPaint,
  ptPx: number,
): void {
  const fs = 12 * ptPx;
  const first = m.groups[0];
  const pie = first?.type === "pie";
  const { plot, legend } = layoutOf(m, box, fs, pie);
  ctx.save();
  ctx.beginPath();
  ctx.rect(box.x, box.y, box.w, box.h);
  ctx.clip();
  if (m.title) labelAt(ctx, m.title, box.x + box.w / 2, box.y + fs * 0.6, "top", fs * 1.2, paint);
  if (pie && first) drawPie(ctx, first, m, plot, fs, paint);
  else drawCartesian(ctx, m, plot, fs, paint);
  if (legend) drawLegend(ctx, m, legend, fs, paint, pie);
  ctx.restore();
}

function drawCats(
  ctx: CanvasRenderingContext2D,
  cats: string[],
  plot: Rect,
  n: number,
  fs: number,
  paint: ChartPaint,
): void {
  ctx.font = `${fs}px ${paint.font}`;
  ctx.fillStyle = paint.color(ink);
  const slot = plot.w / n;
  cats.forEach((c, i) => drawText(ctx, c, plot.x + slot * (i + 0.5), plot.y + plot.h + fs * 0.5, "center", "top"));
}
