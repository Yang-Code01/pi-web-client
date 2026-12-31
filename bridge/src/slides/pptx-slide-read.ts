/**
 * 单页幻灯片读取与左栏摘要（标题、大纲、备注预览、批注数、切换与节归属）。
 */
import { child, findDeep, localName, parseXml, type XmlNode } from "./xmltree.ts";
import { DEFAULT_COLOR_MAP, parseTextBody, resolvePartPath, themeSlot } from "./ooxml-common.ts";
import { parseSpTree, type PhTemplate } from "./pptx-shapes.ts";
import {
  hyperlinkMapFromRels,
  notesTextFromXml,
  parseAnimGroups,
  parseBg,
  parseComments,
  parseTransition,
} from "./pptx-parts.ts";
import {
  attachCharts,
  baseShapeCtxForBundle,
  readRelsOf,
  readXmlPartOf,
  spTreeOf,
  type PackAccess,
} from "./pptx-pack-types.ts";
import type { LayoutBundle, MasterBundle, ThemeBundle } from "./pptx-masters.ts";
import type { PptxDoc } from "./pptx.ts";
import type { SlidesSlide, SlidesSlideSummary } from "./protocol.ts";

interface RelLike {
  id: string;
  type: string;
  target: string;
  external: boolean;
}

function relTargetOfType(fromPart: string, rels: Map<string, RelLike>, typeName: string): string | undefined {
  for (const r of rels.values()) {
    if (r.type !== typeName || r.external) continue;
    return r.target.startsWith("/") ? r.target.slice(1) : resolvePartPath(fromPart, r.target);
  }
  return undefined;
}

function bundleForSlide(
  doc: PptxDoc,
  part: string,
): { layout?: LayoutBundle; master?: MasterBundle; bundle: ThemeBundle; layoutPart?: string } {
  const rels = readRelsOf(doc, part);
  const layoutPart = relTargetOfType(part, rels, "slideLayout");
  const layout = layoutPart ? doc.layouts.get(layoutPart) : undefined;
  const master = layout ? doc.masters.get(layout.masterPart) : undefined;
  const bundle: ThemeBundle = layout
    ? layout.bundle
    : master
      ? master.bundle
      : { theme: doc.theme, themeXml: undefined, colorMap: DEFAULT_COLOR_MAP };
  return { layout, master, bundle, layoutPart };
}

function commentsCountFor(doc: PptxDoc, part: string, rels: Map<string, RelLike>, pack: PackAccess): number {
  for (const r of rels.values()) {
    if (r.type !== "comments" && !r.target.includes("comment")) continue;
    const cp = r.target.startsWith("/") ? r.target.slice(1) : resolvePartPath(part, r.target);
    if (!pack.index.has(cp)) continue;
    const root = readXmlPartOf(pack, cp);
    if (root) return parseComments([root], doc.authorMap).length;
  }
  return 0;
}

function isTitlePh(t: string | undefined): boolean {
  return t === "title" || t === "ctrTitle";
}

function isBodyPh(t: string | undefined): boolean {
  return !t || ["body", "subTitle", "obj"].includes(t);
}

function pushParaOutline(
  paras: { level?: number; runs: { t: string }[] }[],
  isTitle: boolean,
  shapeId: string,
  outline: SlidesSlideSummary["outline"],
  onTitle: (t: string) => void,
): void {
  for (const p of paras) {
    const t = p.runs
      .map((r) => r.t)
      .join("")
      .trim();
    if (!t) continue;
    if (isTitle) onTitle(t);
    if (outline.length < 60)
      outline.push({ text: t.slice(0, 300), level: isTitle ? 0 : Math.min(9, (p.level ?? 0) + 1), shapeId });
  }
}

function outlineFromSpTree(
  doc: PptxDoc,
  root: XmlNode,
  bundle: ThemeBundle,
): { outline: SlidesSlideSummary["outline"]; title: string } {
  const outline: SlidesSlideSummary["outline"] = [];
  let title = "";
  let shapeId = 0;
  const ctx = { theme: bundle.theme, colorMap: bundle.colorMap };
  const onTitle = (t: string) => {
    if (!title) title = t;
  };

  for (const sp of topSpElements(spTreeOf(root))) {
    const phType = spPhType(sp);
    if (!isTitlePh(phType) && !isBodyPh(phType)) continue;
    const text = parseTextBody(child(sp, "txBody"), ctx, {
      defaultFontSize: isTitlePh(phType) ? 32 : 18,
      defaultColor: ctx.theme.colors[themeSlot("tx1", ctx.colorMap)] ?? "#1d1d1f",
      slideIndex: doc.firstSlideNumber,
    });
    if (!text) continue;
    pushParaOutline(text.paras, isTitlePh(phType), String(shapeId++), outline, onTitle);
  }
  const fallback = `第 ${outline.length} 页`;
  return { outline, title: (title || firstOutlineText(outline) || fallback).slice(0, 200) };
}

function firstOutlineText(outline: SlidesSlideSummary["outline"]): string {
  return outline[0]?.text ?? "";
}

function topSpElements(tree: XmlNode | undefined): XmlNode[] {
  const out: XmlNode[] = [];
  if (!tree) return out;
  for (const k of tree.kids) {
    if (typeof k !== "string" && localName(k.tag) === "sp") out.push(k);
  }
  return out;
}

