/**
 * 在内存 zip 文件表里做 OOXML part 子图复制（D658）。
 *
 * 复制一页 / 重用另一份演示文稿的页时，只拷 `<p:sld>` 本身是不够的：
 * 它的 `.rels` 指向 `slideLayout`、图片、备注、图表……。本模块从起始 part 出发沿内部 relationship 递归复制，
 * 按 memo（`源包标识 + 源 part 路径` → `目标 part 路径`）去重：
 * - `slideLayout` 对「页内复制」复用目标包已有的同 part；对「跨文件重用（保留源格式）」整棵拷过来，
 *   连带它引用的 `slideMaster` 和 `theme`（所以不同源文件的 layout/master 天然分到不同目标文件名，互不污染）。
 * - `notesSlide` / `comments` 在页内复制时新建独立副本（避免两页共享一条备注而互相串改）；
 *   跨文件重用默认不拷备注页（可单独保留文本）。
 * - 外部链接（`TargetMode="External"`）只复制 relationship，不复制目标文件。
 * - `[Content_Types].xml` 同步补 `Override` / `Default`。
 */
import { makeNode, parseXml, serializeXml, type XmlNode } from "./xmltree.ts";
import { resolvePartPath } from "./ooxml-common.ts";

export type FileMap = Record<string, Uint8Array>;

export interface RelEntry {
  id: string;
  type: string;
  target: string;
  mode?: string;
  rawAttrs: Record<string, string>;
  attrOrder: string[];
}

const utf8 = new TextEncoder();
const dec = new TextDecoder("utf-8");

export function relsPath(part: string): string {
  const clean = part.replace(/^\/+/, "");
  const i = clean.lastIndexOf("/");
  return i < 0 ? `_rels/${clean}.rels` : `${clean.slice(0, i)}/_rels/${clean.slice(i + 1)}.rels`;
}

export function relsDirAndPrefix(part: string): { dir: string; base: string } {
  const clean = part.replace(/^\/+/, "");
  const i = clean.lastIndexOf("/");
  return i < 0 ? { dir: "", base: clean } : { dir: clean.slice(0, i), base: clean.slice(i + 1) };
}

export function relativeTarget(fromPart: string, toPart: string): string {
  const { dir } = relsDirAndPrefix(fromPart);
  const fromSegs = dir ? dir.split("/") : [];
  const toSegs = toPart.replace(/^\/+/, "").split("/");
  while (fromSegs.length && toSegs.length && fromSegs[0] === toSegs[0]) {
    fromSegs.shift();
    toSegs.shift();
  }
  return [...fromSegs.map(() => ".."), ...toSegs].join("/");
}

export function readRelsFromFiles(files: FileMap, part: string): RelEntry[] {
  const raw = files[relsPath(part)];
  if (!raw) return [];
  const root = parseXml(raw);
  const out: RelEntry[] = [];
  for (const k of root.kids) {
    if (typeof k === "string" || !k.tag.endsWith("Relationship")) continue;
    out.push({
      id: k.attrs.Id,
      type: k.attrs.Type ?? "",
      target: k.attrs.Target ?? "",
      mode: k.attrs.TargetMode,
      rawAttrs: { ...k.attrs },
      attrOrder: [...k.attrOrder],
    });
  }
  return out;
}

export function writeRelsToFiles(files: FileMap, part: string, rels: RelEntry[]): void {
  const p = relsPath(part);
  if (!rels.length) {
    delete files[p];
    return;
  }
  const kids: XmlNode[] = rels.map((r) => {
    const attrs: Record<string, string> = { ...r.rawAttrs, Id: r.id, Type: r.type, Target: r.target };
    if (r.mode) attrs.TargetMode = r.mode;
    else delete attrs.TargetMode;
    return makeNode("Relationship", attrs);
  });
  const root = makeNode(
    "Relationships",
    { xmlns: "http://schemas.openxmlformats.org/package/2006/relationships" },
    kids,
  );
  files[p] = utf8.encode(serializeXml(root));
}

