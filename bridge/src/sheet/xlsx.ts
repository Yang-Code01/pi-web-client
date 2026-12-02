/**
 * xlsx 解包与取值（D166/#110）：手写 zip 目录 + 流式扫行，自写的最小 XML 扫描。
 *
 * 元数据只读 workbook 与每张表的前缀（`<dimension>`）；取窗口时按行增量解压，
 * 扫过 r1 就停——不把整张表 XML 解出来，更不把整表发给前端。
 */
import { entryBytes, entryStream, zipIndex, type ZipEntry } from "./zip.ts";
import { formatValue } from "./numfmt.ts";
import { buildCf, readDxfs, type CellFx, type SheetCf } from "./cf.ts";
import { readStyles, readTheme, resolveColor, type StyleTable, type WireStyle } from "./styles.ts";
import { readSheetRefs, type SheetRefs } from "./refs.ts";
import { readRichRuns, type WireRun } from "./rich.ts";
import { readValidations, valuesInXml, type WireValid } from "./valid.ts";
import { readFilter, type WireFilter } from "./filter.ts";
import { evaluate as evalFormula, err as calcErr, isErr, type CalcCtx, type EvalVal, type Matrix } from "./calc.ts";
import { CACHED_RANGE } from "./value.ts";
export type { WireFilter } from "./filter.ts";
export type { WireValid } from "./valid.ts";
export type { WireRun } from "./rich.ts";
import { readSheetImages, type WireImage } from "./media.ts";
import { rangeRef, readSheetCharts, type RangeValues, type WireChart } from "./chart.ts";

export type { WireStyle, WireImage };

export type CellKind = "n" | "s" | "b" | "e";

export interface WireCell {
  r: number;
  c: number;
  k: CellKind;
  /** 显示串：有数字格式的数按格式显示（日期、货币…），没有格式的就是文件里的原样文本。 */
  t: string;
  /** 数值原始值（无显示格式的原数）：数字格才有，复制粘贴用它，粘回去还是数而不是「￥1,234」。 */
  v?: number;
  /** 文件里指定的对齐（合并格标题居中这类）；没写就不带。历史字段，保留给旧的调用方。 */
  a?: "l" | "c" | "r";
  /** D167：cellXfs 下标去重后的样式下标；0 / 缺省就是默认样式（前端只收一张小表）。 */
  s?: number;
  /** #435 这格挂了超链接（原样给前端，点的时候自己判断能不能开）。 */
  lnk?: string;
  /** #435 这格有批注（正文拼成一行）。 */
  note?: string;
  /** #436 富文本分段（一格多字体）：只有共享字符串里的 `<r>` 才带。 */
  rt?: WireRun[];
  /** #109 条件格式算出来的样式：底色 / 字色 / 加粗 / 数据条 / 图标。 */
  fx?: CellFx;
  /** 公式原文（不带 `=`）。共享公式的子格只有 `si` 下标、没有正文，就不带这个。 */
  f?: string;
  /** #111：只有公式、文件里没存上次的结果。这种格子显示为空，绝不猜 0。 */
  noCache?: boolean;
  /** 公式格用的数字格式代码：算完结果要按它显示（不上屏，算完就删）。 */
  nf?: string;
}

export interface WireRow {
  r: number;
  cells: WireCell[];
}

/** 一个合并区（含左上角那格本身），0 基、闭区间。 */
export interface MergedRange {
  r0: number;
  c0: number;
  r1: number;
  c1: number;
}

export interface FreezePane {
  /** 冻结在顶上的行数。 */
  rows: number;
  /** 冻结在左边的列数。 */
  cols: number;
}

export interface SheetInfo {
  name: string;
  rows: number;
  cols: number;
  /** 这张表的格子数（rows × cols）。三档阈值按它分（#110）。 */
  cells?: number;
  /** #110 显示档：full 全量；light 只值（不涂条件格式）；none 不给（只给清单 + 尺寸）。 */
  tier?: SheetTier;
  /** 文件里藏起来的表：不列在底部，只在状态条上提示。 */
  hidden?: boolean;
  /** sheet 标签色（`<sheetPr><tabColor>`）：`#RRGGBB`；没写就不带。 */
  tabColor?: string;
  /** 合并区，左上角优先。 */
  merges?: MergedRange[];
  /** 每列宽度（px），长度等于 cols；文件没写就是默认宽度。 */
  colWidths?: number[];
  /** 默认行高（px）：文件 `<sheetFormatPr defaultRowHeight>`，没写就是 20px（15pt）。 */
  defaultRowH?: number;
  /** 文件里写死行高的行（0 基 → px）。没列到的行用默认行高，前端不必拿到整张表。 */
  rowH?: Record<number, number>;
  /** 藏起来的行（0 基，升序）：高度按 0 算，行号也不画。 */
  hiddenRows?: number[];
  /** 藏起来的列（0 基，升序）：宽度按 0 算，列头也不画。 */
  hiddenCols?: number[];
  /** `showGridLines="0"` 的表：不画网格线。 */
  gridLines?: false;
  /** 钉在格子上的图片（drawing 里的 twoCellAnchor / oneCellAnchor）：坐标为格内偏移，宽高按行列走。 */
  images?: WireImage[];
  /** #434：表里的图表对象（柱/折线/饼/面积/散点），坐标与图片同一套锚点。 */
  charts?: WireChart[];
  /** #436 数据验证：下拉选项与规则。 */
  valid?: WireValid[];
  /** #436 自动筛选：范围、每列去重值、当前筛选。 */
  filter?: WireFilter;
  freeze?: FreezePane | null;
  /** #109：认不出的条件格式规则条数（状态条据此提示）。 */
  cfUnsupported?: number;
  /** #111：这张表里「只有公式、没存结果」的格子数；没这种格子就不带。 */
  noCache?: number;
}