function spPhType(sp: XmlNode): string | undefined {
  const ph = findDeep(child(child(sp, "nvSpPr"), "nvPr"), "ph");
  return ph ? ph.attrs.type || "obj" : undefined;
}

export function summarizePptxSlide(doc: PptxDoc, id: number, part: string, index: number): SlidesSlideSummary {
  const pack: PackAccess = doc;
  const root = readXmlPartOf(pack, part) ?? parseXml("<p:sld/>");
  const rels = readRelsOf(pack, part);
  const { bundle } = bundleForSlide(doc, part);
  const { outline, title } = outlineFromSpTree(doc, root, bundle);
  const notesPart = relTargetOfType(part, rels, "notesSlide");
  const notesRoot = notesPart ? readXmlPartOf(pack, notesPart) : undefined;
  const notesText = notesRoot ? notesTextFromXml(notesRoot) : "";
  return {
    id,
    part,
    index,
    title,
    hidden: root.attrs.show === "0",
    transition: parseTransition(root),
    sectionId: sectionIdOf(doc, id),
    notesPreview: notesText.slice(0, 300),
    outline: outline.slice(0, 60),
    commentCount: commentsCountFor(doc, part, rels, pack),
  };
}

function sectionIdOf(doc: PptxDoc, id: number): string | undefined {
  const list = doc.meta?.sections ?? [];
  for (const s of list) if (s.slideIds.includes(id)) return s.id;
  return undefined;
}

function layerShapes(master?: MasterBundle, layout?: LayoutBundle): SlidesSlide["shapes"] {
  const out: SlidesSlide["shapes"] = [];
  if (master) for (const s of master.info.shapes) out.push({ ...s, id: `m:${master.info.part}:${s.id}` });
  if (layout) for (const s of layout.info.shapes) out.push({ ...s, id: `l:${layout.info.part}:${s.id}` });
  return out;
}

function commentsOfSlide(
  doc: PptxDoc,
  part: string,
  rels: Map<string, RelLike>,
  pack: PackAccess,
): SlidesSlide["comments"] {
  const out: SlidesSlide["comments"] = [];
  for (const r of rels.values()) {
    if (r.type !== "comments" && !r.target.includes("comment")) continue;
    const cp = r.target.startsWith("/") ? r.target.slice(1) : resolvePartPath(part, r.target);
    const cRoot = readXmlPartOf(pack, cp);
    if (cRoot) out.push(...parseComments([cRoot], doc.authorMap));
  }
  return out;
}

function notesOfSlide(part: string, rels: Map<string, RelLike>, pack: PackAccess): string {
  const notesPart = relTargetOfType(part, rels, "notesSlide");
  const root = notesPart ? readXmlPartOf(pack, notesPart) : undefined;
  return root ? notesTextFromXml(root) : "";
}

function bgOfSlide(
  root: XmlNode,
  bundle: ThemeBundle,
  layout?: LayoutBundle,
  master?: MasterBundle,
): SlidesSlide["bg"] {
  return parseBg(child(root, "cSld"), bundle) ?? layout?.info.bg ?? master?.info.bg;
}

export function readPptxSlideFull(doc: PptxDoc, part: string): SlidesSlide {
  const cached = doc.slideCache.get(part);
  if (cached) return cached;
  const pack: PackAccess = doc;
  const root = readXmlPartOf(pack, part);
  if (!root) throw Object.assign(new Error("找不到这张幻灯片的内容"), { code: "slides_page_missing" });
  const index = doc.partToIndex.get(part) ?? 0;
  const id = doc.partToSlideId.get(part) ?? index + 1;
  const rels = readRelsOf(pack, part);
  const { layout, master, bundle, layoutPart } = bundleForSlide(doc, part);
  const showMasterSp = root.attrs.showMasterSp !== "0" && (layout?.info.showMasterSp ?? true);

  const emptyPh = new Map<string, PhTemplate>();
  const ctx = baseShapeCtxForBundle(
    part,
    bundle,
    doc.width,
    doc.height,
    doc.firstSlideNumber + index,
    master?.root,
    master?.ph ?? emptyPh,
    layout?.ph ?? emptyPh,
    doc.warnings,
  );
  ctx.rels = rels;
  ctx.resolvePart = (t: string) => resolvePartPath(part, t);
  ctx.hyperlinks = hyperlinkMapFromRels(rels, part, (t) => resolvePartPath(part, t), doc.partToIndex);

  const ownShapes = parseSpTree(spTreeOf(root), ctx);
  attachCharts(spTreeOf(root), ownShapes, ctx, pack);
  const shapes = [...(showMasterSp ? layerShapes(master, layout) : []), ...ownShapes];

  const slide: SlidesSlide = {
    id,
    part,
    index,
    hidden: root.attrs.show === "0",
    bg: bgOfSlide(root, bundle, layout, master),
    transition: parseTransition(root),
    shapes,
    notes: notesOfSlide(part, rels, pack),
    comments: commentsOfSlide(doc, part, rels, pack),
    anim: parseAnimGroups(root),
    layoutPart,
  };
  doc.slideCache.set(part, slide);
  return slide;
}
