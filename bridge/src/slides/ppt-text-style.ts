/**
 * MS-PPT 文本样式与 run 合成（MS-PPT 2.9 TextCFException / TextPFException / StyleTextPropAtom）。
 *
 * 字段顺序严格按 Microsoft Learn 官方结构图（2.9.20 / 2.9.14 / 2.9.35），用「字段表 + ByteCursor」驱动：
 * 每个可选字段是一行 `{ bit, read }`，读取器只需一个 `for` 循环，既不会漏位序也不会因越界抛异常。
 */
import { ByteCursor } from "./byte-cursor.ts";
import {
  MASTER_UNIT_EMU,
  RT_DATE_TIME_MC,
  RT_SLIDE_NUMBER_MC,
  RT_STYLE_TEXT_PROP,
  RT_TEXT_BYTES_ATOM,
  RT_TEXT_CHARS_ATOM,
  RT_TEXT_HEADER_ATOM,
  RT_TEXT_MASTER_STYLE,
  childrenOf,
  colorIndex,
  recBody,
  type RecHeader,
} from "./ppt-records.ts";
import type { SlidesPara, SlidesRun, SlidesTextBody } from "./protocol.ts";

const MU_PER_PT = 8;

export interface PfStyle {
  align?: SlidesPara["align"];
  bullet?: string | null;
  lineSpacing?: number;
  spaceBefore?: number;
  spaceAfter?: number;
  marL?: number;
  indent?: number;
  level?: number;
}

export interface CfStyle {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  font?: number;
  size?: number;
  color?: number;
  pos?: number;
}

export interface TextItem {
  kind: number;
  units: number[];
  style?: Uint8Array;
  numFields: number[];
  dateFields: number[];
}

interface LevelStyle {
  pf: PfStyle;
  cf: CfStyle;
}

interface StyleRun {
  count: number;
  level: number;
  pf: PfStyle;
  cf: CfStyle;
}

const ALIGN_MAP: Record<number, SlidesPara["align"]> = { 0: "l", 1: "ctr", 2: "r", 3: "just", 4: "dist" };

interface PfSpec {
  bit: number;
  read: (c: ByteCursor, pf: PfStyle) => void;
}

const PF_SPECS: PfSpec[] = [
  {
    bit: 0xf, // bulletFlags (4 位组合掩码，掩码里位 0..3 任一置位即存在)
    read: (c, pf) => {
      const flags = c.u16();
      if ((flags & 1) === 0) pf.bullet = null;
    },
  },
  {
    bit: 1 << 7,
    read: (c, pf) => {
      const ch = c.u16();
      pf.bullet = ch && ch !== 0xffff ? String.fromCharCode(ch) : "•";
    },
  },
  { bit: 1 << 4, read: (c) => c.skip(2) }, // bulletFontRef
  { bit: 1 << 6, read: (c) => c.skip(2) }, // bulletSize
  { bit: 1 << 5, read: (c) => c.skip(4) }, // bulletColor
  {
    bit: 1 << 11,
    read: (c, pf) => {
      pf.align = ALIGN_MAP[c.u16()] ?? "l";
    },
  },
  {
    bit: 1 << 12,
    read: (c, pf) => {
      const ls = c.i16();
      if (ls > 0 && ls <= 13200) pf.lineSpacing = ls / 100;
    },
  },
  {
    bit: 1 << 13,
    read: (c, pf) => {
      const sb = c.i16();
      if (sb > 0) pf.spaceBefore = sb / MU_PER_PT;
    },
  },
  {
    bit: 1 << 14,
    read: (c, pf) => {
      const sa = c.i16();
      if (sa > 0) pf.spaceAfter = sa / MU_PER_PT;
    },
  },
  {
    bit: 1 << 8,
    read: (c, pf) => {
      pf.marL = Math.max(0, c.i16()) * MASTER_UNIT_EMU;
    },
  },
  {
    bit: 1 << 10,
    read: (c, pf) => {
      pf.indent = c.i16() * MASTER_UNIT_EMU;
    },
  },
  { bit: 1 << 15, read: (c) => c.skip(2) }, // defaultTabSize
  { bit: 1 << 20, read: (c) => c.tabs() }, // tabStops
  { bit: 1 << 16, read: (c) => c.skip(2) }, // fontAlign
  { bit: 7 << 17, read: (c) => c.skip(2) }, // wrapFlags（2 字节）
  { bit: 1 << 21, read: (c) => c.skip(2) }, // textDirection
];