export interface WorkbookMeta {
  name: string;
  rows: number;
  cols: number;
  sheets: SheetInfo[];
  /** 包里有图表部件（xl/charts/chartN.xml）：页面视图能把它一起印到纸上。 */
  charts: boolean;
  /** D167：整份工作簿共用的一张样式表（去重后），格子用 `s` 下标引用。 */
  styles?: WireStyle[];
}

export interface SheetWindow {
  sheet: string;
  r0: number;
  r1: number;
  c0: number;
  c1: number;
  rows: WireRow[];
  /** #110：这次实际解压/扫过的表 XML 字节数（扫够就停，所以通常小于 partBytes）。 */
  bytes?: number;
  /** 这张表 XML 的未压缩总字节数。 */
  partBytes?: number;
}

/** #107：查找命中。只回坐标——高亮和跳转用不上值，别顺手把整表内容带出去。 */
export interface SheetMatches {
  sheet: string;
  matches: { r: number; c: number }[];
  /** 超过上限只回前 N 条。 */
  truncated?: boolean;
}

/** #110 三档：全量 / 只值轻量 / 不给。 */
export type SheetTier = "full" | "light" | "none";

/**
 * 三档阈值（格数）。数字来自 2026-11 在五档 fixture 上的实测，见 D166 补记：
 * 峰值 RSS / 首屏 / 解压字节。
 */
export const FULL_MAX_CELLS = 100_000;
export const LIGHT_MAX_CELLS = 1_000_000;

/**
 * 求值期间按区域缓存矩阵的上限（格数 / 条数）。8000 格 × 4000 次是典型情形，
 * 留 100 万格给「几张不同的查找区域」就够；再大宁可重算也别把预览的内存抬上去（D166）。
 */
const RANGE_CACHE_CELLS = 1_000_000;
const RANGE_CACHE_ENTRIES = 512;

export function tierOf(cells: number): SheetTier {
  if (cells <= FULL_MAX_CELLS) return "full";
  if (cells <= LIGHT_MAX_CELLS) return "light";
  return "none";
}

/** 只缓存元数据与结构（D166）：sheet 名 → zip 内路径；表 XML 不驻留。 */
export interface Book {
  meta: WorkbookMeta;
  parts: Map<string, string>;
  /** zip 中央目录：取窗口时按偏移解单张表，不用再解整包。 */
  dir: Map<string, ZipEntry>;
  /** 1904 日期系统（老 Mac 文件）。 */
  date1904: boolean;
  /** #109 每张表的条件格式求值结果（含统计量），随文件版本缓存。 */
  cf: Map<string, SheetCf | null>;
  /** #110 每张表的档位；none 的表没有 cf / 结构，只有尺寸。 */
  tiers: Map<string, SheetTier>;
  /** 共享字符串与样式按需加载（只有取窗口 / 建 CF 时才需要）。 */
  strings?: string[];
  styles?: StyleTable;
  /** #435 超链接 / 批注，按表名缓存。 */
  refs?: Map<string, SheetRefs>;
  /** #436 共享字符串的分段表，整本一次。 */
  rich?: Map<number, WireRun[]>;
  /** #436 数据验证（含下拉选项），按表名缓存。 */
  valid?: Map<string, WireValid[]>;
  /** #435 公式求值器：只有「有公式没缓存值」的表才用，按需建。 */
  calc?: BookCalc;
}

import { attr, refOf, texts, unescapeXml } from "./xml.ts";

const dec = new TextDecoder("utf-8");

function normalizePart(target: string): string {
  const clean = target.replace(/^\/+/, "");
  return clean.startsWith("xl/") ? clean : `xl/${clean}`;
}

function partText(buf: Uint8Array, dir: Map<string, ZipEntry>, name: string): string | null {
  const entry = dir.get(name);
  return entry ? dec.decode(entryBytes(buf, entry)) : null;
}

function dimension(xml: string): { rows: number; cols: number } {
  const ref = /<dimension\b[^>]*\bref\s*=\s*"([^"]*)"/.exec(xml)?.[1] ?? "";
  const [a, b] = ref.split(":");
  const first = refOf(a ?? "");
  const last = refOf(b ?? a ?? "");
  if (!first || !last) return { rows: 0, cols: 0 };
  return { rows: Math.max(0, last.r + 1), cols: Math.max(0, last.c + 1) };
}

/** 没有 `<dimension>`（或写坏了）时，退回扫一遍格子引用求最大行列。 */
function extentOf(xml: string): { rows: number; cols: number } {
  let rows = 0;
  let cols = 0;
  for (const m of xml.matchAll(/<c\b[^>]*\br="([A-Za-z]{1,3}\d+)"/g)) {
    const p = refOf(m[1] ?? "");
    if (!p) continue;
    rows = Math.max(rows, p.r + 1);
    cols = Math.max(cols, p.c + 1);
  }
  for (const m of xml.matchAll(/<row\b[^>]*\br="(\d+)"/g)) rows = Math.max(rows, Number(m[1]));
  return { rows, cols };
}

