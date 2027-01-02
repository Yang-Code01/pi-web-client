/**
 * WPS 文字预览 · 解析器（P1）：docx（zip+WordprocessingML）→ 中间模型。
 * 只读结构、不排版本：样式链（basedOn/docDefaults）与排版留给 P2，这里原样记录 + 样式表。
 * 复用 slides/wps/zip.ts 的 readZip/textOf（同包内复用，不跨包）。
 */
import { readZip, textOf } from "../slides/wps/zip.ts";
import { DEFAULT_SECTION } from "./layout.ts";
import { isHexColor } from "./model.ts";
import type {
  WordBlock,
  WordCell,
  WordColor,
  WordDoc,
  WordPara,
  WordParaProps,
  WordRun,
  WordSection,
  WordSpacing,
  WordStyle,
  WordIndent,
  WordTable,
} from "./model.ts";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const A = "http://schemas.openxmlformats.org/drawingml/2006/main";
const WP = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing";
const PIC = "http://schemas.openxmlformats.org/drawingml/2006/picture";
const MC = "http://schemas.openxmlformats.org/markup-compatibility/2006";

function xml(text: string): Document {
  return new DOMParser().parseFromString(text, "application/xml");
}

/** 直接子元素里找某标签（getElementsByTagNameNS 是深度优先，表格/段嵌套会串）。 */
function child(el: Element | null | undefined, ns: string, tag: string): Element | null {
  if (!el) return null;
  for (const c of Array.from(el.children)) if (c.localName === tag && c.namespaceURI === ns) return c;
  return null;
}

function children(el: Element | null | undefined, ns: string, tag: string): Element[] {
  if (!el) return [];
  return Array.from(el.children).filter((c) => c.localName === tag && c.namespaceURI === ns);
}

function attr(el: Element | null | undefined, ns: string, name: string): string | undefined {
  return el?.getAttributeNS(ns, name) ?? undefined;
}

function num(el: Element | null | undefined, ns: string, name: string): number | undefined {
  const v = attr(el, ns, name);
  return v === undefined ? undefined : Number(v);
}

/** w:val 缺省为 true 的布尔属性（w:b / w:pageBreakBefore 等）；ST_OnOff 的 off/false/0 皆假。 */
function boolAttr(el: Element | null | undefined, ns: string, name: string): boolean | undefined {
  if (!el) return undefined;
  const v = el.getAttributeNS(ns, name);
  if (v === null) return true;
  return v !== "0" && v !== "false" && v !== "off";
}

/** w:color / w:shd 的色值：WordprocessingML 把色写在属性上（w:val / w:fill / w:themeColor），
 *  不是 a:srgbClr 子元素；读属性，themeColor 回落到主题 scheme。 */
function colorOf(el: Element | null, valAttr = "val"): WordColor | undefined {
  if (!el) return undefined;
  const rgb = attr(el, W, valAttr);
  // "auto" 是 OOXML 的「随默认色」占位值；返回它会拼出 "#auto" 非法 CSS 被浏览器丢弃
  if (rgb && rgb !== "auto") return { rgb };
  const scheme = attr(el, W, "themeColor");
  if (scheme) return { scheme };
  return undefined;
}

/** run 开关属性：元素不在 → undefined（继承）；在 → 记 true/false（显式 0 能取消继承）；
 *  noneMeansFalse 给 w:u：val="none" 显式无下划线。 */
function runBoolOf(el: Element | null | undefined, noneMeansFalse = false): boolean | undefined {
  if (!el) return undefined;
  if (noneMeansFalse && attr(el, W, "val") === "none") return false;
  return boolAttr(el, W, "val");
}

