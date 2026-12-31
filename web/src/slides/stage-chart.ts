/**
 * 原生图表摘要的矢量渲染（柱 / 折线 / 面积 / 饼），比 PowerPoint 写的回退截图清晰得多，缩放也不糊。
 */
import { alphaColor } from "./stage-style.ts";
import { svgEl } from "./stage-svg.ts";
import type { SlidesShape } from "../../../bridge/src/slides/protocol.ts";

type Chart = NonNullable<SlidesShape["chart"]>;
type Series = Chart["series"][number];

const COLORS = ["#4472c4", "#ed7d31", "#a5a5a5", "#ffc000", "#5b9bd5", "#70ad47", "#264478", "#9e480e"];

function lineEl(svg: SVGSVGElement, x1: number, y1: number, x2: number, y2: number, color: string): void {
  const l = svgEl("line");
  l.setAttribute("x1", String(x1));
  l.setAttribute("y1", String(y1));
  l.setAttribute("x2", String(x2));
  l.setAttribute("y2", String(y2));
  l.setAttribute("stroke", color);
  l.setAttribute("stroke-width", "1");
  svg.append(l);
}

function textEl(svg: SVGSVGElement, x: number, y: number, text: string, anchor: string): void {
  const t = svgEl("text");
  t.setAttribute("x", String(x));
  t.setAttribute("y", String(y));
  t.setAttribute("text-anchor", anchor);
  t.setAttribute("font-size", "11");
  t.setAttribute("fill", "#4b5563");
  t.textContent = text;
  svg.append(t);
}

function drawGrid(svg: SVGSVGElement, left: number, top: number, plotW: number, plotH: number, maxV: number): void {
  for (let g = 0; g <= 4; g++) {
    const frac = g / 4;
    const y = top + plotH * (1 - frac);
    lineEl(svg, left, y, left + plotW, y, "#e5e7eb");
    textEl(svg, left - 6, y + 4, String(Math.round(maxV * frac * 10) / 10), "end");
  }
}

function drawLegend(svg: SVGSVGElement, series: Series[], y: number): void {
  let x = 60;
  series.slice(0, 6).forEach((s, i) => {
    const r = svgEl("rect");
    r.setAttribute("x", String(x));
    r.setAttribute("y", String(y - 10));
    r.setAttribute("width", "10");
    r.setAttribute("height", "10");
    r.setAttribute("fill", s.color ?? COLORS[i % COLORS.length]);
    svg.append(r);
    textEl(svg, x + 14, y, s.name.slice(0, 10), "start");
    x += 28 + Math.min(10, s.name.length) * 8;
  });
}

function maxOfSeries(series: Series[], stacked: boolean): number {
  let maxV = 1;
  const len = series[0]?.values.length ?? 0;
  for (let i = 0; i < len; i++) {
    const v = stacked
      ? series.reduce((sum, s) => sum + (s.values[i] ?? 0), 0)
      : series.reduce((m, s) => Math.max(m, s.values[i] ?? 0), 0);
    if (v > maxV) maxV = v;
  }
  return maxV;
}

function drawBarChart(
  svg: SVGSVGElement,
  series: Series[],
  cats: string[],
  top: number,
  horizontal: boolean,
  stacked: boolean,
): void {
  const left = horizontal ? 110 : 56;
  const plotW = 560 - left;
  const plotH = 330 - top - 40;
  const maxV = maxOfSeries(series, stacked);
  if (!horizontal) drawGrid(svg, left, top, plotW, plotH, maxV);

  const n = Math.max(1, cats.length || (series[0]?.values.length ?? 1));
  const slot = (horizontal ? plotH : plotW) / n;
  const groupW = slot * 0.72;
  const bw = Math.max(2, groupW / series.length);

  for (let c = 0; c < n; c++) {
    let acc = 0;
    series.forEach((s, si) => {
      const val = s.values[c] ?? 0;
      const r = svgEl("rect");
      if (!horizontal) {
        const bh = (val / maxV) * plotH;
        const x = left + c * slot + (slot - (stacked ? groupW : groupW)) / 2 + (stacked ? 0 : si * bw);
        const y = stacked ? top + plotH - acc - bh : top + plotH - bh;
        r.setAttribute("x", String(x));
        r.setAttribute("y", String(y));
        r.setAttribute("width", String(stacked ? groupW : bw));
        r.setAttribute("height", String(Math.max(0, bh)));
      } else {
        const bwPx = (val / maxV) * plotW;
        r.setAttribute("x", String(stacked ? left + acc : left));
        r.setAttribute(
          "y",
          String(top + c * slot + (slot - (stacked ? groupW : groupW)) / 2 + (stacked ? 0 : si * bw)),
        );
        r.setAttribute("width", String(Math.max(0, bwPx)));
        r.setAttribute("height", String(stacked ? groupW : bw));
      }
      r.setAttribute("fill", s.color ?? COLORS[si % COLORS.length]);
      svg.append(r);
      if (stacked) acc += (val / maxV) * (horizontal ? plotW : plotH);
    });
    const label = (cats[c] ?? String(c + 1)).slice(0, horizontal ? 14 : 10);
    if (!horizontal) textEl(svg, left + c * slot + slot / 2, top + plotH + 15, label, "middle");
    else textEl(svg, left - 8, top + c * slot + slot / 2 + 4, label, "end");
  }
  drawLegend(svg, series, 345);
}

