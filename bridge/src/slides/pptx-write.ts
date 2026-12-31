/**
 * `.pptx` 页级写回（D658）：新建 / 复制 / 删除 / 移动 / 隐藏幻灯片、节增删改排、备注编辑，以及跨文件「重用幻灯片」。
 * 安全策略：mtime 乐观锁与 `.bak` 备份在 `service.ts`；本文件只对内存 `FileMap` 做原子 XML 与关系编辑。
 * 交叉引用同步：`p:sldIdLst` ↔ `presentation.xml.rels` ↔ `[Content_Types].xml` ↔ `p14:sectionLst` ↔ `sldMasterIdLst`。
 */
import fs from "node:fs";
import { strToU8, unzipSync, zipSync } from "fflate";
import { child, children, makeNode, parseXml, removeNode, serializeXml, type XmlNode } from "./xmltree.ts";
import { defNum, nonEmptyStr } from "./coerce.ts";
import {
  allocPartName,
  allocRelId,
  copyPartGraph,
  ensureContentType,
  readRelsFromFiles,
  relsPath,
  relativeTarget,
  removeContentType,
  writeRelsToFiles,
  type FileMap,
  type RelEntry,
} from "./part-copy.ts";
import { resolvePartPath } from "./ooxml-common.ts";
import { currentSlideSectionMarks, readSections, rebuildSectionsInOrder } from "./sections-xml.ts";
import type { SlidesPageWriteOp } from "./protocol.ts";

const P_NS = "http://schemas.openxmlformats.org/presentationml/2006/main";
const R_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

const CT_SLIDE = "application/vnd.openxmlformats-officedocument.presentationml.slide+xml";
const CT_NOTES = "application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml";
const CT_MASTER = "application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml";
const CT_NOTES_MASTER = "application/vnd.openxmlformats-officedocument.presentationml.notesMaster+xml";
const CT_PRES = "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml";

const REL_BASE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
const REL_SLIDE = `${REL_BASE}slide`;
const REL_SLIDE_LAYOUT = `${REL_BASE}slideLayout`;
const REL_NOTES_SLIDE = `${REL_BASE}notesSlide`;
const REL_NOTES_MASTER = `${REL_BASE}notesMaster`;
const REL_MASTER = `${REL_BASE}slideMaster`;
const REL_THEME = `${REL_BASE}theme`;

function err(code: string, msg: string): Error {
  return Object.assign(new Error(msg), { code });
}

function makeRel(id: string, type: string, target: string, mode?: string): RelEntry {
  const attrs: Record<string, string> = { Id: id, Type: type, Target: target };
  if (mode) attrs.TargetMode = mode;
  return { id, type, target, mode, rawAttrs: attrs, attrOrder: Object.keys(attrs) };
}

function readRelsOrEmpty(files: FileMap, part: string): RelEntry[] {
  return readRelsFromFiles(files, part);
}

function relTargetFor(fromPart: string, rels: RelEntry[], id: string | undefined): string | undefined {
  if (!id) return undefined;
  const rel = rels.find((r) => r.id === id);
  if (!rel || rel.mode === "External") return undefined;
  return rel.target.startsWith("/") ? rel.target.slice(1) : resolvePartPath(fromPart, rel.target);
}

function presPartOf(files: FileMap): string {
  const raw = files["_rels/.rels"];
  if (raw) {
    const root = parseXml(raw);
    for (const r of children(root, "Relationship")) {
      const type = r.attrs.Type ?? "";
      const target = r.attrs.Target ?? "";
      if (type.endsWith("/officeDocument") && target) return target.replace(/^\/+/, "");
    }
  }
  if (files["ppt/presentation.xml"]) return "ppt/presentation.xml";
  throw err("slides_write_structure", "找不到 presentation.xml");
}

interface SlideListView {
  node: XmlNode;
  ids: XmlNode[];
  rIds: string[];
  parts: string[];
}

function currentSlideList(files: FileMap, presPart: string, presRoot: XmlNode): SlideListView {
  let lst = child(presRoot, "sldIdLst");
  if (!lst) {
    lst = makeNode("p:sldIdLst");
    const masterLst = child(presRoot, "sldMasterIdLst");
    const idx = masterLst ? presRoot.kids.indexOf(masterLst) : -1;
    if (idx >= 0) presRoot.kids.splice(idx + 1, 0, lst);
    else presRoot.kids.unshift(lst);
  }
  const ids = children(lst, "sldId");
  const presRels = readRelsOrEmpty(files, presPart);
  const rIds = ids.map((n) => n.attrs["r:id"]);
  const parts = rIds.map((rid) => relTargetFor(presPart, presRels, rid) ?? "");
  return { node: lst, ids, rIds, parts };
}

