/**
 * 矢量形状 SVG 层：prstGeom / custGeom 路径、纯色/渐变填充、描边虚线与两端箭头。
 */
import { presetPath } from "./geom.ts";
import { alphaColor, dashArrayOf, toBasePx } from "./stage-style.ts";
import type { SlidesShape } from "../../../bridge/src/slides/protocol.ts";

export const SVG_NS = "http://www.w3.org/2000/svg";

export function svgEl<K extends keyof SVGElementTagNameMap>(tag: K): SVGElementTagNameMap[K] {
  return document.createElementNS(SVG_NS, tag);
}

let patternSeq = 0;
const nextId = (prefix: string) => `${prefix}-${++patternSeq}`;

function lineColorOf(sh: SlidesShape): string {
  if (sh.line?.color) return sh.line.color;
  if (sh.fill?.kind === "solid") return sh.fill.color;
  return "#7f7f7f";
}

function applyStroke(el: SVGElement, sh: SlidesShape, defaultWidth = 1): void {
  const stroke = lineColorOf(sh);
  el.setAttribute("stroke", stroke);
  el.setAttribute("stroke-width", String(Math.max(0.5, toBasePx(sh.line?.width ?? 12700)) || defaultWidth));
  if (sh.line?.alpha !== undefined) el.setAttribute("stroke-opacity", String(sh.line.alpha));
  const dash = dashArrayOf(sh.line?.dash);
  if (dash) el.setAttribute("stroke-dasharray", dash);
}

function buildGradientDefs(defs: SVGDefsElement, fill: Extract<SlidesShape["fill"], { kind: "grad" }>): string {
  const gid = nextId("stg-grad");
  const lg = svgEl("linearGradient");
  lg.setAttribute("id", gid);
  const deg = (((fill.angle + 90) % 360) * Math.PI) / 180;
  const x1 = 50 - Math.cos(deg) * 50;
  const y1 = 50 - Math.sin(deg) * 50;
  lg.setAttribute("x1", `${x1.toFixed(1)}%`);
  lg.setAttribute("y1", `${y1.toFixed(1)}%`);
  lg.setAttribute("x2", `${(100 - x1).toFixed(1)}%`);
  lg.setAttribute("y2", `${(100 - y1).toFixed(1)}%`);
  for (const s of fill.stops) {
    const st = svgEl("stop");
    st.setAttribute("offset", `${Math.round(s.pos * 100)}%`);
    st.setAttribute("stop-color", s.color);
    if (s.alpha !== undefined) st.setAttribute("stop-opacity", String(s.alpha));
    lg.append(st);
  }
  defs.append(lg);
  return `url(#${gid})`;
}

function makeArrowMarker(
  defs: SVGDefsElement,
  type: string | undefined,
  color: string,
  flip: boolean,
): string | undefined {
  if (!type || type === "none") return undefined;
  const id = nextId("stg-arrow");
  const m = svgEl("marker");
  m.setAttribute("id", id);
  m.setAttribute("markerWidth", "10");
  m.setAttribute("markerHeight", "10");
  m.setAttribute("refX", flip ? "1" : "9");
  m.setAttribute("refY", "5");
  m.setAttribute("orient", "auto");
  m.setAttribute("markerUnits", "userSpaceOnUse");
  if (type === "oval") {
    const c = svgEl("circle");
    c.setAttribute("cx", "5");
    c.setAttribute("cy", "5");
    c.setAttribute("r", "4");
    c.setAttribute("fill", color);
    m.append(c);
  } else if (type === "stealth" || type === "triangle" || type === "arrow") {
    const p = svgEl("path");
    p.setAttribute("d", flip ? "M 0 0.5 L 9 5 L 0 9.5 Z" : "M 9 0.5 L 0 5 L 9 9.5 Z");
    p.setAttribute("fill", color);
    m.append(p);
  } else {
    const p = svgEl("path");
    p.setAttribute("d", flip ? "M 1 1 L 9 5 L 1 9" : "M 8 1 L 0 5 L 8 9");
    p.setAttribute("fill", "none");
    p.setAttribute("stroke", color);
    p.setAttribute("stroke-width", "1.6");
    m.append(p);
  }
  defs.append(m);
  return `url(#${id})`;
}

function applyMarkers(el: SVGElement, line: SlidesShape["line"], defs: SVGDefsElement): void {
  if (!line) return;
  const color = line.color ?? "#333333";
  if (line.headEnd && line.headEnd !== "none") {
    const ref = makeArrowMarker(defs, line.headEnd, color, false);
    if (ref) el.setAttribute("marker-start", ref);
  }
  if (line.tailEnd && line.tailEnd !== "none") {
    const ref = makeArrowMarker(defs, line.tailEnd, color, true);
    if (ref) el.setAttribute("marker-end", ref);
  }
}