/** 表 XML 的前缀：够读到 `<dimension>` 就行，不为一格元数据解完整张表。 */
function sheetPrefix(buf: Uint8Array, entry: ZipEntry, limit = 256 * 1024): string {
  let out = "";
  let bytes = 0;
  const decoder = new TextDecoder("utf-8");
  entryStream(buf, entry, (chunk) => {
    bytes += chunk.byteLength;
    out += decoder.decode(chunk, { stream: true });
    return !(/<dimension\b[^>]*\/?>/.test(out) || bytes >= limit);
  });
  return out;
}

/** 字符宽度 → 像素：Excel 的默认字宽 7px + 5px 边距。 */
function widthPx(chars: number): number {
  return Math.max(24, Math.min(600, Math.round(chars * 7) + 5));
}

/** pt → px：Excel 的 96dpi 换算（1pt = 4/3 px），行高与字号都走它。 */
function heightPx(pt: number): number {
  return Math.max(0, Math.round(pt * (4 / 3)));
}

/** 表级结构：合并区、列宽、行高、隐藏行列、冻结窗格、网格线开关。 */
interface Extras {
  merges: MergedRange[];
  widths: Map<number, number>;
  defaultW: number;
  defaultH: number;
  rowH: Record<number, number>;
  hiddenRows: number[];
  hiddenCols: number[];
  gridLines: boolean;
  freeze: FreezePane | null;
}

function sheetExtras(xml: string): Extras {
  const merges: MergedRange[] = [];
  for (const m of xml.matchAll(/<mergeCell\b[^>]*\bref\s*=\s*"([^"]*)"/g)) {
    const [a, b] = (m[1] ?? "").split(":");
    const first = refOf(a ?? "");
    const last = refOf(b ?? a ?? "");
    if (!first || !last) continue;
    merges.push({
      r0: Math.min(first.r, last.r),
      c0: Math.min(first.c, last.c),
      r1: Math.max(first.r, last.r),
      c1: Math.max(first.c, last.c),
    });
  }

  const fmt = /<sheetFormatPr\b[^>]*>/.exec(xml)?.[0] ?? "";
  const defW = Number(attr(fmt, "defaultColWidth") ?? "8.43");
  const defH = Number(attr(fmt, "defaultRowHeight") ?? "15");
  const defaultW = widthPx(Number.isFinite(defW) && defW > 0 ? defW : 8.43);
  const defaultH = heightPx(Number.isFinite(defH) && defH > 0 ? defH : 15);

  const colWidths = new Map<number, number>();
  const hiddenCols: number[] = [];
  for (const m of xml.matchAll(/<col\b[^>]*>/g)) {
    const min = Number(attr(m[0], "min") ?? "0");
    const max = Number(attr(m[0], "max") ?? "0");
    const w = Number(attr(m[0], "width") ?? attr(m[0], "customWidth") ?? "");
    const hidden = /^(1|true)$/i.test(attr(m[0], "hidden") ?? "");
    if (!Number.isFinite(min) || !Number.isFinite(max) || min < 1 || max < min) continue;
    const px = hidden ? 0 : Number.isFinite(w) && w > 0 ? widthPx(w) : defaultW;
    for (let c = min - 1; c <= Math.min(max - 1, 999); c++) {
      colWidths.set(c, px);
      if (hidden) hiddenCols.push(c);
    }
  }

  // 行高：Excel 会把算好的高度（自动换行撑高也算）写进 `ht`，直接照用；`hidden` 行按 0 高。
  const rowH: Record<number, number> = {};
  const hiddenRows: number[] = [];
  for (const m of xml.matchAll(/<row\b([^>]*?)\/?>/g)) {
    const attrs = m[1] ?? "";
    const r = Number(attr(attrs, "r") ?? "");
    if (!Number.isFinite(r) || r < 1) continue;
    const hidden = /^(1|true)$/i.test(attr(attrs, "hidden") ?? "");
    if (hidden) {
      hiddenRows.push(r - 1);
      rowH[r - 1] = 0;
      continue;
    }
    const ht = Number(attr(attrs, "ht") ?? "");
    if (Number.isFinite(ht) && ht > 0) rowH[r - 1] = heightPx(ht);
  }

  const view = /<sheetView\b[^>]*>/.exec(xml)?.[0] ?? "";
  const gridLines = !/^(0|false)$/i.test(attr(view, "showGridLines") ?? "");

  const pane = /<pane\b[^>]*>/.exec(xml)?.[0];
  let freeze: FreezePane | null = null;
  if (pane && /\bstate\s*=\s*"frozen/.test(pane)) {
    const rows = Number(attr(pane, "ySplit") ?? "0");
    const cols = Number(attr(pane, "xSplit") ?? "0");
    if (rows > 0 || cols > 0) freeze = { rows: Math.max(0, rows), cols: Math.max(0, cols) };
  }

  return { merges, widths: colWidths, defaultW, defaultH, rowH, hiddenRows, hiddenCols, gridLines, freeze };
}

/** Reject a package we cannot show, with a code the page can turn into its own sentence. */
function unsupported(what: string): never {
  throw Object.assign(new Error(what), { code: "sheet_unsupported" });
}