function rPrOf(el: Element | null): WordRun {
  const out: WordRun = { t: "" };
  if (!el) return out;
  const rStyle = attr(child(el, W, "rStyle"), W, "val");
  if (rStyle) out.styleId = rStyle;
  out.b = runBoolOf(child(el, W, "b"));
  out.i = runBoolOf(child(el, W, "i"));
  out.u = runBoolOf(child(el, W, "u"), true);
  out.strike = runBoolOf(child(el, W, "strike"));
  const sz = num(child(el, W, "sz"), W, "val");
  if (sz !== undefined) out.sz = sz;
  out.color = colorOf(child(el, W, "color"));
  const fonts = child(el, W, "rFonts");
  if (fonts) {
    const ascii = attr(fonts, W, "ascii") ?? attr(fonts, W, "hAnsi");
    if (ascii) out.font = ascii;
    const ea = attr(fonts, W, "eastAsia");
    if (ea) out.eastAsiaFont = ea;
  }
  const hl = attr(child(el, W, "highlight"), W, "val");
  if (hl) out.highlight = hl;
  const va = attr(child(el, W, "vertAlign"), W, "val");
  if (va === "superscript" || va === "subscript") out.vertAlign = va;
  return out;
}

type PPr = WordParaProps;

function indentOf(ind: Element): WordIndent {
  return {
    left: num(ind, W, "left") ?? num(ind, W, "start"),
    right: num(ind, W, "right") ?? num(ind, W, "end"),
    first: num(ind, W, "firstLine"),
    hanging: num(ind, W, "hanging"),
  };
}

function spacingOf(sp: Element): WordSpacing {
  return {
    before: num(sp, W, "before"),
    after: num(sp, W, "after"),
    line: num(sp, W, "line"),
    lineRule: attr(sp, W, "lineRule") as "auto" | "exact" | "atLeast" | undefined,
  };
}

/** 段落 numPr（numId/ilvl）；无返回 undefined。 */
function numPrOf(el: Element | null): { numId: number; ilvl: number } | undefined {
  const numPr = child(el, W, "numPr");
  if (!numPr) return undefined;
  return {
    ilvl: num(child(numPr, W, "ilvl"), W, "val") ?? 0,
    numId: num(child(numPr, W, "numId"), W, "val") ?? 0,
  };
}

/** 段落 pBdr 底边色值（无 / none / nil 返回 undefined）。 */
function pBdrBottomOf(el: Element | null): string | undefined {
  const pbdr = child(el, W, "pBdr");
  if (!pbdr) return undefined;
  const pb = child(pbdr, W, "bottom");
  if (!pb) return undefined;
  const val = attr(pb, W, "val");
  if (!val || val === "none" || val === "nil") return undefined;
  const color = attr(pb, W, "color");
  // 只放行 6/8 位 hex；auto / 畸形值（url() 等注入形态）回退黑
  return isHexColor(color) ? color : "000000";
}

function pPrOf(el: Element | null): PPr {
  const out: PPr = {};
  if (!el) return out;
  const styleId = attr(child(el, W, "pStyle"), W, "val");
  if (styleId) out.styleId = styleId;
  const jc = attr(child(el, W, "jc"), W, "val");
  if (jc === "center" || jc === "right" || jc === "both") out.align = jc === "both" ? "justify" : jc;
  const ind = child(el, W, "ind");
  if (ind) out.indent = indentOf(ind);
  const sp = child(el, W, "spacing");
  if (sp) out.spacing = spacingOf(sp);
  if (boolAttr(child(el, W, "pageBreakBefore"), W, "val")) out.pageBreakBefore = true;
  const np = numPrOf(el);
  if (np) out.num = np;
  const borderBottom = pBdrBottomOf(el);
  if (borderBottom) out.border = { bottom: borderBottom };
  const sect = child(el, W, "sectPr");
  if (sect) out.sectBreak = sectionOf(sect);
  return out;
}

