/**
 * 表格预览的只读凭据与取数入口（D166）。
 *
 * 凭据只由 /api/preview 在预审文件时发放：token → 路径 + mtime。
 * 表格端点不接受前端给的任意路径；mtime 变了就是文件被改过，让用户重新打开。
 */
import fs from "node:fs";
import {
  readBook,
  findInSheet,
  readWindow as readWindowFrom,
  type Book,
  type SheetMatches,
  type SheetWindow,
  type WorkbookMeta,
} from "./xlsx.ts";
import { entryBytes } from "./zip.ts";
import { imageType } from "./media.ts";
import { rustOpen, rustWindow } from "./rust-sidecar.ts";
import { buildFastBook, hydrateRows, FastUnsupported, type FastBook } from "./rust-hydrate.ts";

interface Grant {
  abs: string;
  mtime: number;
  at: number;
}

const TTL_MS = 6 * 60 * 60 * 1000;
const MAX_GRANTS = 500;
const grants = new Map<string, Grant>();

/** 预览一个 .xlsx/.xlsm（或任何要交给 Excel 的表格）时登记；只读端点凭这个 token 找文件。 */
export function registerFileGrant(token: string, abs: string, mtime: number): void {
  const now = Date.now();
  for (const [key, grant] of grants) if (now - grant.at > TTL_MS) grants.delete(key);
  if (grants.size >= MAX_GRANTS) {
    const oldest = grants.keys().next().value;
    if (oldest) grants.delete(oldest);
  }
  grants.set(token, { abs, mtime, at: now });
}

export function fileGrant(token: string): Grant | null {
  const grant = grants.get(token);
  if (!grant) return null;
  if (Date.now() - grant.at > TTL_MS) {
    grants.delete(token);
    return null;
  }
  return grant;
}

/** 文件在预览之后被改过（Excel 另存、脚本重写）——旧 token 不再能取数。 */
export function grantIsStale(grant: Grant, mtimeMs: number): boolean {
  return Math.abs(mtimeMs - grant.mtime) > 1;
}

// 只缓存元数据、结构与条件格式计划（sheet 清单 / 尺寸 / zip 内路径），不缓存表 XML（D166/#110）。
// 但 zip 原始字节也要留住：否则每次窗口请求都整文件重读（#110 审出来）。按总字节 LRU 限住驻留。
interface CachedBook {
  book: Book;
  buf: Uint8Array;
  bytes: number;
}

const books = new Map<string, CachedBook>();
/** 驻留的 zip 原始字节上限：100 万格轻量实测整表约 32MB，允许同时挂 3-4 个。 */
const MAX_BOOK_BYTES = 128 * 1024 * 1024;

/** 简单工作簿的 Rust 快路径元信息（不含整表字节，权重按样式表大小估）。 */
interface CachedFast {
  fast: FastBook;
  bytes: number;
}
const fastBooks = new Map<string, CachedFast>();
const fastMisses = new Map<string, true>();
const MAX_FAST_BYTES = 32 * 1024 * 1024;

function cacheKey(abs: string, mtimeMs: number, size: number): string {
  return `${abs}\u0000${mtimeMs}\u0000${size}`;
}

function touchBook(key: string): CachedBook | null {
  const hit = books.get(key);
  if (!hit) return null;
  books.delete(key);
  books.set(key, hit);
  return hit;
}

function markFastMiss(key: string): void {
  fastMisses.set(key, true);
  if (fastMisses.size > 64) {
    const oldest = fastMisses.keys().next().value;
    if (oldest) fastMisses.delete(oldest);
  }
}

function touchFast(key: string): CachedFast | null {
  const hit = fastBooks.get(key);
  if (!hit) return null;
  fastBooks.delete(key);
  fastBooks.set(key, hit);
  return hit;
}

function rememberFast(key: string, fast: FastBook, bytes: number): void {
  fastBooks.set(key, { fast, bytes });
  let total = 0;
  for (const c of fastBooks.values()) total += c.bytes;
  while (total > MAX_FAST_BYTES && fastBooks.size > 1) {
    const oldest = fastBooks.keys().next().value;
    if (!oldest) break;
    total -= fastBooks.get(oldest)?.bytes ?? 0;
    fastBooks.delete(oldest);
  }
}

async function fastBookFor(abs: string, st: fs.Stats): Promise<FastBook | null> {
  const key = cacheKey(abs, st.mtimeMs, st.size);
  const hit = touchFast(key);
  if (hit) return hit.fast;
  if (fastMisses.has(key)) return null;
  const open = await rustOpen(abs, st.mtimeMs, st.size);
  const fast = open?.simple ? buildFastBook(open) : null;
  if (!fast || !open) {
    markFastMiss(key);
    return null;
  }
  rememberFast(key, fast, (open.stylesXml?.length ?? 0) + (open.themeXml?.length ?? 0) + 4096);
  return fast;
}

async function statFile(abs: string): Promise<fs.Stats> {
  const st = await fs.promises.stat(abs);
  if (!st.isFile()) throw new Error("不是文件");
  return st;
}

