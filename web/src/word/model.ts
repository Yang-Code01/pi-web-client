/**
 * WPS 文字预览 · 中间模型（P1）。
 * WordprocessingML（docx）→ 与渲染后端无关的文档模型；排版（P2）与渲染（P3）只读这里。
 * 单位约定：OOXML 原生单位原样保留（twip=1/20pt 用于间距/缩进/页尺寸，EMU 用于图片），
 * 换算留给排版层，避免解析层丢精度。
 */

/** CSS 色值白名单：6/8 位十六进制；其余值（url() / ; / 引号等注入形态与畸形值）一律视为无效。 */
export function isHexColor(v: string | undefined): v is string {
  return !!v && /^(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(v);
}

/** 主题/方案色引用（渲染期解析成 hex；与 slides/wps 的 Color 同形但独立，word 不依赖 slides）。 */
export interface WordColor {
  rgb?: string;
  scheme?: string;
}

export interface WordRun {
  t: string;
  /** w:rStyle 字符样式 id（样式链解析用）。 */
  styleId?: string;
  b?: boolean;
  i?: boolean;
  u?: boolean;
  strike?: boolean;
  /** 半磅 ×100（w:sz 原样）。 */
  sz?: number;
  color?: WordColor;
  /** w:rFonts 的 ascii/hAnsi/eastAsia（+mj-lt/+mn-lt 占位由 layout 的 runStyleOf 解析成主题字体）。 */
  font?: string;
  eastAsiaFont?: string;
  highlight?: string;
  vertAlign?: "superscript" | "subscript";
  /** 内联图片（w:drawing）：blob + EMU 尺寸；与文本同 run 序。 */
  image?: { blob: Uint8Array; cxEmu: number; cyEmu: number };
}

export interface WordSpacing {
  before?: number;
  after?: number;
  line?: number;
  lineRule?: "auto" | "exact" | "atLeast";
}

export interface WordIndent {
  left?: number;
  right?: number;
  first?: number;
  hanging?: number;
}

/** 段属性（不含 run 流）：段落 / 样式表 pPr / docDefaults 共用。 */
export interface WordParaProps {
  styleId?: string;
  align?: "left" | "center" | "right" | "justify";
  indent?: WordIndent;
  spacing?: WordSpacing;
  pageBreakBefore?: boolean;
  /** 编号/项目符号原样记录（numId/ilvl），标签解析留给排版层。 */
  num?: { numId: number; ilvl: number };
  /** 段落边框 pBdr（当前只取底边色值，如 Title 样式下的横线）。 */
  border?: { bottom?: string };
  /** 段内 sectPr（分节符）：该段结束时开新节。 */
  sectBreak?: WordSection;
}

export interface WordPara extends WordParaProps {
  runs: WordRun[];
  /** 段内分页拆段标记：所有段带 splitPart；splitCont 标续段（无列表标签）；splitEnd 标末段（底边框只归末段）。 */
  splitCont?: boolean;
  splitEnd?: boolean;
  splitPart?: boolean;
}

export interface WordCell {
  paras: WordPara[];
  gridSpan?: number;
  vMerge?: "restart" | "continue";
  /** tblW/gridCol 宽（twip）。 */
  widthTwip?: number;
  fill?: WordColor;
}

export interface WordTable {
  rows: WordCell[][];
  /** 列宽（twip，gridCol 序）。 */
  colWidthsTwip: number[];
  borders?: Partial<Record<"top" | "left" | "bottom" | "right" | "insideH" | "insideV", string>>;
}

export type WordBlock = { kind: "para"; para: WordPara } | { kind: "table"; table: WordTable };

export interface WordSection {
  pageWTwip: number;
  pageHTwip: number;
  marginTopTwip: number;
  marginRightTwip: number;
  marginBottomTwip: number;
  marginLeftTwip: number;
  orient?: "portrait" | "landscape";
  /** 分节类型（w:sectPr/w:type）：continuous 同页换版面、不产生新页。 */
  type?: string;
}

/** 样式表条目（styles.xml）：段落/字符/表格/编号样式 + basedOn 链。 */
export interface WordStyle {
  id: string;
  type: "paragraph" | "character" | "table" | "numbering";
  basedOn?: string;
  name?: string;
  pPr?: WordParaProps;
  rPr?: WordRun;
  /** 表格样式（type=table）的 tblPr/tblBorders；表内无内联边框时回退用。 */
  tblBorders?: Partial<Record<"top" | "left" | "bottom" | "right" | "insideH" | "insideV", string>>;
}

export interface WordDoc {
  blocks: WordBlock[];
  styles: Map<string, WordStyle>;
  /** docDefaults 的 rPr/pPr 基线（styles.xml 的 docDefaults）。 */
  defaults: { rPr?: WordRun; pPr?: WordParaProps };
  sections: WordSection[];
  /** 主题色表（theme1.xml 的 clrScheme），渲染期 scheme→hex。 */
  themeColors: Map<string, string>;
  majorFont: string;
  minorFont: string;
  /** 主题东亚字体（theme fontScheme 的 a:ea）：+mj-ea/+mn-ea 映射到这里，缺失/为空时消费方回退西文主题字体。 */
  majorFontEa?: string;
  minorFontEa?: string;
  /** numbering.xml：numId→abstractNumId；abstractNumId→各级 {ilvl,start,numFmt,lvlText}。排版层据此算标签。 */
  numbering?: {
    nums: Map<number, number>;
    abstracts: Map<number, { ilvl: number; start: number; numFmt: string; lvlText: string }[]>;
  };
}