function writeSlideList(lst: XmlNode, entries: { id: string; rId: string }[]): void {
  lst.kids = entries.map((e) => makeNode("p:sldId", { id: e.id, "r:id": e.rId }));
}

function nextSlideIdNum(ids: XmlNode[]): string {
  let max = 255;
  for (const n of ids) {
    const v = Number(n.attrs.id);
    if (Number.isFinite(v) && v > max) max = v;
  }
  return String(Math.min(2147483647, max + 1));
}

function nextMasterIdNum(mlst: XmlNode): string {
  let m = 2147483648;
  for (const n of children(mlst, "sldMasterId")) {
    const v = Number(n.attrs.id);
    if (Number.isFinite(v)) m = Math.max(m, v);
  }
  return String(Math.min(4294967294, m + 1));
}

export interface ExecCtx {
  files: FileMap;
  presPart: string;
  presRoot: XmlNode;
  warnings: string[];
  crossMemo: Map<string, string>;
  /** 同批次新建/复制的临时引用（`refId` → 真实 part 路径）。 */
  refs: Map<string, string>;
}

export function createExecCtx(files: FileMap): ExecCtx {
  const presPart = presPartOf(files);
  return { files, presPart, presRoot: parseXml(files[presPart]), warnings: [], crossMemo: new Map(), refs: new Map() };
}

// ------------------------------------------------------------------ 母版注册

function registerMasterInPres(ctx: ExecCtx, masterPart: string): void {
  const { files, presPart, presRoot } = ctx;
  const presRels = readRelsOrEmpty(files, presPart);
  let rId = presRels.find((r) => r.type === REL_MASTER && relTargetFor(presPart, presRels, r.id) === masterPart)?.id;
  if (!rId) {
    rId = allocRelId(presRels);
    presRels.push(makeRel(rId, REL_MASTER, relativeTarget(presPart, masterPart)));
    writeRelsToFiles(files, presPart, presRels);
  }
  let mlst = child(presRoot, "sldMasterIdLst");
  if (!mlst) {
    mlst = makeNode("p:sldMasterIdLst");
    presRoot.kids.unshift(mlst);
  }
  const present = children(mlst, "sldMasterId").some((n) => n.attrs["r:id"] === rId);
  if (!present) {
    mlst.kids.push(makeNode("p:sldMasterId", { id: nextMasterIdNum(mlst), "r:id": rId }));
  }
  ensureContentType(files, masterPart, CT_MASTER);
}

// ------------------------------------------------------------------ 备注读写

function ensureNotesMaster(ctx: ExecCtx): string {
  const { files, presPart, presRoot } = ctx;
  const presRels = readRelsOrEmpty(files, presPart);
  const nmRel = presRels.find((r) => r.type === REL_NOTES_MASTER);
  const existingPath = nmRel ? relTargetFor(presPart, presRels, nmRel.id) : undefined;
  if (existingPath && files[existingPath]) return existingPath;

  const found = Object.keys(files).find((k) => /^ppt\/notesMasters\/notesMaster\d+\.xml$/.test(k));
  if (found) return found;

  const nmPart = allocPartName(files, "ppt/notesMasters/notesMaster", ".xml");
  files[nmPart] = strToU8(minimalNotesMasterXml());
  ensureContentType(files, nmPart, CT_NOTES_MASTER);
  const nmRels: RelEntry[] = [];
  const themePart = Object.keys(files).find((k) => /^ppt\/theme\/theme\d+\.xml$/.test(k));
  if (themePart) nmRels.push(makeRel("rId1", REL_THEME, relativeTarget(nmPart, themePart)));
  writeRelsToFiles(files, nmPart, nmRels);

  const rid = allocRelId(presRels);
  presRels.push(makeRel(rid, REL_NOTES_MASTER, relativeTarget(presPart, nmPart)));
  writeRelsToFiles(files, presPart, presRels);

  let nml = child(presRoot, "notesMasterIdLst");
  if (!nml) {
    nml = makeNode("p:notesMasterIdLst");
    const sldIdLst = child(presRoot, "sldIdLst");
    const pos = sldIdLst ? presRoot.kids.indexOf(sldIdLst) : presRoot.kids.length;
    presRoot.kids.splice(pos, 0, nml);
  }
  nml.kids.push(makeNode("p:notesMasterId", { "r:id": rid }));
  return nmPart;
}

