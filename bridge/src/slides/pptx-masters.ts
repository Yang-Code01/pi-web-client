/**
 * PPTX 母版与版式继承表构建：解析 `sldMasterIdLst`、每份母版的 `clrMap` 与主题、
 * 版式的类型与名称、母版/版式上的非占位符装饰形状（供下层幻灯片直接叠加渲染）。
 */
import { child, children, findDeep, localName, type XmlNode } from "./xmltree.ts";
import { coalesce, defStr } from "./coerce.ts";
import { DEFAULT_COLOR_MAP, parseRels, relsPathOf, resolvePartPath, type RelInfo } from "./ooxml-common.ts";
import { collectPhMap, parseSpTree, type PhTemplate, type ShapeParseCtx } from "./pptx-shapes.ts";
import { parseBg, parseTheme } from "./pptx-parts.ts";
import { parseChartXml } from "./chart-parse.ts";
import { SLIDE_LAYOUT_LABELS, type SlidesLayoutInfo, type SlidesMasterInfo, type SlidesTheme } from "./protocol.ts";
import { entryBytes, type ZipEntry } from "../sheet/zip.ts";

export interface ThemeBundle {
  theme: SlidesTheme;
  themeXml?: XmlNode;
  colorMap: Record<string, string>;
}

export interface MasterBundle {
  info: SlidesMasterInfo;
  root: XmlNode;
  rels: Map<string, RelInfo>;
  ph: Map<string, PhTemplate>;
  layoutParts: string[];
  bundle: ThemeBundle;
}

export interface LayoutBundle {
  info: SlidesLayoutInfo;
  root: XmlNode;
  rels: Map<string, RelInfo>;
  ph: Map<string, PhTemplate>;
  bundle: ThemeBundle;
  masterPart: string;
}

export interface PackAccess {
  buf: Uint8Array;
  index: Map<string, ZipEntry>;
}

export function readPartBytes(pack: PackAccess, part: string): Uint8Array | undefined {
  const e = pack.index.get(part.replace(/^\/+/, ""));
  return e ? entryBytes(pack.buf, e) : undefined;
}

export function readXmlPartOf(pack: PackAccess, part: string): XmlNode | undefined {
  const b = readPartBytes(pack, part);
  return b ? parseXmlSafe(b) : undefined;
}

import { parseXml } from "./xmltree.ts";
function parseXmlSafe(b: Uint8Array): XmlNode {
  try {
    return parseXml(b);
  } catch {
    return parseXml("<x/>");
  }
}

export function readRelsOf(pack: PackAccess, part: string): Map<string, RelInfo> {
  const p = relsPathOf(part.replace(/^\/+/, ""));
  return parseRels(readPartBytes(pack, p));
}

export function relTargetPart(
  fromPart: string,
  rels: Map<string, RelInfo>,
  id: string | undefined,
  typeHint?: string,
): string | undefined {
  if (!id) return undefined;
  const rel = rels.get(id);
  if (!rel || rel.external) return undefined;
  if (typeHint && rel.type !== typeHint && !rel.type.endsWith(typeHint)) return undefined;
  return rel.target.startsWith("/") ? rel.target.slice(1) : resolvePartPath(fromPart, rel.target);
}

export function firstRelType(rels: Map<string, RelInfo>, typeName: string): string | undefined {
  for (const r of rels.values()) {
    if (r.type === typeName && !r.external) return r.id;
  }
  return undefined;
}

export function resolveRelByType(
  fromPart: string,
  rels: Map<string, RelInfo>,
  typeName: string,
  pack: PackAccess,
): string | undefined {
  const p = relTargetPart(fromPart, rels, firstRelType(rels, typeName), typeName);
  return p && pack.index.has(p) ? p : undefined;
}