const CF_SPECS: { bit: number; read: (c: ByteCursor, cf: CfStyle) => void }[] = [
  {
    bit: 0x3ff, // fontStyle（bold / italic / underline 等组合位）
    read: (c, cf) => {
      const flags = c.u16();
      cf.bold = Boolean(flags & 1);
      cf.italic = Boolean(flags & 2);
      cf.underline = Boolean(flags & 4);
    },
  },
  {
    bit: 1 << 16,
    read: (c, cf) => {
      cf.font = c.u16();
    },
  },
  { bit: 1 << 21, read: (c) => c.skip(2) },
  { bit: 1 << 22, read: (c) => c.skip(2) },
  { bit: 1 << 23, read: (c) => c.skip(2) },
  {
    bit: 1 << 17,
    read: (c, cf) => {
      cf.size = Math.max(1, Math.min(4000, c.i16()));
    },
  },
  {
    bit: 1 << 18,
    read: (c, cf) => {
      cf.color = c.u32() >>> 0;
    },
  },
  {
    bit: 1 << 19,
    read: (c, cf) => {
      cf.pos = c.i16();
    },
  },
];

/** 注意 PF/CF 组合位（0xf / 0x3ff）不能用 `mask & bit` 判：它们本身就是按位或，所以首项单独处理。 */
function readPf(c: ByteCursor): PfStyle {
  const pf: PfStyle = {};
  const m = c.u32();
  if (c.overflow) return pf;
  const [first, ...rest] = PF_SPECS;
  if (m & first.bit) first.read(c, pf);
  for (const spec of rest) {
    if (c.overflow) break;
    // 单一位的掩码用按位与即可
    if (m & spec.bit) spec.read(c, pf);
  }
  return pf;
}

function readCf(c: ByteCursor): CfStyle {
  const cf: CfStyle = {};
  const m = c.u32();
  if (c.overflow) return cf;
  const [first, ...rest] = CF_SPECS;
  if (m & first.bit) first.read(c, cf);
  for (const spec of rest) {
    if (c.overflow) break;
    if (m & spec.bit) spec.read(c, cf);
  }
  return cf;
}

function pushU32(out: number[], at: number, buf: Uint8Array): void {
  const sub = buf.subarray(at, at + 4);
  if (sub.length < 4) return;
  out.push(new DataView(sub.buffer, sub.byteOffset, 4).getInt32(0, true));
}

function pushChars(out: TextItem, b: Uint8Array, bytesMode: boolean): void {
  const units: number[] = [];
  if (bytesMode) {
    for (const v of b) units.push(v);
  } else {
    for (let i = 0; i + 1 < b.length; i += 2) units.push(b[i] | (b[i + 1] << 8));
  }
  out.units = units;
}

const TEXT_ATOM_HANDLERS: Record<number, (cur: TextItem, b: Uint8Array, full: Uint8Array, bodyStart: number) => void> =
  {
    [RT_TEXT_CHARS_ATOM]: (cur, b) => pushChars(cur, b, false),
    [RT_TEXT_BYTES_ATOM]: (cur, b) => pushChars(cur, b, true),
    [RT_STYLE_TEXT_PROP]: (cur, b) => {
      cur.style = b;
    },
    [RT_SLIDE_NUMBER_MC]: (cur, b, full, at) => {
      if (b.length >= 4) pushU32(cur.numFields, at, full);
    },
    [RT_DATE_TIME_MC]: (cur, b, full, at) => {
      if (b.length >= 4) pushU32(cur.dateFields, at, full);
    },
  };

export function pushTextRecord(out: TextItem[], buf: Uint8Array, r: RecHeader): void {
  if (r.type === RT_TEXT_HEADER_ATOM) {
    const b = recBody(buf, r);
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    out.push({ kind: b.length >= 4 ? dv.getUint32(0, true) : 4, units: [], numFields: [], dateFields: [] });
    return;
  }
  const cur = out[out.length - 1];
  if (!cur) return;
  const handler = TEXT_ATOM_HANDLERS[r.type];
  if (handler) handler(cur, recBody(buf, r), buf, r.bodyStart);
}

export function readTextRecords(buf: Uint8Array, start: number, end: number): TextItem[] {
  const out: TextItem[] = [];
  for (const r of childrenOf(buf, start, end)) pushTextRecord(out, buf, r);
  return out;
}

