/**
 * OOXML（.pptx）→ 渲染中间模型。对齐 WPS pptxrw.dll 的 Part 体系（取证见
 * .scratch/wps-ppt-preview/PLAN.md 与 evidence/）：presentation →
 * slideMaster/slideLayout/slide/theme + rels 图；第一阶段只取「放映要画的东西」：
 * 页面尺寸、形状（几何/填充/描边/旋转）、文本（段/ run/ 主题色）、图片（裁剪/旋转）、转场。
 *
 * 取的（第一阶段）：页面尺寸、形状（几何/填充/描边/旋转）、文本（段/ run/ 主题色）、图片（裁剪/旋转）、
 * 转场、表格、占位符几何继承（版式/母版）。
 *
 * 不取的（WPS 差异记录在差分校准清单）：图表、动画、SmartArt、GvmlFile（WMF/VMF）。
 */
import { readZip, textOf } from "./zip.ts";
import { chartOf, type ChartModel } from "./chart.ts";

export interface Color {
  rgb?: string;
  scheme?: string;
  alpha?: number;
  /** 主题色深浅变体（0..1）：lumMod/lumOff/tint/shade，不读就丢层次。 */
  lumMod?: number;
  lumOff?: number;
  tint?: number;
  shade?: number;
}
export interface FillStop {
  pos: number;
  color: Color;
}
export interface Fill {
  kind: "none" | "solid" | "grad" | "image";
  color?: Color;
  stops?: FillStop[];
  ang?: number;
  /** kind==="image"：图片背景（blipFill 解出的字节，形状图片填充不在此列）。 */
  blob?: Uint8Array;
}
export interface Ln {
  w?: number;
  color?: Color;
  none?: boolean;
}
export interface Run {
  t: string;
  sz?: number;
  b?: boolean;
  i?: boolean;
  color?: Color;
  font?: string;
}
export interface Para {
  align?: string;
  lvl?: number;
  bullet?: string | null;
  runs: Run[];
}
export interface Xfrm {
  x: number;
  y: number;
  w: number;
  h: number;
  rot?: number;
  flipH?: boolean;
  flipV?: boolean;
  /** 组内子坐标空间（a:chOff / a:chExt）：子形状坐标要经 off + (child - chOff) * ext/chExt 映射。 */
  chX?: number;
  chY?: number;
  chW?: number;
  chH?: number;
}
export interface SrcRect {
  l: number;
  t: number;
  r: number;
  b: number;
}

export interface BodyPr {
  wrap?: string;
  anchor?: string;
  lIns?: number;
  tIns?: number;
  rIns?: number;
  bIns?: number;
}

export type Shape =
  | {
      kind: "sp";
      id: number;
      name: string;
      xfrm: Xfrm;
      prst: string;
      adj: Record<string, number>;
      fill: Fill;
      ln: Ln;
      paras: Para[];
      body?: BodyPr;
    }
  | { kind: "pic"; id: number; name: string; xfrm: Xfrm; blob: Uint8Array | null; src?: SrcRect }
  | { kind: "grp"; id: number; name: string; xfrm: Xfrm; children: Shape[]; flat?: boolean }
  | {
      kind: "tbl";
      id: number;
      name: string;
      xfrm: Xfrm;
      cols: number[];
      rows: { h: number; cells: { paras: Para[]; fill: Fill; span: number }[] }[];
    }
  | { kind: "chart"; id: number; name: string; xfrm: Xfrm; chart: ChartModel };

export interface Slide {
  shapes: Shape[];
  transition?: { type: string; spd?: string; dir?: string };
  bg?: Fill;
  /** 解析期算好的有效 clrMap（幻灯片 clrMapOvr > 版式 clrMapOvr > 母版 clrMap）；无则走渲染器默认别名。 */
  clrMap?: Record<string, string>;
}
export interface Theme {
  colors: Map<string, Color>;
  majorFont: string;
  minorFont: string;
}
export interface Deck {
  cx: number;
  cy: number;
  slides: Slide[];
  theme: Theme;
  /** 当前页的有效 clrMap：渲染调用链只带 deck，drawSlide 同步绘制每页前写入，resolveColor 读。 */
  clrMap?: Record<string, string>;
}

const A = "http://schemas.openxmlformats.org/drawingml/2006/main";
const P = "http://schemas.openxmlformats.org/presentationml/2006/main";
const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

function xml(text: string): Document {
  return new DOMParser().parseFromString(text, "application/xml");
}

function resolvePart(dir: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1); // OPC 包内绝对路径
  const segs = (dir + target).split("/");
  const stack: string[] = [];
  for (const s of segs) {
    if (!s || s === ".") continue;
    if (s === "..") stack.pop();
    else stack.push(s);
  }
  return stack.join("/");
}

