/**
 * MS-PPT 二进制文档骨架装载（CFB 流 → UserEdit 链 → PersistDirectory → 母版与页引用清单）。
 * 只做「字节与记录目录」这一层，不碰形状几何与富文本转换（后者在 `ppt-render.ts`）。
 */
import fs from "node:fs";
import { CfbFile } from "./cfb.ts";
import {
  DEFAULT_SCHEME,
  RT_COLOR_SCHEME,
  RT_CURRENT_USER_ATOM,
  RT_CSTRING,
  RT_DOCUMENT,
  RT_DOCUMENT_ATOM,
  RT_DRAWING,
  RT_HEADERS_FOOTERS,
  RT_MAIN_MASTER,
  RT_NOTES,
  RT_PERSIST_DIRECTORY_ATOM,
  RT_SLIDE,
  RT_SLIDE_ATOM,
  RT_SLIDE_LIST_WITH_TEXT,
  RT_SLIDE_PERSIST_ATOM,
  RT_SLIDE_SHOW_SLIDE_INFO_ATOM,
  RT_USER_EDIT_ATOM,
  childrenOf,
  childRec,
  escherColor,
  recBody,
  readRec,
  schemeFromColorAtom,
  utf16Text,
} from "./ppt-records.ts";
import {
  masterTextLevels,
  plainOfBody,
  pushTextRecord,
  readTextRecords,
  textFromItem,
  type CfStyle,
  type PfStyle,
  type TextItem,
} from "./ppt-text-style.ts";
import { flagProp, propVal, readDrawingShapes, type EspShape } from "./ppt-escher.ts";
import type { SlidesFill, SlidesLine, SlidesTransition } from "./protocol.ts";

export const RT_ENVIRONMENT = 0x03f2;
const RT_FONT_COLLECTION = 0x07d5;
const RT_FONT_ENTITY = 0x0fb7;

export interface HfFlags {
  flags: number;
  userDate: string;
  footer: string;
}

export interface SlideRef {
  persist: number;
  slideId: number;
  texts: TextItem[];
}

export interface LevelStyle {
  pf: PfStyle;
  cf: CfStyle;
}

export type LevelStyleMap = Map<number, LevelStyle[]>;

export interface MasterBin {
  persist: number;
  parentMasterId: number;
  flags: number;
  scheme?: [number, number, number][];
  root: EspShape | null;
  backgroundShape?: EspShape;
  levels: LevelStyleMap;
  bySpid: Map<number, EspShape>;
}

export interface PptSkeleton {
  abs: string;
  mtimeMs: number;
  stream: Uint8Array;
  picStream: Uint8Array | null;
  docBody: { start: number; end: number };
  widthMu: number;
  heightMu: number;
  fonts: string[];
  hf: HfFlags;
  masterLevels: LevelStyleMap;
  slides: SlideRef[];
  masters: Map<number, MasterBin>;
  persistOffsets: Map<number, number>;
}

export function fail(code: string, msg: string): Error {
  return Object.assign(new Error(msg), { code });
}

export function readScheme(stream: Uint8Array, start: number, end: number): [number, number, number][] | undefined {
  for (const r of childrenOf(stream, start, end)) {
    if (r.type === RT_COLOR_SCHEME && r.len >= 32) return schemeFromColorAtom(recBody(stream, r));
  }
  return undefined;
}

export function readSlideAtom(
  stream: Uint8Array,
  start: number,
  end: number,
): { masterId: number; notesId: number; flags: number } {
  const a = childRec(stream, start, end, RT_SLIDE_ATOM);
  if (!a || a.len < 22) return { masterId: 0, notesId: 0, flags: 7 };
  const dv = new DataView(stream.buffer, stream.byteOffset, stream.byteLength);
  return {
    masterId: dv.getUint32(a.bodyStart + 12, true),
    notesId: dv.getUint32(a.bodyStart + 16, true),
    flags: dv.getUint16(a.bodyStart + 20, true),
  };
}

