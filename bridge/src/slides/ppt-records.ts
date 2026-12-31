/**
 * MS-PPT 二进制记录层原语（MS-PPT 2.3 RecordHeader / 2.12 颜色 / MS-ODRAW 2.2 记录号）。
 * 无上层依赖，供 `ppt-text-style.ts`、`ppt-escher.ts`、`ppt-binary.ts` 共用。
 */

export const MASTER_UNIT_EMU = 12700 / 8; // 1 master unit = 1/8 pt = 1587.5 EMU
export const MU_PER_PT = 8;

export const RT_DOCUMENT = 0x03e8;
export const RT_DOCUMENT_ATOM = 0x03e9;
export const RT_SLIDE = 0x03ee;
export const RT_SLIDE_ATOM = 0x03ef;
export const RT_NOTES = 0x03f0;
export const RT_SLIDE_PERSIST_ATOM = 0x03f3;
export const RT_MAIN_MASTER = 0x03f8;
export const RT_SLIDE_SHOW_SLIDE_INFO_ATOM = 0x03f9;
export const RT_DRAWING_GROUP = 0x040b;
export const RT_DRAWING = 0x040c;
export const RT_COLOR_SCHEME = 0x07f0;
export const RT_FONT_COLLECTION = 0x07d5;
export const RT_FONT_ENTITY = 0x0fb7;
export const RT_PLACEHOLDER_ATOM = 0x0bc3;
export const RT_OUTLINE_TEXT_REF_ATOM = 0x0f9e;
export const RT_TEXT_HEADER_ATOM = 0x0f9f;
export const RT_TEXT_CHARS_ATOM = 0x0fa0;
export const RT_STYLE_TEXT_PROP = 0x0fa1;
export const RT_TEXT_MASTER_STYLE = 0x0fa3;
export const RT_TEXT_BYTES_ATOM = 0x0fa8;
export const RT_CSTRING = 0x0fba;
export const RT_SLIDE_NUMBER_MC = 0x0fd8;
export const RT_DATE_TIME_MC = 0x0ff7;
export const RT_SLIDE_LIST_WITH_TEXT = 0x0ff0;
export const RT_USER_EDIT_ATOM = 0x0ff5;
export const RT_CURRENT_USER_ATOM = 0x0ff6;
export const RT_PERSIST_DIRECTORY_ATOM = 0x1772;

export const REC_DGG = 0xf000;
export const REC_BSTORE = 0xf001;
export const REC_DG = 0xf002;
export const REC_SPGR = 0xf003;
export const REC_SP = 0xf004;
export const REC_FBSE = 0xf007;
export const REC_FSPGR = 0xf009;
export const REC_FSP = 0xf00a;
export const REC_FOPT = 0xf00b;
export const REC_CLIENT_TEXTBOX = 0xf00d;
export const REC_CHILD_ANCHOR = 0xf00f;
export const REC_CLIENT_ANCHOR = 0xf010;
export const REC_CLIENT_DATA = 0xf011;
export const REC_FOPT_TERTIARY = 0xf122;

export function toEmu(masterUnits: number): number {
  return Math.round(masterUnits * MASTER_UNIT_EMU);
}

export function hex(r: number, g: number, b: number): string {
  const ch = (x: number) =>
    Math.max(0, Math.min(255, Math.round(x)))
      .toString(16)
      .padStart(2, "0");
  return `#${ch(r)}${ch(g)}${ch(b)}`;
}

export interface RecHeader {
  ver: number;
  inst: number;
  type: number;
  len: number;
  bodyStart: number;
  bodyEnd: number;
}

export function readRec(buf: Uint8Array, at: number, limit = buf.length): RecHeader | null {
  if (at < 0 || at + 8 > limit || at + 8 > buf.length) return null;
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const vinst = dv.getUint16(at, true);
  const ver = vinst & 0xf;
  const inst = vinst >>> 4;
  const type = dv.getUint16(at + 2, true);
  const len = dv.getUint32(at + 4, true);
  const bodyStart = at + 8;
  const bodyEnd = bodyStart + len;
  if (len > 0x40000000 || bodyEnd > limit || bodyEnd > buf.length) return null;
  return { ver, inst, type, len, bodyStart, bodyEnd };
}

export function* childrenOf(buf: Uint8Array, start: number, end: number, maxCount = 30000): Generator<RecHeader> {
  let p = start;
  let n = 0;
  while (p + 8 <= end && n < maxCount) {
    const r = readRec(buf, p, end);
    if (!r) break;
    if (r.type === 0 && r.len === 0) break; // 扇区尾部零填充不是记录
    yield r;
    if (r.bodyEnd <= p) break;
    p = r.bodyEnd;
    n++;
  }
}

export function childRec(
  buf: Uint8Array,
  start: number,
  end: number,
  type: number,
  inst?: number,
): RecHeader | undefined {
  for (const r of childrenOf(buf, start, end)) {
    if (r.type === type && (inst === undefined || r.inst === inst)) return r;
  }
  return undefined;
}

export function recBody(buf: Uint8Array, r: RecHeader | undefined): Uint8Array {
  return r ? buf.subarray(r.bodyStart, r.bodyEnd) : new Uint8Array(0);
}

/** 默认配色方案 8 槽（未给 ColorSchemeAtom 时的 Office 97 默认方案）。 */
export const DEFAULT_SCHEME: [number, number, number][] = [
  [255, 255, 255],
  [0, 0, 0],
  [128, 128, 128],
  [0, 0, 0],
  [0, 204, 153],
  [51, 51, 204],
  [204, 204, 255],
  [178, 178, 178],
];

/** ColorSchemeAtom：8 × RGBX（4 字节一组，第 4 字节未用）。槽顺序按 MS-PPT 2.12.8：bg, text, shadow, title, fills, accent, hlink, accent2。 */
export function schemeFromColorAtom(b: Uint8Array): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (let i = 0; i < 8 && i * 4 + 2 < b.length; i++) {
    out.push([b[i * 4], b[i * 4 + 1], b[i * 4 + 2]]);
  }
  while (out.length < 8) out.push(DEFAULT_SCHEME[out.length]);
  return out;
}

/** ColorIndexStruct：高字节 0xFE 为 sRGB（低 3 字节 R,G,B），0..7 为主题色槽。 */
export function colorIndex(v: number, scheme: [number, number, number][]): string {
  const idx = v >>> 24;
  if (idx === 0xfe || idx >= 8) return hex(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff);
  const c = scheme[idx] ?? [0, 0, 0];
  return hex(c[0], c[1], c[2]);
}

/** Escher OfficeArtCOLORREF：0x08000000 位表示主题色槽索引（低 3 字节分别为 BGR 或索引）。 */
export function escherColor(v: number, scheme: [number, number, number][]): string {
  if (v & 0x08000000) {
    const c = scheme[v & 7] ?? [0, 0, 0];
    return hex(c[0], c[1], c[2]);
  }
  return hex(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff);
}

export function utf16Text(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i + 1 < b.length; i += 2) {
    const c = b[i] | (b[i + 1] << 8);
    if (c === 0) break;
    s += String.fromCharCode(c);
  }
  return s;
}

export const RT_HEADERS_FOOTERS = 0x0fd9;
export const RT_HEADERS_FOOTERS_ATOM = 0x0fda;