function sectionOf(sect: Element | null): WordSection {
  const pg = child(sect, W, "pgSz");
  const mar = child(sect, W, "pgMar");
  const numAttr = (el: Element | null, name: string) => {
    const v = el?.getAttributeNS(W, name);
    return v === undefined || v === null ? undefined : Number(v);
  };
  const orient = attr(pg, W, "orient");
  const sectType = attr(child(sect, W, "type"), W, "val");
  return {
    type: sectType,
    pageWTwip: numAttr(pg, "w") ?? 12240,
    pageHTwip: numAttr(pg, "h") ?? 15840,
    marginTopTwip: numAttr(mar, "top") ?? 1440,
    marginRightTwip: numAttr(mar, "right") ?? 1440,
    marginBottomTwip: numAttr(mar, "bottom") ?? 1440,
    marginLeftTwip: numAttr(mar, "left") ?? 1440,
    orient: orient === "landscape" ? "landscape" : "portrait",
  };
}

/** VML（w:pict）文本框文字：txbxContent 里全部 w:t 拍平（近似：文本框边框/版式不还原）。 */
function pictText(pict: Element): string {
  let out = "";
  for (const t of Array.from(pict.getElementsByTagNameNS(W, "t"))) out += t.textContent ?? "";
  return out;
}

/** run 内图形/媒体分发：w:drawing / mc:AlternateContent / VML w:pict（文本框拍平为近似）。 */
function mediaOf(
  c: Element,
  rels: Map<string, string>,
  zip: Map<string, Uint8Array>,
): { img: WordRun["image"] | null; text: string } {
  // drawing：图 + 文本框（DrawingML 文本框 txbxContent 拍平进 run）
  if (c.localName === "drawing") return { img: inlineImageOf(c, rels, zip), text: pictText(c) };
  if (c.localName === "pict") return { img: null, text: pictText(c) };
  if (c.localName === "AlternateContent") {
    let img: WordRun["image"] | null = null;
    let text = "";
    let yielded = false;
    for (const alt of children(c, MC, "Choice").concat(children(c, MC, "Fallback"))) {
      const dr = child(alt, W, "drawing");
      if (dr) {
        const got = inlineImageOf(dr, rels, zip);
        if (got) img = got;
        const t = pictText(dr);
        if (got || t) yielded = true;
        text += t;
        continue;
      }
      // Choice 已 yielded：Fallback 是同内容镜像副本，不再收（否则文本重复）
      if (yielded) continue;
      const pict = child(alt, W, "pict");
      if (pict) text += pictText(pict);
    }
    return { img, text };
  }
  return { img: null, text: "" };
}

function runOf(r: Element, rels: Map<string, string>, zip: Map<string, Uint8Array>): WordRun | null {
  const out: WordRun = { t: "" };
  const rPr = child(r, W, "rPr");
  if (rPr) Object.assign(out, rPrOf(rPr));
  for (const c of Array.from(r.children)) {
    if (c.localName === "t" && c.namespaceURI === W) {
      out.t += c.textContent ?? "";
    } else if (c.localName === "br" || c.localName === "cr") {
      // page/column break：段内分页符，标 \x0c 由 splitPageBreaks 拆段（pageBreakBefore）；cr 恒为软回车
      const t = attr(c, W, "type");
      out.t += t === "page" || t === "column" ? "\x0c" : "\n";
    } else if (c.localName === "tab") {
      out.t += "\t";
    } else {
      // drawing / AlternateContent / pict 统一走 mediaOf（runOf 复杂度顶格）
      const extra = mediaOf(c, rels, zip);
      if (extra.img) out.image = extra.img;
      out.t += extra.text;
    }
  }
  if (!out.t && !out.image) return null;
  return out;
}

/** wp:extent 的无命名空间 cx/cy 属性（wp:inline/anchor 本身没有尺寸）；缺省 0。 */
function extentEmu(inline: Element, name: "cx" | "cy"): number {
  const v = child(inline, WP, "extent")?.getAttribute(name);
  return v ? Number(v) : 0;
}

/** 内联图（w:drawing > wp:inline > a:graphic > pic:pic）：blob + EMU 尺寸。
 *  wp:anchor（浮动图）暂也走此路、按文字流内联排（近似：浮动定位未做，见 calibration.md）。 */
