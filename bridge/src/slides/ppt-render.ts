/**
 * 把 `ppt-store.ts` 读出的 `PptSkeleton` 转成统一舞台模型 `SlidesSlide` / `SlidesMeta`（含缓存）。
 */
import { DEFAULT_SCHEME, hex, toEmu } from "./ppt-records.ts";
import { nonEmptyStr } from "./coerce.ts";
import { plainOfBody, textFromItem, type TextItem } from "./ppt-text-style.ts";
import {
  MSOSPT_GEOM,
  parseClientText,
  parsePictureStore,
  placeholderInfo,
  propVal,
  type EspShape,
} from "./ppt-escher.ts";
import {
  drawingOfSlide,
  loadPptSkeleton,
  persistBody,
  readNotesText,
  readScheme,
  readSlideAtom,
  readTransitionPpt,
  shapeFillLine,
  type LevelStyle,
  type MasterBin,
  type PptSkeleton,
  type SlideRef,
} from "./ppt-store.ts";
import type { SlidesFill, SlidesMeta, SlidesShape, SlidesSlide, SlidesSlideSummary, SlidesTheme } from "./protocol.ts";

export interface BinaryPptDoc extends PptSkeleton {
  width: number;
  height: number;
  pictures: Map<number, { bytes: Uint8Array; mime: string }>;
  meta: SlidesMeta;
  slideCache: Map<number, SlidesSlide>;
}

interface BuildCtx {
  doc: BinaryPptDoc;
  texts: TextItem[];
  refByShapeId: Map<string, number>;
  scheme: [number, number, number][];
  slideNumber: number;
  master?: MasterBin;
  masterBySpid?: Map<number, EspShape>;
  forMaster?: boolean;
}

function masterLvForKind(ctx: BuildCtx, kind: number): LevelStyle[] | undefined {
  const map = ctx.master?.levels;
  const pick = (k: number): LevelStyle[] | undefined => map?.get(k) ?? ctx.doc.masterLevels.get(k);
  if (kind === 0 || kind === 6) return pick(0);
  if (kind === 1 || kind === 5 || kind === 7) return pick(1);
  if (kind === 2) return pick(2);
  return pick(4);
}

function shapeBoxOf(
  sh: EspShape,
  map: { sx: number; sy: number; ox: number; oy: number },
  ctx: BuildCtx,
): { x: number; y: number; w: number; h: number } {
  const mRef = ctx.masterBySpid?.get(sh.spid);
  const l0 = sh.anchor ? sh.anchor.l : propVal(sh, 0x140, 0);
  const t0 = sh.anchor ? sh.anchor.t : propVal(sh, 0x141, 0);
  const r0 = sh.anchor ? sh.anchor.r : propVal(sh, 0x142, 0);
  const b0 = sh.anchor ? sh.anchor.b : propVal(sh, 0x143, 0);
  const useMaster = (!sh.anchor || r0 <= l0 || b0 <= t0) && Boolean(mRef?.anchor);
  const a = useMaster && mRef?.anchor ? mRef.anchor : { l: l0, t: t0, r: r0, b: b0 };
  return {
    x: toEmu(a.l * map.sx + map.ox),
    y: toEmu(a.t * map.sy + map.oy),
    w: Math.max(0, toEmu((a.r - a.l) * map.sx)),
    h: Math.max(0, toEmu((a.b - a.t) * map.sy)),
  };
}

function phTextKind(phType: string | undefined): number {
  if (phType === "title" || phType === "ctrTitle") return 0;
  if (phType === "body") return 1;
  return 4;
}

function bodyInsets(sh: EspShape): {
  anchor: "t" | "ctr" | "b";
  lIns: number;
  tIns: number;
  rIns: number;
  bIns: number;
  wrap: boolean;
} {
  const av = propVal(sh, 0x87, 0);
  const wrapVal = propVal(sh, 0x85, 0);
  return {
    anchor: av === 1 || av === 4 ? "ctr" : av === 2 || av === 5 ? "b" : "t",
    lIns: Math.max(0, Math.round(propVal(sh, 0x81, 91440))),
    tIns: Math.max(0, Math.round(propVal(sh, 0x82, 45720))),
    rIns: Math.max(0, Math.round(propVal(sh, 0x83, 91440))),
    bIns: Math.max(0, Math.round(propVal(sh, 0x84, 45720))),
    wrap: wrapVal === 0,
  };
}