/** 读 workbook：sheet 清单 + 尺寸 + 档位。none 的表不读正文，light 不建条件格式。 */
export function readBook(buf: Uint8Array): Book {
  // 加密的包（CFB）和改名的旧格式都不是 zip：先认出来，别把解压错误当「表格坏了」端出去。
  if (!(buf[0] === 0x50 && buf[1] === 0x4b)) unsupported("这个格式这里不支持，用本机程序打开");
  const dir = zipIndex(buf);
  if (!dir) unsupported("这个格式这里不支持，用本机程序打开");
  const workbook = partText(buf, dir, "xl/workbook.xml");
  if (!workbook) unsupported("这个格式这里不支持，用本机程序打开");
  const relsXml = partText(buf, dir, "xl/_rels/workbook.xml.rels") ?? "";
  const rels = new Map<string, string>();
  for (const m of relsXml.matchAll(/<Relationship\b[^>]*>/g)) {
    const tag = m[0];
    const id = attr(tag, "Id");
    const target = attr(tag, "Target");
    if (id && target) rels.set(id, normalizePart(target));
  }
  const sheets: SheetInfo[] = [];
  const parts = new Map<string, string>();
  const tiers = new Map<string, SheetTier>();
  const book = { cf: new Map<string, SheetCf | null>() } as Book;
  // 图表里的系列引用是 `表名!$B$2:$B$5`：等 meta 建好之后按同一套窗口读回来。
  const chartValues: RangeValues = (ref) => {
    const box = rangeRef(ref);
    if (!box) return null;
    const where = box.sheet || "";
    try {
      const win = readWindow(buf, book, where, box.r0, box.r1, box.c0, box.c1);
      return win.rows.map((row) => {
        const out: (string | number | null)[] = [];
        for (let c = box.c0; c <= box.c1; c++) {
          const cell = row.cells.find((x) => x.c === c);
          out.push(cell ? (cell.v ?? cell.t ?? null) : null);
        }
        return out;
      });
    } catch {
      return null;
    }
  };
  // 样式是工作簿级的：解析一次，所有表共用（meta 只发一张去重后的小表）。
  const stylesXml = partText(buf, dir, "xl/styles.xml");
  const themeXml = partText(buf, dir, "xl/theme/theme1.xml");
  book.styles = readStyles(stylesXml, themeXml);
  const theme = readTheme(themeXml);
  for (const m of workbook.matchAll(/<sheet\b[^>]*>/g)) {
    const name = attr(m[0], "name");
    const rid = attr(m[0], "r:id") ?? attr(m[0], "id");
    if (!name || !rid) continue;
    const part = rels.get(rid);
    if (!part) continue;
    const entry = dir.get(part);
    if (!entry) continue;
    // 尺寸从表前缀里的 <dimension> 拿；没有才解整张表退而求其次。
    const prefix = sheetPrefix(buf, entry);
    let size = dimension(prefix);
    if (!size.rows && !size.cols) size = extentOf(partText(buf, dir, part) ?? "");
    // 标签色也在表前缀的 `<sheetPr>` 里，蹭同一段前缀读，不必解整张表。
    const tabTag = /<tabColor\b[^>]*\/?>/.exec(prefix)?.[0];
    const tabColor = tabTag ? (resolveColor(tabTag, theme, book.styles.palette) ?? undefined) : undefined;
    const cells = Math.max(0, size.rows) * Math.max(0, size.cols);
    const tier = tierOf(cells);
    tiers.set(name, tier);
    let extras: Extras = {
      merges: [],
      widths: new Map(),
      defaultW: widthPx(8.43),
      defaultH: heightPx(15),
      rowH: {},
      hiddenRows: [],
      hiddenCols: [],
      gridLines: true,
      freeze: null,
    };
    let cfUnsupported = 0;
    let noCache = 0;
    let images: WireImage[] = [];
    let valid: WireValid[] = [];
    let filter: WireFilter | null = null;
    if (tier !== "none") {
      const xml = partText(buf, dir, part) ?? "";
      extras = sheetExtras(xml);
      noCache = countNoCache(xml);
      images = readSheetImages(buf, dir, part);
      if (/<autoFilter[\s>]/.test(xml)) {
        book.strings ??= sharedStrings(buf, dir);
        filter = readFilter(xml, book.strings ?? []);
      }
      if (/<dataValidations[\s>]/.test(xml)) {
        book.strings ??= sharedStrings(buf, dir);
        valid = readValidations(xml, (ref) => valuesInXml(xml, ref, book.strings ?? []));
      }
      if (tier === "full") {
        book.strings ??= sharedStrings(buf, dir);
        const dxfs = readDxfs(partText(buf, dir, "xl/styles.xml"));
        const cf = /<conditionalFormatting\b/.test(xml) ? buildCf(xml, book.strings, dxfs) : null;
        book.cf.set(name, cf);
        cfUnsupported = cf?.unsupported ?? 0;
      } else {
        // 只值轻量：不建条件格式（统计量要把整表数值塞进 Map，正是大表最贵的一步）。
        book.cf.set(name, null);
      }
    }
    const state = attr(m[0], "state");
    sheets.push({
      name,
      rows: size.rows,
      cols: size.cols,
      cells,
      tier,
      ...(state === "hidden" || state === "veryHidden" ? { hidden: true } : {}),
      ...(tabColor ? { tabColor } : {}),
      ...(extras.merges.length ? { merges: extras.merges } : {}),
      colWidths: Array.from(
        { length: Math.max(size.cols, ...[...extras.widths.keys()].map((c) => c + 1)) },
        (_, c) => extras.widths.get(c) ?? extras.defaultW,
      ),
      defaultRowH: extras.defaultH,
      ...(Object.keys(extras.rowH).length ? { rowH: extras.rowH } : {}),
      ...(extras.hiddenRows.length ? { hiddenRows: extras.hiddenRows } : {}),
      ...(extras.hiddenCols.length ? { hiddenCols: extras.hiddenCols } : {}),
      ...(extras.gridLines ? {} : { gridLines: false as const }),
      ...(extras.freeze ? { freeze: extras.freeze } : {}),
      ...(images.length ? { images } : {}),
      ...(valid.length ? { valid } : {}),
      ...(filter ? { filter } : {}),
      ...(cfUnsupported > 0 ? { cfUnsupported } : {}),
      ...(noCache ? { noCache } : {}),
    });
    parts.set(name, part);
  }
  if (!sheets.length) throw new Error("这个工作簿里没有工作表");
  const first = sheets[0];
  const pr = /<workbookPr\b[^>]*>/.exec(workbook)?.[0] ?? "";
  const date1904 = /^(1|true)$/i.test(attr(pr, "date1904") ?? "");
  book.meta = {
    name: first.name,
    rows: first.rows,
    cols: first.cols,
    sheets,
    charts: hasChartParts(dir),
    styles: book.styles.styles,
  };
  book.parts = parts;
  book.dir = dir;
  book.tiers = tiers;
  book.date1904 = date1904;
  // 图表要按「表名!$B$2:$B$5」回读数值，得等 parts/meta 都建好之后再解（这里才认得出表名）。
  for (const [name, part] of parts) {
    const info = sheets.find((s) => s.name === name);
    if (!info || info.tier === "none") continue;
    const list = readSheetCharts(buf, dir, part, chartValues);
    if (list.length) info.charts = list;
  }
  return book;
}

