/**
 * PPTX 形状树解析：sp / pic / cxnSp / grpSp / graphicFrame / mc:AlternateContent，
 * 展开组坐标变换，继承母版与版式的占位符位置、填充与文字默认样式。
 */
import { child, children, descLocal, localName, type XmlNode } from "./xmltree.ts";
import { defNum, defStr } from "./coerce.ts";
import {
  bodyPlainText,
  defaultFontForPh,
  parseEffects,
  parseFillInner,
  parseGeom,
  parseLineProp,
  parseStyleRef,
  parseTextBody,
  placeholderDefaultBullet,
  resolvePartPath,
  shapeStyleRef,
  themeSlot,
  txStylesForPh,
  type ColorCtx,
  type TextLevelStyle,
} from "./ooxml-common.ts";
import { parseTableModel, parseTableOrKind } from "./pptx-graphic.ts";
import type { SlidesLine, SlidesShape, SlidesTextBody, SlidesTheme } from "./protocol.ts";

export interface Matrix {
  offX: number;
  offY: number;
  sx: number;
  sy: number;
  rotDeg: number;
  pivotX: number;
  pivotY: number;
}

export const IDENTITY: Matrix = { offX: 0, offY: 0, sx: 1, sy: 1, rotDeg: 0, pivotX: 0, pivotY: 0 };

export interface PhTemplate {
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  txBody?: XmlNode;
  spPr?: XmlNode;
}

export interface ShapeParseCtx extends ColorCtx {
  part: string;
  masterTheme: SlidesTheme;
  masterRoot?: XmlNode;
  masterPh: Map<string, PhTemplate>;
  layoutPh: Map<string, PhTemplate>;
  hyperlinks?: Map<string, { href?: string; linkPart?: string }>;
  slideWidth: number;
  slideHeight: number;
  slideNumber: number;
  warnings: Set<string>;
}

const SHAPE_TAGS = new Set(["sp", "pic", "cxnSp", "grpSp", "graphicFrame"]);

const localKids = (n: XmlNode | undefined, name: string): XmlNode | undefined => {
  if (!n) return undefined;
  return n.kids.find((k): k is XmlNode => typeof k !== "string" && localName(k.tag) === name) ?? undefined;
};

const optNum = (v: string | undefined): number | undefined =>
  v !== undefined && Number.isFinite(Number(v)) ? Number(v) : undefined;

const FALLBACK_GRAPHIC = new WeakMap<XmlNode, XmlNode>();

function allDirectShapeNodes(spTree: XmlNode | undefined): XmlNode[] {
  if (!spTree) return [];
  const out: XmlNode[] = [];
  for (const k of spTree.kids) {
    if (typeof k === "string") continue;
    const t = localName(k.tag);
    if (SHAPE_TAGS.has(t)) out.push(k);
    else if (t === "AlternateContent") out.push(...pickAlternateContent(k));
  }
  return out;
}

function pickAlternateContent(ac: XmlNode): XmlNode[] {
  const choice = allDirectShapeNodes(children(ac, "Choice")[0]);
  const fallback = allDirectShapeNodes(children(ac, "Fallback")[0]);
  const choiceIsGf = choice.some((c) => localName(c.tag) === "graphicFrame");
  const fbPic = fallback.filter((f) => localName(f.tag) === "pic");
  if (choiceIsGf && fbPic.length) {
    for (const f of fbPic) FALLBACK_GRAPHIC.set(f, choice[0]);
    return fbPic;
  }
  return choice.length ? choice : fallback;
}

export function phKey(ph: XmlNode | undefined): string {
  if (!ph) return "";
  const type = ph.attrs.type || "obj";
  return `${type === "ctrTitle" ? "title" : type}:${ph.attrs.idx || "0"}`;
}

function phTemplateOfSp(sp: XmlNode): PhTemplate {
  const spPr = child(sp, "spPr");
  const xfrm = spPr ? child(spPr, "xfrm") : undefined;
  return {
    x: optNum(child(xfrm, "off")?.attrs.x),
    y: optNum(child(xfrm, "off")?.attrs.y),
    w: optNum(child(xfrm, "ext")?.attrs.cx),
    h: optNum(child(xfrm, "ext")?.attrs.cy),
    txBody: child(sp, "txBody"),
    spPr,
  };
}

