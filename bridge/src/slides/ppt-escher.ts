/**
 * `.ppt` 里的 OfficeArt（Escher）形状树与图片存储解析（MS-ODRAW 2.2）。
 * 产出 Escher 原生坐标（master unit = 1/8 pt）与 FOPT 属性表，供 `ppt-binary.ts` 映射成统一舞台坐标。
 */
import {
  REC_CLIENT_ANCHOR,
  REC_CLIENT_DATA,
  REC_CLIENT_TEXTBOX,
  REC_CHILD_ANCHOR,
  REC_FBSE,
  REC_FOPT,
  REC_FOPT_TERTIARY,
  REC_FSP,
  REC_FSPGR,
  REC_SP,
  REC_SPGR,
  childrenOf,
  childRec,
  readRec,
  recBody,
  type RecHeader,
} from "./ppt-records.ts";
import { pushTextRecord, type TextItem } from "./ppt-text-style.ts";
import { RT_OUTLINE_TEXT_REF_ATOM, RT_PLACEHOLDER_ATOM } from "./ppt-records.ts";

export interface EspShape {
  shapeType: number;
  spid: number;
  flags: number;
  props: Map<number, { value: number; data?: Uint8Array }>;
  anchor?: { l: number; t: number; r: number; b: number };
  fspgr?: { l: number; t: number; r: number; b: number };
  clientData?: Uint8Array;
  clientTextbox?: Uint8Array;
  children: EspShape[];
}

export function propVal(sh: EspShape, id: number, def: number): number {
  return sh.props.get(id)?.value ?? def;
}

export function flagProp(sh: EspShape, id: number, useMask: number, onMask: number, def: boolean): boolean {
  const v = propVal(sh, id, 0);
  if ((v & useMask) === 0 && !(v & onMask)) return def;
  return (v & onMask) !== 0;
}

function readRect32(b: Uint8Array): { l: number; t: number; r: number; b: number } | undefined {
  if (b.length < 16) return undefined;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return { l: dv.getInt32(0, true), t: dv.getInt32(4, true), r: dv.getInt32(8, true), b: dv.getInt32(12, true) };
}

function applyFopt(sh: EspShape, b: Uint8Array, count: number): void {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const n = Math.min(count, Math.floor(b.length / 6));
  let dOff = n * 6;
  for (let i = 0; i < n; i++) {
    const opid = dv.getUint16(i * 6, true);
    const val = dv.getUint32(i * 6 + 2, true);
    let data: Uint8Array | undefined;
    if (opid & 0x8000) {
      const size = Math.min(val, Math.max(0, b.length - dOff));
      data = b.subarray(dOff, dOff + size);
      dOff += size;
    }
    const id = opid & 0x3fff;
    if (!sh.props.has(id)) sh.props.set(id, { value: val, data });
  }
}

function applyClientAnchor(sh: EspShape, b: Uint8Array): void {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length >= 16) {
    // MS-PPT ClientAnchor 字节序：top, left, right, bottom
    sh.anchor = { l: dv.getInt32(4, true), t: dv.getInt32(0, true), r: dv.getInt32(8, true), b: dv.getInt32(12, true) };
  } else if (b.length >= 8) {
    sh.anchor = { l: dv.getInt16(2, true), t: dv.getInt16(0, true), r: dv.getInt16(4, true), b: dv.getInt16(6, true) };
  }
}

const ESP_HANDLERS: Record<number, (sh: EspShape, b: Uint8Array, r: RecHeader) => void> = {
  [REC_FSP]: (sh, b, r) => {
    if (b.length < 8) return;
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    sh.spid = dv.getUint32(0, true);
    sh.shapeType = r.inst;
    sh.flags = dv.getUint32(4, true);
  },
  [REC_FOPT]: (sh, b, r) => applyFopt(sh, b, r.inst),
  [REC_FOPT_TERTIARY]: (sh, b, r) => applyFopt(sh, b, r.inst),
  [REC_CHILD_ANCHOR]: (sh, b) => {
    sh.anchor = readRect32(b);
  },
  [REC_CLIENT_ANCHOR]: (sh, b) => applyClientAnchor(sh, b),
  [REC_CLIENT_DATA]: (sh, b) => {
    sh.clientData = b;
  },
  [REC_CLIENT_TEXTBOX]: (sh, b) => {
    sh.clientTextbox = b;
  },
};

export function readEspShape(buf: Uint8Array, start: number, end: number): EspShape {
  const sh: EspShape = { shapeType: 1, spid: 0, flags: 0, props: new Map(), children: [] };
  for (const r of childrenOf(buf, start, end)) {
    ESP_HANDLERS[r.type]?.(sh, recBody(buf, r), r);
  }
  return sh;
}