export function drawingOfSlide(
  stream: Uint8Array,
  start: number,
  end: number,
): { background?: EspShape; root: EspShape | null } {
  const dr = childRec(stream, start, end, RT_DRAWING);
  const dg = dr ? childRec(stream, dr.bodyStart, dr.bodyEnd, 0xf002) : undefined;
  return dg ? readDrawingShapes(stream, dg) : { root: null };
}

export function shapeFillLine(
  sh: EspShape,
  scheme: [number, number, number][],
  isPlaceholder: boolean,
): { fill: SlidesFill; line: SlidesLine } {
  const fillType = propVal(sh, 0x180, 0);
  const filled = flagProp(sh, 0x1bf, 0x100000, 0x10, fillType === 0 && !isPlaceholder);
  const fColor = escherColor(propVal(sh, 0x181, 0xffffff), scheme);
  const fOpacity = propVal(sh, 0x182, 65536);
  const fill: SlidesFill = filled
    ? { kind: "solid", color: fColor, alpha: fOpacity < 65536 ? fOpacity / 65536 : undefined }
    : { kind: "none" };
  const lineVal = propVal(sh, 0x1ff, 0);
  const hasLine = flagProp(sh, 0x1ff, 0x00080000, 0x08, !isPlaceholder);
  const lineColor = escherColor(propVal(sh, 0x1c0, 0), scheme);
  const lineWidth = propVal(sh, 0x1cb, 9525);
  const line: SlidesLine = hasLine || (lineVal & 8) !== 0 ? { color: lineColor, width: lineWidth || 9525 } : {};
  return { fill, line };
}

export function mergeLevels(a: LevelStyleMap, b: Map<number, LevelStyle[]>): LevelStyleMap {
  const out: LevelStyleMap = new Map();
  for (const [k, arr] of a)
    out.set(
      k,
      arr.map((x) => ({ pf: { ...x.pf }, cf: { ...x.cf } })),
    );
  for (const [k, arr] of b) {
    const prev = out.get(k);
    out.set(
      k,
      arr.map((x, i) => ({
        pf: { ...prev?.[i]?.pf, ...x.pf },
        cf: { ...prev?.[i]?.cf, ...x.cf },
      })),
    );
  }
  return out;
}

export function persistBody(
  stream: Uint8Array,
  offsets: Map<number, number>,
  id: number,
  types: number[],
): { start: number; end: number } | null {
  const off = offsets.get(id);
  if (off === undefined || off < 0 || off >= stream.length) return null;
  const h = readRec(stream, off);
  if (!h || !types.includes(h.type)) return null;
  return { start: h.bodyStart, end: h.bodyEnd };
}

function readHf(stream: Uint8Array, start: number, end: number): HfFlags {
  const hf: HfFlags = { flags: 0, userDate: "", footer: "" };
  const hfc = childRec(stream, start, end, RT_HEADERS_FOOTERS, 3);
  if (!hfc) return hf;
  for (const r of childrenOf(stream, hfc.bodyStart, hfc.bodyEnd)) {
    const b = recBody(stream, r);
    if (r.type === 0x0fda && b.length >= 4)
      hf.flags = new DataView(b.buffer, b.byteOffset, b.byteLength).getUint16(2, true);
    else if (r.type === RT_CSTRING && r.inst === 0) hf.userDate = utf16Text(b);
    else if (r.type === RT_CSTRING && r.inst === 2) hf.footer = utf16Text(b);
  }
  return hf;
}

function findUserEditAt(stream: Uint8Array, sdv: DataView, cur: number): number {
  const eh = readRec(stream, cur);
  if (eh?.type === RT_USER_EDIT_ATOM) return cur;
  const stop = Math.min(stream.length - 28, cur + 65536);
  for (let p = cur; p < stop; p += 4) {
    if (sdv.getUint16(p + 2, true) !== RT_USER_EDIT_ATOM) continue;
    const cand = readRec(stream, p);
    if (cand && cand.len >= 20) return p;
  }
  return -1;
}