export function collectPhMap(spTree: XmlNode | undefined): Map<string, PhTemplate> {
  const out = new Map<string, PhTemplate>();
  for (const sp of allDirectShapeNodes(spTree)) {
    if (localName(sp.tag) !== "sp") continue;
    const ph = child(child(localKids(sp, "nvSpPr"), "nvPr"), "ph");
    if (!ph) continue;
    const key = phKey(ph);
    if (!out.has(key)) out.set(key, phTemplateOfSp(sp));
  }
  return out;
}

const numAttr = (n: XmlNode | undefined, k: string, fallback: number): number => defNum(n?.attrs[k], fallback);
const nonZero = (v: number, fallback: number): number => (v !== 0 ? v : fallback);

function matrixOfGroup(grp: XmlNode, parent: Matrix): Matrix {
  const xfrm = child(child(grp, "grpSpPr"), "xfrm");
  const off = child(xfrm, "off");
  const ext = child(xfrm, "ext");
  const chOff = child(xfrm, "chOff");
  const chExt = child(xfrm, "chExt");
  const ox = numAttr(off, "x", 0);
  const oy = numAttr(off, "y", 0);
  const cx = numAttr(ext, "cx", 0);
  const cy = numAttr(ext, "cy", 0);
  const sx = parent.sx * (cx / nonZero(numAttr(chExt, "cx", cx), 1));
  const sy = parent.sy * (cy / nonZero(numAttr(chExt, "cy", cy), 1));
  return {
    offX: parent.offX + (ox - numAttr(chOff, "x", 0) * (sx / parent.sx)) * parent.sx,
    offY: parent.offY + (oy - numAttr(chOff, "y", 0) * (sy / parent.sy)) * parent.sy,
    sx,
    sy,
    rotDeg: parent.rotDeg + defNum(xfrm?.attrs.rot, 0) / 60000,
    pivotX: parent.offX + (ox + cx / 2) * parent.sx,
    pivotY: parent.offY + (oy + cy / 2) * parent.sy,
  };
}

function mapRect(
  m: Matrix,
  r: { x: number; y: number; w: number; h: number },
): { x: number; y: number; w: number; h: number; rot: number } {
  let cx = m.offX + (r.x + r.w / 2) * m.sx;
  let cy = m.offY + (r.y + r.h / 2) * m.sy;
  if (m.rotDeg) {
    const rad = (m.rotDeg * Math.PI) / 180;
    const dx = cx - m.pivotX;
    const dy = cy - m.pivotY;
    cx = m.pivotX + dx * Math.cos(rad) - dy * Math.sin(rad);
    cy = m.pivotY + dx * Math.sin(rad) + dy * Math.cos(rad);
  }
  const rw = r.w * m.sx;
  const rh = r.h * m.sy;
  return {
    x: Math.round(cx - rw / 2),
    y: Math.round(cy - rh / 2),
    w: Math.round(rw),
    h: Math.round(rh),
    rot: m.rotDeg,
  };
}

interface XfrmInfo {
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  rot?: number;
  flipH?: boolean;
  flipV?: boolean;
  spPr?: XmlNode;
}

function xfrmInfo(sp: XmlNode): XfrmInfo {
  const spPr = child(sp, "spPr");
  const xfrm = spPr ? child(spPr, "xfrm") : undefined;
  return {
    x: optNum(child(xfrm, "off")?.attrs.x),
    y: optNum(child(xfrm, "off")?.attrs.y),
    w: optNum(child(xfrm, "ext")?.attrs.cx),
    h: optNum(child(xfrm, "ext")?.attrs.cy),
    rot: xfrm?.attrs.rot !== undefined ? (defNum(xfrm.attrs.rot, 0) / 60000) % 360 : undefined,
    flipH: xfrm?.attrs.flipH === "1" ? true : undefined,
    flipV: xfrm?.attrs.flipV === "1" ? true : undefined,
    spPr,
  };
}

const ACTION_JUMP_MAP: Record<string, SlidesShape["action"]> = {
  nextslide: "next",
  previousslide: "prev",
  firstslide: "first",
  lastslide: "last",
  lastslideviewed: "prev",
  endshow: "end",
};

function nvRoot(sp: XmlNode): XmlNode | undefined {
  return (
    localKids(sp, "nvSpPr") ??
    localKids(sp, "nvPicPr") ??
    localKids(sp, "nvCxnSpPr") ??
    localKids(sp, "nvGraphicFramePr")
  );
}

