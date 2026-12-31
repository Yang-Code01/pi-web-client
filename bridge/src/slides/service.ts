/**
 * 演示文稿预览服务层（D658）：统一模型读取（pptx / 二进制 .ppt / .dps 嗅探）、
 * 页级写回落盘、跨文件「重用幻灯片」与元数据刷新。
 *
 * HTTP 路由在 `http.ts`，写盘安全策略与表格一致：
 * - 只认 `/api/preview` 发放的 `token` 对应的文件，页面不能递任意路径；
 * - 写回要求磁盘 mtime 与凭据一致（否则 409 / `slides_stale`，提示重开，绝不覆盖别人刚存的版本）；
 * - 首次保存留 `<文件>.bak`（已存在则不覆盖，保留「最初的原稿」）；
 * - 写 `.pi-tmp` 再原子 rename，写完用磁盘新字节回读 meta 并刷新 token 的 mtime。
 */
import fs from "node:fs";
import path from "node:path";
import { unzipSync, zipSync } from "fflate";
import { CfbFile, isOleFile } from "./cfb.ts";
import { loadPptBinary, readPptBinaryMedia, readPptBinarySlide } from "./ppt-binary.ts";
import { loadPptxDoc, loadPptxDocSync, readPptxMedia, readPptxSlide } from "./pptx.ts";
import { applySlidesOpsToFiles, importSlidesFromPptx, serializeFileMap } from "./pptx-write.ts";
import type { FileMap } from "./part-copy.ts";
import type { SlidesMeta, SlidesPageWriteOp, SlidesSlide, SlidesWriteResult } from "./protocol.ts";

const MAX_WRITE_BYTES = 80 * 1024 * 1024;

export interface SlideDeckHandle {
  format: "pptx" | "ppt" | "unknown";
  meta: SlidesMeta;
  readSlide: (part: string) => SlidesSlide;
  readMedia: (key: string) => { bytes: Uint8Array; mime: string } | null;
}

export function isZipMagic(b: Uint8Array): boolean {
  return b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && (b[2] === 0x03 || b[2] === 0x05 || b[2] === 0x07);
}

/** 按文件头魔数识别演示文稿：zip OOXML、CFB（老 .ppt 或加密 .pptx）。 */
export function sniffDeckFormat(abs: string): "pptx" | "ppt" | "unknown" {
  const fd = fs.openSync(abs, "r");
  try {
    const b = Buffer.alloc(512);
    const n = fs.readSync(fd, b, 0, 512, 0);
    const head = b.subarray(0, n);
    if (isZipMagic(head)) return "pptx";
    if (isOleFile(head)) {
      // CFB 里既有老 .ppt（PowerPoint Document 流）也有加密的 .pptx（EncryptedPackage 流）
      try {
        const cfb = new CfbFile(head.length >= 512 ? fullRead(abs) : head);
        if (cfb.has("PowerPoint Document")) return "ppt";
      } catch {
        return "ppt"; // 头八位是 OLE 的按 .ppt 走，具体错误在解析时报清楚
      }
      return "unknown";
    }
    return "unknown";
  } finally {
    fs.closeSync(fd);
  }
}

function fullRead(abs: string): Uint8Array {
  return new Uint8Array(fs.readFileSync(abs));
}

export function slidesError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

/** 打开演示文稿：.pptx 家族走 OOXML，OLE 家族确认含 PowerPoint Document 流后走 MS-PPT 解析。 */
export function loadSlideDeck(abs: string): SlideDeckHandle {
  const ext = path.extname(abs).toLowerCase();
  const fmt = sniffDeckFormat(abs);
  if (fmt === "pptx") {
    // 同步读字节（loadPptxDoc 是 async 缓存接口，这里走同步版一次解析）
    return loadPptxSyncHandle(abs);
  }
  if (fmt === "ppt") {
    if (ext === ".dps" || ext === ".dpt") {
      // WPS .dps 在多数版本里就是 OLE 或 zip 容器；含 PowerPoint Document 流时按 .ppt 只读
    }
    const doc = loadPptBinary(abs);
    return {
      format: "ppt",
      meta: doc.meta,
      readSlide: (part) => readPptBinarySlide(doc, part),
      readMedia: (key) => readPptBinaryMedia(doc, key),
    };
  }
  throw slidesError("slides_format", "无法识别的演示文稿格式（既不是 zip OOXML，也不是 PowerPoint OLE 文档）");
}

function loadPptxSyncHandle(abs: string, mtimeMs?: number): SlideDeckHandle {
  const doc = loadPptxDocSync(abs, mtimeMs);
  return {
    format: "pptx",
    meta: doc.meta,
    readSlide: (part) => readPptxSlide(doc, part),
    readMedia: (key) => readPptxMedia(doc, key),
  };
}

