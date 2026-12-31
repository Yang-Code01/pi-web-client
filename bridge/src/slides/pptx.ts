/**
 * OOXML `.pptx`（含 `.pptm` `.ppsx` `.potx` 等 zip 演示家族）解析门面与缓存（D658）。
 * - 页序按 `presentation.xml` 的 `p:sldIdLst`（不看文件名里的数字）；
 * - 母版/版式组装在 `pptx-masters.ts`，单页读取与摘要在 `pptx-slide-read.ts`；
 * - 按 `abs + mtimeMs` 缓存解析结果（LRU 上限 6 份），媒体字节按需从 zip 内 part 提取。
 */
import fs from "node:fs";
import { entryBytes, zipIndex, type ZipEntry } from "../sheet/zip.ts";
import { child, children, parseXml, type XmlNode } from "./xmltree.ts";
import { defNum } from "./coerce.ts";
import type { RelInfo } from "./ooxml-common.ts";
import { parseAuthors, parseSections } from "./pptx-parts.ts";
import {
  buildMastersAndLayouts,
  readPartBytes,
  readRelsOf,
  readXmlPartOf,
  relTargetPart,
  type LayoutBundle,
  type MasterBundle,
} from "./pptx-masters.ts";
import { readPptxSlideFull, summarizePptxSlide } from "./pptx-slide-read.ts";
import type { SlidesMeta } from "./protocol.ts";

const MAX_CACHE = 6;

export interface PptxDoc {
  abs: string;
  mtimeMs: number;
  buf: Uint8Array;
  index: Map<string, ZipEntry>;
  presPart: string;
  presRoot: XmlNode;
  presRels: Map<string, RelInfo>;
  slidePartById: Map<number, string>;
  slideIdOrder: number[];
  partToIndex: Map<string, number>;
  partToSlideId: Map<string, number>;
  width: number;
  height: number;
  firstSlideNumber: number;
  theme: SlidesMeta["theme"];
  masters: Map<string, MasterBundle>;
  layouts: Map<string, LayoutBundle>;
  layoutOrder: string[];
  meta: SlidesMeta;
  commentsEnabled: boolean;
  authorMap: Map<number, string>;
  warnings: Set<string>;
  slideCache: Map<string, import("./protocol.ts").SlidesSlide>;
}

function fail(code: string, msg: string): Error {
  return Object.assign(new Error(msg), { code });
}

function isOle(b: Uint8Array): boolean {
  return b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0;
}

function findPresentationPart(index: Map<string, ZipEntry>, buf: Uint8Array): string {
  const relsEntry = index.get("_rels/.rels");
  if (relsEntry) {
    try {
      const root = parseXml(entryBytes(buf, relsEntry));
      for (const r of children(root, "Relationship")) {
        if (!(r.attrs.Type ?? "").endsWith("/officeDocument") || !r.attrs.Target || r.attrs.Target.startsWith(".."))
          continue;
        const p = r.attrs.Target.replace(/^\/+/, "");
        if (index.has(p)) return p;
      }
    } catch {
      // 回落默认路径
    }
  }
  if (index.has("ppt/presentation.xml")) return "ppt/presentation.xml";
  throw fail("slides_pptx_structure", "包里找不到 presentation.xml（不是标准的演示文稿包）");
}

function slideOrderFromPres(
  presPart: string,
  presRoot: XmlNode,
  presRels: Map<string, RelInfo>,
  index: Map<string, ZipEntry>,
  warnings: Set<string>,
) {
  const slideIds = children(child(presRoot, "sldIdLst"), "sldId");
  const slideIdOrder: number[] = [];
  const slidePartById = new Map<number, string>();
  const partToIndex = new Map<string, number>();
  const partToSlideId = new Map<string, number>();
  slideIds.forEach((s, i) => {
    const id = defNum(s.attrs.id, i + 256);
    const part = relTargetPart(presPart, presRels, s.attrs["r:id"], "slide");
    if (!part || !index.has(part)) {
      warnings.add(`第 ${i + 1} 页指向的幻灯片文件缺失，已跳过`);
      return;
    }
    slideIdOrder.push(id);
    slidePartById.set(id, part);
    partToIndex.set(part, partToIndex.size);
    partToSlideId.set(part, id);
  });
  return { slideIdOrder, slidePartById, partToIndex, partToSlideId };
}

function masterPartList(
  presPart: string,
  presRoot: XmlNode,
  presRels: Map<string, RelInfo>,
  index: Map<string, ZipEntry>,
): string[] {
  const out: string[] = [];
  for (const m of children(child(presRoot, "sldMasterIdLst"), "sldMasterId")) {
    const p = relTargetPart(presPart, presRels, m.attrs["r:id"], "slideMaster");
    if (p && index.has(p) && !out.includes(p)) out.push(p);
  }
  return out;
}

function buildDocMeta(doc: PptxDoc, sections: { id: string; name: string; slideIds: number[] }[]): SlidesMeta {
  const presRoot = doc.presRoot;
  const showPr = child(presRoot, "showPr");
  const showRange = showPr ? child(showPr, "sldRg") : undefined;
  const summaries = doc.slideIdOrder.map((id, idx) => {
    const part = doc.slidePartById.get(id)!;
    return summarizePptxSlide(doc, id, part, idx);
  });
  return {
    format: "pptx",
    readOnly: false,
    width: doc.width,
    height: doc.height,
    title: child(child(presRoot, "cSld"), "name")?.attrs.name ?? "",
    theme: doc.theme,
    masters: [...doc.masters.values()].map((m) => m.info),
    layouts: [...doc.layouts.values()].map((l) => l.info),
    sections,
    slides: summaries,
    commentsEnabled: doc.commentsEnabled,
    hasNotes: summaries.some((s) => s.notesPreview.length > 0),
    show: {
      loop: showPr?.attrs.loop === "1" || undefined,
      from: showRange ? defNum(showRange.attrs.st, 1) : undefined,
      to: showRange ? defNum(showRange.attrs.end, summaries.length) : undefined,
      showAnimation: showPr?.attrs.showAnimation !== "0",
    },
    firstSlideNumber: doc.firstSlideNumber,
    degraded: [...doc.warnings],
  };
}