export function allocPartName(files: FileMap, prefix: string, ext: string): string {
  let n = 1;
  while (files[`${prefix}${n}${ext}`] !== undefined || files[relsPath(`${prefix}${n}${ext}`)] !== undefined) n++;
  return `${prefix}${n}${ext}`;
}

export function allocRelId(rels: RelEntry[]): string {
  const used = new Set(rels.map((r) => r.id));
  let n = 1;
  while (used.has(`rId${n}`)) n++;
  return `rId${n}`;
}

/** 同步 `[Content_Types].xml` 里某个 part 的 Override（若该 part 是 xml）。 */
export function ensureContentType(files: FileMap, part: string, contentType: string): void {
  const p = "[Content_Types].xml";
  if (!files[p]) return;
  const root = parseXml(files[p]);
  const partName = `/${part.replace(/^\/+/, "")}`;
  for (const k of root.kids) {
    if (typeof k !== "string" && k.tag.endsWith("Override") && k.attrs.PartName === partName) {
      k.attrs.ContentType = contentType;
      return;
    }
  }
  root.kids.push(makeNode("Override", { PartName: partName, ContentType: contentType }));
  files[p] = utf8.encode(serializeXml(root));
}

export function removeContentType(files: FileMap, part: string): void {
  const p = "[Content_Types].xml";
  if (!files[p]) return;
  const root = parseXml(files[p]);
  const partName = `/${part.replace(/^\/+/, "")}`;
  root.kids = root.kids.filter(
    (k) => typeof k === "string" || !(k.tag.endsWith("Override") && k.attrs.PartName === partName),
  );
  files[p] = utf8.encode(serializeXml(root));
}

export function ensureDefaultExt(files: FileMap, ext: string): void {
  if (!ext) return;
  const p = "[Content_Types].xml";
  if (!files[p]) return;
  const root = parseXml(files[p]);
  const lower = ext.replace(/^\./, "").toLowerCase();
  for (const k of root.kids) {
    if (typeof k !== "string" && k.tag.endsWith("Default") && (k.attrs.Extension ?? "").toLowerCase() === lower) return;
  }
  const mimeByExt: Record<string, string> = {
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    gif: "image/gif",
    bmp: "image/bmp",
    tif: "image/tiff",
    tiff: "image/tiff",
    webp: "image/webp",
    svg: "image/svg+xml",
    emf: "image/x-emf",
    wmf: "image/x-wmf",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    bin: "application/vnd.openxmlformats-officedocument.oleObject",
    mp4: "video/mp4",
    mp3: "audio/mpeg",
    wav: "audio/wav",
  };
  root.kids.unshift(
    makeNode("Default", { Extension: lower, ContentType: mimeByExt[lower] ?? "application/octet-stream" }),
  );
  files[p] = utf8.encode(serializeXml(root));
}

const SLIDE_CT = "application/vnd.openxmlformats-officedocument.presentationml.slide+xml";
const LAYOUT_CT = "application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml";
const MASTER_CT = "application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml";
const THEME_CT = "application/vnd.openxmlformats-officedocument.theme+xml";
const NOTES_CT = "application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml";
const NOTES_MASTER_CT = "application/vnd.openxmlformats-officedocument.presentationml.notesMaster+xml";
const COMMENT_CT = "application/vnd.openxmlformats-officedocument.presentationml.comments+xml";
const CHART_CT = "application/vnd.openxmlformats-officedocument.drawingml.chart+xml";

export function contentTypeForPart(part: string): string {
  if (/^ppt\/slides\/[^/]+\.xml$/.test(part)) return SLIDE_CT;
  if (/slideLayouts\/[^/]+\.xml$/.test(part)) return LAYOUT_CT;
  if (/slideMasters\/[^/]+\.xml$/.test(part)) return MASTER_CT;
  if (/notesSlides\/[^/]+\.xml$/.test(part)) return NOTES_CT;
  if (/notesMasters\/[^/]+\.xml$/.test(part)) return NOTES_MASTER_CT;
  if (/theme\/[^/]+\.xml$/.test(part)) return THEME_CT;
  if (/charts\/chart\d+\.xml$/.test(part) || /charts\/[^/]*chart[^/]*\.xml$/.test(part)) return CHART_CT;
  if (/comments\/comment\d+\.xml$/.test(part) || /comment\d+\.xml$/.test(part)) return COMMENT_CT;
  return "application/xml";
}