function linkOfShape(sp: XmlNode, ctx: ShapeParseCtx): Pick<SlidesShape, "href" | "linkPart" | "action"> {
  const hl = child(descLocal(nvRoot(sp), "cNvPr"), "hlinkClick");
  if (!hl) return {};
  const act = defStr(hl.attrs.action);
  if (act.includes("hlinkshowjump")) {
    const jump = /jump=([a-z]+)/.exec(act)?.[1];
    const mapped = jump ? ACTION_JUMP_MAP[jump] : undefined;
    if (mapped) return { action: mapped };
  }
  const rel = hl.attrs["r:id"] ? ctx.rels?.get(hl.attrs["r:id"]) : undefined;
  if (!rel) return {};
  if (rel.external || /^https?:/i.test(rel.target)) return { href: rel.target };
  if (rel.type === "slide" && ctx.resolvePart) return { linkPart: resolvePartPath(ctx.part, rel.target) };
  return {};
}

function defaultPhBox(
  phType: string | undefined,
  w: number,
  h: number,
): { x: number; y: number; w: number; h: number } {
  if (phType === "title" || phType === "ctrTitle") {
    return phType === "ctrTitle"
      ? { x: Math.round(w * 0.1), y: Math.round(h * 0.22), w: Math.round(w * 0.8), h: Math.round(h * 0.25) }
      : { x: Math.round(w * 0.07), y: Math.round(h * 0.05), w: Math.round(w * 0.86), h: Math.round(h * 0.16) };
  }
  if (phType === "subTitle")
    return { x: Math.round(w * 0.1), y: Math.round(h * 0.52), w: Math.round(w * 0.8), h: Math.round(h * 0.16) };
  return { x: Math.round(w * 0.08), y: Math.round(h * 0.24), w: Math.round(w * 0.84), h: Math.round(h * 0.64) };
}

function buildPhText(
  txBody: XmlNode | undefined,
  phType: string | undefined,
  ctx: ShapeParseCtx,
  masterLv?: TextLevelStyle[],
): SlidesTextBody | undefined {
  if (!txBody) return undefined;
  return parseTextBody(txBody, ctx, {
    baseLevels: masterLv,
    defaultFontSize: defaultFontForPh(phType, ctx.slideHeight),
    defaultColor: ctx.theme.colors[themeSlot("tx1", ctx.colorMap)] ?? "#1d1d1f",
    defaultFontFamily: ctx.theme.fonts.minor ?? ctx.theme.fonts.major,
    defaultBullet: placeholderDefaultBullet(phType, "x"),
    slideIndex: ctx.slideNumber,
    hyperlinks: ctx.hyperlinks,
  });
}

function findPhTemplate(
  map: Map<string, PhTemplate>,
  ph: XmlNode | undefined,
  phType: string | undefined,
): PhTemplate | undefined {
  if (!ph) return undefined;
  const exact = map.get(phKey(ph));
  if (exact) return exact;
  const want = phType ?? "obj";
  for (const [k, v] of map) if (k.split(":")[0] === want) return v;
  return undefined;
}

function promptForPh(phType: string | undefined, layoutText: string, masterText: string): string {
  if (layoutText || masterText) return layoutText || masterText;
  if (phType === "title" || phType === "ctrTitle") return "单击此处添加标题";
  if (phType === "subTitle") return "单击此处添加副标题";
  if (!phType || ["sldNum", "dt", "ftr"].includes(phType)) return "";
  return "单击此处添加文本";
}

function applyDynPhText(
  text: SlidesTextBody | undefined,
  phType: string | undefined,
  ctx: ShapeParseCtx,
): SlidesTextBody | undefined {
  const today = new Date().toLocaleDateString("zh-CN");
  const color = ctx.theme.colors[themeSlot("tx1", ctx.colorMap)] ?? "#333333";
  if (!text && phType === "sldNum") {
    return {
      paras: [{ runs: [{ t: String(ctx.slideNumber), fontSize: defaultFontForPh("other", ctx.slideHeight), color }] }],
    };
  }
  if (!text || (phType !== "sldNum" && phType !== "dt")) return text;
  for (const p of text.paras) {
    for (const r of p.runs) {
      if (!r.t && phType === "sldNum") r.t = String(ctx.slideNumber);
      if (r.t && phType === "dt" && (r.t.includes("#") || r.t === "YYYY/M/D")) r.t = today;
    }
  }
  return text;
}