function drawLineChart(svg: SVGSVGElement, series: Series[], top: number, area: boolean): void {
  const left = 56;
  const plotW = 504;
  const plotH = 330 - top - 40;
  const maxV = maxOfSeries(series, false);
  drawGrid(svg, left, top, plotW, plotH, maxV);
  const n = Math.max(2, series[0]?.values.length ?? 2);
  series.forEach((s, si) => {
    const pts = s.values.map(
      (v, i) => [left + (i / (n - 1)) * plotW, top + plotH * (1 - v / maxV)] as [number, number],
    );
    if (!pts.length) return;
    const color = s.color ?? COLORS[si % COLORS.length];
    if (area) {
      const p = svgEl("polygon");
      p.setAttribute(
        "points",
        `${pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ")} ${left + plotW},${top + plotH} ${left},${top + plotH}`,
      );
      p.setAttribute("fill", alphaColor(color, 0.25));
      svg.append(p);
    }
    const pl = svgEl("polyline");
    pl.setAttribute("points", pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" "));
    pl.setAttribute("fill", "none");
    pl.setAttribute("stroke", color);
    pl.setAttribute("stroke-width", "2.4");
    svg.append(pl);
    for (const [x, y] of pts) {
      const c = svgEl("circle");
      c.setAttribute("cx", String(x));
      c.setAttribute("cy", String(y));
      c.setAttribute("r", "3");
      c.setAttribute("fill", color);
      svg.append(c);
    }
  });
  drawLegend(svg, series, 345);
}

function drawPieChart(svg: SVGSVGElement, cats: string[], values: number[], top: number): void {
  const total = values.reduce((a, b) => a + Math.max(0, b), 0) || 1;
  const cx = 220;
  const cy = (top + 330) / 2;
  const r = Math.min(115, (330 - top) / 2 - 8);
  let angle = -90;
  values.slice(0, 14).forEach((v, i) => {
    const sweep = (Math.max(0, v) / total) * 360;
    if (sweep > 0) {
      const a0 = (angle * Math.PI) / 180;
      const a1 = ((angle + sweep) * Math.PI) / 180;
      const p = svgEl("path");
      const large = sweep > 180 ? 1 : 0;
      p.setAttribute(
        "d",
        `M ${cx} ${cy} L ${(cx + r * Math.cos(a0)).toFixed(1)} ${(cy + r * Math.sin(a0)).toFixed(1)} A ${r} ${r} 0 ${large} 1 ${(cx + r * Math.cos(a1)).toFixed(1)} ${(cy + r * Math.sin(a1)).toFixed(1)} Z`,
      );
      p.setAttribute("fill", COLORS[i % COLORS.length]);
      p.setAttribute("stroke", "#ffffff");
      p.setAttribute("stroke-width", "1.5");
      svg.append(p);
      angle += sweep;
    }
    const rowY = top + 24 + i * 20;
    const sq = svgEl("rect");
    sq.setAttribute("x", "380");
    sq.setAttribute("y", String(rowY - 10));
    sq.setAttribute("width", "11");
    sq.setAttribute("height", "11");
    sq.setAttribute("fill", COLORS[i % COLORS.length]);
    svg.append(sq);
    textEl(svg, 396, rowY, `${cats[i] ?? i + 1} (${Math.round((v / total) * 100)}%)`.slice(0, 18), "start");
  });
}

export function renderVectorChart(box: HTMLElement, chart: Chart): void {
  const W = 600;
  const H = 360;
  const svg = svgEl("svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.setAttribute("width", "100%");
  svg.setAttribute("height", "100%");
  svg.style.fontFamily = "var(--sans)";
  const titleH = chart.title ? 34 : 8;
  if (chart.title) textEl(svg, W / 2, 24, chart.title.slice(0, 40), "middle");
  const series = chart.series.slice(0, 8);
  if (chart.type === "pie") drawPieChart(svg, chart.categories, series[0]?.values ?? [], titleH);
  else if (chart.type === "line" || chart.type === "area") drawLineChart(svg, series, titleH, chart.type === "area");
  else drawBarChart(svg, series, chart.categories, titleH, Boolean(chart.horizontal), Boolean(chart.stacked));

  box.style.background = "#ffffff";
  box.style.borderRadius = "4px";
  box.style.overflow = "hidden";
  box.append(svg);
}