/** rels 部件 → {id, type, target}；relsOf 与版式/母版查找共用。 */
function relsTyped(zip: Map<string, Uint8Array>, part: string): { id: string; type: string; target: string }[] {
  const dir = part.slice(0, part.lastIndexOf("/") + 1);
  const name = part.slice(part.lastIndexOf("/") + 1);
  const doc = xml(textOf(zip, dir + "_rels/" + name + ".rels"));
  const out: { id: string; type: string; target: string }[] = [];
  for (const rel of Array.from(doc.getElementsByTagName("Relationship"))) {
    if (rel.getAttribute("TargetMode") === "External") continue;
    out.push({
      id: rel.getAttribute("Id") ?? "",
      type: rel.getAttribute("Type") ?? "",
      target: resolvePart(dir, rel.getAttribute("Target") ?? ""),
    });
  }
  return out;
}

function partByType(zip: Map<string, Uint8Array>, part: string, typeEnd: string): string | undefined {
  return relsTyped(zip, part).find((r) => r.type.endsWith(typeEnd))?.target;
}

/** rels 部件 → rId → 解析后的绝对 part 名。 */
function relsOf(zip: Map<string, Uint8Array>, part: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of relsTyped(zip, part)) out.set(r.id, r.target);
  return out;
}

/** 占位符几何继承：slide 里的占位符常常不自带 a:xfrm（默认版式的标题/正文就是），
 *  不继承版式/母版就得到 0×0 框，文字被钳成竖排堆角落。 */
interface PhBox {
  /** 原始属性值：未写就是 null。slide 侧也常省略 type/idx，两侧都 null 才按 type 匹配得上；
   *  记默认值（"obj"/"0"）反而永远匹配不上。 */
  type: string | null;
  idx: string | null;
  x: Xfrm;
}

function phBoxesOfDoc(doc: Document): PhBox[] {
  const out: PhBox[] = [];
  for (const sp of Array.from(doc.getElementsByTagNameNS(P, "sp"))) {
    const ph = sp.getElementsByTagNameNS(P, "ph")[0];
    if (!ph) continue;
    const spPr = Array.from(sp.children).find((el) => el.localName === "spPr") ?? null;
    if (!spPr?.getElementsByTagNameNS(A, "xfrm").length) continue;
    out.push({ type: ph.getAttribute("type"), idx: ph.getAttribute("idx"), x: xfrmOf(spPr) });
  }
  return out;
}

function inheritPh(boxes: PhBox[], ph: Element): Xfrm | undefined {
  const type = ph.getAttribute("type");
  const idx = ph.getAttribute("idx") ?? "0";
  // 与字号继承同套 ctrTitle→title、subTitle→body 族映射：版式没 xfrm 回落到母版时才匹配得到
  const fam = type === null ? "body" : (PH_FAM[type] ?? type);
  // 先按 idx 相等匹配（两侧都写或都不写 type 时 null===null 也算相等），再按「版式未写 idx」的 type/fam 兜底
  const hit =
    boxes.find((b) => b.idx === idx && (b.type === type || b.type === fam)) ??
    boxes.find((b) => b.idx === null && (b.type === type || b.type === fam));
  return hit?.x;
}

function colorOf(el: Element | null): Color | undefined {
  if (!el) return undefined;
  const srgb = el.getElementsByTagNameNS(A, "srgbClr")[0];
  if (srgb) return { rgb: srgb.getAttribute("val") ?? undefined, alpha: alphaOf(srgb), ...modsOf(srgb) };
  const scheme = el.getElementsByTagNameNS(A, "schemeClr")[0];
  if (scheme) return { scheme: scheme.getAttribute("val") ?? undefined, alpha: alphaOf(scheme), ...modsOf(scheme) };
  const sys = el.getElementsByTagNameNS(A, "sysClr")[0];
  if (sys) return { rgb: sys.getAttribute("lastClr") ?? undefined, alpha: alphaOf(sys), ...modsOf(sys) };
  return undefined;
}

/** lumMod/lumOff/tint/shade 变体（比例 0..1），没有就当 1/0。 */
function modsOf(el: Element): Pick<Color, "lumMod" | "lumOff" | "tint" | "shade"> {
  const g = (t: string): number | undefined => {
    const v = el.getElementsByTagNameNS(A, t)[0]?.getAttribute("val");
    return v ? Number(v) / 100000 : undefined;
  };
  return { lumMod: g("lumMod"), lumOff: g("lumOff"), tint: g("tint"), shade: g("shade") };
}

/** 版式/母版 p:bg 回退用；bgRef（主题背景引用）也读；拿不到东西返回 undefined，别挡住上级回退。 */
function bgOf(doc: Document, zip?: Map<string, Uint8Array>, rels?: Map<string, string>): Fill | undefined {
  const bg = doc.getElementsByTagNameNS(P, "bg")[0];
  if (!bg) return undefined;
  const bgPr = bg.getElementsByTagNameNS(P, "bgPr")[0];
  if (bgPr) {
    // 图片背景：fillOf 对 blipFill 一律 none（形状图片填充另说），这里单独认并解出图片字节；
    // 不认就丢背景回落到母版或白底，「深色背景图配白字」的模板会变白底白字
    const rid = bgPr.getElementsByTagNameNS(A, "blip")[0]?.getAttributeNS(R, "embed");
    const blob = rid && rels ? zip?.get(rels.get(rid) ?? "") : undefined;
    if (blob) return { kind: "image", blob };
    const f = fillOf(bgPr);
    return f.kind === "none" ? undefined : f;
  }
  const c = colorOf(bg.getElementsByTagNameNS(P, "bgRef")[0] ?? null);
  return c ? { kind: "solid", color: c } : undefined;
}

