/**
 * 表格与图形框（graphicFrame）解析：与 `pptx-shapes.ts` 解耦，各自函数保持短小。
 */
import { child, children, descLocal, type XmlNode } from "./xmltree.ts";
import { coalesce, defNum, defStr } from "./coerce.ts";
import { parseFillInner, parseTextBody, themeSlot } from "./ooxml-common.ts";
import type { SlidesShape, SlidesTableCell } from "./protocol.ts";

// 仅声明接口，避免循环 import pptx-shapes（ShapeParseCtx 是 ColorCtx 的超集）
export interface TableCtx {
  theme: import("./protocol.ts").SlidesTheme;
  colorMap?: Record<string, string>;
  slideNumber: number;
  hyperlinks?: Map<string, { href?: string; linkPart?: string }>;
}

export function spanValue(tc: XmlNode, tcPr: XmlNode | undefined, attr: string): number | undefined {
  const n = coalesce(Number(tc.attrs[attr]) || undefined, Number(tcPr?.attrs[attr]) || undefined) ?? 1;
  return n > 1 ? n : undefined;
}

function cellText(tc: XmlNode, ctx: TableCtx): SlidesTableCell["text"] {
  return (
    parseTextBody(child(tc, "txBody"), ctx, {
      defaultFontSize: 18,
      defaultColor: ctx.theme.colors[themeSlot("tx1", ctx.colorMap)] ?? "#000000",
      defaultFontFamily: ctx.theme.fonts.minor,
      slideIndex: ctx.slideNumber,
      hyperlinks: ctx.hyperlinks,
    }) ?? { paras: [{ runs: [{ t: "" }] }] }
  );
}

export function parseTableModel(tbl: XmlNode, ctx: TableCtx): SlidesShape["table"] {
  const cols = children(child(tbl, "tblGrid"), "gridCol").map((c) => defNum(c.attrs.w, 0));
  const rows: { h: number; cells: SlidesTableCell[] }[] = [];
  for (const tr of children(tbl, "tr")) {
    const cells: SlidesTableCell[] = [];
    for (const tc of children(tr, "tc")) {
      const tcPr = child(tc, "tcPr");
      cells.push({
        text: cellText(tc, ctx),
        fill: parseFillInner(tcPr, ctx),
        gridSpan: spanValue(tc, tcPr, "gridSpan"),
        rowSpan: spanValue(tc, tcPr, "rowSpan"),
        covered: [tc.attrs.hMerge, tc.attrs.vMerge, tcPr?.attrs.hMerge, tcPr?.attrs.vMerge].includes("1") || undefined,
      });
    }
    rows.push({ h: defNum(tr.attrs.h, 400000), cells });
  }
  return { cols, rows };
}

export interface FrameRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function parseTableOrKind(gf: XmlNode): {
  tbl?: XmlNode;
  gk: { kind: "chart" | "diagram" | "ole"; label: string };
} {
  const gd = descLocal(child(gf, "graphic"), "graphicData");
  const tbl = gd ? child(gd, "tbl") : undefined;
  const uri = defStr(gd?.attrs.uri);
  const kind =
    uri.includes("chart") || Boolean(descLocal(gf, "chart"))
      ? ({ kind: "chart", label: "图表" } as const)
      : uri.includes("diagram") || Boolean(descLocal(gf, "relIds"))
        ? ({ kind: "diagram", label: "SmartArt 图形" } as const)
        : ({ kind: "ole", label: "嵌入对象" } as const);
  return { tbl, gk: kind };
}