export function masterTextLevels(buf: Uint8Array, start: number, end: number): Map<number, LevelStyle[]> {
  const map = new Map<number, LevelStyle[]>();
  for (const r of childrenOf(buf, start, end)) {
    if (r.type !== RT_TEXT_MASTER_STYLE || r.len < 2) continue;
    const b = recBody(buf, r);
    const c = new ByteCursor(b, 0, b.length);
    const count = Math.min(5, c.u16());
    const levels: LevelStyle[] = [];
    for (let i = 0; i < count && !c.overflow; i++) {
      const lvl = r.inst >= 5 ? c.u16() : i;
      const pf = readPf(c);
      const cf = readCf(c);
      pf.level = Math.min(4, lvl);
      if (lvl >= 0 && lvl < 5) levels[lvl] = { pf, cf };
    }
    map.set(r.inst, levels.filter(Boolean));
  }
  return map;
}

function collectPfRuns(style: Uint8Array, capChars: number): { count: number; level: number; pf: PfStyle }[] {
  const out: { count: number; level: number; pf: PfStyle }[] = [];
  const c = new ByteCursor(style, 0, style.length);
  let sum = 0;
  while (!c.overflow && c.pos + 10 <= style.length && sum < capChars + 32) {
    const count = c.u32();
    const level = Math.min(4, c.u16());
    if (count === 0 || count > 0x7fffffff) break;
    const pf = readPf(c);
    out.push({ count, level, pf });
    sum += count;
  }
  return out;
}

function collectCfRuns(style: Uint8Array, startPos: number, capChars: number): { count: number; cf: CfStyle }[] {
  const out: { count: number; cf: CfStyle }[] = [];
  const c = new ByteCursor(style, startPos, style.length);
  let sum = 0;
  while (!c.overflow && c.pos + 8 <= style.length && sum < capChars + 32) {
    const count = c.u32();
    if (count === 0 || count > 0x7fffffff) break;
    const cf = readCf(c);
    out.push({ count, cf });
    sum += count;
  }
  return out;
}

interface RunSeg<T> {
  count: number;
  data: T;
}

class SegCursor<T> {
  i = 0;
  left: number;
  private readonly fallback: T;
  private readonly segs: RunSeg<T>[];

  constructor(segs: RunSeg<T>[], fallback: T, total: number) {
    this.segs = segs;
    this.fallback = fallback;
    this.left = segs.length ? segs[0].count : total;
  }

  current(): T {
    return this.segs[this.i]?.data ?? this.fallback;
  }

  consume(n: number): void {
    this.left -= n;
    if (this.left <= 0 && this.i + 1 < this.segs.length) {
      this.i++;
      this.left = this.segs[this.i].count;
    }
  }

  exhausted(): boolean {
    if (!this.segs.length) return false;
    return this.left <= 0 && this.i >= this.segs.length - 1;
  }
}

function stepStyleRun(
  pc: SegCursor<{ level: number; pf: PfStyle }>,
  cc: SegCursor<CfStyle>,
  masterLevels: LevelStyle[] | undefined,
  total: number,
  doneChars: number,
): StyleRun | null {
  const rem = total - doneChars;
  if (rem <= 0 || pc.exhausted() || cc.exhausted()) return null;
  const take = Math.min(pc.left, cc.left, rem);
  if (take <= 0) return null;
  const pd = pc.current();
  const level = Math.min(4, pd.level);
  const m = masterLevels?.[level] ?? masterLevels?.[0];
  const run = {
    count: take,
    level,
    pf: { ...m?.pf, ...pd.pf, level },
    cf: { ...m?.cf, ...cc.current() },
  };
  pc.consume(take);
  cc.consume(take);
  return run;
}

function buildStyleRuns(style: Uint8Array | undefined, total: number, masterLevels?: LevelStyle[]): StyleRun[] {
  const pfRuns = style
    ? collectPfRuns(style, total).map((r) => ({ count: r.count, data: { level: r.level, pf: r.pf } }))
    : [];
  const cfStart = style ? endOfPfBlock(style, total) : 0;
  const cfRuns = style ? collectCfRuns(style, cfStart, total).map((r) => ({ count: r.count, data: r.cf })) : [];
  const pc = new SegCursor(pfRuns, { level: 0, pf: {} }, total);
  const cc = new SegCursor(cfRuns, {}, total);
  const out: StyleRun[] = [];
  for (let step = 0; step < 8000; step++) {
    const next = stepStyleRun(pc, cc, masterLevels, total, outTotal(out));
    if (!next) break;
    out.push(next);
  }
  if (!out.length) {
    const m = masterLevels?.[0];
    out.push({ count: total, level: 0, pf: { ...m?.pf, level: 0 }, cf: { ...m?.cf } });
  }
  return out;
}