function hfText(
  phType: string | undefined,
  placementId: number,
  doc: BinaryPptDoc,
  num: number,
): SlidesShape["text"] | undefined {
  const flags = doc.hf.flags;
  if (placementId === 0x08 || phType === "sldNum") {
    return { paras: [{ align: "ctr", runs: [{ t: String(num), fontSize: 14 }] }], anchor: "ctr" };
  }
  if ((placementId === 0x07 || phType === "dt") && flags & 1) {
    const dt = flags & 4 && doc.hf.userDate ? doc.hf.userDate : new Date().toLocaleDateString("zh-CN");
    return { paras: [{ align: "ctr", runs: [{ t: dt, fontSize: 12 }] }], anchor: "ctr" };
  }
  if ((placementId === 0x09 || phType === "ftr") && flags & 0x20 && doc.hf.footer) {
    return { paras: [{ align: "ctr", runs: [{ t: doc.hf.footer, fontSize: 12 }] }], anchor: "ctr" };
  }
  return undefined;
}

function resolveShapeText(sh: EspShape, phType: string | undefined, ctx: BuildCtx): SlidesShape["text"] | undefined {
  const ct = parseClientText(sh.clientTextbox);
  const refIdx = ct.textRef >= 0 ? ct.textRef : (ctx.refByShapeId.get(`s${sh.spid}`) ?? -1);
  const item = ct.text ?? (refIdx >= 0 && refIdx < ctx.texts.length ? ctx.texts[refIdx] : undefined);
  if (!item) return undefined;
  const kind = item.kind ?? phTextKind(phType);
  const lv = masterLvForKind(ctx, kind);
  const factor = kind === 0 || kind === 6 ? 0.05 : 0.028;
  const defaultSize = Math.round((ctx.doc.height / 12700) * factor);
  const body = textFromItem(item, ctx.doc.fonts, ctx.scheme, ctx.slideNumber, lv, defaultSize);
  return plainOfBody(body)
    .replace(/\u2028/g, "\n")
    .trim()
    ? { ...body, ...bodyInsets(sh) }
    : undefined;
}

function rotValue(sh: EspShape): number | undefined {
  const r = rotationDeg(sh);
  return r ? r : undefined;
}

function lineColorOr(c: string | undefined): string {
  return c ?? "#7f7f7f";
}

function kindOfEsp(
  isPicKind: boolean,
  picBytes: unknown,
  sh: EspShape,
  box: { w: number; h: number },
): SlidesShape["kind"] {
  if (isPicKind) return picBytes ? "pic" : "graphic";
  return sh.shapeType === 20 || box.h < 2500 || box.w < 2500 ? "line" : "shape";
}

function applyGraphicExtra(
  out: SlidesShape,
  picBytes: { bytes: Uint8Array; mime: string } | undefined,
  fill: SlidesFill,
  pib: number,
): void {
  if (picBytes) {
    out.src = `bin:${pib}`;
    return;
  }
  if (out.kind !== "graphic") return;
  out.graphicKind = "ole";
  out.graphicLabel = "对象 / 元文件";
  out.fill = fill.kind !== "none" ? fill : undefined;
}

function baseEspShape(
  sh: EspShape,
  box: { x: number; y: number; w: number; h: number },
  kindTag: SlidesShape["kind"],
  ph: ReturnType<typeof placeholderInfo>,
  text: SlidesShape["text"],
  fill: SlidesFill,
  line: { color?: string; width?: number },
): SlidesShape {
  const lineFinal = line.color
    ? line
    : kindTag === "line"
      ? { color: lineColorOr(line.color), width: line.width ?? 9525 }
      : undefined;
  return {
    id: `s${sh.spid}`,
    name: `形状 ${sh.spid}`,
    kind: kindTag,
    ...box,
    w: kindTag === "line" ? Math.max(box.w, 1) : box.w,
    h: kindTag === "line" ? Math.max(box.h, 1) : box.h,
    rot: rotValue(sh),
    phType: ph.type,
    phIdx: ph.pos >= 0 ? ph.pos : undefined,
    geom: kindTag === "line" ? "line" : (MSOSPT_GEOM[sh.shapeType] ?? "rect"),
    fill: kindTag === "shape" && (fill.kind !== "none" || !ph.type) ? fill : undefined,
    line: lineFinal,
    text,
  };
}