function inlineImageOf(
  drawing: Element,
  rels: Map<string, string>,
  zip: Map<string, Uint8Array>,
): WordRun["image"] | null {
  const inline = child(drawing, WP, "inline") ?? child(drawing, WP, "anchor");
  if (!inline) return null;
  let blip: Element | null = null;
  const graphic = child(inline, A, "graphic");
  for (const gd of graphic ? children(graphic, A, "graphicData") : []) {
    const pic = child(gd, PIC, "pic");
    blip = pic ? child(child(pic, PIC, "blipFill") ?? null, A, "blip") : null;
    if (blip) break;
  }
  if (!blip) return null;
  const rid = blip.getAttributeNS(R, "embed");
  const target = rid ? rels.get(rid) : undefined;
  const blob = target ? zip.get(target) : undefined;
  if (!blob) return null;
  return { blob, cxEmu: extentEmu(inline, "cx"), cyEmu: extentEmu(inline, "cy") };
}

/** 容器内容节点：剥 w:sdt 内容控件（目录/封面等）递归一层；嵌套同路。 */
function contentChildren(el: Element): Element[] {
  const out: Element[] = [];
  for (const c of Array.from(el.children)) {
    if (c.localName === "sdt") {
      for (const inner of children(c, W, "sdtContent")) out.push(...contentChildren(inner));
    } else out.push(c);
  }
  return out;
}

/** 段内分页符（w:br type=page/column）把段落拆成多段：后段带 pageBreakBefore；
 *  sectBreak 只留在末段。无标记时原样返回单段。 */
export function splitPageBreaks(para: WordPara): WordPara[] {
  if (!para.runs.some((r) => r.t.includes("\x0c"))) return [para];
  const out: WordPara[] = [];
  // 首段：编号标签在此；边框只归整段末段（Word：标签/底边框每段只出现一次）
  let cur: WordPara = { ...para, runs: [], sectBreak: undefined, border: undefined, splitPart: true };
  for (const run of para.runs) {
    if (!run.t.includes("\x0c")) {
      cur.runs.push(run);
      continue;
    }
    const parts = run.t.split("\x0c");
    parts.forEach((p, i) => {
      if (i > 0) {
        out.push(cur);
        // 续段不重新计数编号、不重复画底边框
        cur = {
          ...para,
          runs: [],
          sectBreak: undefined,
          border: undefined,
          num: undefined,
          splitCont: true,
          splitPart: true,
          pageBreakBefore: true,
        };
      }
      if (p) cur.runs.push({ ...run, t: p });
    });
  }
  out.push({ ...cur, sectBreak: para.sectBreak, border: para.border, splitEnd: true });
  return out;
}

function paraOf(p: Element, rels: Map<string, string>, zip: Map<string, Uint8Array>): WordPara {
  const pPr = pPrOf(child(p, W, "pPr"));
  const runs: WordRun[] = [];
  const collect = (node: Element) => {
    for (const c of Array.from(node.children)) {
      if (c.localName === "r") {
        const r = runOf(c, rels, zip);
        if (r) runs.push(r);
      } else if (
        c.localName === "hyperlink" ||
        c.localName === "smartTag" ||
        c.localName === "ins" ||
        c.localName === "sdt" ||
        c.localName === "sdtContent" ||
        c.localName === "fldSimple"
      ) {
        // 超链接/智能标记/修订插入/sdt/域结果（fldSimple）里的 run 同路收（P1 不做修订追踪）；sdt 走 sdtContent 一层
        collect(c);
      }
    }
  };
  collect(p);
  return { ...pPr, runs };
}