function findOrCreateNotesSlide(ctx: ExecCtx, slidePart: string): string {
  const { files } = ctx;
  const sRels = readRelsOrEmpty(files, slidePart);
  const existing = sRels.find((r) => r.type === REL_NOTES_SLIDE);
  if (existing) {
    const p = relTargetFor(slidePart, sRels, existing.id);
    if (p && files[p]) return p;
  }

  const nmPart = ensureNotesMaster(ctx);
  const notesPart = allocPartName(files, "ppt/notesSlides/notesSlide", ".xml");
  files[notesPart] = strToU8(minimalNotesSlideXml());
  ensureContentType(files, notesPart, CT_NOTES);
  writeRelsToFiles(files, notesPart, [
    makeRel("rId1", REL_NOTES_MASTER, relativeTarget(notesPart, nmPart)),
    makeRel("rId2", REL_SLIDE, relativeTarget(notesPart, slidePart)),
  ]);
  sRels.push(makeRel(allocRelId(sRels), REL_NOTES_SLIDE, relativeTarget(slidePart, notesPart)));
  writeRelsToFiles(files, slidePart, sRels);
  return notesPart;
}

function minimalNotesMasterXml(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:notesMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${R_NS}" xmlns:p="${P_NS}"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr><p:sp><p:nvSpPr><p:cNvPr id="2" name="Notes Placeholder 1"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="685800" y="4400550"/><a:ext cx="5486400" cy="3600450"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="zh-CN"/></a:p></p:txBody></p:sp></p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:notesStyle><a:lvl1pPr marL="0" algn="l"><a:defRPr sz="1200"/></a:lvl1pPr></p:notesStyle></p:notesMaster>`;
}

function minimalNotesSlideXml(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${R_NS}" xmlns:p="${P_NS}"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr><p:sp><p:nvSpPr><p:cNvPr id="2" name="Notes Placeholder 1"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="zh-CN"/></a:p></p:txBody></p:sp></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>`;
}

function notesTargetSp(spTree: XmlNode | undefined): XmlNode | undefined {
  let fallback: XmlNode | undefined;
  for (const sp of children(spTree, "sp")) {
    const ph = child(child(child(sp, "nvSpPr"), "nvPr"), "ph");
    if (ph?.attrs.type === "body") return sp;
    fallback ??= sp;
  }
  return (fallback ?? spTree) ? fallback : undefined;
}

function paragraphNodesFromText(text: string): XmlNode[] {
  return text
    .split(/\r?\n/)
    .map((line) =>
      line
        ? makeNode("a:p", {}, [
            makeNode("a:r", {}, [makeNode("a:rPr", { lang: "zh-CN", dirty: "0" }), makeNode("a:t", {}, [line])]),
          ])
        : makeNode("a:p", {}, [makeNode("a:endParaRPr", { lang: "zh-CN" })]),
    );
}

export function writeNotesText(files: FileMap, notesPart: string, text: string): void {
  const raw = files[notesPart];
  if (!raw) return;
  const root = parseXml(raw);
  const spTree = child(child(root, "cSld"), "spTree");
  const targetSp = notesTargetSp(spTree) ?? makeFallbackNotesSp(spTree);
  if (!targetSp) return;
  let txBody = child(targetSp, "txBody");
  if (!txBody) {
    txBody = makeNode("p:txBody", {}, [makeNode("a:bodyPr"), makeNode("a:lstStyle")]);
    targetSp.kids.push(txBody);
  }
  txBody.kids = txBody.kids.filter((k) => typeof k === "string" && k.trim() !== "");
  for (const p of paragraphNodesFromText(text)) txBody.kids.push(p);
  files[notesPart] = strToU8(serializeXml(root));
}

function makeFallbackNotesSp(spTree: XmlNode | undefined): XmlNode | undefined {
  if (!spTree) return undefined;
  const sp = parseXml(
    `<p:sp xmlns:p="${P_NS}" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:nvSpPr><p:cNvPr id="2" name="Notes"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p/></p:txBody></p:sp>`,
  );
  spTree.kids.push(sp);
  return sp;
}

// ------------------------------------------------------------------ 页操作原子函数

function newBlankSlideXml(layoutXml: XmlNode | undefined): string {
  const lType = layoutXml?.attrs.type ?? "obj";
  const shapes: string[] = [];
  if (lType !== "blank") {
    const titleType = lType === "title" ? "ctrTitle" : "title";
    shapes.push(
      `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title 1"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="${titleType}"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="zh-CN"/></a:p></p:txBody></p:sp>`,
    );
    if (!["titleOnly", "title", "secHead"].includes(lType)) {
      shapes.push(
        `<p:sp><p:nvSpPr><p:cNvPr id="3" name="Content Placeholder 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="zh-CN"/></a:p></p:txBody></p:sp>`,
      );
    }
  }
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${R_NS}" xmlns:p="${P_NS}"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>${shapes.join("")}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
}