/** 占位符文本继承（一阶段近似）：母版 txStyles / 版式 lstStyle 的 lvl1 defRPr sz/color。 */
function textSzBoxes(doc: Document, master: boolean): TextSz[] {
  const out: TextSz[] = [];
  const szOf = (el: Element | undefined): number => {
    const v = el?.getElementsByTagNameNS(A, "lvl1pPr")[0]?.getElementsByTagNameNS(A, "defRPr")[0]?.getAttribute("sz");
    return v ? Number(v) / 100 : 0;
  };
  const clrOf = (el: Element | undefined): Color | undefined => {
    const d = el?.getElementsByTagNameNS(A, "lvl1pPr")[0]?.getElementsByTagNameNS(A, "defRPr")[0];
    return d ? colorOf(d) : undefined;
  };
  if (master) {
    for (const style of Array.from(doc.getElementsByTagNameNS(P, "txStyles")[0]?.children ?? [])) {
      if (style.namespaceURI !== P) continue;
      out.push({
        type: style.localName.replace(/Style$/, ""),
        sz: szOf(style),
        color: clrOf(style),
      });
    }
  } else {
    for (const sp of Array.from(doc.getElementsByTagNameNS(P, "sp"))) {
      const ph = sp.getElementsByTagNameNS(P, "ph")[0];
      if (!ph) continue;
      const l1 = sp.getElementsByTagNameNS(A, "lstStyle")[0];
      out.push({
        // 版式里省略 type 的正文占位符记 body 族，与幻灯片侧同族匹配（记 obj 永远匹不到）
        type: ph.getAttribute("type") ?? "body",
        idx: ph.getAttribute("idx") ?? undefined,
        sz: szOf(l1),
        color: clrOf(l1),
      });
    }
  }
  return out.filter((b) => b.sz > 0 || b.color !== undefined);
}

/** 占位符 type → 母版 txStyles 族名。 */
const PH_FAM: Record<string, string> = { ctrTitle: "title", subTitle: "body" };

/** 占位符文本字号/字色继承：按属性分别沿版式→母版合并，谁先定义谁说了算。
 *  只取第一个匹配项会让「版式只写 sz」遮住母版字色、「只写 color」遮住母版字号。 */
function inheritTextSz(boxes: TextSz[], ph: Element): { sz?: number; color?: Color } | undefined {
  const type = ph.getAttribute("type");
  const idx = ph.getAttribute("idx") ?? "0";
  // 默认「标题和内容」版式的正文占位符只写 idx 不写 type：落 body 族
  const fam = type === null ? "body" : (PH_FAM[type] ?? type);
  // 命中集 = 原「先族内按 idx，再族」两档的并集（boxes 序即版式先于母版）；全空才落 other
  const hits = boxes.filter((b) => (b.idx === idx || b.idx === undefined) && (b.type === type || b.type === fam));
  const out: { sz?: number; color?: Color } = {};
  for (const b of hits.length ? hits : boxes.filter((b) => b.type === "other")) {
    if (out.sz === undefined && b.sz > 0) out.sz = b.sz;
    if (out.color === undefined && b.color !== undefined) out.color = b.color;
  }
  return out.sz !== undefined || out.color !== undefined ? out : undefined;
}

/** <a:alpha val="12000"> = 12%；没有就当不透明。 */
function alphaOf(el: Element): number | undefined {
  const a = el.getElementsByTagNameNS(A, "alpha")[0];
  return a ? Number(a.getAttribute("val") ?? 100000) / 100000 : undefined;
}

function fillOf(spPr: Element | null): Fill {
  if (!spPr) return { kind: "none" };
  // 只看 spPr 的直接子：getElementsByTagNameNS 是深度优先，<a:ln> 里的 solidFill 会漏进来把描边画成色带。
  for (const el of Array.from(spPr.children)) {
    const tag = el.localName;
    if (tag === "noFill") return { kind: "none" };
    if (tag === "solidFill") return { kind: "solid", color: colorOf(el) };
    if (tag === "gradFill") return gradFillOf(el);
    if (tag === "blipFill" || tag === "pattFill") return { kind: "none" };
  }
  return { kind: "none" };
}

function gradFillOf(el: Element): Fill {
  const stops: FillStop[] = [];
  for (const gs of Array.from(el.getElementsByTagNameNS(A, "gs"))) {
    stops.push({ pos: Number(gs.getAttribute("pos") ?? 0) / 100000, color: colorOf(gs) ?? { rgb: "000000" } });
  }
  const lin = el.getElementsByTagNameNS(A, "lin")[0];
  return { kind: "grad", stops, ang: lin ? Number(lin.getAttribute("ang") ?? 0) / 60000 : 0 };
}