function buildOneEsp(
  sh: EspShape,
  map: { sx: number; sy: number; ox: number; oy: number },
  ctx: BuildCtx,
): SlidesShape | null {
  if (sh.flags & 0x08) return null;
  const ph = placeholderInfo(sh);
  if (ctx.forMaster && ph.masterFlag && ![0x07, 0x08, 0x09].includes(ph.placementId)) return null;

  const box = shapeBoxOf(sh, map, ctx);
  const textBody = resolveShapeText(sh, ph.type, ctx);
  const { fill, line } = shapeFillLine(sh, ctx.scheme, Boolean(ph.type));
  const pib = propVal(sh, 0x0104, 0);
  const picBytes = pib > 0 ? ctx.doc.pictures.get(pib) : undefined;
  const kindTag = kindOfEsp(pib > 0 || ph.type === "pic", picBytes, sh, box);

  const out = baseEspShape(sh, box, kindTag, ph, textBody, fill, line);
  applyGraphicExtra(out, picBytes, fill, pib);
  const dyn = hfText(ph.type, ph.placementId, ctx.doc, ctx.slideNumber);
  if (dyn) out.text = dyn;
  return out;
}

function rotationDeg(sh: EspShape): number {
  const v = propVal(sh, 0x0004, 0);
  return v ? ((v | 0) / 65536) % 360 : 0;
}

function groupChildMap(
  sh: EspShape,
  map: { sx: number; sy: number; ox: number; oy: number },
): { sx: number; sy: number; ox: number; oy: number } | null {
  const a = sh.anchor;
  const fg = sh.fspgr;
  if (!a || !fg || fg.r <= fg.l || fg.b <= fg.t || a.r <= a.l || a.b <= a.t) return null;
  const innerSx = (a.r - a.l) / (fg.r - fg.l);
  const innerSy = (a.b - a.t) / (fg.b - fg.t);
  return {
    sx: map.sx * innerSx,
    sy: map.sy * innerSy,
    ox: map.ox + (a.l - fg.l * innerSx) * map.sx,
    oy: map.oy + (a.t - fg.t * innerSy) * map.sy,
  };
}

function convertEspGroup(root: EspShape | null, ctx: BuildCtx, map = { sx: 1, sy: 1, ox: 0, oy: 0 }): SlidesShape[] {
  const out: SlidesShape[] = [];
  if (!root) return out;
  for (const sh of root.children) {
    if (sh.flags & 0x08 || sh.flags & 0x0400) continue;
    const gMap = sh.flags & 1 && sh.children.length ? groupChildMap(sh, map) : null;
    if (gMap) {
      out.push(...convertEspGroup(sh, ctx, gMap));
      continue;
    }
    const s = buildOneEsp(sh, map, ctx);
    if (s) out.push(s);
  }
  return out;
}

function collectRefBySpid(root: EspShape | null, into: Map<string, number>): void {
  if (!root) return;
  for (const sh of root.children) {
    if (sh.clientTextbox) {
      const ct = parseClientText(sh.clientTextbox);
      if (ct.textRef >= 0) into.set(`s${sh.spid}`, ct.textRef);
    }
    if (sh.children.length) collectRefBySpid(sh, into);
  }
}

function fallbackMaster(doc: BinaryPptDoc, masterId: number): MasterBin | undefined {
  if (doc.masters.has(masterId)) return doc.masters.get(masterId);
  const keys = [...doc.masters.keys()];
  return keys.length ? doc.masters.get(keys[Math.min(keys.length - 1, Math.max(0, (masterId || 1) - 1))]) : undefined;
}