function layoutsOfFirstMaster(files: FileMap, presPart: string, presRoot: XmlNode): string[] {
  const presRels = readRelsOrEmpty(files, presPart);
  const masterId = children(child(presRoot, "sldMasterIdLst"), "sldMasterId")[0]?.attrs["r:id"];
  const masterPart = masterId ? relTargetFor(presPart, presRels, masterId) : undefined;
  if (!masterPart || !files[masterPart]) {
    return Object.keys(files).filter((k) => /^ppt\/slideLayouts\/slideLayout\d+\.xml$/.test(k));
  }
  const mRels = readRelsOrEmpty(files, masterPart);
  const mRoot = parseXml(files[masterPart]);
  const rids = children(child(mRoot, "sldLayoutIdLst"), "sldLayoutId").map((x) => x.attrs["r:id"]);
  return rids.map((rid) => relTargetFor(masterPart, mRels, rid)).filter((p): p is string => Boolean(p && files[p]));
}

function resolveTargetLayoutPart(ctx: ExecCtx, requested?: string): string {
  if (requested && ctx.files[requested]) return requested;
  const layouts = layoutsOfFirstMaster(ctx.files, ctx.presPart, ctx.presRoot);
  const titleLayout = layouts.find((p) => parseXml(ctx.files[p]).attrs.type === "title");
  return titleLayout ?? layouts[0] ?? "";
}

function ensureSlideLayoutRel(files: FileMap, slidePart: string, layoutPart: string): void {
  const sRels = readRelsOrEmpty(files, slidePart).filter((r) => r.type !== REL_SLIDE_LAYOUT);
  sRels.push(makeRel(allocRelId(sRels), REL_SLIDE_LAYOUT, relativeTarget(slidePart, layoutPart)));
  writeRelsToFiles(files, slidePart, sRels);
}

function insertSlideIntoOrder(ctx: ExecCtx, newPart: string, afterPart: string | null): number {
  const { files, presPart, presRoot } = ctx;
  const list = currentSlideList(files, presPart, presRoot);
  const presRels = readRelsOrEmpty(files, presPart);
  const newRId = allocRelId(presRels);
  presRels.push(makeRel(newRId, REL_SLIDE, relativeTarget(presPart, newPart)));
  writeRelsToFiles(files, presPart, presRels);
  ensureContentType(files, newPart, CT_SLIDE);

  const newIdStr = nextSlideIdNum(list.ids);
  const newId = defNum(newIdStr, 256);
  const entries = list.ids.map((n, i) => ({ id: n.attrs.id, rId: list.rIds[i], part: list.parts[i] }));
  const marks = currentSlideSectionMarks(
    presRoot,
    list.ids.map((n) => Number(n.attrs.id)),
  );
  const pos = afterPart ? list.parts.indexOf(afterPart) : -1;
  const insertAt = pos >= 0 ? pos + 1 : 0;
  const neighbor = entries[insertAt - 1] ?? entries[insertAt];
  marks.set(newId, neighbor ? marks.get(Number(neighbor.id)) : undefined);
  entries.splice(insertAt, 0, { id: newIdStr, rId: newRId, part: newPart });
  writeSlideList(
    list.node,
    entries.map((e) => ({ id: e.id, rId: e.rId })),
  );
  rebuildSectionsInOrder(
    presRoot,
    entries.map((e) => Number(e.id)),
    marks,
  );
  return newId;
}

function ensureCopiedLayoutRel(ctx: ExecCtx, dstPart: string, srcPart: string, opts?: DupOpts): void {
  const sRels = readRelsOrEmpty(ctx.files, dstPart);
  if (sRels.some((r) => r.type === REL_SLIDE_LAYOUT)) return;
  const rawSrc = opts?.readSrc ? opts.readSrc(relsPath(srcPart)) : ctx.files[relsPath(srcPart)];
  if (!rawSrc) return;
  const srcRels = readRelsFromXml(rawSrc);
  const lRel = srcRels.find((r) => r.type === REL_SLIDE_LAYOUT);
  const target = lRel ? relTargetFor(srcPart, srcRels, lRel.id) : undefined;
  if (!target || !ctx.files[target]) return;
  sRels.push(makeRel(allocRelId(sRels), REL_SLIDE_LAYOUT, relativeTarget(dstPart, target)));
  writeRelsToFiles(ctx.files, dstPart, sRels);
}

interface DupOpts {
  readSrc?: (p: string) => Uint8Array | undefined;
  sourceKey?: string;
  cloneLayouts?: boolean;
  copyNotes?: boolean;
  onNewMaster?: (p: string) => void;
}

function readRelsFromXml(raw: Uint8Array): RelEntry[] {
  return children(parseXml(raw), "Relationship").map((k) => ({
    id: k.attrs.Id ?? "",
    type: k.attrs.Type ?? "",
    target: k.attrs.Target ?? "",
    mode: k.attrs.TargetMode,
    rawAttrs: { ...k.attrs },
    attrOrder: [...k.attrOrder],
  }));
}