const isTxBoxNode = (sp: XmlNode) =>
  localKids(sp, "nvSpPr")?.attrs.txBox === "1" || child(localKids(sp, "nvSpPr"), "cNvPr")?.attrs.txBox === "1";

function inheritedFill(
  sp: XmlNode,
  spPr: XmlNode | undefined,
  kind: "shape" | "line",
  phType: string | undefined,
  ctx: ShapeParseCtx,
  layoutTpl?: PhTemplate,
  masterTpl?: PhTemplate,
): SlidesShape["fill"] {
  const own = parseFillInner(spPr, ctx);
  if (own) return own;
  if (phType) {
    const l = layoutTpl?.spPr ? parseFillInner(layoutTpl.spPr, ctx) : undefined;
    return l ?? (masterTpl?.spPr ? parseFillInner(masterTpl.spPr, ctx) : undefined);
  }
  return isTxBoxNode(sp) || kind === "line" ? undefined : parseStyleRef(sp, ctx, "fillRef").fill;
}

function inheritedLine(
  sp: XmlNode,
  spPr: XmlNode | undefined,
  kind: "shape" | "line",
  phType: string | undefined,
  ctx: ShapeParseCtx,
): SlidesLine | undefined {
  const own = parseLineProp(spPr ? child(spPr, "ln") : undefined, ctx);
  if (own) return own;
  const fallback = kind === "line" ? { color: "#7f7f7f", width: 12700 } : undefined;
  if (phType || isTxBoxNode(sp)) return fallback;
  return parseStyleRef(sp, ctx, "lnRef").line ?? fallback;
}

function pickCoord(vals: (number | undefined)[]): number {
  for (const v of vals) if (v !== undefined) return v;
  return 0;
}

function hasBodyText(b: SlidesTextBody | undefined): boolean {
  return Boolean(b && bodyPlainText(b).length > 0);
}

function spTextResolve(
  sp: XmlNode,
  phType: string | undefined,
  ctx: ShapeParseCtx,
  layoutTpl?: PhTemplate,
  masterTpl?: PhTemplate,
): { text?: SlidesTextBody; empty?: boolean; prompt?: string } {
  const masterLv = txStylesForPh(ctx.masterRoot, phType, ctx);
  const own = applyDynPhText(buildPhText(child(sp, "txBody"), phType, ctx, masterLv), phType, ctx);
  const fromLayout = buildPhText(layoutTpl?.txBody, phType, ctx, masterLv);
  const fromMaster = buildPhText(masterTpl?.txBody, phType, ctx, masterLv);
  if (hasBodyText(own)) return { text: own };
  const isMeta = phType !== undefined && ["sldNum", "dt", "ftr"].includes(phType);
  if (isMeta) {
    const fb = hasBodyText(fromLayout) ? fromLayout : hasBodyText(fromMaster) ? fromMaster : own;
    return { text: applyDynPhText(fb, phType, ctx) };
  }
  const chosen = own ?? (hasBodyText(fromLayout) ? fromLayout : hasBodyText(fromMaster) ? fromMaster : undefined);
  if (hasBodyText(chosen)) return { text: chosen };
  const prompt = promptForPh(phType, bodyPlainText(fromLayout), bodyPlainText(fromMaster));
  return { text: chosen, empty: phType !== undefined, prompt: prompt || undefined };
}

function spRawBox(
  xf: XfrmInfo,
  l: PhTemplate | undefined,
  m: PhTemplate | undefined,
  phType: string | undefined,
  ctx: ShapeParseCtx,
): { x: number; y: number; w: number; h: number } {
  const def = defaultPhBox(phType, ctx.slideWidth, ctx.slideHeight);
  const hasPh = Boolean(phType);
  return {
    x: pickCoord([xf.x, l?.x, m?.x, hasPh ? def.x : 0]),
    y: pickCoord([xf.y, l?.y, m?.y, hasPh ? def.y : 0]),
    w: pickCoord([xf.w, l?.w, m?.w, hasPh ? def.w : 0]),
    h: pickCoord([xf.h, l?.h, m?.h, hasPh ? def.h : 0]),
  };
}

function spTemplates(
  ph: XmlNode | undefined,
  ctx: ShapeParseCtx,
): { phType?: string; layoutTpl?: PhTemplate; masterTpl?: PhTemplate } {
  const phType = ph ? defStr(ph.attrs.type, "obj") : undefined;
  return {
    phType,
    layoutTpl: findPhTemplate(ctx.layoutPh, ph, phType),
    masterTpl: findPhTemplate(ctx.masterPh, ph, phType),
  };
}