export function readEspGroup(buf: Uint8Array, start: number, end: number, depth: number): EspShape | null {
  if (depth > 10) return null;
  const root: EspShape = { shapeType: 0, spid: 0, flags: 1, props: new Map(), children: [] };
  for (const r of childrenOf(buf, start, end)) {
    if (r.type !== REC_SP && r.type !== REC_SPGR) continue;
    const sh =
      r.type === REC_SPGR
        ? readEspGroup(buf, r.bodyStart, r.bodyEnd, depth + 1)
        : readEspShape(buf, r.bodyStart, r.bodyEnd);
    if (!sh) continue;
    if (r.type === REC_SP) {
      const fg = childRec(buf, r.bodyStart, r.bodyEnd, REC_FSPGR);
      if (fg && fg.len >= 16) sh.fspgr = readRect32(recBody(buf, fg));
    }
    root.children.push(sh);
  }
  if (root.children.length && (root.children[0].flags & 0x4) !== 0) {
    const first = root.children.shift()!;
    first.children = root.children;
    return first;
  }
  return root.children.length ? root : null;
}

export function readDrawingShapes(
  buf: Uint8Array,
  container: RecHeader,
): { background?: EspShape; root: EspShape | null } {
  let background: EspShape | undefined;
  let root: EspShape | null = null;
  for (const r of childrenOf(buf, container.bodyStart, container.bodyEnd)) {
    if (r.type === 0xf004 && !background) {
      const sh = readEspShape(buf, r.bodyStart, r.bodyEnd);
      if ((sh.flags & 0x0400) !== 0) background = sh;
    } else if (r.type === REC_SPGR && !root) {
      root = readEspGroup(buf, r.bodyStart, r.bodyEnd, 1);
    }
  }
  return { background, root };
}

export const MSOSPT_GEOM: Record<number, string> = {
  0: "rect",
  1: "rect",
  2: "roundRect",
  3: "ellipse",
  4: "diamond",
  5: "triangle",
  6: "rtTriangle",
  7: "parallelogram",
  8: "trapezoid",
  9: "hexagon",
  10: "octagon",
  11: "mathPlus",
  12: "star5",
  13: "rightArrow",
  14: "leftArrow",
  15: "upArrow",
  16: "downArrow",
  17: "homePlate",
  18: "chevron",
  19: "callout1",
  22: "pie",
  23: "arc",
  24: "donut",
  25: "smileyFace",
  26: "blockArc",
  27: "heart",
  28: "lightningBolt",
  29: "sun",
  30: "moon",
  31: "cloud",
  34: "frame",
  36: "corner",
  37: "diagStripe",
  39: "cube",
  40: "can",
  41: "bevel",
  42: "foldedCorner",
  55: "rect",
  62: "irregularSeal1",
  63: "irregularSeal2",
  64: "star4",
  65: "star8",
  70: "verticalScroll",
  71: "horizontalScroll",
  72: "wave",
  73: "doubleWave",
  75: "leftRightArrow",
  76: "upDownArrow",
  79: "bentArrow",
  80: "uTurnArrow",
  81: "stripedRightArrow",
  82: "notchedRightArrow",
  84: "curvedRightArrow",
  85: "curvedLeftArrow",
  86: "curvedUpArrow",
  87: "curvedDownArrow",
  89: "leftBrace",
  90: "rightBrace",
  91: "leftBracket",
  92: "rightBracket",
  100: "flowChartProcess",
  101: "flowChartDecision",
  102: "flowChartInputOutput",
  107: "flowChartConnector",
  123: "flowChartTermination",
};

const PH_ENUM_TO_KIND: Record<number, string> = {
  0x0d: "title",
  0x0e: "body",
  0x0f: "ctrTitle",
  0x10: "subTitle",
  0x11: "title",
  0x12: "body",
  0x13: "obj",
  0x14: "obj",
  0x15: "tbl",
  0x16: "obj",
  0x17: "obj",
  0x18: "media",
  0x1a: "pic",
  0x07: "dt",
  0x08: "sldNum",
  0x09: "ftr",
};

const PH_POS_TO_TYPE: Record<number, string> = {
  0: "title",
  1: "body",
  2: "notes",
  4: "obj",
  5: "body",
  6: "ctrTitle",
  7: "body",
  8: "body",
};

export function placeholderInfo(sh: EspShape): {
  type?: string;
  pos: number;
  placementId: number;
  masterFlag: boolean;
} {
  const b = sh.clientData;
  if (!b || b.length < 8) return { pos: -1, placementId: 0, masterFlag: false };
  for (const r of childrenOf(b, 0, b.length)) {
    if (r.type === RT_PLACEHOLDER_ATOM && r.len >= 8) {
      const inner = b.subarray(r.bodyStart, r.bodyEnd);
      const dv = new DataView(inner.buffer, inner.byteOffset, inner.byteLength);
      const position = dv.getInt32(0, true);
      const placementId = inner[4];
      const isMasterPh = placementId >= 1 && placementId <= 10;
      if (position === -1 && !PH_ENUM_TO_KIND[placementId]) return { pos: position, placementId, masterFlag: false };
      return {
        type: PH_ENUM_TO_KIND[placementId] ?? PH_POS_TO_TYPE[position],
        pos: position,
        placementId,
        masterFlag: isMasterPh,
      };
    }
  }
  return { pos: -1, placementId: 0, masterFlag: false };
}