function outTotal(runs: StyleRun[]): number {
  let s = 0;
  for (const r of runs) s += r.count;
  return s;
}

function endOfPfBlock(style: Uint8Array, total: number): number {
  const c = new ByteCursor(style, 0, style.length);
  let sum = 0;
  while (!c.overflow && c.pos + 10 <= style.length && sum < total + 32) {
    const count = c.u32();
    c.u16();
    if (count === 0 || count > 0x7fffffff) break;
    readPf(c);
    sum += count;
  }
  return c.overflow ? style.length : c.pos;
}

function decodeUnit(ch: number, item: TextItem, idx: number, slideNumber: number): string {
  if (item.numFields.includes(idx)) return String(slideNumber);
  if (item.dateFields.includes(idx)) return new Date().toLocaleDateString("zh-CN");
  if (ch === 0x0d) return "\r";
  if (ch === 0x0b) return "\u2028";
  return String.fromCharCode(ch);
}

function applyRunStyleToPara(para: SlidesPara, run: StyleRun, firstSeg: boolean): void {
  para.level = run.level;
  if (run.pf.align !== undefined) para.align = run.pf.align;
  if (firstSeg && run.pf.bullet !== undefined && para.bullet === undefined) para.bullet = run.pf.bullet;
  if (run.pf.marL !== undefined) para.marL = run.pf.marL;
  if (run.pf.indent !== undefined) para.indent = run.pf.indent;
  if (run.pf.lineSpacing !== undefined) para.lineSpacing = run.pf.lineSpacing;
  if (run.pf.spaceBefore !== undefined) para.spaceBefore = run.pf.spaceBefore;
  if (run.pf.spaceAfter !== undefined) para.spaceAfter = run.pf.spaceAfter;
}

function runToSlideRun(
  text: string,
  cf: CfStyle,
  fonts: string[],
  scheme: [number, number, number][],
  defaultSize: number,
): SlidesRun {
  const r: SlidesRun = { t: text, fontSize: cf.size ?? defaultSize };
  if (cf.bold) r.bold = true;
  if (cf.italic) r.italic = true;
  if (cf.underline) r.underline = true;
  if (cf.font !== undefined && fonts[cf.font]) r.fontFamily = fonts[cf.font];
  if (cf.color !== undefined) r.color = colorIndex(cf.color, scheme);
  if (cf.pos) r.baseline = cf.pos;
  return r;
}

export function textFromItem(
  item: TextItem | undefined,
  fonts: string[],
  scheme: [number, number, number][],
  slideNumber: number,
  masterLevels: LevelStyle[] | undefined,
  defaultSize: number,
): SlidesTextBody {
  if (!item || item.units.length === 0) return { paras: [] };
  const runs = buildStyleRuns(item.style, item.units.length + 1, masterLevels);
  const full = [...item.units, 0x0d];
  const paras: SlidesPara[] = [{ runs: [] }];
  let uPos = 0;

  for (const run of runs) {
    const endIdx = Math.min(full.length, uPos + run.count);
    let text = "";
    for (let i = uPos; i < endIdx; i++) text += decodeUnit(full[i], item, i, slideNumber);
    uPos = endIdx;
    const segs = text.split("\r");
    segs.forEach((seg, idx) => {
      if (idx > 0) paras.push({ level: run.level, runs: [] });
      if (!seg) return;
      const cur = paras[paras.length - 1];
      applyRunStyleToPara(cur, run, idx === 0);
      cur.runs.push(runToSlideRun(seg, run.cf, fonts, scheme, defaultSize));
    });
  }

  const isBlankPara = (p: SlidesPara) => p.runs.every((r) => !r.t.replace(/\u2028/g, "").trim());
  while (paras.length > 1 && isBlankPara(paras[paras.length - 1])) paras.pop();
  for (const p of paras) {
    const last = p.runs[p.runs.length - 1];
    if (last) last.t = last.t.replace(/\u2028+$/, "");
  }
  return { paras };
}

export function plainOfBody(b: SlidesTextBody | undefined): string {
  if (!b) return "";
  return b.paras
    .map((p) => p.runs.map((r) => r.t).join(""))
    .join("\n")
    .trim();
}