function parseSp(sp: XmlNode, ctx: ShapeParseCtx, m: Matrix): SlidesShape | null {
  const nvSpPr = localKids(sp, "nvSpPr");
  const cNvPr = localKids(nvSpPr, "cNvPr");
  const ph = child(localKids(nvSpPr, "nvPr"), "ph");
  const { phType, layoutTpl, masterTpl } = spTemplates(ph, ctx);
  const xf = xfrmInfo(sp);
  const rect = mapRect(m, spRawBox(xf, layoutTpl, masterTpl, phType, ctx));
  if (rect.w <= 0 || rect.h <= 0) return null;
  const geom = parseGeom(xf.spPr);
  const kind = geom.geom === "line" || geom.geom === "straightConnector1" ? "line" : "shape";
  const tInfo = spTextResolve(sp, phType, ctx, layoutTpl, masterTpl);
  const out: SlidesShape = {
    id: defStr(cNvPr?.attrs.id, `${Math.round(rect.x)}_${Math.round(rect.y)}`),
    name: defStr(cNvPr?.attrs.name, phType ?? "形状"),
    kind,
    ...rect,
    rot: xf.rot ?? (m.rotDeg ? m.rotDeg : undefined),
    flipH: xf.flipH,
    flipV: xf.flipV,
    phType,
    phIdx: ph?.attrs.idx !== undefined ? defNum(ph.attrs.idx, 0) : undefined,
    geom: geom.geom,
    adj: geom.adj,
    custPath: geom.custPath,
    custPathW: geom.custPathW,
    custPathH: geom.custPathH,
    fill: inheritedFill(sp, xf.spPr, kind, phType, ctx, layoutTpl, masterTpl),
    line: inheritedLine(sp, xf.spPr, kind, phType, ctx),
    text: tInfo.text,
    effects: parseEffects(xf.spPr, ctx, ctx.themeXml, shapeStyleRef(sp)),
  };
  if (tInfo.empty) {
    out.emptyPlaceholder = true;
    out.placeholderText = tInfo.prompt;
  }
  if (cNvPr?.attrs.hidden === "1") out.hidden = true;
  return { ...out, ...linkOfShape(sp, ctx) };
}

function svgBlipRid(blip: XmlNode): string | undefined {
  const extLst = child(blip, "extLst");
  if (!extLst) return undefined;
  for (const ext of extLst.kids) {
    if (typeof ext === "string" || localName(ext.tag) !== "ext") continue;
    for (const sub of ext.kids) {
      if (typeof sub === "string" || localName(sub.tag) !== "svgBlip") continue;
      const rid = sub.attrs["r:embed"];
      if (typeof rid === "string" && rid) return rid;
    }
  }
  return undefined;
}

function picMediaSrc(pic: XmlNode, ctx: ShapeParseCtx): string | undefined {
  const blip = child(child(pic, "blipFill"), "blip");
  const rId = (blip ? svgBlipRid(blip) : undefined) ?? blip?.attrs["r:embed"] ?? blip?.attrs["r:link"];
  const rel = rId ? ctx.rels?.get(rId) : undefined;
  return rel && ctx.resolvePart && !rel.external ? resolvePartPath(ctx.part, rel.target) : undefined;
}

function picCrop(pic: XmlNode): SlidesShape["crop"] {
  const srcRect = child(child(pic, "blipFill"), "srcRect");
  if (!srcRect) return undefined;
  const f = (k: string) => defNum(srcRect.attrs[k], 0) / 100000;
  return { l: f("l"), t: f("t"), r: f("r"), b: f("b") };
}