/** 单元格内容段落收集：w:p 同路；嵌套 w:tbl 拍平进外层单元格（近似：边框不渲染，见 calibration.md）。 */
function cellParasOf(tc: Element, rels: Map<string, string>, zip: Map<string, Uint8Array>): WordPara[] {
  const out: WordPara[] = [];
  for (const c of contentChildren(tc)) {
    if (c.localName === "p") out.push(...splitPageBreaks(paraOf(c, rels, zip)));
    else if (c.localName === "tbl") {
      for (const tr of children(c, W, "tr")) {
        for (const tcell of children(tr, W, "tc")) out.push(...cellParasOf(tcell, rels, zip));
      }
    }
  }
  return out;
}

function cellOf(tc: Element, rels: Map<string, string>, zip: Map<string, Uint8Array>): WordCell {
  const tcPr = child(tc, W, "tcPr");
  const out: WordCell = { paras: [] };
  if (tcPr) {
    const span = num(child(tcPr, W, "gridSpan"), W, "val");
    if (span) out.gridSpan = span;
    const vmEl = child(tcPr, W, "vMerge");
    if (vmEl) out.vMerge = attr(vmEl, W, "val") === "restart" ? "restart" : "continue";
    const w = num(child(tcPr, W, "tcW"), W, "w");
    if (w !== undefined) out.widthTwip = w;
    out.fill = colorOf(child(tcPr, W, "shd"), "fill");
  }
  out.paras.push(...cellParasOf(tc, rels, zip));
  return out;
}

/** 读一个 tblPr 下的 tblBorders → 六边色值表；全 none/nil 或没有则 undefined。 */
function tblBordersOf(tblPr: Element | null): WordTable["borders"] {
  const borders = tblPr && child(tblPr, W, "tblBorders");
  if (!borders) return undefined;
  const out: NonNullable<WordTable["borders"]> = {};
  for (const side of ["top", "left", "bottom", "right", "insideH", "insideV"] as const) {
    const b = child(borders, W, side);
    const val = attr(b, W, "val");
    // 只放行 6/8 位 hex；auto / 畸形值（url() 等注入形态）回退黑
    const color = attr(b, W, "color");
    if (b && val && val !== "none" && val !== "nil") out[side] = isHexColor(color) ? color : "000000";
  }
  return Object.keys(out).length ? out : undefined;
}

function tableOf(
  tbl: Element,
  rels: Map<string, string>,
  zip: Map<string, Uint8Array>,
  styles: Map<string, WordStyle>,
): WordTable {
  const out: WordTable = { rows: [], colWidthsTwip: [] };
  const grid = child(tbl, W, "tblGrid");
  if (grid) out.colWidthsTwip = children(grid, W, "gridCol").map((g) => num(g, W, "w") ?? 0);
  const tblPr = child(tbl, W, "tblPr");
  const styleId = attr(child(tblPr, W, "tblStyle"), W, "val");
  // 边框：内联 tblBorders 优先；缺省回退表格样式（w:tblStyle → styles.xml 该样式的 tblPr/tblBorders）
  out.borders = tblBordersOf(tblPr) ?? (styleId ? styles.get(styleId)?.tblBorders : undefined);
  for (const tr of children(tbl, W, "tr")) {
    out.rows.push(children(tr, W, "tc").map((tc) => cellOf(tc, rels, zip)));
  }
  // 无 tblGrid（部分生成器省）：按行内最大格数推列数，宽取首行 tcW
  if (!out.colWidthsTwip.length && out.rows.length) {
    const n = Math.max(...out.rows.map((r) => r.length));
    out.colWidthsTwip = Array.from({ length: n }, (_, i) => out.rows[0]?.[i]?.widthTwip ?? 0);
  }
  return out;
}