async function loadBook(abs: string): Promise<CachedBook> {
  const st = await fs.promises.stat(abs);
  if (!st.isFile()) throw new Error("不是文件");
  const key = cacheKey(abs, st.mtimeMs, st.size);
  const hit = books.get(key);
  if (hit) {
    books.delete(key);
    books.set(key, hit);
    return hit;
  }
  const buf = await fs.promises.readFile(abs);
  const book = readBook(buf);
  const cached: CachedBook = { book, buf, bytes: st.size };
  books.set(key, cached);
  // 按总字节 LRU 淘汰，而不是按条数：一个大表占的内存顶过几十个小表。
  let total = 0;
  for (const c of books.values()) total += c.bytes;
  while (total > MAX_BOOK_BYTES && books.size > 1) {
    const oldest = books.keys().next().value;
    if (!oldest) break;
    total -= books.get(oldest)?.bytes ?? 0;
    books.delete(oldest);
  }
  return cached;
}

export async function readMeta(abs: string): Promise<WorkbookMeta> {
  const st = await statFile(abs);
  const hit = touchBook(cacheKey(abs, st.mtimeMs, st.size));
  if (hit) return hit.book.meta;
  const fast = await fastBookFor(abs, st);
  if (fast) return fast.meta;
  return (await loadBook(abs)).book.meta;
}

function readWindowTs(cached: CachedBook, sheet: string, r0: number, r1: number, c0: number, c1: number): SheetWindow {
  const { book, buf } = cached;
  const info = book.meta.sheets.find((s) => s.name === sheet);
  if (!info) throw new Error("找不到这个工作表");
  // 单次窗口设上限：前端再乱要，也不会一次拖走整张表（D166「永不整表发前端」）。
  const rr0 = Math.max(0, Math.min(info.rows - 1, Math.trunc(r0)));
  const rr1 = Math.max(rr0, Math.min(info.rows - 1, Math.trunc(r1), rr0 + 399));
  const cc0 = Math.max(0, Math.min(info.cols - 1, Math.trunc(c0)));
  const cc1 = Math.max(cc0, Math.min(info.cols - 1, Math.trunc(c1), cc0 + 99));
  if (info.rows === 0 || info.cols === 0) return { sheet, r0: 0, r1: 0, c0: 0, c1: 0, rows: [] };
  return readWindowFrom(buf, book, sheet, rr0, rr1, cc0, cc1);
}

export async function readWindow(
  abs: string,
  sheet: string,
  r0: number,
  r1: number,
  c0: number,
  c1: number,
): Promise<SheetWindow> {
  const st = await statFile(abs);
  const key = cacheKey(abs, st.mtimeMs, st.size);
  const bookHit = touchBook(key);
  if (bookHit) return readWindowTs(bookHit, sheet, r0, r1, c0, c1);
  const fast = await fastBookFor(abs, st);
  if (fast) {
    const info = fast.meta.sheets.find((s) => s.name === sheet);
    if (!info) throw new Error("找不到这个工作表");
    const rr0 = Math.max(0, Math.min(info.rows - 1, Math.trunc(r0)));
    const rr1 = Math.max(rr0, Math.min(info.rows - 1, Math.trunc(r1), rr0 + 399));
    const cc0 = Math.max(0, Math.min(info.cols - 1, Math.trunc(c0)));
    const cc1 = Math.max(cc0, Math.min(info.cols - 1, Math.trunc(c1), cc0 + 99));
    if (info.rows === 0 || info.cols === 0) return { sheet, r0: 0, r1: 0, c0: 0, c1: 0, rows: [] };
    if (info.tier === "none") throw Object.assign(new Error("这张表太大，不在这里滚"), { code: "sheet_too_big" });
    const raw = await rustWindow(abs, st.mtimeMs, st.size, sheet, rr0, rr1, cc0, cc1);
    if (raw) {
      try {
        const rows = hydrateRows(raw, fast);
        return { sheet, r0: rr0, r1: rr1, c0: cc0, c1: cc1, rows, bytes: raw.bytes, partBytes: raw.partBytes };
      } catch (err) {
        if (!(err instanceof FastUnsupported)) throw err;
      }
    }
  }
  return readWindowTs(await loadBook(abs), sheet, r0, r1, c0, c1);
}

/** #107：查找。整表扫描，只回坐标；文件版本仍按 loadBook 的缓存来。 */
export async function findSheet(abs: string, sheet: string, query: string): Promise<SheetMatches> {
  const { book, buf } = await loadBook(abs);
  return findInSheet(buf, book, sheet, query);
}

/** #427：表里的图片字节。只认 meta 里登记过的 id，不让前端拿任意 zip 路径换东西。 */
export async function readMedia(abs: string, sheet: string, id: string): Promise<{ bytes: Uint8Array; type: string }> {
  const { book, buf } = await loadBook(abs);
  const info = book.meta.sheets.find((s) => s.name === sheet);
  const hit = info?.images?.find((img) => img.id === id);
  const entry = hit ? book.dir.get(id) : null;
  if (!entry) throw Object.assign(new Error("这张表里没有这张图"), { code: "sheet_media_missing" });
  return { bytes: entryBytes(buf, entry), type: imageType(id) };
}