function duplicateSlidePart(ctx: ExecCtx, srcPart: string, opts?: DupOpts): string {
  const readSrc = opts?.readSrc ?? ((p: string) => ctx.files[p]);
  const dstPart = copyPartGraph(srcPart, ctx.files, {
    sourceKey: opts?.sourceKey ?? "self",
    readSrc,
    dstPresPart: ctx.presPart,
    copyNotes: opts?.copyNotes ?? true,
    cloneLayouts: opts?.cloneLayouts ?? false,
    memo: opts?.sourceKey ? ctx.crossMemo : undefined,
    onNewMaster: opts?.onNewMaster,
  });
  ensureCopiedLayoutRel(ctx, dstPart, srcPart, opts);
  return dstPart;
}

function removePartAndRels(files: FileMap, part: string): void {
  delete files[part];
  delete files[relsPath(part)];
  removeContentType(files, part);
}

function clearSlideShapes(files: FileMap, slidePart: string): void {
  const raw = files[slidePart];
  if (!raw) return;
  const root = parseXml(raw);
  const spTree = child(child(root, "cSld"), "spTree");
  if (!spTree) return;
  spTree.kids = spTree.kids.filter(
    (k) =>
      typeof k === "string" || !["sp", "pic", "graphicFrame", "grpSp", "cxnSp"].includes(k.tag.split(":").pop() ?? ""),
  );
  files[slidePart] = strToU8(serializeXml(root));
}

function removeSlidePart(ctx: ExecCtx, targetPart: string): void {
  const { files, presPart, presRoot } = ctx;
  const list = currentSlideList(files, presPart, presRoot);
  const idx = list.parts.indexOf(targetPart);
  if (idx < 0) return;
  if (list.parts.length <= 1) {
    clearSlideShapes(files, targetPart);
    ctx.warnings.push("演示文稿至少需要保留 1 张幻灯片，已改为清空最后一页的内容");
    return;
  }
  const nextEntries = list.ids.map((n, i) => ({ id: n.attrs.id, rId: list.rIds[i] })).filter((_, i) => i !== idx);
  writeSlideList(list.node, nextEntries);
  const marks = currentSlideSectionMarks(
    presRoot,
    nextEntries.map((e) => Number(e.id)),
  );

  writeRelsToFiles(
    files,
    presPart,
    readRelsOrEmpty(files, presPart).filter((r) => r.id !== list.rIds[idx]),
  );
  const sRels = readRelsOrEmpty(files, targetPart);
  for (const r of sRels) {
    if (r.type !== REL_NOTES_SLIDE && !r.type.endsWith("/comments")) continue;
    const childPart = relTargetFor(targetPart, sRels, r.id);
    if (childPart && files[childPart]) removePartAndRels(files, childPart);
  }
  removePartAndRels(files, targetPart);
  rebuildSectionsInOrder(
    presRoot,
    nextEntries.map((e) => Number(e.id)),
    marks,
  );
}

function moveSlideInOrder(ctx: ExecCtx, part: string, afterPart: string | null): void {
  if (part === afterPart) return;
  const { presRoot } = ctx;
  const list = currentSlideList(ctx.files, ctx.presPart, presRoot);
  const entries = list.ids.map((n, i) => ({ id: n.attrs.id, rId: list.rIds[i], part: list.parts[i] }));
  const marks = currentSlideSectionMarks(
    presRoot,
    list.ids.map((n) => Number(n.attrs.id)),
  );
  const from = entries.findIndex((e) => e.part === part);
  if (from < 0) return;
  const [moved] = entries.splice(from, 1);
  const to = afterPart ? entries.findIndex((e) => e.part === afterPart) : -1;
  entries.splice(to >= 0 ? to + 1 : 0, 0, moved);
  writeSlideList(
    list.node,
    entries.map((e) => ({ id: e.id, rId: e.rId })),
  );
  rebuildSectionsInOrder(
    presRoot,
    entries.map((e) => Number(e.id)),
    marks,
  );
}

// ------------------------------------------------------------------ 节操作（按类型拆 4 个小函数）

function sectionOpAdd(ctx: ExecCtx, op: Extract<SlidesPageWriteOp, { t: "addSection" }>): void {
  const { presRoot } = ctx;
  const list = currentSlideList(ctx.files, ctx.presPart, presRoot);
  const orderedIds = list.ids.map((n) => Number(n.attrs.id));
  const marks = currentSlideSectionMarks(presRoot, orderedIds);
  const origMarks = new Map(marks);

  const guid = cryptoGuid();
  const info = { secKey: guid, name: nonEmptyStr(op.name, "新节"), guid };
  const idx = op.beforePart ? list.parts.indexOf(op.beforePart) : -1;
  const startPos = op.beforePart ? (idx >= 0 ? idx : orderedIds.length) : 0;
  const origMarkAtStart = origMarks.get(orderedIds[startPos] ?? -1);

  for (let i = startPos; i < orderedIds.length; i++) {
    const m = marks.get(orderedIds[i]);
    if (i > startPos && m && origMarkAtStart && m.secKey !== origMarkAtStart.secKey) break;
    marks.set(orderedIds[i], info);
  }
  rebuildSectionsInOrder(presRoot, orderedIds, marks);
}