function stylesOf(doc: Document): { styles: Map<string, WordStyle>; defaults: WordDoc["defaults"] } {
  const styles = new Map<string, WordStyle>();
  const defaults: WordDoc["defaults"] = {};
  const root = child(doc.documentElement, W, "styles") ?? doc.documentElement;
  for (const st of children(root, W, "style")) {
    const id = attr(st, W, "styleId");
    if (!id) continue;
    const type = (attr(st, W, "type") ?? "paragraph") as WordStyle["type"];
    const style: WordStyle = { id, type };
    const basedOn = attr(child(st, W, "basedOn"), W, "val");
    if (basedOn) style.basedOn = basedOn;
    const name = attr(child(st, W, "name"), W, "val");
    if (name) style.name = name;
    const pPr = child(st, W, "pPr");
    if (pPr) style.pPr = pPrOf(pPr);
    const rPr = child(st, W, "rPr");
    if (rPr) style.rPr = rPrOf(rPr);
    const tblBorders = tblBordersOf(child(st, W, "tblPr"));
    if (tblBorders) style.tblBorders = tblBorders;
    styles.set(id, style);
  }
  const dd = child(root, W, "docDefaults");
  if (dd) {
    const rPr = child(child(dd, W, "rPrDefault"), W, "rPr");
    if (rPr) defaults.rPr = rPrOf(rPr);
    const pPr = child(child(dd, W, "pPrDefault"), W, "pPr");
    if (pPr) defaults.pPr = pPrOf(pPr);
  }
  return { styles, defaults };
}

/** numbering.xml → num→abstract 与各级定义（ilvl/start/numFmt/lvlText）；无 numbering.xml 返回 undefined。 */
function numberingOf(zip: Map<string, Uint8Array>): WordDoc["numbering"] {
  if (!zip.has("word/numbering.xml")) return undefined;
  const d = xml(textOf(zip, "word/numbering.xml"));
  const root = child(d.documentElement, W, "numbering") ?? d.documentElement;
  const nums = new Map<number, number>();
  for (const n of children(root, W, "num")) {
    const numId = num(n, W, "numId");
    const absId = num(child(n, W, "abstractNumId"), W, "val");
    if (numId !== undefined && absId !== undefined) nums.set(numId, absId);
  }
  const abstracts = new Map<number, { ilvl: number; start: number; numFmt: string; lvlText: string }[]>();
  for (const ab of children(root, W, "abstractNum")) {
    const id = num(ab, W, "abstractNumId");
    if (id === undefined) continue;
    abstracts.set(
      id,
      children(ab, W, "lvl").map((l) => ({
        ilvl: num(l, W, "ilvl") ?? 0, // w:ilvl 是 w:lvl 的属性而非子元素
        start: num(child(l, W, "start"), W, "val") ?? 1,
        numFmt: attr(child(l, W, "numFmt"), W, "val") ?? "decimal",
        lvlText: attr(child(l, W, "lvlText"), W, "val") ?? "",
      })),
    );
  }
  return { nums, abstracts };
}

/** ST_ThemeColor 别名 → clrScheme 本地名（Word 两种命名都写；text1=dk1、background1=lt1 等）。 */
const THEME_ALIASES: Record<string, string> = {
  text1: "dk1",
  background1: "lt1",
  text2: "dk2",
  background2: "lt2",
  dark1: "dk1",
  light1: "lt1",
  dark2: "dk2",
  light2: "lt2",
  hyperlink: "hlink",
  followedHyperlink: "folHlink",
};

/** clrScheme 子元素色值：val/lastClr 是无命名空间属性，plain getAttribute 才拿得到（getAttributeNS(A,…) 永远 null）。 */
function clrOf(c: Element): string | undefined {
  const srgb = child(c, A, "srgbClr");
  if (srgb) return srgb.getAttribute("val") ?? undefined;
  const sys = child(c, A, "sysClr");
  return sys?.getAttribute("lastClr") ?? undefined;
}

/** 补 ST_ThemeColor 别名键，渲染层两种命名都查得到。 */
function expandThemeAliases(colors: Map<string, string>): void {
  for (const [alias, canon] of Object.entries(THEME_ALIASES)) {
    const v = colors.get(canon);
    if (v && !colors.has(alias)) colors.set(alias, v);
  }
}

/** fontScheme/<group>/<tag> 的 typeface；主题缺部件时返回空串。 */
function schemeTypeface(fs: Element | null | undefined, group: string, tag: string): string {
  return child(child(fs, A, group), A, tag)?.getAttribute("typeface") ?? "";
}