function masterDecorations(
  doc: BinaryPptDoc,
  master: MasterBin,
  scheme: [number, number, number][],
  num: number,
): SlidesShape[] {
  if (!master.root) return [];
  const mShapes = convertEspGroup(master.root, {
    doc,
    texts: [],
    refByShapeId: new Map(),
    scheme,
    slideNumber: num,
    master,
    forMaster: true,
  });
  const keep: SlidesShape[] = [];
  for (const ms of mShapes) {
    if (!ms.phType || ms.text) keep.push({ ...ms, id: `m:${ms.id}` });
  }
  return keep;
}

function slideBgFill(
  _doc: BinaryPptDoc,
  sa: { flags: number },
  master: MasterBin | undefined,
  scheme: [number, number, number][],
  bg?: EspShape,
): SlidesFill {
  const base = master?.backgroundShape ? shapeFillLine(master.backgroundShape, scheme, false).fill : undefined;
  const bgFill: SlidesFill = base ?? { kind: "solid", color: hex(scheme[0][0], scheme[0][1], scheme[0][2]) };
  if ((sa.flags & 4) !== 0 && master) return bgFill;
  if (bg) {
    const f = shapeFillLine(bg, scheme, false).fill;
    if (f.kind !== "none") return f;
  }
  return bgFill;
}

function buildSlide(doc: BinaryPptDoc, ref: SlideRef, index: number): SlidesSlide {
  const range = persistBody(doc.stream, doc.persistOffsets, ref.persist, [0x03ee]);
  if (!range) {
    return {
      id: ref.slideId,
      part: `slide:${ref.persist}`,
      index,
      hidden: false,
      bg: { fill: { kind: "solid", color: "#ffffff" } },
      transition: { kind: "none", advClick: true },
      shapes: [],
      notes: "",
      comments: [],
      anim: [],
    };
  }
  const sa = readSlideAtom(doc.stream, range.start, range.end);
  const master = fallbackMaster(doc, sa.masterId);
  const schemeUse =
    (sa.flags & 2) === 0
      ? (readScheme(doc.stream, range.start, range.end) ?? master?.scheme ?? DEFAULT_SCHEME)
      : (master?.scheme ?? DEFAULT_SCHEME);
  const slideNumber = index + 1;
  const draw = drawingOfSlide(doc.stream, range.start, range.end);
  const refMap = new Map<string, number>();
  collectRefBySpid(draw.root, refMap);

  const shapes: SlidesShape[] = [];
  if (sa.flags & 1 && master) shapes.push(...masterDecorations(doc, master, schemeUse, slideNumber));
  shapes.push(
    ...convertEspGroup(draw.root, {
      doc,
      texts: ref.texts,
      refByShapeId: refMap,
      scheme: schemeUse,
      slideNumber,
      master,
      masterBySpid: master?.bySpid,
    }),
  );

  return {
    id: ref.slideId,
    part: `slide:${ref.persist}`,
    index,
    hidden: false,
    bg: { fill: slideBgFill(doc, sa, master, schemeUse, draw.background) },
    transition: readTransitionPpt(doc.stream, range.start, range.end),
    shapes,
    notes: readNotesText(doc.stream, doc.persistOffsets, sa.notesId),
    comments: [],
    anim: [],
  };
}

function isBodyPh(t: string | undefined): boolean {
  return !t || ["body", "subTitle", "obj"].includes(t);
}

function pushShapeOutline(s: SlidesShape, outline: SlidesSlideSummary["outline"]): string {
  if (!s.text) return "";
  const isTitle = s.phType === "title" || s.phType === "ctrTitle";
  if (!isTitle && !isBodyPh(s.phType)) return "";
  let firstTitle = "";
  for (const p of s.text.paras) {
    const t = p.runs
      .map((r) => r.t)
      .join("")
      .replace(/\u2028/g, "\n")
      .trim();
    if (!t) continue;
    if (isTitle && !firstTitle) firstTitle = t.split("\n")[0];
    if (outline.length < 40)
      outline.push({ text: t.slice(0, 300), level: isTitle ? 0 : Math.min(9, (p.level ?? 0) + 1), shapeId: s.id });
  }
  return firstTitle;
}