function lnOf(spPr: Element | null): Ln {
  const ln = spPr?.getElementsByTagNameNS(A, "ln")[0];
  if (!ln) return { none: true };
  if (ln.getElementsByTagNameNS(A, "noFill").length) return { none: true };
  return { w: ln.getAttribute("w") ? Number(ln.getAttribute("w")) : undefined, color: colorOf(ln) };
}

function numAttr(xf: Element | undefined, tag: string, attr: string): number {
  const el = xf?.getElementsByTagNameNS(A, tag)[0];
  return Number(el?.getAttribute(attr) ?? 0);
}

function xfrmOf(spPr: Element | null): Xfrm {
  const xf = spPr?.getElementsByTagNameNS(A, "xfrm")[0];
  if (!xf) return { x: 0, y: 0, w: 0, h: 0 };
  const rot = xf.getAttribute("rot");
  return {
    x: numAttr(xf, "off", "x"),
    y: numAttr(xf, "off", "y"),
    w: numAttr(xf, "ext", "cx"),
    h: numAttr(xf, "ext", "cy"),
    rot: rot ? Number(rot) / 60000 : undefined,
    flipH: xf.getAttribute("flipH") === "1",
    flipV: xf.getAttribute("flipV") === "1",
    chX: numAttr(xf, "chOff", "x") || undefined,
    chY: numAttr(xf, "chOff", "y") || undefined,
    chW: numAttr(xf, "chExt", "cx") || undefined,
    chH: numAttr(xf, "chExt", "cy") || undefined,
  };
}

/** graphicFrame 的 xfrm 在 p: 命名空间（表格/图表共用）。 */
function gfXfrm(el: Element): Xfrm {
  const xf = el.getElementsByTagNameNS(P, "xfrm")[0];
  if (!xf) return { x: 0, y: 0, w: 0, h: 0 };
  return {
    x: numAttr(xf, "off", "x"),
    y: numAttr(xf, "off", "y"),
    w: numAttr(xf, "ext", "cx"),
    h: numAttr(xf, "ext", "cy"),
  };
}

/** 表格：gridCol 宽 + 每行高 + 每格文本/填充；gridSpan 累加宽，rowSpan 不支持（差异记清单）。 */
/** PowerPoint 内置表格样式 Medium Style 2 – Accent 1（新建表格的默认样式）。tableStyles.xml 没登记它时，
 *  WPS 仍按内置定义画：表头 accent1 实底 + 白粗字，数据行 accent1 tint 20%、奇数行 40% 隔行。 */
const MEDIUM2_ACCENT1 = "{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}";

type TblRows = Extract<Shape, { kind: "tbl" }>["rows"];

/** 按内置样式补表头/隔行底色与表头字色；单元格自己写的填充与字色优先，不覆盖。 */
function applyBuiltinTblStyle(rows: TblRows, firstRow: boolean, bandRow: boolean): void {
  let body = 0;
  rows.forEach((row, ri) => {
    const header = firstRow && ri === 0;
    const band = !header && bandRow && body++ % 2 === 0;
    for (const cell of row.cells) {
      if (cell.fill.kind === "none") {
        const color = header ? { scheme: "accent1" } : { scheme: "accent1", tint: band ? 0.4 : 0.2 };
        cell.fill = { kind: "solid", color };
      }
      if (!header) continue;
      for (const p of cell.paras)
        for (const r of p.runs) {
          r.color ??= { scheme: "lt1" };
          r.b ??= true;
        }
    }
  });
}

function parseTbl(child: Element): Shape | null {
  // graphicData 在 drawingml 命名空间（<a:graphic><a:graphicData>）；presentationml 的在真实 pptx 里不存在
  const gf = child.getElementsByTagNameNS(A, "graphicData")[0]?.getElementsByTagNameNS(A, "tbl")[0];
  const idEl = child.getElementsByTagNameNS(P, "cNvPr")[0];
  if (!gf) return null;
  const cols = Array.from(gf.getElementsByTagNameNS(A, "gridCol")).map((c) => Number(c.getAttribute("w") ?? 0));
  const rows: TblRows = Array.from(gf.getElementsByTagNameNS(A, "tr")).map((tr) => ({
    h: Number(tr.getAttribute("h") ?? 0),
    cells: Array.from(tr.getElementsByTagNameNS(A, "tc"))
      .filter((tc) => tc.getAttribute("hMerge") !== "1") // gridSpan 起始格后的占位格，列宽已计过，再收就错位
      .map((tc) => ({
        paras: parasOf(tc.getElementsByTagNameNS(A, "txBody")[0]),
        fill: fillOf(tc.getElementsByTagNameNS(A, "tcPr")[0]),
        span: Number(tc.getAttribute("gridSpan") ?? 1),
      })),
  }));
  const tblPr = gf.getElementsByTagNameNS(A, "tblPr")[0];
  if (tblPr?.getElementsByTagNameNS(A, "tableStyleId")[0]?.textContent === MEDIUM2_ACCENT1) {
    applyBuiltinTblStyle(rows, tblPr.getAttribute("firstRow") === "1", tblPr.getAttribute("bandRow") === "1");
  }
  return {
    kind: "tbl",
    id: Number(idEl?.getAttribute("id") ?? 0),
    name: idEl?.getAttribute("name") ?? "",
    xfrm: gfXfrm(child),
    cols,
    rows,
  };
}