function sectionOpRename(ctx: ExecCtx, op: Extract<SlidesPageWriteOp, { t: "renameSection" }>): void {
  const { presRoot } = ctx;
  const list = currentSlideList(ctx.files, ctx.presPart, presRoot);
  const orderedIds = list.ids.map((n) => Number(n.attrs.id));
  const marks = currentSlideSectionMarks(presRoot, orderedIds);
  const cleanTarget = op.id.replace(/^\{|\}$/g, "");
  for (const [, m] of marks) {
    if (m && (m.secKey === op.id || m.guid.replace(/^\{|\}$/g, "") === cleanTarget)) m.name = op.name;
  }
  rebuildSectionsInOrder(presRoot, orderedIds, marks);
}

function neighborSectionMark(
  marks: Map<number, { secKey: string; name: string; guid: string } | undefined>,
  orderedIds: number[],
  positions: number[],
  tKey: string,
  dir: -1 | 1,
): { secKey: string; name: string; guid: string } | undefined {
  const start = dir < 0 ? (positions[0] ?? 0) - 1 : (positions[positions.length - 1] ?? 0) + 1;
  for (let i = start; i >= 0 && i < orderedIds.length; i += dir) {
    const m = marks.get(orderedIds[i]);
    if (m && m.secKey !== tKey) return m;
  }
  return undefined;
}

function sectionOpRemove(ctx: ExecCtx, op: Extract<SlidesPageWriteOp, { t: "removeSection" }>): void {
  const { presRoot } = ctx;
  const list = currentSlideList(ctx.files, ctx.presPart, presRoot);
  const orderedIds = list.ids.map((n) => Number(n.attrs.id));
  const marks = currentSlideSectionMarks(presRoot, orderedIds);
  const target = readSections(presRoot).find((s) => s.id === op.id || s.slideIds.join(",") === op.id);
  const tMark = target ? marks.get(target.slideIds[0]) : undefined;
  if (target && tMark) {
    const positions = target.slideIds
      .map((id) => orderedIds.indexOf(id))
      .filter((p) => p >= 0)
      .sort((a, b) => a - b);
    const inherit =
      neighborSectionMark(marks, orderedIds, positions, tMark.secKey, -1) ??
      neighborSectionMark(marks, orderedIds, positions, tMark.secKey, 1);
    for (const p of positions) marks.set(orderedIds[p], inherit);
  }
  rebuildSectionsInOrder(presRoot, orderedIds, marks);
}

function reorderIdsBySectionOrder(
  orderedIds: number[],
  marks: Map<number, { secKey: string } | undefined>,
  order: string[],
): number[] {
  const grouped = new Map<string, number[]>();
  for (const id of orderedIds) {
    const k = marks.get(id)?.secKey ?? "__none__";
    grouped.set(k, [...(grouped.get(k) ?? []), id]);
  }
  const nextOrdered: number[] = [];
  if (orderedIds.length && marks.get(orderedIds[0]) === undefined) nextOrdered.push(...(grouped.get("__none__") ?? []));
  for (const k of order) for (const id of grouped.get(k) ?? []) nextOrdered.push(id);
  for (const id of orderedIds) if (!nextOrdered.includes(id)) nextOrdered.push(id);
  return nextOrdered;
}

function sectionOpMove(ctx: ExecCtx, op: Extract<SlidesPageWriteOp, { t: "moveSection" }>): void {
  const { presRoot } = ctx;
  const secs = readSections(presRoot);
  const idx = secs.findIndex((s) => s.id === op.id);
  const to = idx + op.dir;
  if (idx < 0 || to < 0 || to >= secs.length) return;

  const list = currentSlideList(ctx.files, ctx.presPart, presRoot);
  const orderedIds = list.ids.map((n) => Number(n.attrs.id));
  const marks = currentSlideSectionMarks(presRoot, orderedIds);
  const order = secs.map((s) => marks.get(s.slideIds[0])?.secKey ?? s.id);
  const [movedKey] = order.splice(idx, 1);
  order.splice(to, 0, movedKey);

  const nextOrdered = reorderIdsBySectionOrder(orderedIds, marks, order);

  const byId = new Map<number, { id: string; rId: string }>();
  list.ids.forEach((n, i) => byId.set(Number(n.attrs.id), { id: n.attrs.id, rId: list.rIds[i] }));
  writeSlideList(list.node, nextOrdered.map((id) => byId.get(id)!).filter(Boolean));
  rebuildSectionsInOrder(presRoot, nextOrdered, marks);
}