/** 只看 zip 目录里有没有图表部件，不解压表 XML（页面视图的开关，D166）。 */
function hasChartParts(dir: Map<string, ZipEntry>): boolean {
  for (const name of dir.keys()) if (/^xl\/charts\/chart\d+\.xml$/i.test(name)) return true;
  return false;
}

function sharedStrings(buf: Uint8Array, dir: Map<string, ZipEntry>): string[] {
  const xml = partText(buf, dir, "xl/sharedStrings.xml");
  if (!xml) return [];
  const out: string[] = [];
  for (const m of xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
    // 日文注音（rPh）不是单元格里的字。
    out.push(texts((m[1] ?? "").replace(/<rPh\b[^>]*>[\s\S]*?<\/rPh>/g, "")));
  }
  return out;
}

/**
 * 格子里 `<f>` 的正文。共享公式只有第一个格子存正文，子格只有 `si` 下标（
 * `<f t="shared" si="0"/>`），那张表里退化成只显结果，不猜引用。
 */
function formulaOf(inner: string): string {
  const f = /<f\b[^>]*>([\s\S]*?)<\/f>|<f\b[^>]*\/>/.exec(inner);
  return unescapeXml(f?.[1] ?? "").trim();
}

/**
 * 整张表的「只有公式、没存结果」格子数（#111），状态条上的「N 格无缓存值」。
 * 读元数据时顺带扫一遍：这里不建共享字符串、不查样式，只数 `<c>` 里有没有 `<f>`。
 */
function countNoCache(xml: string): number {
  let n = 0;
  for (const m of xml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const inner = m[2] ?? "";
    if (!/<f\b/.test(inner)) continue;
    const v = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner)?.[1] ?? "";
    if (v.trim() === "") n++;
  }
  return n;
}

interface SheetCtx {
  strings: string[];
  rich: Map<number, WireRun[]>;
  styles: StyleTable;
  date1904: boolean;
}