function replayPersistDirs(stream: Uint8Array, dirs: number[]): Map<number, number> {
  const offsets = new Map<number, number>();
  const sdv = new DataView(stream.buffer, stream.byteOffset, stream.byteLength);
  for (let i = dirs.length - 1; i >= 0; i--) {
    const ph = readRec(stream, dirs[i]);
    if (ph?.type !== RT_PERSIST_DIRECTORY_ATOM) continue;
    let p = ph.bodyStart;
    while (p + 4 <= ph.bodyEnd) {
      const first = sdv.getUint32(p, true);
      const pid = first & 0xfffff;
      const count = (first >>> 20) & 0xfff;
      p += 4;
      for (let k = 0; k < count && p + 4 <= ph.bodyEnd; k++) {
        offsets.set(pid + k, sdv.getUint32(p, true));
        p += 4;
      }
    }
  }
  return offsets;
}

function buildPersistChain(
  cu: Uint8Array | null,
  stream: Uint8Array,
): { offsets: Map<number, number>; docPersistId: number } | null {
  if (!cu || cu.length < 28) return null;
  const ch = readRec(cu, 0);
  if (ch?.type !== RT_CURRENT_USER_ATOM) return null;
  const dv = new DataView(cu.buffer, cu.byteOffset, cu.byteLength);
  if (dv.getUint32(12, true) === 0xf3d1c4df) throw fail("slides_encrypted", "这份 .ppt 有打开密码保护，站内无法读取");
  const sdv = new DataView(stream.buffer, stream.byteOffset, stream.byteLength);
  const dirs: number[] = [];
  const docIds: number[] = [];
  const seen = new Set<number>();
  let cur = dv.getUint32(16, true);
  while (cur > 0 && cur + 28 <= stream.length && seen.size < 512 && !seen.has(cur)) {
    seen.add(cur);
    const at = findUserEditAt(stream, sdv, cur);
    if (at < 0) break;
    dirs.push(sdv.getUint32(at + 20, true));
    docIds.push(sdv.getUint32(at + 24, true));
    const next = sdv.getUint32(at + 16, true);
    if (next >= at) break;
    cur = next;
  }
  if (!dirs.length) return null;
  return { offsets: replayPersistDirs(stream, dirs), docPersistId: docIds[0] || 1 };
}

function findDocumentContainer(
  stream: Uint8Array,
  offsets: Map<number, number>,
  docPersistId?: number,
): { start: number; end: number } | null {
  if (docPersistId !== undefined) {
    const hit = persistBody(stream, offsets, docPersistId, [RT_DOCUMENT]);
    if (hit) return hit;
  }
  for (const r of childrenOf(stream, 0, stream.length, 200)) {
    if (r.type === RT_DOCUMENT) return { start: r.bodyStart, end: r.bodyEnd };
  }
  return null;
}

interface DocScan {
  widthMu: number;
  heightMu: number;
  fonts: string[];
  hf: HfFlags;
  masterLevels: LevelStyleMap;
  slidesList?: { start: number; end: number };
  masterList?: { start: number; end: number };
}

function readFontCollection(stream: Uint8Array, start: number, end: number, fonts: string[]): void {
  const fc = childRec(stream, start, end, RT_FONT_COLLECTION);
  if (!fc) return;
  for (const fe of childrenOf(stream, fc.bodyStart, fc.bodyEnd)) {
    if (fe.type === RT_FONT_ENTITY) fonts.push(utf16Text(recBody(stream, fe)));
  }
}

function scanDocChild(
  scan: DocScan,
  stream: Uint8Array,
  r: { type: number; inst: number; len: number; bodyStart: number; bodyEnd: number },
): void {
  const dv = new DataView(stream.buffer, stream.byteOffset, stream.byteLength);
  if (r.type === RT_DOCUMENT_ATOM && r.len >= 8) {
    const w = dv.getInt32(r.bodyStart, true);
    const h = dv.getInt32(r.bodyStart + 4, true);
    if (w >= 576 && h >= 576) {
      scan.widthMu = w;
      scan.heightMu = h;
    }
    return;
  }
  if (r.type === RT_ENVIRONMENT) {
    readFontCollection(stream, r.bodyStart, r.bodyEnd, scan.fonts);
    const lv = masterTextLevels(stream, r.bodyStart, r.bodyEnd);
    if (lv.size) scan.masterLevels = mergeLevels(scan.masterLevels, lv);
    return;
  }
  if (r.type === RT_SLIDE_LIST_WITH_TEXT) {
    if (r.inst === 0) scan.slidesList = { start: r.bodyStart, end: r.bodyEnd };
    if (r.inst === 1) scan.masterList = { start: r.bodyStart, end: r.bodyEnd };
    return;
  }
  if (r.type === RT_HEADERS_FOOTERS && r.inst === 3) {
    scan.hf = readHf(stream, r.bodyStart - 8, r.bodyEnd);
  }
}