export function parseClientText(tb: Uint8Array | undefined): { text?: TextItem; textRef: number } {
  if (!tb) return { textRef: -1 };
  let textRef = -1;
  const sub: TextItem[] = [];
  const dv = new DataView(tb.buffer, tb.byteOffset, tb.byteLength);
  for (const r of childrenOf(tb, 0, tb.length)) {
    if (r.type === RT_OUTLINE_TEXT_REF_ATOM && r.len >= 4) {
      textRef = dv.getInt32(r.bodyStart, true);
    } else {
      pushTextRecord(sub, tb, r);
    }
  }
  return { text: sub.find((t) => t.units.length > 0) ?? sub[0], textRef };
}

function decodeRasterOrMeta(blipType: number, raw: Uint8Array): { bytes: Uint8Array; mime: string } | null {
  if (!raw.length) return null;
  if (blipType === 0xf01d || blipType === 0xf02a || (raw[0] === 0xff && raw[1] === 0xd8)) {
    return { bytes: raw, mime: "image/jpeg" };
  }
  if (blipType === 0xf01e || (raw[0] === 0x89 && raw[1] === 0x50)) {
    return { bytes: raw, mime: "image/png" };
  }
  if (blipType === 0xf01f) return wrapDibAsBmp(raw);
  return null;
}

function wrapDibAsBmp(raw: Uint8Array): { bytes: Uint8Array; mime: string } {
  const out = new Uint8Array(raw.length + 14);
  out[0] = 0x42;
  out[1] = 0x4d;
  const dv = new DataView(out.buffer);
  dv.setUint32(2, out.length, true);
  const hdrSize = new DataView(raw.buffer, raw.byteOffset, raw.byteLength).getUint32(0, true);
  dv.setUint32(10, 14 + hdrSize, true);
  out.set(raw, 14);
  return { bytes: out, mime: "image/bmp" };
}

interface BlipChunk {
  body: Uint8Array;
  type: number;
}

function blipFromDelay(picStream: Uint8Array | null, offset: number): BlipChunk | null {
  if (!picStream) return null;
  if (offset === 0xffffffff || offset + 8 > picStream.length) return null;
  const hdr = readRec(picStream, offset);
  if (!hdr || hdr.type < 0xf01a || hdr.type > 0xf02a) return null;
  return { body: picStream.subarray(hdr.bodyStart, hdr.bodyEnd), type: hdr.type };
}

function blipInline(docStream: Uint8Array, fbseBodyStart: number, fbseEnd: number): BlipChunk | null {
  for (const r of childrenOf(docStream, fbseBodyStart + 36, fbseEnd)) {
    if (r.type >= 0xf01a && r.type <= 0xf02a) return { body: recBody(docStream, r), type: r.type };
  }
  return null;
}

function fbseToPicture(
  docStream: Uint8Array,
  picStream: Uint8Array | null,
  fbse: RecHeader,
): { bytes: Uint8Array; mime: string } | null {
  const fb = recBody(docStream, fbse);
  if (fb.length < 36) return null;
  const foDelay = new DataView(fb.buffer, fb.byteOffset, fb.byteLength).getUint32(28, true);
  const chunk = blipFromDelay(picStream, foDelay) ?? blipInline(docStream, fbse.bodyStart, fbse.bodyEnd);
  if (!chunk) return null;
  const uids = chunk.type & 1 ? 32 : 16;
  if (chunk.body.length < uids + 1) return null;
  return decodeRasterOrMeta(chunk.type, chunk.body.subarray(uids + 1));
}

export function parsePictureStore(
  docStream: Uint8Array,
  docStart: number,
  docEnd: number,
  picStream: Uint8Array | null,
): Map<number, { bytes: Uint8Array; mime: string }> {
  const out = new Map<number, { bytes: Uint8Array; mime: string }>();
  const dg = childRec(docStream, docStart, docEnd, 0x040b);
  const dgg = dg ? childRec(docStream, dg.bodyStart, dg.bodyEnd, 0xf000) : undefined;
  const bstore = dgg ? childRec(docStream, dgg.bodyStart, dgg.bodyEnd, 0xf001) : undefined;
  if (!bstore) return out;
  let idx = 0;
  for (const fbse of childrenOf(docStream, bstore.bodyStart, bstore.bodyEnd)) {
    if (fbse.type !== REC_FBSE) continue;
    idx++;
    const pic = fbseToPicture(docStream, picStream, fbse);
    if (pic) out.set(idx, pic);
  }
  return out;
}