function buildLineSvg(sh: SlidesShape, w: number, h: number, svg: SVGSVGElement, defs: SVGDefsElement): void {
  const x1 = sh.flipH ? w : 0;
  const y1 = sh.flipV ? h : 0;
  const x2 = sh.flipH ? 0 : w;
  const y2 = sh.flipV ? 0 : h;
  const ln = svgEl("line");
  ln.setAttribute("x1", String(x1));
  ln.setAttribute("y1", String(y1));
  ln.setAttribute("x2", String(x2));
  ln.setAttribute("y2", String(y2));
  applyStroke(ln, { ...sh, line: sh.line ?? { color: "#7f7f7f", width: 9525 } });
  applyMarkers(ln, sh.line, defs);
  svg.append(defs, ln);
}

function fillAttrsOf(sh: SlidesShape, defs: SVGDefsElement): { fill: string; opacity?: string } {
  const f = sh.fill;
  if (!f || f.kind === "none") return { fill: "none" };
  if (f.kind === "solid") return { fill: f.color, opacity: f.alpha !== undefined ? String(f.alpha) : undefined };
  if (f.kind === "grad") return { fill: f.stops.length ? buildGradientDefs(defs, f) : "none" };
  if (f.kind === "blip" && f.alpha !== undefined) return { fill: "none", opacity: String(f.alpha) };
  return { fill: alphaColor("#cccccc", 0.4) };
}

function makeBaseSvg(w: number, h: number): { svg: SVGSVGElement; defs: SVGDefsElement } {
  const svg = svgEl("svg");
  svg.setAttribute("viewBox", `0 0 ${w.toFixed(2)} ${h.toFixed(2)}`);
  svg.setAttribute("width", "100%");
  svg.setAttribute("height", "100%");
  svg.style.cssText = "position:absolute;left:0;top:0;overflow:visible;pointer-events:none";
  return { svg, defs: svgEl("defs") };
}

function buildPresetLine(sh: SlidesShape, w: number, h: number, svg: SVGSVGElement, defs: SVGDefsElement): void {
  const ln = svgEl("line");
  ln.setAttribute("x1", sh.flipH ? String(w) : "0");
  ln.setAttribute("y1", sh.flipV ? String(h) : "0");
  ln.setAttribute("x2", sh.flipH ? "0" : String(w));
  ln.setAttribute("y2", sh.flipV ? "0" : String(h));
  applyStroke(ln, sh, 1.25);
  applyMarkers(ln, sh.line, defs);
  svg.append(defs, ln);
}

function buildCustomPath(sh: SlidesShape, w: number, h: number, svg: SVGSVGElement, defs: SVGDefsElement): void {
  const path = svgEl("path");
  path.setAttribute("d", sh.custPath!);
  path.setAttribute("transform", `scale(${(w / sh.custPathW!).toFixed(5)} ${(h / sh.custPathH!).toFixed(5)})`);
  const fa = fillAttrsOf(sh, defs);
  path.setAttribute("fill", fa.fill);
  if (fa.opacity) path.setAttribute("fill-opacity", fa.opacity);
  if (sh.line?.color) {
    const sx = sh.custPathW ? w / sh.custPathW : 1;
    const sy = sh.custPathH ? h / sh.custPathH : 1;
    path.setAttribute("stroke", sh.line.color);
    path.setAttribute(
      "stroke-width",
      String(Math.max(0.5, toBasePx(sh.line.width ?? 12700)) / Math.max(0.01, (sx + sy) / 2)),
    );
  } else {
    path.setAttribute("stroke", "none");
  }
  svg.append(defs, path);
}

function buildPrstShape(sh: SlidesShape, w: number, h: number, svg: SVGSVGElement, defs: SVGDefsElement): void {
  const path = svgEl("path");
  path.setAttribute("d", presetPath({ geom: sh.geom, w, h, adj: sh.adj }));
  const fa = fillAttrsOf(sh, defs);
  path.setAttribute("fill", fa.fill);
  if (fa.opacity) path.setAttribute("fill-opacity", fa.opacity);
  if (sh.line?.color) {
    applyStroke(path, sh);
    applyMarkers(path, sh.line, defs);
  } else {
    path.setAttribute("stroke", "none");
  }
  svg.append(defs, path);
}

export function buildVectorLayer(sh: SlidesShape): SVGSVGElement | null {
  const isLineKind = sh.kind === "line";
  if (sh.kind !== "shape" && !isLineKind) return null;
  if (!sh.fill && !sh.line && sh.custPath === undefined) return null;

  const w = Math.max(1, toBasePx(sh.w));
  const h = Math.max(1, toBasePx(sh.h));
  const { svg, defs } = makeBaseSvg(w, h);

  if (isLineKind) {
    buildLineSvg(sh, w, h, svg, defs);
    return svg;
  }
  if (sh.geom === "line" || sh.geom === "straightConnector1") {
    buildPresetLine(sh, w, h, svg, defs);
    return svg;
  }
  if (sh.custPath && sh.custPathW && sh.custPathH) {
    buildCustomPath(sh, w, h, svg, defs);
    return svg;
  }
  buildPrstShape(sh, w, h, svg, defs);
  return svg;
}