function scanDocument(stream: Uint8Array, docRange: { start: number; end: number }): DocScan {
  const scan: DocScan = {
    widthMu: 5760,
    heightMu: 4320,
    fonts: [],
    hf: { flags: 0, userDate: "", footer: "" },
    masterLevels: new Map(),
  };
  for (const r of childrenOf(stream, docRange.start, docRange.end)) scanDocChild(scan, stream, r);
  return scan;
}

function masterIdsFromList(
  stream: Uint8Array,
  masterList: { start: number; end: number } | undefined,
  offsets: Map<number, number>,
  fallbackSeq: boolean,
): number[] {
  const ids: number[] = [];
  if (masterList) {
    const dv = new DataView(stream.buffer, stream.byteOffset, stream.byteLength);
    for (const r of childrenOf(stream, masterList.start, masterList.end)) {
      if (r.type === RT_SLIDE_PERSIST_ATOM && r.len >= 4) ids.push(dv.getUint32(r.bodyStart, true));
    }
  }
  if (!ids.length && !fallbackSeq) {
    for (const [pid, off] of offsets) {
      if (readRec(stream, off)?.type === RT_MAIN_MASTER) ids.push(pid);
    }
  }
  return ids;
}

function collectSpids(node: EspShape | null, into: Map<number, EspShape>): void {
  if (!node) return;
  if (node.spid) into.set(node.spid, node);
  for (const c of node.children) collectSpids(c, into);
}

function loadOneMaster(
  stream: Uint8Array,
  mid: number,
  start: number,
  end: number,
  masterLevels: LevelStyleMap,
): MasterBin {
  const sa = readSlideAtom(stream, start, end);
  const scheme = readScheme(stream, start, end);
  const lv = mergeLevels(masterLevels, masterTextLevels(stream, start, end));
  const draw = drawingOfSlide(stream, start, end);
  const bySpid = new Map<number, EspShape>();
  collectSpids(draw.root, bySpid);
  return {
    persist: mid,
    parentMasterId: sa.masterId,
    flags: sa.flags,
    scheme,
    root: draw.root,
    backgroundShape: draw.background,
    levels: lv,
    bySpid,
  };
}

function parseSlideListRefs(stream: Uint8Array, slidesList: { start: number; end: number }): SlideRef[] {
  const out: SlideRef[] = [];
  const dv = new DataView(stream.buffer, stream.byteOffset, stream.byteLength);
  for (const r of childrenOf(stream, slidesList.start, slidesList.end)) {
    if (r.type === RT_SLIDE_PERSIST_ATOM && r.len >= 16) {
      out.push({ persist: dv.getUint32(r.bodyStart, true), slideId: dv.getUint32(r.bodyStart + 12, true), texts: [] });
    } else if (out.length) {
      pushTextRecord(out[out.length - 1].texts, stream, r);
    }
  }
  return out;
}

function loadSequentialParts(
  stream: Uint8Array,
  startOffset: number,
  slidesList: { start: number; end: number } | undefined,
  offsets: Map<number, number>,
  masters: Map<number, MasterBin>,
  slides: SlideRef[],
  masterLevels: LevelStyleMap,
): void {
  for (const r of childrenOf(stream, startOffset, stream.length, 1000)) {
    if (r.type === RT_MAIN_MASTER) {
      const key = r.bodyStart - 8;
      offsets.set(key, key);
      masters.set(key, loadOneMaster(stream, key, r.bodyStart, r.bodyEnd, masterLevels));
    } else if (r.type === RT_SLIDE) {
      const key = r.bodyStart - 8;
      offsets.set(key, key);
      slides.push({ persist: key, slideId: 256 + slides.length, texts: [] });
    }
  }
  if (!slidesList || !slides.length) return;
  const listTexts: TextItem[][] = slides.map(() => []);
  let slidePos = -1;
  for (const r of childrenOf(stream, slidesList.start, slidesList.end)) {
    if (r.type === RT_SLIDE_PERSIST_ATOM) {
      slidePos++;
      continue;
    }
    if (slidePos >= 0 && slidePos < slides.length) pushTextRecord(listTexts[slidePos], stream, r);
  }
  slides.forEach((sl, i) => {
    sl.texts = listTexts[i];
  });
}