const C = "http://schemas.openxmlformats.org/drawingml/2006/chart";

/** graphicFrame 里的图表：c:chart r:id → 图表部件 XML → 中间模型；解析不出就返回 null（不画）。 */
function parseChartFrame(child: Element, rels: Map<string, string>, zip: Map<string, Uint8Array>): Shape | null {
  const ref = child.getElementsByTagNameNS(C, "chart")[0];
  const target = rels.get(ref?.getAttributeNS(R, "id") ?? "");
  if (!target || !zip.has(target)) return null;
  const chart = chartOf(xml(textOf(zip, target)));
  if (!chart) return null;
  const idEl = child.getElementsByTagNameNS(P, "cNvPr")[0];
  return {
    kind: "chart",
    id: Number(idEl?.getAttribute("id") ?? 0),
    name: idEl?.getAttribute("name") ?? "",
    xfrm: gfXfrm(child),
    chart,
  };
}

function pPrOf(pPr: Element | null): { align?: string; lvl?: number; bullet?: string | null } {
  if (!pPr) return {};
  let bullet: string | null | undefined;
  const buChar = pPr.getElementsByTagNameNS(A, "buChar")[0];
  if (buChar) bullet = buChar.getAttribute("char") ?? "•";
  else if (pPr.getElementsByTagNameNS(A, "buNone").length) bullet = null;
  return {
    align: pPr.getAttribute("algn") ?? undefined,
    lvl: pPr.getAttribute("lvl") ? Number(pPr.getAttribute("lvl")) : undefined,
    bullet,
  };
}

function runOf(el: Element): Run | null {
  const rPr = el.getElementsByTagNameNS(A, "rPr")[0];
  const t = el.getElementsByTagNameNS(A, "t")[0]?.textContent ?? "";
  if (!t) return null;
  return {
    t,
    sz: rPr?.getAttribute("sz") ? Number(rPr.getAttribute("sz")) / 100 : undefined,
    b: rPr?.getAttribute("b") === "1",
    i: rPr?.getAttribute("i") === "1",
    color: colorOf(rPr?.getElementsByTagNameNS(A, "solidFill")[0] ?? null),
    font: rPr?.getElementsByTagNameNS(A, "latin")[0]?.getAttribute("typeface") ?? undefined,
  };
}

function runsOf(p: Element): Run[] {
  const out: Run[] = [];
  // 按文档序扫直接子：a:r 文本、a:fld 字段（页码/日期）、a:br 软换行；只收 a:r 会把 br 两侧粘成一行、字段整个丢。
  for (const el of Array.from(p.children)) {
    if (el.localName === "br") out.push({ t: "\n" });
    else if (el.localName === "r" || el.localName === "fld") {
      const r = runOf(el);
      if (r) out.push(r);
    }
  }
  return out;
}

function parasOf(txBody: Element | null): Para[] {
  const out: Para[] = [];
  if (!txBody) return out;
  for (const p of Array.from(txBody.getElementsByTagNameNS(A, "p"))) {
    out.push({ ...pPrOf(p.getElementsByTagNameNS(A, "pPr")[0]), runs: runsOf(p) });
  }
  return out;
}

function adjOf(geom: Element | undefined): Record<string, number> {
  const adj: Record<string, number> = {};
  for (const gd of Array.from(geom?.getElementsByTagNameNS(A, "gd") ?? [])) {
    const m = /val\s+(\d+)/.exec(gd.getAttribute("fmla") ?? "");
    if (m) adj[gd.getAttribute("name") ?? ""] = Number(m[1]) / 1000;
  }
  return adj;
}

/** sp/pic 共用：自带 xfrm 用自带的；占位符缺自带时走版式/母版继承。 */
function shapeXfrm(spPr: Element | null, ph: Element | undefined, inherit: (ph: Element) => Xfrm | undefined): Xfrm {
  if (!ph) return xfrmOf(spPr);
  const hasXf = Boolean(spPr?.getElementsByTagNameNS(A, "xfrm").length);
  return hasXf ? xfrmOf(spPr) : (inherit(ph) ?? xfrmOf(spPr));
}

interface TextSz {
  type: string;
  idx?: string;
  sz: number;
  /** txStyles/lstStyle defRPr 的默认字色：深色模板靠这里给白字，不继承就黑底黑字 */
  color?: Color;
}

