/**
 * 最小 CFB（MS-CFB / OLE2 复合文档）只读解析（D658）。
 * 512/4096 字节大扇区走 FAT，小于 `miniCutoff` 的小流走 MiniFAT + 根 storage 的 MiniStream。
 * 只读不写：负责把 `PowerPoint Document` / `Current User` / `Pictures` 流交给上层解析器。
 */
import { intNum } from "./coerce.ts";

const FREESECT = 0xffffffff;
const ENDOFCHAIN = 0xfffffffe;
const MAX_CHAIN = 4 * 1024 * 1024;

function bad(msg: string): Error {
  return Object.assign(new Error(msg), { code: "slides_ppt_ole" });
}

function isChainEnd(sec: number): boolean {
  return sec === ENDOFCHAIN || sec === FREESECT;
}

export class CfbFile {
  private readonly buf: Uint8Array;
  private readonly view: DataView;
  private readonly sectorShift: number;
  private readonly miniShift: number;
  private readonly miniCutoff: number;
  private readonly fat: Uint32Array;
  private readonly miniFat: Uint32Array | null;
  private readonly rootMiniStream: Uint8Array | null;
  private readonly entries: { name: string; type: number; start: number; size: number }[];
  readonly streams: string[];

  constructor(buf: Uint8Array) {
    this.buf = buf;
    this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    this.sectorShift = this.view.getUint16(0x1e, true);
    this.miniShift = this.view.getUint16(0x20, true);
    this.miniCutoff = validCutoff(this.view.getUint32(0x38, true));

    this.fat = this.readMainFat();
    this.miniFat = this.readMiniFat();
    const dirBytes = this.readChain(this.u32(0x30), this.fat, this.buf.length);
    this.entries = this.readEntries(dirBytes);
    const root = this.entries.find((e) => e.type === 5);
    this.rootMiniStream =
      root && !isChainEnd(root.start) && root.size > 0 ? this.readChain(root.start, this.fat, root.size) : null;
    this.streams = this.entries.filter((e) => e.type === 2).map((e) => e.name);
  }

  private get sectorSize(): number {
    return 1 << this.sectorShift;
  }

  private u32(at: number): number {
    return this.view.getUint32(at, true);
  }

  private sectorOffset(sec: number): number {
    const at = (sec + 1) * this.sectorSize;
    if (at + this.sectorSize > this.buf.length) throw bad(`OLE 扇区越界：${sec}`);
    return at;
  }

  private readDifat(): number[] {
    const out: number[] = [];
    const totalFat = intNum(this.u32(0x2c), 0);
    for (let i = 0; i < 109 && out.length < totalFat; i++) {
      const s = this.u32(0x4c + i * 4);
      if (!isChainEnd(s)) out.push(s);
    }
    let difSec = this.u32(0x44);
    const numDif = this.u32(0x48);
    const perSector = (this.sectorSize >> 2) - 1;
    for (let guard = 0; !isChainEnd(difSec) && guard <= numDif && guard < 1024 && out.length < totalFat; guard++) {
      const at = this.sectorOffset(difSec);
      for (let i = 0; i < perSector && out.length < totalFat; i++) {
        const s = this.u32(at + i * 4);
        if (!isChainEnd(s)) out.push(s);
      }
      difSec = this.u32(at + perSector * 4);
    }
    return out.slice(0, totalFat);
  }

  private readMainFat(): Uint32Array {
    const fatSectors = this.readDifat();
    const perSector = this.sectorSize >> 2;
    const out = new Uint32Array(fatSectors.length * perSector);
    fatSectors.forEach((sec, i) => {
      const off = this.sectorOffset(sec);
      for (let w = 0; w < perSector; w++) out[i * perSector + w] = this.view.getUint32(off + w * 4, true);
    });
    return out;
  }