export function colorMapAttrs(xml: XmlNode | undefined): Record<string, string> | undefined {
  if (!xml) return undefined;
  const isCm = (n: XmlNode) => n.tag === "clrMap" || n.tag.endsWith(":clrMap");
  const node = isCm(xml) ? xml : (findDeep(xml, "overrideClrMapping") ?? findDeep(xml, "clrMap"));
  if (!node) return undefined;
  const out: Record<string, string> = {};
  for (const k of Object.keys(DEFAULT_COLOR_MAP)) {
    const v = node.attrs[k];
    if (v) out[k] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

export function spTreeOf(root: XmlNode): XmlNode | undefined {
  return child(child(root, "cSld"), "spTree");
}

function baseCtx(
  part: string,
  bundle: ThemeBundle,
  w: number,
  h: number,
  num: number,
  masterRoot: XmlNode | undefined,
  masterPh: Map<string, PhTemplate>,
  layoutPh: Map<string, PhTemplate>,
  warnings: Set<string>,
): ShapeParseCtx {
  return {
    part,
    theme: bundle.theme,
    masterTheme: bundle.theme,
    themeXml: bundle.themeXml,
    colorMap: bundle.colorMap,
    masterRoot,
    masterPh,
    layoutPh,
    slideWidth: w,
    slideHeight: h,
    slideNumber: num,
    warnings,
  };
}

function containsTag(n: XmlNode, name: string): boolean {
  if (localName(n.tag) === name) return true;
  for (const k of n.kids) {
    if (typeof k !== "string" && containsTag(k, name)) return true;
  }
  return false;
}

function findRIdByTag(n: XmlNode, name: string): string | undefined {
  if (localName(n.tag) === name) {
    for (const [k, v] of Object.entries(n.attrs)) if (k === "r:id" || k.endsWith(":id")) return v;
  }
  for (const k of n.kids) {
    if (typeof k !== "string") {
      const hit = findRIdByTag(k, name);
      if (hit) return hit;
    }
  }
  return undefined;
}

function collectGraphicFrames(spTree: XmlNode | undefined): { isTable: boolean; chartRId?: string }[] {
  const out: { isTable: boolean; chartRId?: string }[] = [];
  const visit = (node: XmlNode | undefined): void => {
    if (!node) return;
    for (const k of node.kids) {
      if (typeof k === "string") continue;
      const name = localName(k.tag);
      if (name === "AlternateContent") {
        const choice = children(k, "Choice")[0];
        const fallback = children(k, "Fallback")[0];
        if (
          choice &&
          containsTag(choice, "chart") &&
          ((fallback && containsTag(fallback, "pic")) || containsTag(choice, "graphicFrame"))
        ) {
          out.push({ isTable: false, chartRId: findRIdByTag(choice, "chart") });
          continue;
        }
      }
      if (name === "graphicFrame") out.push({ isTable: containsTag(k, "tbl"), chartRId: findRIdByTag(k, "chart") });
      else if (name === "grpSp") visit(k);
    }
  };
  visit(spTree);
  return out;
}

/** 给页面上 `kind === "graphic"` 的图形挂上矢量图表摘要（有图表数据就不铺模糊回退图）。 */
export function attachCharts(
  spTree: XmlNode | undefined,
  shapes: SlidesShapeLike[],
  ctx: ShapeParseCtx,
  pack: PackAccess,
): void {
  const frames = collectGraphicFrames(spTree).filter((f) => !f.isTable);
  let gi = 0;
  for (const s of shapes) {
    if (s.kind !== "graphic") continue;
    const f = frames[gi++];
    if (!f?.chartRId) continue;
    const rel = ctx.rels?.get(f.chartRId);
    if (!rel || rel.external) continue;
    const chartPart = rel.target.startsWith("/") ? rel.target.slice(1) : resolvePartPath(ctx.part, rel.target);
    const bytes = readPartBytes(pack, chartPart);
    if (!bytes) continue;
    const accents = ["accent1", "accent2", "accent3", "accent4", "accent5", "accent6"].map(
      (k) => ctx.theme.colors[k] ?? "#4472c4",
    );
    const chart = parseChartXml(bytes, accents);
    if (chart) {
      (s as { chart?: unknown }).chart = chart;
      delete s.src;
    }
  }
}

import type { SlidesShape as SlidesShapeLike } from "./protocol.ts";

function decorativeShapes(tree: XmlNode | undefined, ctx: ShapeParseCtx, pack: PackAccess): SlidesShapeLike[] {
  const shapes = parseSpTree(tree, ctx).filter((s) => !s.phType && !s.hidden);
  attachCharts(tree, shapes, ctx, pack);
  return shapes;
}

function buildOneLayout(
  lp: string,
  masterPart: string,
  master: MasterBundle,
  pack: PackAccess,
  w: number,
  h: number,
  warnings: Set<string>,
): LayoutBundle {
  const lRoot = readXmlPartOf(pack, lp) ?? parseXml("<p:sldLayout/>");
  const lRels = readRelsOf(pack, lp);
  const lColorMap = { ...master.bundle.colorMap, ...coalesce(colorMapAttrs(findDeep(lRoot, "clrMapOvr"))) };
  const lBundle: ThemeBundle = { ...master.bundle, colorMap: lColorMap };
  const lType = defStr(lRoot.attrs.type, "obj");
  const lName = coalesce(child(lRoot, "cSld")?.attrs.name, SLIDE_LAYOUT_LABELS[lType], lType) ?? lType;
  const tree = spTreeOf(lRoot);
  const ctx = baseCtx(lp, lBundle, w, h, 0, master.root, new Map(), new Map(), warnings);
  const shapes = decorativeShapes(tree, ctx, pack);
  return {
    info: {
      part: lp,
      masterPart,
      name: lName,
      type: lType,
      showMasterSp: lRoot.attrs.showMasterSp !== "0",
      bg: parseBg(child(lRoot, "cSld"), lBundle),
      shapes,
    },
    root: lRoot,
    rels: lRels,
    ph: collectPhMap(tree),
    bundle: lBundle,
    masterPart,
  };
}

function masterLayoutParts(mp: string, mRels: Map<string, RelInfo>, pack: PackAccess): string[] {
  const out: string[] = [];
  for (const r of mRels.values()) {
    if (r.type !== "slideLayout" || r.external) continue;
    const p = r.target.startsWith("/") ? r.target.slice(1) : resolvePartPath(mp, r.target);
    if (pack.index.has(p) && !out.includes(p)) out.push(p);
  }
  return out;
}

function buildOneMaster(
  mp: string,
  pack: PackAccess,
  w: number,
  h: number,
  warnings: Set<string>,
): { master: MasterBundle; layouts: LayoutBundle[]; themeXmlRaw?: Uint8Array } {
  const mRoot = readXmlPartOf(pack, mp) ?? parseXml("<p:sldMaster/>");
  const mRels = readRelsOf(pack, mp);
  const themePart = resolveRelByType(mp, mRels, "theme", pack);
  const themeRaw = themePart ? readPartBytes(pack, themePart) : undefined;
  const theme = parseTheme(themeRaw);
  const themeXml = themeRaw ? parseXmlSafe(themeRaw) : undefined;
  const clrMap = { ...DEFAULT_COLOR_MAP, ...coalesce(colorMapAttrs(child(mRoot, "clrMap"))) };
  const bundle: ThemeBundle = { theme, themeXml, colorMap: clrMap };
  const tree = spTreeOf(mRoot);
  const ctx = baseCtx(mp, bundle, w, h, 0, mRoot, new Map(), new Map(), warnings);
  const shapes = decorativeShapes(tree, ctx, pack);

  const master: MasterBundle = {
    info: { part: mp, bg: parseBg(child(mRoot, "cSld"), bundle), shapes, colorMap: clrMap },
    root: mRoot,
    rels: mRels,
    ph: collectPhMap(tree),
    layoutParts: masterLayoutParts(mp, mRels, pack),
    bundle,
  };
  const layouts: LayoutBundle[] = [];
  for (const lp of master.layoutParts) layouts.push(buildOneLayout(lp, mp, master, pack, w, h, warnings));
  return { master, layouts, themeXmlRaw: themeRaw };
}

export interface MastersResult {
  masters: Map<string, MasterBundle>;
  layoutOrder: string[];
  layouts: Map<string, LayoutBundle>;
  defaultTheme: SlidesTheme;
}

export function buildMastersAndLayouts(
  pack: PackAccess,
  masterParts: string[],
  w: number,
  h: number,
  warnings: Set<string>,
): MastersResult {
  const masters = new Map<string, MasterBundle>();
  const layouts = new Map<string, LayoutBundle>();
  const layoutOrder: string[] = [];
  let defaultTheme: SlidesTheme | undefined;

  for (const mp of masterParts) {
    const built = buildOneMaster(mp, pack, w, h, warnings);
    defaultTheme ??= built.master.bundle.theme;
    masters.set(mp, built.master);
    for (const l of built.layouts) {
      if (layouts.has(l.info.part)) continue;
      layouts.set(l.info.part, l);
      layoutOrder.push(l.info.part);
    }
  }

  if (!defaultTheme) {
    const t1 = [...pack.index.keys()].find((k) => /^ppt\/theme\/theme\d+\.xml$/.test(k));
    defaultTheme = t1 ? parseTheme(readPartBytes(pack, t1)) : parseTheme(undefined);
  }
  return { masters, layoutOrder, layouts, defaultTheme };
}

export function baseShapeCtxForBundle(
  part: string,
  bundle: ThemeBundle,
  w: number,
  h: number,
  num: number,
  masterRoot: XmlNode | undefined,
  masterPh: Map<string, PhTemplate>,
  layoutPh: Map<string, PhTemplate>,
  warnings: Set<string>,
): ShapeParseCtx {
  return baseCtx(part, bundle, w, h, num, masterRoot, masterPh, layoutPh, warnings);
}