function cellsOfRow(
  xml: string,
  rowIndex: number,
  c0: number,
  c1: number,
  ctx: SheetCtx,
  cf: SheetCf | null,
): WireCell[] {
  const cells: WireCell[] = [];
  for (const m of xml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const attrs = m[1] ?? "";
    const inner = m[2] ?? "";
    const pos = refOf(attr(attrs, "r") ?? "");
    if (!pos || pos.r !== rowIndex || pos.c < c0 || pos.c > c1) continue;
    const kind = attr(attrs, "t") ?? "n";
    const v = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner)?.[1] ?? "";
    const cached = v.trim() !== "";
    const formula = formulaOf(inner);
    const sIdx = Number(attr(attrs, "s") ?? "");
    const styled = Number.isFinite(sIdx) && sIdx <= 4095 ? sIdx : -1;
    const styleAt = styled >= 0 ? ctx.styles.index[styled] : undefined;
    const horiz = styleAt === undefined ? undefined : ctx.styles.styles[styleAt]?.h;
    const align = horiz === "l" || horiz === "c" || horiz === "r" ? horiz : undefined;
    const code = styled >= 0 ? (ctx.styles.codes[styled] ?? null) : null;
    let cell: WireCell | null = null;
    if (kind === "s" && cached) {
      const text = ctx.strings[Number(v)];
      if (text !== undefined) {
        cell = { r: pos.r, c: pos.c, k: "s", t: text };
        const runs = ctx.rich?.get(Number(v));
        if (runs) cell.rt = runs;
      }
    } else if (kind === "inlineStr") {
      const is = /<is\b[^>]*>([\s\S]*?)<\/is>/.exec(inner)?.[1] ?? "";
      cell = { r: pos.r, c: pos.c, k: "s", t: texts(is) };
    } else if (kind === "str") {
      cell = { r: pos.r, c: pos.c, k: "s", t: unescapeXml(v) };
    } else if (kind === "b") {
      cell = { r: pos.r, c: pos.c, k: "b", t: v.trim() === "1" ? "TRUE" : "FALSE" };
    } else if (kind === "e") {
      cell = { r: pos.r, c: pos.c, k: "e", t: unescapeXml(v) };
    } else if (kind === "d") {
      cell = { r: pos.r, c: pos.c, k: "s", t: unescapeXml(v) };
    } else if (v.trim() !== "") {
      // 有格式就按格式显示（日期/货币/百分比…），没有格式才是文件里的原样数字。
      const raw = unescapeXml(v.trim());
      const num = Number(raw);
      let shown = raw;
      if (code && Number.isFinite(num)) shown = formatValue(num, code, ctx.date1904);
      cell = { r: pos.r, c: pos.c, k: "n", t: shown, v: Number.isFinite(num) ? num : undefined };
    }
    // 公式格可以带着上次算出的值（就是上面那个 cell），也可以什么都没有（#111）。
    if (formula && !cell) cell = { r: pos.r, c: pos.c, k: "n", t: "" };
    if (cell && formula) cell.f = formula;
    // 只有 `<f>`、没 `<v>`（或 `<v></v>`）：Excel 没存结果。显空，等用户去 Excel 重算。
    if (cell && formula && !cached) {
      cell.noCache = true;
      if (code) cell.nf = code;
    }
    if (cell && align) cell.a = align;
    // 有样式没值的格子也得发：否则底色、边框就丢了（真文件里大片带边框的空区域）。
    if (!cell && styleAt !== undefined && styleAt > 0) cell = { r: pos.r, c: pos.c, k: "s", t: "" };
    if (cell && styleAt !== undefined) cell.s = styleAt;
    if (cell) {
      const fx = cf?.at(pos.r, pos.c);
      if (fx) cell.fx = fx;
      cells.push(cell);
    }
  }
  return cells;
}

/**
 * 取一个窗口：边解压边扫 `<row>`，过 r1 立即停。
 *
 * 只解析 [r0,r1] 的行；深表也不用先把整张表 XML 解成字符串。`bytes` 是这次
 * 实际解出来的表 XML 字节，用来验收「解压字节远小于整表」。
 */
export function readWindow(
  buf: Uint8Array,
  book: Book,
  sheet: string,
  r0: number,
  r1: number,
  c0: number,
  c1: number,
  calc = true,
): SheetWindow {
  const info = book.meta.sheets.find((s) => s.name === sheet);
  const tier = info?.tier ?? book.tiers.get(sheet) ?? "full";
  if (tier === "none") throw Object.assign(new Error("这张表太大，不在这里滚"), { code: "sheet_too_big" });
  const part = book.parts.get(sheet) ?? book.parts.get(book.meta.name);
  if (!part) throw new Error("找不到这个工作表");
  const entry = book.dir.get(part);
  if (!entry) throw new Error("这个工作表是空的");
  const ctx: SheetCtx = {
    strings: (book.strings ??= sharedStrings(buf, book.dir)),
    rich: (book.rich ??= readRichRuns(partText(buf, book.dir, "xl/sharedStrings.xml") ?? "")),
    styles: (book.styles ??= readStyles(null, null)),
    date1904: book.date1904,
  };
  const cf = tier === "full" ? (book.cf.get(sheet) ?? null) : null;
  const { rows, bytes } = scanRows(buf, entry, r0, r1, c0, c1, ctx, cf);
  // #435 超链接与批注不在 sheetData 里，等这页的行解完再贴上去（只碰窗口内的格）。
  const refs = book.refs?.get(sheet) ?? readSheetRefs(buf, book.dir, part);
  (book.refs ??= new Map()).set(sheet, refs);
  if (refs.links.size || refs.notes.size) {
    for (const row of rows) {
      for (const cell of row.cells) {
        const key = `${cell.r}:${cell.c}`;
        const lnk = refs.links.get(key);
        const note = refs.notes.get(key);
        if (lnk) cell.lnk = lnk;
        if (note) cell.note = note;
      }
    }
  }
  // #435 有公式没结果（Excel 没存缓存值）就自己算：预览不该显示空格子。
  if (calc && info?.noCache) fillFormulaValues(buf, book, sheet, rows);
  return { sheet, r0, r1, c0, c1, rows, bytes, partBytes: entry.size };
}

interface RowSink {
  /** 看到更大的行号就停（在解析该行之前，这一行不计字节）；返回 true 让流立即停。 */
  stopAt?: (index: number) => boolean;
  /** 处理一行（0 基）；返回 true 让流立即停（比如命中已满）。 */
  onRow: (index: number, body: string) => boolean | void;
  /** 可选：累计实际解出的表 XML 字节，用来验收「解压字节远小于整表」。 */
  bytes?: (n: number) => void;
}