/** 占位符字号/字色 + p:style fontRef 回填：不写 sz/color 的 run 拿继承值。 */
function tunePhText(
  paras: Para[],
  ph: Element | undefined,
  textSz: TextSz[],
  ref: { font?: string; color?: Color },
): void {
  const tsz = ph ? inheritTextSz(textSz, ph) : undefined;
  for (const p of paras) {
    for (const r of p.runs) {
      if (tsz !== undefined) {
        if (tsz.sz !== undefined && tsz.sz > 0) r.sz ??= tsz.sz;
        if (tsz.color !== undefined) r.color ??= tsz.color;
      }
      if (ref.font !== undefined) r.font ??= ref.font;
      // fontRef 的子元素是颜色时回填默认字色：蓝底形状上的白字不再按黑色画
      if (ref.color !== undefined) r.color ??= ref.color;
    }
  }
}

/** p:style 的字体/默认字色兑底：fontRef 的子元素可能是 latin（字族）也可能是颜色。 */
function styleText(st: Element | undefined): { font?: string; color?: Color } {
  const fr = st?.getElementsByTagNameNS(A, "fontRef")[0];
  if (!fr) return {};
  return { font: fr.getElementsByTagNameNS(A, "latin")[0]?.getAttribute("typeface") ?? undefined, color: colorOf(fr) };
}

/** p:style 的 fillRef/lnRef 兑底填充/描边（直接插入的默认形状靠它上色）。 */
function styleRefs(st: Element | undefined): { fill: Fill; ln: Ln } {
  const fillRef = st?.getElementsByTagNameNS(A, "fillRef")[0];
  const lnRef = st?.getElementsByTagNameNS(A, "lnRef")[0];
  // idx="0" 表示不填充/不描边：带了颜色子元素也不上色
  const fill = fillRef && fillRef.getAttribute("idx") !== "0" ? colorOf(fillRef) : undefined;
  const ln = lnRef && lnRef.getAttribute("idx") !== "0" ? colorOf(lnRef) : undefined;
  return {
    fill: fill ? { kind: "solid", color: fill } : { kind: "none" },
    ln: ln ? { w: undefined, color: ln } : { none: true },
  };
}

/** spPr 直接子有没有某类元素（fillOf/lnOf 看显式子元素用）。 */
function hasChild(spPr: Element | null, tags: string[]): boolean {
  return Boolean(spPr && Array.from(spPr.children).some((el) => tags.includes(el.localName)));
}

function parseSp(child: Element, inherit: (ph: Element) => Xfrm | undefined, textSz: TextSz[]): Shape {
  const spPr = child.getElementsByTagNameNS(P, "spPr")[0];
  const geom = spPr?.getElementsByTagNameNS(A, "prstGeom")[0];
  const idEl = child.getElementsByTagNameNS(P, "cNvPr")[0];
  const ph = child.getElementsByTagNameNS(P, "ph")[0];
  const txBody = child.getElementsByTagNameNS(P, "txBody")[0];
  const paras = parasOf(txBody);
  const st = child.getElementsByTagNameNS(P, "style")[0];
  tunePhText(paras, ph, textSz, styleText(st));
  const refs = styleRefs(st);
  // spPr 有显式填充/描边子元素时用自带的，否则落 p:style 兑底
  const hasFillEl = hasChild(spPr, ["noFill", "solidFill", "gradFill", "blipFill", "pattFill"]);
  const hasLnEl = hasChild(spPr, ["ln"]);
  const ownLn = hasLnEl ? lnOf(spPr) : undefined;
  // spPr 没 a:ln：跟 p:style 的 lnRef 主题描边——默认形状靠主题样式上色，cxnSp 连接线/
  // 箭头无填充只有描边，丢了会整条消失；spPr 有 ln 但没描边色（只改线宽/虚线）：补 lnRef 主题色
  const ln = ownLn === undefined ? refs.ln : ownLn.none || ownLn.color ? ownLn : { ...ownLn, color: refs.ln.color };
  return {
    kind: "sp",
    id: Number(idEl?.getAttribute("id") ?? 0),
    name: idEl?.getAttribute("name") ?? "",
    xfrm: shapeXfrm(spPr, ph, inherit),
    prst: geom?.getAttribute("prst") ?? "rect",
    adj: adjOf(geom),
    fill: hasFillEl ? fillOf(spPr) : refs.fill,
    ln,
    paras,
    body: bodyPrOf(txBody),
  };
}

function bodyPrOf(txBody: Element | undefined): BodyPr | undefined {
  const b = txBody?.getElementsByTagNameNS(A, "bodyPr")[0];
  if (!b) return undefined;
  const num = (n: string) => (b.getAttribute(n) ? Number(b.getAttribute(n)) : undefined);
  return {
    wrap: b.getAttribute("wrap") ?? undefined,
    anchor: b.getAttribute("anchor") ?? undefined,
    lIns: num("lIns"),
    tIns: num("tIns"),
    rIns: num("rIns"),
    bIns: num("bIns"),
  };
}