export interface CopyOptions {
  /** 源包唯一标识（绝对路径 + mtime）：memo 键前缀，防止两个包同路径 part 串台。 */
  sourceKey: string;
  /** 读源包某个 part 的原始字节（没有返回 undefined）。 */
  readSrc: (part: string) => Uint8Array | undefined;
  /** 读源包的 presentation.xml.rels（用于 notesMaster 链）。 */
  srcPresRels?: () => RelEntry[];
  /** 目标 presentation part（用来挂 notesMaster / master 引用）。 */
  dstPresPart: string;
  /** 是否复制 notesSlide（页内复制建议 true，跨文件重用建议 false 或复制纯文本）。 */
  copyNotes: boolean;
  /** 是否复制 comments。 */
  copyComments?: boolean;
  /** 强制对 slideLayout / slideMaster / theme 分配新 part（跨文件重用「保留源格式」）。 */
  cloneLayouts?: boolean;
  /** 外部共享的 memo（多次导入同一源可共享版式与母版，避免重复建 master）。 */
  memo?: Map<string, string>;
  /** 复制过程中新增了 slideMaster，调用方把它们挂进目标 presentation.xml 的 sldMasterIdLst。 */
  onNewMaster?: (masterPart: string) => void;
}

function allocTargetName(files: FileMap, srcPart: string): string {
  const clean = srcPart.replace(/^\/+/, "");
  const fixedPrefixes: [RegExp, string][] = [
    [/^ppt\/slideLayouts\/[^/]+\.xml$/, "ppt/slideLayouts/slideLayout"],
    [/^ppt\/slideMasters\/[^/]+\.xml$/, "ppt/slideMasters/slideMaster"],
    [/^ppt\/notesSlides\/[^/]+\.xml$/, "ppt/notesSlides/notesSlide"],
    [/^ppt\/theme\/[^/]+\.xml$/, "ppt/theme/theme"],
    [/^ppt\/charts\/chart[^/]*\.xml$/, "ppt/charts/chart"],
    [/^ppt\/comments\/comment[^/]*\.xml$/, "ppt/comments/comment"],
  ];
  for (const [re, prefix] of fixedPrefixes) {
    if (re.test(clean)) return allocPartName(files, prefix, ".xml");
  }
  const slash = clean.lastIndexOf(".");
  const dir = clean.includes("/") ? clean.slice(0, clean.lastIndexOf("/") + 1) : "ppt/media/";
  const base = clean.slice(clean.lastIndexOf("/") + 1);
  const ext = slash > clean.lastIndexOf("/") ? clean.slice(slash) : ".bin";
  const stem =
    (slash > clean.lastIndexOf("/") ? clean.slice(clean.lastIndexOf("/") + 1, slash) : base).replace(/\d+$/, "") ||
    "media";
  return allocPartName(files, `${dir}${stem}`, ext);
}

/** 是否沿这个关系类型递归复制其目标 part。 */
const COPY_TARGET_TYPES = new Set([
  "slideLayout",
  "slideMaster",
  "theme",
  "image",
  "chart",
  "package",
  "oleObject",
  "chartStyle",
  "chartColorStyle",
  "diagramLayout",
  "diagramData",
  "diagramColors",
  "diagramQuickStyle",
  "diagramDrawing",
  "vmlDrawing",
  "ctrlProp",
]);

function shouldCopyTarget(relType: string, opts: CopyOptions): boolean {
  if (COPY_TARGET_TYPES.has(relType)) return true;
  if (relType === "notesSlide") return opts.copyNotes;
  if (relType === "comments") return Boolean(opts.copyComments);
  return false;
}

function isRelExternalOrUrl(rel: RelEntry): boolean {
  return rel.mode === "External" || /^[a-z][a-z0-9+.-]*:/i.test(rel.target);
}