export function loadPptSkeleton(abs: string): PptSkeleton {
  const st = fs.statSync(abs);
  const cfb = new CfbFile(new Uint8Array(fs.readFileSync(abs)));
  const stream = cfb.readStream("PowerPoint Document");
  if (!stream)
    throw fail("slides_ppt_stream", "这个 OLE 文件里没有 PowerPoint Document 流（可能是文档或表格改名叫 .ppt）");
  const persist = buildPersistChain(cfb.readStream("Current User"), stream);
  const offsets = new Map<number, number>(persist?.offsets ?? []);
  const docRange = findDocumentContainer(stream, offsets, persist?.docPersistId);
  if (!docRange)
    throw fail("slides_ppt_persist", "找不到有效的 DocumentContainer（文件可能损坏或为 PowerPoint 4.0/95 格式）");
  const scan = scanDocument(stream, docRange);
  const masters = new Map<number, MasterBin>();
  for (const mid of masterIdsFromList(stream, scan.masterList, offsets, !persist)) {
    const range = persistBody(stream, offsets, mid, [RT_MAIN_MASTER, RT_SLIDE]);
    if (range) masters.set(mid, loadOneMaster(stream, mid, range.start, range.end, scan.masterLevels));
  }
  const slides = persist && scan.slidesList ? parseSlideListRefs(stream, scan.slidesList) : [];
  if (!persist) loadSequentialParts(stream, docRange.end, scan.slidesList, offsets, masters, slides, scan.masterLevels);
  return {
    abs,
    mtimeMs: st.mtimeMs,
    stream,
    picStream: cfb.readStream("Pictures"),
    docBody: docRange,
    widthMu: scan.widthMu,
    heightMu: scan.heightMu,
    fonts: scan.fonts.length ? scan.fonts : ["Times New Roman", "Arial"],
    hf: scan.hf,
    masterLevels: scan.masterLevels,
    slides,
    masters,
    persistOffsets: offsets,
  };
}

export function readTransitionPpt(stream: Uint8Array, start: number, end: number): SlidesTransition {
  const info = childRec(stream, start, end, RT_SLIDE_SHOW_SLIDE_INFO_ATOM);
  if (!info || info.len < 6) return { kind: "none", advClick: true };
  const b = recBody(stream, info);
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const flags = dv.getUint16(0, true);
  const advTmRaw = dv.getInt32(2, true);
  const timeAdvance = (flags & 0x02) !== 0;
  return {
    kind: flags & 0x04 ? "fade" : "none",
    advClick: (flags & 1) !== 0 || (flags & 3) === 0,
    advTm: timeAdvance && advTmRaw > 0 ? advTmRaw * 10 : undefined,
  };
}

export function readNotesText(stream: Uint8Array, offsets: Map<number, number>, notesId: number): string {
  if (!notesId) return "";
  const range = persistBody(stream, offsets, notesId, [RT_NOTES]);
  if (!range) return "";
  const nl = childRec(stream, range.start, range.end, RT_SLIDE_LIST_WITH_TEXT, 2);
  const texts = nl ? readTextRecords(stream, nl.bodyStart, nl.bodyEnd) : [];
  const parts: string[] = [];
  for (const t of texts) {
    if (t.kind !== 2) continue;
    const plain = plainOfBody(textFromItem(t, [], DEFAULT_SCHEME, 1, undefined, 12))
      .replace(/\u2028/g, "\n")
      .trim();
    if (plain) parts.push(plain);
  }
  return parts.join("\n");
}