function parsePic(
  child: Element,
  rels: Map<string, string>,
  zip: Map<string, Uint8Array>,
  inherit: (ph: Element) => Xfrm | undefined,
): Shape {
  const spPr = child.getElementsByTagNameNS(P, "spPr")[0];
  const blip = child.getElementsByTagNameNS(A, "blip")[0];
  const target = rels.get(blip?.getAttributeNS(R, "embed") ?? "");
  const srcEl = child.getElementsByTagNameNS(A, "srcRect")[0];
  let src: SrcRect | undefined;
  if (srcEl) {
    src = {
      l: Number(srcEl.getAttribute("l") ?? 0) / 100000,
      t: Number(srcEl.getAttribute("t") ?? 0) / 100000,
      r: Number(srcEl.getAttribute("r") ?? 0) / 100000,
      b: Number(srcEl.getAttribute("b") ?? 0) / 100000,
    };
  }
  const idEl = child.getElementsByTagNameNS(P, "cNvPr")[0];
  const ph = child.getElementsByTagNameNS(P, "ph")[0];
  return {
    kind: "pic",
    id: Number(idEl?.getAttribute("id") ?? 0),
    name: idEl?.getAttribute("name") ?? "",
    // 插进占位符里的图可能不自带 xfrm：同 sp 走继承
    xfrm: shapeXfrm(spPr, ph, inherit),
    blob: target ? (zip.get(target) ?? null) : null,
    src,
  };
}

function parseGrp(child: Element, collect: (node: Element, into: Shape[]) => void): Shape {
  // 只看直接子：getElementsByTagNameNS 深度优先，会捞到组内第一个子形状的 spPr，把组的 xfrm 换掉。
  const spPr =
    Array.from(child.children).find(
      (el) => el.namespaceURI === P && (el.localName === "grpSpPr" || el.localName === "spPr"),
    ) ?? null;
  const idEl = child.getElementsByTagNameNS(P, "cNvPr")[0];
  const g: Shape = {
    kind: "grp",
    id: Number(idEl?.getAttribute("id") ?? 0),
    name: idEl?.getAttribute("name") ?? "",
    xfrm: xfrmOf(spPr),
    children: [],
  };
  collect(child, g.children);
  return g;
}

function transitionOf(doc: Document): Slide["transition"] {
  const tr = doc.getElementsByTagNameNS(P, "transition")[0];
  if (!tr) return undefined;
  for (const c of Array.from(tr.children)) {
    if (c.namespaceURI === P) {
      return { type: c.localName, spd: tr.getAttribute("spd") ?? undefined, dir: c.getAttribute("dir") ?? undefined };
    }
  }
  return undefined;
}

/** 形状有没有可显示内容：Choice 里公式/墨迹产出的空壳靠它决定取不取 Fallback。 */
function hasContent(s: Shape): boolean {
  if (s.kind === "pic") return s.blob !== null;
  if (s.kind === "tbl" || s.kind === "chart") return true;
  if (s.kind === "grp") return s.children.some(hasContent);
  return s.paras.some((p) => p.runs.length > 0) || s.fill.kind !== "none";
}

/** p:clrMap / clrMapOvr 里的 a:clrMap → 属性映射（bg1→lt1 等）；空映射返回 undefined。 */
function clrMapOf(el: Element | null | undefined): Record<string, string> | undefined {
  if (!el) return undefined;
  const out: Record<string, string> = {};
  for (const a of Array.from(el.attributes)) if (a.name) out[a.name] = a.value;
  return Object.keys(out).length ? out : undefined;
}

/** 版式/幻灯片里的 p:clrMapOvr > a:clrMap。 */
function clrMapOvrOf(doc: Document): Record<string, string> | undefined {
  return clrMapOf(doc.getElementsByTagNameNS(P, "clrMapOvr")[0]?.getElementsByTagNameNS(A, "clrMap")[0]);
}

/** 按优先级合并（后者覆盖前者）；全空返回 undefined，渲染器落默认别名。 */
function clrMapMerged(sources: (Record<string, string> | undefined)[]): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  let n = 0;
  for (const s of sources)
    if (s) {
      Object.assign(out, s);
      n++;
    }
  return n ? out : undefined;
}

function parseSlide(
  doc: Document,
  rels: Map<string, string>,
  zip: Map<string, Uint8Array>,
  boxes: PhBox[],
  textSz: TextSz[],
  bgFallback: Fill | undefined,
  clrMap?: Record<string, string>,
): Slide {
  const shapes: Shape[] = [];
  const tree = doc.getElementsByTagNameNS(P, "spTree")[0];
  const inherit = (ph: Element) => inheritPh(boxes, ph);
  const collect = (node: Element, into: Shape[]) => {
    for (const child of Array.from(node.children)) {
      // cxnSp（连接线/箭头）与 sp 同路画：prst line 由渲染器补
      if (child.localName === "sp" || child.localName === "cxnSp") into.push(parseSp(child, inherit, textSz));
      else if (child.localName === "pic") into.push(parsePic(child, rels, zip, inherit));
      else if (child.localName === "grpSp") {
        const g = parseGrp(child, collect);
        into.push(g);
      } else if (child.localName === "graphicFrame") {
        const t = parseTbl(child) ?? parseChartFrame(child, rels, zip);
        if (t) into.push(t);
      } else if (child.localName === "AlternateContent") {
        // mc:AlternateContent（公式/墨迹等）：Choice 全是我们读不懂的内容（a14:m 公式会
        // 产出空壳）时取 Fallback 里可显示的替代形状/图，不留空白
        const choice = Array.from(child.children).find((el) => el.localName === "Choice");
        const fallback = Array.from(child.children).find((el) => el.localName === "Fallback");
        const fromChoice: Shape[] = [];
        if (choice) collect(choice, fromChoice);
        if (fromChoice.length && fromChoice.some(hasContent)) into.push(...fromChoice);
        else {
          const fromFallback: Shape[] = [];
          if (fallback) collect(fallback, fromFallback);
          into.push(...(fromFallback.length ? fromFallback : fromChoice));
        }
      }
    }
  };
  if (tree) collect(tree, shapes);
  return {
    shapes,
    transition: transitionOf(doc),
    bg: bgOf(doc, zip, rels) ?? bgFallback,
    clrMap,
  };
}