function themeOf(zip: Map<string, Uint8Array>): {
  colors: Map<string, string>;
  major: string;
  minor: string;
  majorEa: string;
  minorEa: string;
} {
  const colors = new Map<string, string>();
  let major = "";
  let minor = "";
  let majorEa = "";
  let minorEa = "";
  let part: string | undefined;
  for (const name of zip.keys()) if (/^word\/theme\/theme\d+\.xml$/.test(name)) part ??= name;
  if (!part) return { colors, major, minor, majorEa, minorEa };
  const doc = xml(textOf(zip, part));
  const scheme = doc.getElementsByTagNameNS(A, "clrScheme")[0];
  if (scheme) {
    for (const c of Array.from(scheme.children)) {
      const v = clrOf(c);
      if (v) colors.set(c.localName, v);
    }
    expandThemeAliases(colors);
  }
  const fs = doc.getElementsByTagNameNS(A, "fontScheme")[0];
  major = schemeTypeface(fs, "majorFont", "latin");
  minor = schemeTypeface(fs, "minorFont", "latin");
  // 东亚主题字体（+mj-ea/+mn-ea 的目标）：很多主题 a:ea 为空，消费方自行回退西文主题字体
  majorEa = schemeTypeface(fs, "majorFont", "ea");
  minorEa = schemeTypeface(fs, "minorFont", "ea");
  return { colors, major, minor, majorEa, minorEa };
}

/** rels：word/_rels/document.xml.rels → rId → 绝对 part 名（target 相对 word/）。 */
function relsOfDoc(zip: Map<string, Uint8Array>): Map<string, string> {
  const out = new Map<string, string>();
  const text = textOf(zip, "word/_rels/document.xml.rels");
  if (!text) return out;
  const doc = xml(text);
  for (const rel of Array.from(doc.documentElement.children)) {
    const id = rel.getAttribute("Id");
    const target = rel.getAttribute("Target");
    if (!id || !target || rel.getAttribute("TargetMode") === "External") continue;
    out.set(id, target.startsWith("/") ? target.slice(1) : "word/" + target.replace(/^\.\//, ""));
  }
  return out;
}

/** docx 字节 → 中间模型。坏包抛错（调用方兑底「默认程序打开」）。 */
export async function parseWordDoc(buf: ArrayBuffer): Promise<WordDoc> {
  const zip = await readZip(buf);
  const text = textOf(zip, "word/document.xml");
  if (!text) throw new Error("docx 缺 word/document.xml");
  const doc = xml(text);
  const body = doc.getElementsByTagNameNS(W, "body")[0];
  if (!body) throw new Error("docx 缺 w:body");
  const rels = relsOfDoc(zip);
  const { styles, defaults } = stylesOf(zip.has("word/styles.xml") ? xml(textOf(zip, "word/styles.xml")) : doc);
  const blocks: WordBlock[] = [];
  const sections: WordSection[] = [];
  for (const c of contentChildren(body)) {
    if (c.localName === "p") {
      const paras = splitPageBreaks(paraOf(c, rels, zip));
      for (const para of paras) {
        blocks.push({ kind: "para", para });
        if (para.sectBreak) sections.push(para.sectBreak);
      }
    } else if (c.localName === "tbl") {
      blocks.push({ kind: "table", table: tableOf(c, rels, zip, styles) });
    }
  }
  const bodySect = child(body, W, "sectPr");
  if (bodySect) sections.push(sectionOf(bodySect));
  const theme = themeOf(zip);
  return {
    blocks,
    styles,
    defaults,
    sections: sections.length ? sections : [DEFAULT_SECTION],
    themeColors: theme.colors,
    majorFont: theme.major,
    minorFont: theme.minor,
    majorFontEa: theme.majorEa,
    minorFontEa: theme.minorEa,
    numbering: numberingOf(zip),
  };
}