export async function loadSlideDeckAsync(abs: string): Promise<SlideDeckHandle> {
  const fmt = sniffDeckFormat(abs);
  if (fmt === "pptx") {
    const doc = await loadPptxDoc(abs);
    return {
      format: "pptx",
      meta: doc.meta,
      readSlide: (part) => readPptxSlide(doc, part),
      readMedia: (key) => readPptxMedia(doc, key),
    };
  }
  return loadSlideDeck(abs);
}

/** 校验文件在预览之后有没有被外部改过。 */
export function assertFreshMtime(abs: string, expectMtime: number): fs.Stats {
  const st = fs.statSync(abs);
  if (!st.isFile()) throw slidesError("slides_gone", "文件已不在原处");
  if (Math.abs(st.mtimeMs - expectMtime) > 1) {
    throw slidesError("slides_stale", "这份文件刚被别的程序改过，请重新打开后再编辑");
  }
  return st;
}

function atomicWriteWithBak(abs: string, bytes: Uint8Array): { mtime: number; size: number; backupPath: string } {
  if (bytes.length > MAX_WRITE_BYTES) throw slidesError("slides_too_big", "文件太大，编辑请用本机程序打开");
  const bak = `${abs}.bak`;
  if (!fs.existsSync(bak)) {
    try {
      fs.copyFileSync(abs, bak);
    } catch {
      // 磁盘只读等后续 rename 会给出准确报错
    }
  }
  const tmp = path.join(path.dirname(abs), `.${path.basename(abs)}.pi-slides-tmp`);
  try {
    fs.writeFileSync(tmp, bytes);
    fs.renameSync(tmp, abs);
  } catch (e) {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {
      // ignore cleanup error
    }
    throw slidesError("slides_write_failed", `保存失败：${(e as Error).message}`);
  }
  const after = fs.statSync(abs);
  return { mtime: after.mtimeMs, size: after.size, backupPath: bak };
}

export function saveSlideOps(abs: string, expectMtime: number, ops: SlidesPageWriteOp[]): SlidesWriteResult {
  const st = assertFreshMtime(abs, expectMtime);
  if (st.size > MAX_WRITE_BYTES) throw slidesError("slides_too_big", "文件太大，编辑请用本机程序打开");
  if (sniffDeckFormat(abs) !== "pptx") {
    throw slidesError("slides_read_only", "只有 .pptx（OOXML）演示文稿支持页级写回；.ppt 请另存为 .pptx 后编辑");
  }
  const files = unzipSync(fs.readFileSync(abs)) as FileMap;
  const { warnings } = applySlidesOpsToFiles(files, ops);
  const out = serializeFileMap(files);
  const saved = atomicWriteWithBak(abs, out);
  const handle = loadPptxSyncFresh(abs);
  handle.meta.degraded = [...new Set([...handle.meta.degraded, ...warnings])];
  return { mtime: saved.mtime, size: saved.size, meta: handle.meta, backupPath: saved.backupPath };
}

function loadPptxSyncFresh(abs: string): SlideDeckHandle {
  return loadPptxSyncHandle(abs);
}

/** 重用本地另一份 pptx 的页（把源文件若干页插到本文件 afterPart 之后）。 */
export function reuseSlidesFromFile(
  abs: string,
  expectMtime: number,
  srcAbs: string,
  srcSlideParts: string[],
  afterPart: string | null,
  keepSourceFormatting: boolean,
): SlidesWriteResult & { warnings: string[] } {
  assertFreshMtime(abs, expectMtime);
  if (sniffDeckFormat(abs) !== "pptx" || sniffDeckFormat(srcAbs) !== "pptx") {
    throw slidesError("slides_read_only", "重用幻灯片需要源和目标都是 .pptx 文件");
  }
  const files = unzipSync(fs.readFileSync(abs)) as FileMap;
  const { warnings } = importSlidesFromPptx(files, srcAbs, srcSlideParts, afterPart, keepSourceFormatting);
  const out = serializeFileMap(files);
  const saved = atomicWriteWithBak(abs, out);
  const handle = loadPptxSyncHandle(abs);
  return { mtime: saved.mtime, size: saved.size, meta: handle.meta, backupPath: saved.backupPath, warnings };
}

export function listReusableSlides(srcAbs: string): {
  format: string;
  pages: { part: string; title: string; index: number }[];
} {
  const st = fs.statSync(srcAbs);
  if (!st.isFile()) throw slidesError("slides_src_missing", "找不到源演示文稿");
  const handle = loadSlideDeck(srcAbs);
  return {
    format: handle.format,
    pages: handle.meta.slides.map((s) => ({ part: s.part, title: s.title, index: s.index })),
  };
}

export { zipSync };
