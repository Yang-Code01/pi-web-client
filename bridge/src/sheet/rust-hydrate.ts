/**
 * 把 Rust sidecar 的原始窗口/元信息水合成前端用的 WireCell / WorkbookMeta。
 * 复刻 xlsx.ts 里 cellsOfRow 与 readBook 的简单路径；遇到快路径不该出现的东西
 * （例如没缓存值的公式）就抛 FastUnsupported，让调用方回退 TS 引擎。
 */
import { formatValue } from "./numfmt.ts";
import { readStyles, readTheme, resolveColor, type StyleTable } from "./styles.ts";
import type { SheetInfo, WireCell, WireRow, WorkbookMeta } from "./xlsx.ts";
import type { RustOpen, RustRawCell, RustRawWindow } from "./rust-sidecar.ts";

export class FastUnsupported extends Error {}

export interface FastBook {
  meta: WorkbookMeta;
  styles: StyleTable;
  date1904: boolean;
}

export function buildFastBook(open: RustOpen): FastBook | null {
  if (!open.simple || !open.meta) return null;
  const styles = readStyles(open.stylesXml ?? null, open.themeXml ?? null);
  const theme = readTheme(open.themeXml ?? null);
  const tabColors = open.tabColors ?? {};
  const sheets: SheetInfo[] = open.meta.sheets.map((s) => {
    const tag = tabColors[s.name];
    const tabColor = tag ? resolveColor(tag, theme, styles.palette) : null;
    const info: SheetInfo = {
      name: s.name,
      rows: s.rows,
      cols: s.cols,
      cells: s.cells,
      tier: s.tier,
      ...(s.hidden ? { hidden: true } : {}),
      ...(tabColor ? { tabColor } : {}),
      ...(s.merges?.length ? { merges: s.merges } : {}),
      colWidths: s.colWidths,
      defaultRowH: s.defaultRowH,
      ...(s.rowH && Object.keys(s.rowH).length ? { rowH: s.rowH } : {}),
      ...(s.hiddenRows?.length ? { hiddenRows: s.hiddenRows } : {}),
      ...(s.hiddenCols?.length ? { hiddenCols: s.hiddenCols } : {}),
      ...(s.gridLines === false ? { gridLines: false as const } : {}),
      ...(s.freeze ? { freeze: s.freeze } : {}),
      ...(s.noCache ? { noCache: s.noCache } : {}),
    };
    return info;
  });
  return {
    meta: {
      name: open.meta.name,
      rows: open.meta.rows,
      cols: open.meta.cols,
      sheets,
      charts: open.meta.charts === true,
      styles: styles.styles,
    },
    styles,
    date1904: open.date1904 === true,
  };
}

interface CellStyle {
  styleAt: number | undefined;
  align: "l" | "c" | "r" | undefined;
  code: string | null;
}

function resolveCellStyle(rc: RustRawCell, fast: FastBook): CellStyle {
  const styleAt = rc.s >= 0 ? fast.styles.index[rc.s] : undefined;
  const horiz = styleAt === undefined ? undefined : fast.styles.styles[styleAt]?.h;
  const align = horiz === "l" || horiz === "c" || horiz === "r" ? horiz : undefined;
  const code = rc.s >= 0 ? (fast.styles.codes[rc.s] ?? null) : null;
  return { styleAt, align, code };
}

function numericCell(rc: RustRawCell, rawNum: string, code: string | null, date1904: boolean): WireCell {
  const num = Number(rawNum);
  let shown = rawNum;
  if (code && Number.isFinite(num)) shown = formatValue(num, code, date1904);
  return { r: rc.r, c: rc.c, k: "n", t: shown, v: Number.isFinite(num) ? num : undefined };
}

function valueCell(rc: RustRawCell, style: CellStyle, date1904: boolean): WireCell | null {
  const { r, c } = rc;
  if (rc.k === "s" && rc.cached) return rc.st !== undefined ? { r, c, k: "s", t: rc.st } : null;
  if (rc.k === "inlineStr") return { r, c, k: "s", t: rc.inline };
  if (rc.k === "str") return { r, c, k: "s", t: rc.v };
  if (rc.k === "b") return { r, c, k: "b", t: rc.v.trim() === "1" ? "TRUE" : "FALSE" };
  if (rc.k === "e") return { r, c, k: "e", t: rc.v };
  if (rc.k === "d") return { r, c, k: "s", t: rc.v };
  const rawNum = rc.v.trim();
  if (rawNum === "") return null;
  return numericCell(rc, rawNum, style.code, date1904);
}

function finalizeCell(rc: RustRawCell, cellIn: WireCell | null, style: CellStyle): WireCell | null {
  let cell = cellIn;
  if (rc.f && !rc.cached) throw new FastUnsupported("noCache formula in fast window");
  if (rc.f && !cell) cell = { r: rc.r, c: rc.c, k: "n", t: "" };
  if (cell && rc.f) cell.f = rc.f;
  if (cell && style.align) cell.a = style.align;
  if (!cell && style.styleAt !== undefined && style.styleAt > 0) cell = { r: rc.r, c: rc.c, k: "s", t: "" };
  if (cell && style.styleAt !== undefined) cell.s = style.styleAt;
  return cell;
}

export function hydrateRows(raw: RustRawWindow, fast: FastBook): WireRow[] {
  const rows: WireRow[] = [];
  for (const rawRow of raw.rows) {
    const cells: WireCell[] = [];
    for (const rc of rawRow.cells) {
      const style = resolveCellStyle(rc, fast);
      const cell = finalizeCell(rc, valueCell(rc, style, fast.date1904), style);
      if (cell) cells.push(cell);
    }
    if (cells.length) rows.push({ r: rawRow.r, cells });
  }
  return rows;
}