  private readMiniFat(): Uint32Array | null {
    let sec = this.u32(0x3c);
    const count = this.u32(0x40);
    if (count === 0 || isChainEnd(sec)) return null;
    const chunks: Uint32Array[] = [];
    const seen = new Set<number>();
    while (!isChainEnd(sec) && seen.size <= count + 16 && seen.size < MAX_CHAIN) {
      if (seen.has(sec)) break;
      seen.add(sec);
      const off = this.sectorOffset(sec);
      const row = new Uint32Array(this.sectorSize >> 2);
      for (let w = 0; w < row.length; w++) row[w] = this.view.getUint32(off + w * 4, true);
      chunks.push(row);
      sec = this.fat[sec] ?? ENDOFCHAIN;
    }
    return concatWords(chunks);
  }

  private readChain(start: number, fat: Uint32Array, cap: number): Uint8Array {
    const chunks: Uint8Array[] = [];
    const seen = new Set<number>();
    let sec = start;
    let total = 0;
    while (!isChainEnd(sec) && total < cap && seen.size < MAX_CHAIN) {
      if (seen.has(sec)) break;
      seen.add(sec);
      const off = this.sectorOffset(sec);
      const chunk = this.buf.subarray(off, off + this.sectorSize);
      chunks.push(chunk);
      total += chunk.length;
      sec = fat[sec] ?? ENDOFCHAIN;
    }
    return concatBytes(chunks, Math.min(cap, total));
  }

  private readEntries(dir: Uint8Array) {
    const dv = new DataView(dir.buffer, dir.byteOffset, dir.byteLength);
    const out: { name: string; type: number; start: number; size: number }[] = [];
    const dec = new TextDecoder("utf-16le");
    for (let at = 0; at + 128 <= dir.length; at += 128) {
      const nameLen = dv.getUint16(at + 64, true);
      const type = dir[at + 66];
      if (type === 0 || nameLen < 2 || nameLen > 64) continue;
      const name = dec.decode(dir.subarray(at, at + nameLen - 2));
      const start = dv.getUint32(at + 116, true);
      const size = Number(dv.getBigUint64(at + 120, true));
      out.push({ name, type, start, size });
    }
    return out;
  }

  has(name: string): boolean {
    return this.entries.some((e) => e.type === 2 && e.name === name);
  }

  private readMiniChain(start: number, size: number): Uint8Array {
    if (!this.miniFat || !this.rootMiniStream) return new Uint8Array(0);
    const unit = 1 << this.miniShift;
    const out = new Uint8Array(size);
    const seen = new Set<number>();
    let m = start;
    let o = 0;
    while (!isChainEnd(m) && o < size && seen.size < MAX_CHAIN) {
      if (seen.has(m)) break;
      seen.add(m);
      const src = m * unit;
      if (src >= this.rootMiniStream.length) break;
      const n = Math.min(unit, size - o, this.rootMiniStream.length - src);
      out.set(this.rootMiniStream.subarray(src, src + n), o);
      o += n;
      m = this.miniFat[m] ?? ENDOFCHAIN;
    }
    return out;
  }

  readStream(name: string): Uint8Array | null {
    const e = this.entries.find((x) => x.type === 2 && x.name === name);
    if (!e) return null;
    if (e.size === 0) return new Uint8Array(0);
    if (e.size < this.miniCutoff) return this.readMiniChain(e.start, e.size);
    return this.readChain(e.start, this.fat, e.size);
  }
}

function validCutoff(v: number): number {
  return v >= 64 && v <= 65536 ? v : 4096;
}

function concatWords(chunks: Uint32Array[]): Uint32Array | null {
  if (!chunks.length) return null;
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Uint32Array(total);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

function concatBytes(chunks: Uint8Array[], want: number): Uint8Array {
  const out = new Uint8Array(Math.max(0, want));
  let o = 0;
  for (const c of chunks) {
    const n = Math.min(c.length, want - o);
    if (n <= 0) break;
    out.set(c.subarray(0, n), o);
    o += n;
  }
  return out;
}

export const OLE_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

export function isOleFile(buf: Uint8Array): boolean {
  if (buf.length < 8) return false;
  for (let i = 0; i < 8; i++) if (buf[i] !== OLE_MAGIC[i]) return false;
  return true;
}