/** 流式扫表 XML：按 `<row>` 切块，边解压边喂给 sink；sink 说停就立刻停。 */
function forEachRow(buf: Uint8Array, entry: ZipEntry, sink: RowSink): boolean {
  const decoder = new TextDecoder("utf-8");
  let pending = "";
  let stopped = false;

  const eat = (text: string): void => {
    pending += text;
    while (!stopped) {
      const start = pending.indexOf("<row");
      if (start < 0) {
        // 留一点尾巴：`<row` 可能被切在下一个 chunk 的边界上。
        if (pending.length > 16) {
          sink.bytes?.(Buffer.byteLength(pending.slice(0, -16)));
          pending = pending.slice(-16);
        }
        return;
      }
      if (start > 0) {
        sink.bytes?.(Buffer.byteLength(pending.slice(0, start)));
        pending = pending.slice(start);
      }
      const gt = pending.indexOf(">");
      if (gt < 0) return;
      const head = pending.slice(0, gt + 1);
      const selfClose = head.endsWith("/>");
      let end = gt + 1;
      let body = "";
      if (!selfClose) {
        const close = pending.indexOf("</row>", gt);
        if (close < 0) return;
        body = pending.slice(gt + 1, close);
        end = close + 6;
      }
      const attrs = head.slice(4, selfClose ? -2 : -1);
      const num = Number(attr(attrs, "r"));
      if (Number.isFinite(num) && sink.stopAt?.(num - 1)) {
        stopped = true;
        return;
      }
      sink.bytes?.(Buffer.byteLength(pending.slice(0, end)));
      pending = pending.slice(end);
      if (!Number.isFinite(num)) continue;
      if (sink.onRow(num - 1, body) === true) {
        stopped = true;
        return;
      }
    }
  };

  entryStream(buf, entry, (chunk) => {
    eat(decoder.decode(chunk, { stream: true }));
    return !stopped;
  });
  if (!stopped) {
    eat(decoder.decode());
    sink.bytes?.(Buffer.byteLength(pending));
  }
  return stopped;
}

/** 扫表 XML：按 `<row>` 切块，只解析落在 [r0,r1] 的行；看到更大的行号就停。 */
function scanRows(
  buf: Uint8Array,
  entry: ZipEntry,
  r0: number,
  r1: number,
  c0: number,
  c1: number,
  ctx: SheetCtx,
  cf: SheetCf | null,
): { rows: WireRow[]; bytes: number } {
  const rows: WireRow[] = [];
  let bytes = 0;
  forEachRow(buf, entry, {
    stopAt: (index) => index > r1,
    onRow: (index, body) => {
      if (index < r0) return;
      const cells = cellsOfRow(body, index, c0, c1, ctx, cf);
      if (cells.length) rows.push({ r: index, cells });
    },
    bytes: (n) => {
      bytes += n;
    },
  });
  return { rows, bytes };
}

/**
 * #107：在一张表里找字，大小写不敏感，按「显示串」比对（看到什么就能搜什么）。
 * 前端手里只有可视窗口，所以整表扫描只能在服务端做；只回坐标，命中到 `limit` 就停。
 */
export function findInSheet(buf: Uint8Array, book: Book, sheet: string, query: string, limit = 1000): SheetMatches {
  const info = book.meta.sheets.find((s) => s.name === sheet);
  const tier = info?.tier ?? book.tiers.get(sheet) ?? "full";
  if (tier === "none") throw Object.assign(new Error("这张表太大，不在这里搜"), { code: "sheet_too_big" });
  if (!info) throw new Error("找不到这个工作表");
  const part = book.parts.get(sheet) ?? book.parts.get(book.meta.name);
  if (!part) throw new Error("找不到这个工作表");
  const entry = book.dir.get(part);
  if (!entry) throw new Error("这个工作表是空的");
  const matches: { r: number; c: number }[] = [];
  const q = query.trim().toLowerCase();
  if (!q) return { sheet, matches, truncated: false };
  const ctx: SheetCtx = {
    strings: (book.strings ??= sharedStrings(buf, book.dir)),
    rich: (book.rich ??= readRichRuns(partText(buf, book.dir, "xl/sharedStrings.xml") ?? "")),
    styles: (book.styles ??= readStyles(null, null)),
    date1904: book.date1904,
  };
  forEachRow(buf, entry, {
    onRow: (index, body) => {
      for (const cell of cellsOfRow(body, index, 0, info.cols - 1, ctx, null)) {
        if (!cell.t || !cell.t.toLowerCase().includes(q)) continue;
        matches.push({ r: cell.r, c: cell.c });
        if (matches.length >= limit) return true;
      }
    },
  });
  return { sheet, matches, truncated: matches.length >= limit };
}

/* ---------------------------------------------------------------- 公式（#435） */

/** 一格里能参与计算的原值：数字取 `v`（没格式化过的），文本取 `t`。 */
function rawOf(cell: WireCell): EvalVal {
  if (cell.k === "n") {
    const n = cell.v ?? Number(cell.t);
    return Number.isFinite(n) ? n : 0;
  }
  if (cell.k === "b") return cell.t === "TRUE";
  if (cell.k === "e") return calcErr(cell.t);
  return cell.t === "" ? null : cell.t;
}

/**
 * 按表懒建「整表小网格」的求值上下文。
 *
 * 只在真的遇到没缓存值的公式时才建；一张表最多 40 万格，再大就不算（宁可显示空，
 * 也不把几百兆的表解出来）。跨表引用会顺带把那张表也建起来。
 */
