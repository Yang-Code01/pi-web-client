/**
 * OOXML 几何解析（D658）：`prstGeom` 预设与 `custGeom` 自定义路径（SVG path，按 viewBox 缩放）。
 * 从 `ooxml-common.ts` 拆出（那个文件已顶到 800 行上限）。
 */
import { children, child, localName, type XmlNode } from "./xmltree.ts";
import { defNum, defStr } from "./coerce.ts";

function ptsOf(el: XmlNode): [number, number][] {
  return children(el, "pt").map((p) => [defNum(p.attrs.x, 0), defNum(p.attrs.y, 0)]);
}

interface PathState {
  cx: number;
  cy: number;
}

function moveOp(pts: [number, number][], st: PathState): string {
  st.cx = pts[0]?.[0] ?? 0;
  st.cy = pts[0]?.[1] ?? 0;
  return `M ${st.cx} ${st.cy} `;
}

function lineOp(pts: [number, number][], st: PathState): string {
  st.cx = pts[0]?.[0] ?? st.cx;
  st.cy = pts[0]?.[1] ?? st.cy;
  return `L ${st.cx} ${st.cy} `;
}

function cubicOp(pts: [number, number][], st: PathState): string {
  if (pts.length < 3) return "";
  st.cx = pts[2][0];
  st.cy = pts[2][1];
  return `C ${pts[0][0]} ${pts[0][1]} ${pts[1][0]} ${pts[1][1]} ${st.cx} ${st.cy} `;
}

function quadOp(pts: [number, number][], st: PathState): string {
  if (pts.length < 2) return "";
  const sx0 = st.cx;
  const sy0 = st.cy;
  const c1x = sx0 + (2 / 3) * (pts[0][0] - sx0);
  const c1y = sy0 + (2 / 3) * (pts[0][1] - sy0);
  const c2x = pts[1][0] + (2 / 3) * (pts[0][0] - pts[1][0]);
  const c2y = pts[1][1] + (2 / 3) * (pts[0][1] - pts[1][1]);
  st.cx = pts[1][0];
  st.cy = pts[1][1];
  const r = (n: number) => Math.round(n * 10) / 10;
  return `C ${r(c1x)} ${r(c1y)} ${r(c2x)} ${r(c2y)} ${r(st.cx)} ${r(st.cy)} `;
}

function arcOp(el: XmlNode, st: PathState): string {
  const wR = defNum(el.attrs.wR, 1000);
  const hR = defNum(el.attrs.hR, 1000);
  const a0 = (defNum(el.attrs.stAng, 0) / 60000) * (Math.PI / 180);
  const sw = (defNum(el.attrs.swAng, 0) / 60000) * (Math.PI / 180);
  const cx0 = st.cx - Math.cos(a0) * wR;
  const cy0 = st.cy - Math.sin(a0) * hR;
  const am = a0 + sw / 2;
  const a1 = a0 + sw;
  const ex = cx0 + Math.cos(a1) * wR;
  const ey = cy0 + Math.sin(a1) * hR;
  const mx = cx0 + Math.cos(am) * wR;
  const my = cy0 + Math.sin(am) * hR;
  const q1x = 2 * mx - (st.cx + ex) / 2;
  const q1y = 2 * my - (st.cy + ey) / 2;
  st.cx = ex;
  st.cy = ey;
  const r = (n: number) => Math.round(n * 10) / 10;
  return `Q ${r(q1x)} ${r(q1y)} ${r(ex)} ${r(ey)} `;
}

function pathOp(tag: string, el: XmlNode, st: PathState): string {
  const pts = ptsOf(el);
  const map: Record<string, () => string> = {
    moveTo: () => moveOp(pts, st),
    lnTo: () => lineOp(pts, st),
    cubicBezTo: () => cubicOp(pts, st),
    quadBezTo: () => quadOp(pts, st),
    arcTo: () => arcOp(el, st),
    close: () => "Z ",
  };
  return map[tag]?.() ?? "";
}

function convertOnePath(p: XmlNode, budget: { left: number }): string {
  const st: PathState = { cx: 0, cy: 0 };
  let d = "";
  for (const k of p.kids) {
    if (typeof k === "string" || budget.left <= 0) continue;
    budget.left--;
    d += pathOp(localName(k.tag), k, st);
  }
  return d.trim();
}

export interface GeomInfo {
  geom?: string;
  adj?: Record<string, number>;
  custPath?: string;
  custPathW?: number;
  custPathH?: number;
}

export function parseGeom(spPr: XmlNode | undefined): GeomInfo {
  if (!spPr) return {};
  const prst = child(spPr, "prstGeom");
  if (prst) {
    const adj: Record<string, number> = {};
    for (const gd of children(child(prst, "avLst"), "gd")) {
      const fmla = defStr(gd.attrs.fmla);
      if (gd.attrs.name && fmla.startsWith("val ")) {
        const n = Number(fmla.slice(4).trim());
        if (Number.isFinite(n)) adj[gd.attrs.name] = n;
      }
    }
    return { geom: defStr(prst.attrs.prst, "rect"), adj: Object.keys(adj).length ? adj : undefined };
  }
  const cust = child(spPr, "custGeom");
  if (cust) {
    const paths = children(child(cust, "pathLst"), "path");
    const baseW = defNum(paths[0]?.attrs.w, 1) || 1;
    const baseH = defNum(paths[0]?.attrs.h, 1) || 1;
    const budget = { left: 4000 };
    const d = paths
      .map((p) => convertOnePath(p, budget))
      .filter(Boolean)
      .join(" ");
    return d ? { custPath: d, custPathW: baseW, custPathH: baseH } : { geom: "rect" };
  }
  return { geom: "rect" };
}

export function shapeStyleRef(sp: XmlNode): XmlNode | undefined {
  return child(sp, "style");
}