function copyOneRel(
  rel: RelEntry,
  srcPart: string,
  dstPart: string,
  files: FileMap,
  opts: CopyOptions,
  memo: Map<string, string>,
): RelEntry | null {
  if (isRelExternalOrUrl(rel)) return { ...rel, id: rel.id };
  const childSrc = resolvePartPath(srcPart, rel.target);
  const relType = rel.type.split("/").pop() ?? "";
  if (shouldCopyTarget(relType, opts)) {
    const isMasterLayoutTheme = relType === "slideMaster" || relType === "slideLayout" || relType === "theme";
    if (!opts.cloneLayouts && isMasterLayoutTheme) {
      const childDst = files[childSrc] !== undefined ? childSrc : copyPartGraph(childSrc, files, opts);
      return { ...rel, id: rel.id, target: relativeTarget(dstPart, childDst) };
    }
    const childDst = copyPartGraph(childSrc, files, opts);
    if (relType === "slideMaster" && childDst !== childSrc) opts.onNewMaster?.(childDst);
    void memo;
    return { ...rel, id: rel.id, target: relativeTarget(dstPart, childDst) };
  }
  if (relType === "notesMaster" && files[childSrc]) {
    return { ...rel, id: rel.id, target: relativeTarget(dstPart, childSrc) };
  }
  return null;
}

/** 递归复制 part，返回它在目标包里的新 part 路径。 */
function initialTargetPart(cleanSrc: string, files: FileMap, cloneLayouts: boolean | undefined): string {
  const reusable = !cloneLayouts && /(slideLayouts|slideMasters|theme)\/[^/]+\.xml$/.test(cleanSrc);
  if (reusable && files[cleanSrc] !== undefined) return cleanSrc;
  return allocTargetName(files, cleanSrc);
}

export function copyPartGraph(srcPart: string, files: FileMap, opts: CopyOptions): string {
  const cleanSrc = srcPart.replace(/^\/+/, "");
  const memo = opts.memo ?? new Map<string, string>();
  const memoKey = `${opts.sourceKey}|${cleanSrc}`;
  const hit = memo.get(memoKey);
  if (hit) return hit;

  const raw = opts.readSrc(cleanSrc);
  if (!raw) throw new Error(`源包里找不到 part：${cleanSrc}`);
  const dstPart = initialTargetPart(cleanSrc, files, opts.cloneLayouts);
  memo.set(memoKey, dstPart);

  files[dstPart] = new Uint8Array(raw);
  ensureContentType(files, dstPart, contentTypeForPart(dstPart));
  const dot = dstPart.lastIndexOf(".");
  if (dot >= 0) ensureDefaultExt(files, dstPart.slice(dot + 1));

  const srcRels = readRelsFromFilesFromSrc(cleanSrc, opts);
  const dstRels: RelEntry[] = [];
  for (const rel of srcRels) {
    const out = copyOneRel(rel, cleanSrc, dstPart, files, opts, memo);
    if (out) dstRels.push(out);
  }
  writeRelsToFiles(files, dstPart, dstRels);
  return dstPart;
}

function readRelsFromFilesFromSrc(part: string, opts: CopyOptions): RelEntry[] {
  // 源 rels 也可能不在内存 files 里：opts.readSrc 支持读 rels 路径
  const p = relsPath(part);
  const raw = opts.readSrc(p);
  if (!raw) return [];
  const root = parseXml(raw);
  const out: RelEntry[] = [];
  for (const k of root.kids) {
    if (typeof k === "string" || !k.tag.endsWith("Relationship")) continue;
    out.push({
      id: k.attrs.Id,
      type: k.attrs.Type ?? "",
      target: k.attrs.Target ?? "",
      mode: k.attrs.TargetMode,
      rawAttrs: { ...k.attrs },
      attrOrder: [...k.attrOrder],
    });
  }
  return out;
}

export function readPartText(files: FileMap, part: string): string | undefined {
  return files[part] ? dec.decode(files[part]) : undefined;
}

export { utf8 };