function cryptoGuid(): string {
  const h = "0123456789ABCDEF";
  const pick = (n: number) => Array.from({ length: n }, () => h[Math.floor(Math.random() * 16)]).join("");
  return `{${pick(8)}-${pick(4)}-4${pick(3)}-A${pick(3)}-${pick(12)}}`;
}

// ------------------------------------------------------------------ 分派入口

type OpHandler = (ctx: ExecCtx, op: SlidesPageWriteOp) => string | void;

function execNewSlide(ctx: ExecCtx, op: Extract<SlidesPageWriteOp, { t: "newSlide" }>): string {
  const after = op.afterPart;
  if (op.source === "duplicate" && (op.fromPart || after)) {
    const src = op.fromPart ?? after ?? "";
    const dst = duplicateSlidePart(ctx, src);
    insertSlideIntoOrder(ctx, dst, after ?? src);
    return dst;
  }
  const layoutPart = resolveTargetLayoutPart(ctx, op.layoutPart);
  const dst = allocPartName(ctx.files, "ppt/slides/slide", ".xml");
  const lXml = layoutPart && ctx.files[layoutPart] ? parseXml(ctx.files[layoutPart]) : undefined;
  ctx.files[dst] = strToU8(newBlankSlideXml(lXml));
  ensureContentType(ctx.files, dst, CT_SLIDE);
  if (layoutPart && ctx.files[layoutPart]) ensureSlideLayoutRel(ctx.files, dst, layoutPart);
  insertSlideIntoOrder(ctx, dst, after);
  return dst;
}

function execHide(ctx: ExecCtx, op: Extract<SlidesPageWriteOp, { t: "hideSlide" }>): void {
  const raw = ctx.files[op.part];
  if (!raw) return;
  const root = parseXml(raw);
  if (op.hidden) root.attrs.show = "0";
  else delete root.attrs.show;
  ctx.files[op.part] = strToU8(serializeXml(root));
}

function sectionOpSetSections(ctx: ExecCtx, op: Extract<SlidesPageWriteOp, { t: "setSections" }>): void {
  const { presRoot } = ctx;
  const list = currentSlideList(ctx.files, ctx.presPart, presRoot);
  const orderedIds = list.ids.map((n) => Number(n.attrs.id));
  const idByPart = new Map<string, number>();
  list.parts.forEach((p, i) => idByPart.set(p, orderedIds[i]));
  const marks = new Map<number, { secKey: string; name: string; guid: string } | undefined>();
  for (const id of orderedIds) marks.set(id, undefined);
  for (const sec of op.sections) {
    if (!sec.parts.length) continue;
    const isGuid = Boolean(sec.id) && sec.id.startsWith("{");
    const key = isGuid ? sec.id : cryptoGuid();
    const info = { secKey: key, name: nonEmptyStr(sec.name, "新节"), guid: isGuid ? sec.id : cryptoGuid() };
    for (const p of sec.parts) {
      const sid = idByPart.get(p);
      if (sid !== undefined) marks.set(sid, info);
    }
  }
  rebuildSectionsInOrder(presRoot, orderedIds, marks);
}

const NON_NOTE_HANDLERS: Record<string, OpHandler> = {
  newSlide: (ctx, op) => execNewSlide(ctx, op as Extract<SlidesPageWriteOp, { t: "newSlide" }>),
  dupSlide: (ctx, op) => {
    const o = op as Extract<SlidesPageWriteOp, { t: "dupSlide" }>;
    const dst = duplicateSlidePart(ctx, o.part);
    insertSlideIntoOrder(ctx, dst, o.part);
    return dst;
  },
  delSlide: (ctx, op) => removeSlidePart(ctx, (op as Extract<SlidesPageWriteOp, { t: "delSlide" }>).part),
  moveSlide: (ctx, op) => {
    const o = op as Extract<SlidesPageWriteOp, { t: "moveSlide" }>;
    moveSlideInOrder(ctx, o.part, o.afterPart);
  },
  hideSlide: (ctx, op) => execHide(ctx, op as Extract<SlidesPageWriteOp, { t: "hideSlide" }>),
  addSection: (ctx, op) => sectionOpAdd(ctx, op as Extract<SlidesPageWriteOp, { t: "addSection" }>),
  renameSection: (ctx, op) => sectionOpRename(ctx, op as Extract<SlidesPageWriteOp, { t: "renameSection" }>),
  removeSection: (ctx, op) => sectionOpRemove(ctx, op as Extract<SlidesPageWriteOp, { t: "removeSection" }>),
  moveSection: (ctx, op) => sectionOpMove(ctx, op as Extract<SlidesPageWriteOp, { t: "moveSection" }>),
  setSections: (ctx, op) => sectionOpSetSections(ctx, op as Extract<SlidesPageWriteOp, { t: "setSections" }>),
};