/** 求值器：`range()` 会把算完的区域矩阵留下来复用（见那里的注释）。导出给测试直接看缓存标记。 */
export class BookCalc implements CalcCtx {
  private grids = new Map<string, Map<string, WireCell>>();
  private memo = new Map<string, EvalVal>();
  private busy = new Set<string>();
  /** 区域矩阵缓存：「同一块区域被反复问」是表格求值里最贵的重复（见 range()）。 */
  private ranges = new Map<string, Matrix>();
  private rangeCells = 0;
  private buf: Uint8Array;
  private book: Book;
  /** 正在算哪一格：ROW() / COLUMN() 用它。 */
  at?: { r: number; c: number };
  /** 1904 日期系统（老 Mac 文件）：日期函数和 TEXT 要按它算。 */
  get date1904(): boolean {
    return this.book.date1904 === true;
  }

  constructor(buf: Uint8Array, book: Book) {
    this.buf = buf;
    this.book = book;
  }

  private grid(sheet: string): Map<string, WireCell> | null {
    const hit = this.grids.get(sheet);
    if (hit) return hit;
    const info = this.book.meta.sheets.find((s) => s.name === sheet);
    if (!info) return null;
    if (info.rows * info.cols > 400_000) return null;
    const win = readWindow(
      this.buf,
      this.book,
      sheet,
      0,
      Math.max(0, info.rows - 1),
      0,
      Math.max(0, info.cols - 1),
      false,
    );
    const grid = new Map<string, WireCell>();
    for (const row of win.rows) for (const cell of row.cells) grid.set(`${cell.r}:${cell.c}`, cell);
    this.grids.set(sheet, grid);
    return grid;
  }

  cell(sheet: string | null, r: number, c: number): EvalVal {
    const name = sheet ?? this.book.meta.name;
    const key = `${name}!${r}:${c}`;
    const done = this.memo.get(key);
    if (done !== undefined) return done;
    if (this.busy.has(key)) return calcErr("#CIRC!");
    const grid = this.grid(name);
    if (!grid) return calcErr("#REF!");
    const cell = grid.get(`${r}:${c}`);
    if (!cell) return null;
    let val: EvalVal;
    if (cell.f && cell.noCache) {
      this.busy.add(key);
      // ROW() / COLUMN() 不带参数时要知道自己在哪一格（跨表算的时候也要对）
      const prev = this.at;
      this.at = { r, c };
      val = evalFormula(cell.f, name, this);
      this.at = prev;
      this.busy.delete(key);
    } else val = rawOf(cell);
    this.memo.set(key, val);
    return val;
  }

  range(sheet: string | null, r0: number, c0: number, r1: number, c1: number): Matrix {
    const name = sheet ?? this.book.meta.name;
    const key = `${name}!${r0}:${c0}:${r1}:${c1}`;
    const hit = this.ranges.get(key);
    if (hit) return hit;
    const m: EvalVal[][] = [];
    const lastR = Math.min(r1, r0 + 4999);
    const lastC = Math.min(c1, c0 + 499);
    for (let r = r0; r <= lastR; r++) {
      const row: EvalVal[] = [];
      for (let c = c0; c <= lastC; c++) row.push(this.cell(sheet, r, c));
      m.push(row);
    }
    const out: Matrix = { k: "mx", m };
    // 一轮求值里同一块区域会被问几千次：4000 行 VLOOKUP 每次都要 A2:B4000，
    // 不缓存就是 4000 × 8000 次 cell()（13.7 s，实测见 `.scratch/sheet-perf`）。
    // 矩阵在整轮求值里只读（sheet/ 下没有任何函数改自己的入参矩阵），所以按坐标留原对象。
    // #CIRC! 的格子除外：那是「正在算」的占位，冻进缓存就再也拿不掉了。
    const cells = m.length * (m[0]?.length ?? 0);
    // 先看容量再扫 #CIRC!：不进缓存的矩阵没必要为它多扫一遍
    const cacheable =
      cells > 0 && this.rangeCells + cells <= RANGE_CACHE_CELLS && this.ranges.size < RANGE_CACHE_ENTRIES;
    const looksFinal = !cacheable || !m.some((row) => row.some((v) => isErr(v) && v.v === "#CIRC!"));
    if (cacheable && looksFinal) {
      out[CACHED_RANGE] = true;
      this.ranges.set(key, out);
      this.rangeCells += cells;
    }
    return out;
  }
}

/** 把窗口里「有公式没缓存值」的格子算出来，就地写回显示串。 */
function fillFormulaValues(buf: Uint8Array, book: Book, sheet: string, rows: WireRow[]): void {
  const calc = (book.calc ??= new BookCalc(buf, book));
  let budget = 20000;
  for (const row of rows) {
    for (const cell of row.cells) {
      if (!cell.noCache || !cell.f) continue;
      if (budget-- <= 0) return;
      const v = calc.cell(sheet, cell.r, cell.c);
      delete cell.noCache;
      if (typeof v === "number") {
        cell.k = "n";
        cell.v = v;
        cell.t = cell.nf ? formatValue(v, cell.nf, book.date1904) : String(v);
      } else if (typeof v === "boolean") {
        cell.k = "b";
        cell.t = v ? "TRUE" : "FALSE";
      } else if (v === null) {
        cell.k = "n";
        cell.t = "";
      } else if (typeof v === "string") {
        cell.k = "s";
        cell.t = v;
      } else if (isErr(v)) {
        cell.k = "e";
        cell.t = v.v;
      }
      delete cell.nf;
    }
  }
}