function fallbackTitle(slide: SlidesSlide, index: number): string {
  const cand = slide.shapes.find((s) => s.text && plainOfBody(s.text).length > 0);
  if (cand?.text)
    return plainOfBody(cand.text)
      .replace(/\u2028/g, " ")
      .slice(0, 80);
  return `第 ${index + 1} 页`;
}

function summaryOfSlide(index: number, slide: SlidesSlide): SlidesSlideSummary {
  const outline: SlidesSlideSummary["outline"] = [];
  let title = "";
  for (const s of slide.shapes) {
    const t = pushShapeOutline(s, outline);
    if (!title) title = t;
  }
  return {
    id: slide.id,
    part: slide.part,
    index,
    title: nonEmptyStr(title, fallbackTitle(slide, index)),
    hidden: false,
    transition: slide.transition,
    notesPreview: slide.notes.slice(0, 300),
    outline,
    commentCount: 0,
  };
}

function schemeToTheme(): SlidesTheme {
  return {
    name: "PowerPoint 97–2003",
    colors: {
      dk1: "#000000",
      lt1: "#ffffff",
      dk2: "#333333",
      lt2: "#808080",
      accent1: "#00cc99",
      accent2: "#3333cc",
      accent3: "#ccccff",
      accent4: "#b2b2b2",
      accent5: "#4472c4",
      accent6: "#ed7d31",
      hlink: "#0000ff",
      folHlink: "#800080",
    },
    fonts: {},
  };
}

const docCache = new Map<string, { mtime: number; doc: BinaryPptDoc }>();

export function loadPptBinary(abs: string): BinaryPptDoc {
  const fs = requireFs();
  const st = fs.statSync(abs);
  const cached = docCache.get(abs);
  if (cached && Math.abs(cached.mtime - st.mtimeMs) <= 1) return cached.doc;

  const sk = loadPptSkeleton(abs);
  const doc: BinaryPptDoc = {
    ...sk,
    width: toEmu(sk.widthMu),
    height: toEmu(sk.heightMu),
    pictures: parsePictureStore(sk.stream, sk.docBody.start, sk.docBody.end, sk.picStream),
    meta: undefined as unknown as SlidesMeta,
    slideCache: new Map(),
  };
  const summaries = doc.slides.map((s, idx) => {
    const sl = buildSlide(doc, s, idx);
    doc.slideCache.set(s.persist, sl);
    return summaryOfSlide(idx, sl);
  });
  doc.meta = {
    format: "ppt",
    readOnly: true,
    readOnlyReason: "PowerPoint 97–2003 二进制格式（.ppt）只支持站内只读浏览与放映；编辑或页管理请另存为 .pptx",
    width: doc.width,
    height: doc.height,
    title: "",
    theme: schemeToTheme(),
    masters: [],
    layouts: [],
    sections: [],
    slides: summaries,
    commentsEnabled: false,
    hasNotes: summaries.some((s) => s.notesPreview.length > 0),
    show: { showAnimation: true },
    firstSlideNumber: 1,
    degraded: [],
  };
  docCache.set(abs, { mtime: st.mtimeMs, doc });
  return doc;
}

import fsNode from "node:fs";
function requireFs(): typeof fsNode {
  return fsNode;
}

export function readPptBinarySlide(doc: BinaryPptDoc, part: string): SlidesSlide {
  const ref = doc.slides.find((s) => `slide:${s.persist}` === part);
  if (!ref) throw Object.assign(new Error("找不到这张幻灯片"), { code: "slides_page_missing" });
  const cached = doc.slideCache.get(ref.persist);
  if (cached) return cached;
  const slide = buildSlide(doc, ref, doc.slides.indexOf(ref));
  doc.slideCache.set(ref.persist, slide);
  return slide;
}

export function readPptBinaryMedia(doc: BinaryPptDoc, key: string): { bytes: Uint8Array; mime: string } | null {
  if (!key.startsWith("bin:")) return null;
  return doc.pictures.get(Number(key.slice(4))) ?? null;
}