/** `@ref` → 同批次新建页的真实 part；普通 part 原样返回。 */
function resolvePartRef(ctx: ExecCtx, p: string | null): string | null {
  if (!p?.startsWith("@")) return p;
  return ctx.refs.get(p.slice(1)) ?? p;
}

function resolveOpRefs(ctx: ExecCtx, op: SlidesPageWriteOp): SlidesPageWriteOp {
  switch (op.t) {
    case "newSlide":
      return {
        ...op,
        afterPart: resolvePartRef(ctx, op.afterPart),
        fromPart: op.fromPart ? (resolvePartRef(ctx, op.fromPart) ?? undefined) : undefined,
      };
    case "dupSlide":
    case "delSlide":
    case "hideSlide":
      return { ...op, part: resolvePartRef(ctx, op.part) ?? op.part };
    case "setNotes":
      return { ...op, part: resolvePartRef(ctx, op.part) ?? op.part };
    case "moveSlide":
      return { ...op, part: resolvePartRef(ctx, op.part) ?? op.part, afterPart: resolvePartRef(ctx, op.afterPart) };
    case "addSection":
      return { ...op, beforePart: resolvePartRef(ctx, op.beforePart) };
    case "setSections":
      return {
        ...op,
        sections: op.sections.map((s) => ({ ...s, parts: s.parts.map((p) => resolvePartRef(ctx, p) ?? p) })),
      };
    default:
      return op;
  }
}

/** 应用一批页级改动（纯内存，单测与连续撤销重放共用）。 */
export function applySlidesOpsToFiles(files: FileMap, ops: SlidesPageWriteOp[]): { warnings: string[] } {
  const ctx = createExecCtx(files);
  for (const rawOp of ops) {
    if (rawOp.t === "setNotes") continue;
    const resolved = resolveOpRefs(ctx, rawOp);
    const created = NON_NOTE_HANDLERS[resolved.t]?.(ctx, resolved);
    const refId = "refId" in rawOp ? rawOp.refId : undefined;
    if (typeof created === "string" && refId) ctx.refs.set(refId, created);
  }
  for (const rawOp of ops) {
    if (rawOp.t !== "setNotes") continue;
    const resolved = resolveOpRefs(ctx, rawOp) as Extract<SlidesPageWriteOp, { t: "setNotes" }>;
    writeNotesText(files, findOrCreateNotesSlide(ctx, resolved.part), resolved.text);
  }
  files[ctx.presPart] = strToU8(serializeXml(ctx.presRoot));
  ensureContentType(files, ctx.presPart, CT_PRES);
  return { warnings: ctx.warnings };
}

/** 跨文件「重用幻灯片」：把另一个 pptx 的若干页插到目标 afterPart 后面。 */
export function importSlidesFromPptx(
  files: FileMap,
  srcAbs: string,
  srcSlideParts: string[],
  afterPart: string | null,
  keepSourceFormatting: boolean,
): { warnings: string[] } {
  const srcFiles = unzipSync(fs.readFileSync(srcAbs)) as FileMap;
  const ctx = createExecCtx(files);
  const warnings: string[] = [];
  const onNewMaster = (mp: string) => registerMasterInPres(ctx, mp);
  let cursor: string | null = afterPart;

  for (const srcPart of srcSlideParts) {
    const srcBytes = srcFiles[srcPart];
    if (!srcBytes) {
      warnings.push(`源演示文稿里找不到 ${srcPart}`);
      continue;
    }
    const dst = copyPartGraph(srcPart, files, {
      sourceKey: `${srcAbs}:${srcBytes.length}:${srcPart}`,
      readSrc: (p) => srcFiles[p],
      dstPresPart: ctx.presPart,
      copyNotes: false,
      cloneLayouts: keepSourceFormatting,
      memo: ctx.crossMemo,
      onNewMaster,
    });
    if (!keepSourceFormatting) {
      const dstLayout = resolveTargetLayoutPart(ctx);
      if (dstLayout) ensureSlideLayoutRel(files, dst, dstLayout);
    }
    insertSlideIntoOrder(ctx, dst, cursor);
    cursor = dst;
  }
  files[ctx.presPart] = strToU8(serializeXml(ctx.presRoot));
  return { warnings };
}

export function serializeFileMap(files: FileMap): Uint8Array {
  return zipSync(files, { level: 6 });
}

void removeNode;
export { relsPath };