function parseTheme(doc: Document): Theme {
  const colors = new Map<string, Color>();
  const scheme = doc.getElementsByTagNameNS(A, "clrScheme")[0];
  if (scheme) {
    for (const c of Array.from(scheme.children)) {
      colors.set(c.localName, colorOf(c) ?? { rgb: "000000" });
    }
  }
  const font = (tag: string): string => {
    const fs = doc.getElementsByTagNameNS(A, "fontScheme")[0];
    const part = fs?.getElementsByTagNameNS(A, tag)[0];
    return part?.getElementsByTagNameNS(A, "latin")[0]?.getAttribute("typeface") ?? "";
  };
  return { colors, majorFont: font("majorFont"), minorFont: font("minorFont") };
}

/** 主题部件：优先母版 rels 指到的（写死 theme1.xml 时多母版/部件编号不同的文件会取错），兜底 theme1。 */
function resolveTheme(zip: Map<string, Uint8Array>, themePart: string | undefined): Theme {
  const themePath = themePart && zip.has(themePart) ? themePart : "ppt/theme/theme1.xml";
  if (!zip.has(themePath)) return { colors: new Map(), majorFont: "", minorFont: "" };
  return parseTheme(xml(textOf(zip, themePath)));
}

/** 整包 → Deck。pptx 坏包会抛错。 */
export async function parsePptx(buf: ArrayBuffer): Promise<Deck> {
  const zip = await readZip(buf);
  const pres = xml(textOf(zip, "ppt/presentation.xml"));
  const presRels = relsOf(zip, "ppt/presentation.xml");
  const sldSz = pres.getElementsByTagNameNS(P, "sldSz")[0];
  const cx = Number(sldSz?.getAttribute("cx") ?? 9144000);
  const cy = Number(sldSz?.getAttribute("cy") ?? 6858000);
  const slides: Slide[] = [];
  let themePart: string | undefined;
  for (const sldId of Array.from(pres.getElementsByTagNameNS(P, "sldId"))) {
    const part = presRels.get(sldId.getAttributeNS(R, "id") ?? "");
    if (!part) continue;
    const doc = xml(textOf(zip, part));
    // show="0" 的隐藏页不进放映（与 WPS/PowerPoint 一致）
    if (doc.documentElement.getAttribute("show") === "0") continue;
    // 继承链（几何/字号/背景）：版式优先，母版兑底
    const boxes: PhBox[] = [];
    const textSz: TextSz[] = [];
    let bgFallback: Fill | undefined;
    let layoutOvr: Record<string, string> | undefined;
    let masterClr: Record<string, string> | undefined;
    const layout = partByType(zip, part, "slideLayout");
    if (layout) {
      const ldoc = xml(textOf(zip, layout));
      boxes.push(...phBoxesOfDoc(ldoc));
      textSz.push(...textSzBoxes(ldoc, false));
      bgFallback = bgOf(ldoc, zip, relsOf(zip, layout));
      layoutOvr = clrMapOvrOf(ldoc);
      const master = partByType(zip, layout, "slideMaster");
      if (master) {
        const mdoc = xml(textOf(zip, master));
        boxes.push(...phBoxesOfDoc(mdoc));
        textSz.push(...textSzBoxes(mdoc, true));
        bgFallback ??= bgOf(mdoc, zip, relsOf(zip, master));
        masterClr = clrMapOf(mdoc.getElementsByTagNameNS(P, "clrMap")[0]);
        // 主题跟母版 rels 走：写死 theme1.xml 时多母版/部件编号不同的文件会取错主题色与字体
        themePart ??= partByType(zip, master, "theme");
      }
    }
    // clrMap：幻灯片 clrMapOvr > 版式 clrMapOvr > 母版 clrMap——反转映射的深色模板靠它才能白字深底
    const cm = clrMapMerged([masterClr, layoutOvr, clrMapOvrOf(doc)]);
    slides.push(parseSlide(doc, relsOf(zip, part), zip, boxes, textSz, bgFallback, cm));
  }
  const theme = resolveTheme(zip, themePart);
  return { cx, cy, slides, theme };
}