function buildDoc(
  abs: string,
  mtimeMs: number,
  buf: Uint8Array,
  index: Map<string, ZipEntry>,
  presPart: string,
): PptxDoc {
  const presRoot = readXmlPartOf({ buf, index }, presPart) ?? parseXml("<p:presentation/>");
  const presRels = readRelsOf({ buf, index }, presPart);
  const sldSz = child(presRoot, "sldSz");
  const width = defNum(sldSz?.attrs.cx, 12192000);
  const height = defNum(sldSz?.attrs.cy, 6858000);
  const firstSlideNumber = defNum(presRoot.attrs.firstSlideNum, 1);
  const warnings = new Set<string>();

  const order = slideOrderFromPres(presPart, presRoot, presRels, index, warnings);
  const masterParts = masterPartList(presPart, presRoot, presRels, index);
  const { masters, layoutOrder, layouts, defaultTheme } = buildMastersAndLayouts(
    { buf, index },
    masterParts,
    width,
    height,
    warnings,
  );
  const sections = parseSections(presRoot);

  const authorPart = [...index.keys()].find((k) => /^ppt\/commentAuthors\.xml$/i.test(k));
  const authorBytes = authorPart ? entryBytes(buf, index.get(authorPart)!) : undefined;
  const authorMap = parseAuthors(authorBytes ? new TextDecoder().decode(authorBytes) : undefined);
  let totalComments = 0;
  for (const k of index.keys()) {
    if (!/^ppt\/comments\/comment\d+\.xml$/i.test(k)) continue;
    try {
      // 只计数：批注 XML 用 parseComments 统一口径
      const r = readXmlPartOf({ buf, index }, k);
      if (r) totalComments += parseCommentsCount(r, authorMap);
    } catch {
      // 忽略单页坏批注
    }
  }

  const doc: PptxDoc = {
    abs,
    mtimeMs,
    buf,
    index,
    presPart,
    presRoot,
    presRels,
    ...order,
    width,
    height,
    firstSlideNumber,
    theme: defaultTheme,
    masters,
    layouts,
    layoutOrder,
    meta: undefined as unknown as SlidesMeta,
    commentsEnabled: totalComments > 0,
    authorMap,
    warnings,
    slideCache: new Map(),
  };
  doc.meta = buildDocMeta(doc, sections);
  return doc;
}

import { parseComments as countCommentsImpl } from "./pptx-parts.ts";
function parseCommentsCount(r: XmlNode, authorMap: Map<number, string>): number {
  return countCommentsImpl([r], authorMap).length;
}

const cache = new Map<string, PptxDoc>();

export function loadPptxDocSync(abs: string, mtimeMs?: number): PptxDoc {
  const st = fs.statSync(abs);
  const mt = mtimeMs ?? st.mtimeMs;
  for (const [key, d] of cache) {
    if (d.abs === abs && Math.abs(d.mtimeMs - mt) <= 1) {
      cache.delete(key);
      cache.set(key, d);
      return d;
    }
  }
  const buf = new Uint8Array(fs.readFileSync(abs));
  const index = zipIndex(buf);
  if (!index) {
    throw fail(
      isOle(buf) ? "slides_encrypted" : "slides_pptx_zip",
      isOle(buf) ? "这份演示文稿有密码保护（加密 OOXML），站内无法解析" : "文件不是有效的 zip 演示包（可能已损坏）",
    );
  }
  const presPart = findPresentationPart(index, buf);
  const doc = buildDoc(abs, st.mtimeMs, buf, index, presPart);
  cache.set(`${abs}:${st.mtimeMs}`, doc);
  while (cache.size > MAX_CACHE) {
    const oldest = cache.keys().next().value;
    if (!oldest) break;
    cache.delete(oldest);
  }
  return doc;
}

export function loadPptxDoc(abs: string, mtimeMs?: number): Promise<PptxDoc> {
  return Promise.resolve(loadPptxDocSync(abs, mtimeMs));
}

export function readPptxSlide(doc: PptxDoc, part: string) {
  return readPptxSlideFull(doc, part);
}

export function readPptxMedia(doc: PptxDoc, mediaPart: string): { bytes: Uint8Array; mime: string } | null {
  const clean = mediaPart.replace(/^\/+/, "");
  if (!clean.startsWith("ppt/")) return null;
  const b = readPartBytes(doc, clean);
  if (!b || b.length > 64 * 1024 * 1024) return null;
  const ext = clean.slice(clean.lastIndexOf(".")).toLowerCase();
  const mimes: Record<string, string> = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".svg": "image/svg+xml",
    ".bmp": "image/bmp",
    ".tif": "image/tiff",
    ".tiff": "image/tiff",
    ".emf": "image/emf",
    ".wmf": "image/wmf",
    ".mp4": "video/mp4",
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".m4a": "audio/mp4",
  };
  return { bytes: b, mime: mimes[ext] || "application/octet-stream" };
}