function parsePic(pic: XmlNode, ctx: ShapeParseCtx, m: Matrix): SlidesShape | null {
  const cNvPr = localKids(localKids(pic, "nvPicPr"), "cNvPr");
  const xf = xfrmInfo(pic);
  const rect = mapRect(m, {
    x: xf.x ?? 0,
    y: xf.y ?? 0,
    w: xf.w ?? ctx.slideWidth / 3,
    h: xf.h ?? ctx.slideHeight / 3,
  });
  const spPr = xf.spPr;
  const geom = parseGeom(spPr);
  const out: SlidesShape = {
    id: cNvPr?.attrs.id ?? `${Math.round(rect.x)}`,
    name: cNvPr?.attrs.name ?? "图片",
    kind: "pic",
    ...rect,
    rot: xf.rot,
    flipH: xf.flipH,
    flipV: xf.flipV,
    src: picMediaSrc(pic, ctx),
    fill: parseFillInner(spPr, ctx),
    line: parseLineProp(child(spPr, "ln"), ctx) ?? parseStyleRef(pic, ctx, "lnRef").line,
    effects: parseEffects(spPr, ctx, ctx.themeXml, shapeStyleRef(pic)),
    geom: defStr(geom.geom, "rect"),
    custPath: geom.custPath,
    custPathW: geom.custPathW,
    custPathH: geom.custPathH,
    adj: geom.adj,
    crop: picCrop(pic),
  };
  return { ...out, ...linkOfShape(pic, ctx) };
}

function frameRect(gf: XmlNode, m: Matrix): { x: number; y: number; w: number; h: number; rot: number } {
  const xfrm = child(gf, "xfrm") ?? child(gf, "graphicFramePr");
  return mapRect(m, {
    x: numAttr(child(xfrm, "off"), "x", 0),
    y: numAttr(child(xfrm, "off"), "y", 0),
    w: numAttr(child(xfrm, "ext"), "cx", 0),
    h: numAttr(child(xfrm, "ext"), "cy", 0),
  });
}

function parseGraphicFrame(gf: XmlNode, ctx: ShapeParseCtx, m: Matrix): SlidesShape | null {
  const cNvPr = localKids(localKids(gf, "nvGraphicFramePr"), "cNvPr");
  const rect = frameRect(gf, m);
  if (rect.w <= 0 || rect.h <= 0) return null;
  const { tbl, gk } = parseTableOrKind(gf);
  const id = cNvPr?.attrs.id ?? `${rect.x}`;
  if (tbl) return { id, name: cNvPr?.attrs.name ?? "表格", kind: "table", ...rect, table: parseTableModel(tbl, ctx) };
  return {
    id,
    name: cNvPr?.attrs.name ?? gk.label,
    kind: "graphic",
    ...rect,
    graphicKind: gk.kind,
    graphicLabel: gk.label,
  };
}

function parsePicOrFallback(node: XmlNode, ctx: ShapeParseCtx, m: Matrix): SlidesShape[] {
  const s = parsePic(node, ctx, m);
  if (!s) return [];
  const fbChoice = FALLBACK_GRAPHIC.get(node);
  if (fbChoice) {
    const uri = descLocal(fbChoice, "graphicData")?.attrs.uri ?? "";
    s.kind = "graphic";
    s.graphicKind = uri.includes("chart") ? "chart" : uri.includes("diagram") ? "diagram" : "ole";
    s.graphicLabel = s.graphicKind === "chart" ? "图表" : s.graphicKind === "diagram" ? "SmartArt 图形" : "嵌入对象";
  }
  return [s];
}

function parseConnector(node: XmlNode, ctx: ShapeParseCtx, m: Matrix): SlidesShape[] {
  const s = parseSp(node, ctx, m);
  if (!s) return [];
  s.kind = "line";
  s.line ??= { color: "#7f7f7f", width: 12700 };
  return [s];
}

const NODE_PARSERS: Record<string, (n: XmlNode, ctx: ShapeParseCtx, m: Matrix, d: number) => SlidesShape[]> = {
  grpSp: (n, ctx, m, d) => parseSpTree(n, ctx, matrixOfGroup(n, m), d + 1),
  sp: (n, ctx, m) => {
    const s = parseSp(n, ctx, m);
    return s ? [s] : [];
  },
  cxnSp: parseConnector,
  pic: parsePicOrFallback,
  graphicFrame: (n, ctx, m) => {
    const s = parseGraphicFrame(n, ctx, m);
    return s ? [s] : [];
  },
};

export function parseSpTree(
  spTree: XmlNode | undefined,
  ctx: ShapeParseCtx,
  m: Matrix = IDENTITY,
  depth = 0,
): SlidesShape[] {
  if (!spTree || depth > 12) return [];
  const out: SlidesShape[] = [];
  for (const node of allDirectShapeNodes(spTree)) {
    out.push(...(NODE_PARSERS[localName(node.tag)]?.(node, ctx, m, depth) ?? []));
  }
  return out;
}
