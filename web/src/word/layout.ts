/**
 * WPS 文字预览 · 排版引擎（P2）：流式排版 + 分页，与渲染后端无关。
 * 单位一律 px@96dpi（twip·96/72/20；EMU·96/72/12700；w:sz 半磅 ÷2·96/72），
 * 渲染层拿 zoom 自己乘；测量经 Measurer 注入（P3 用离屏 canvas 实现），排版不碰 DOM。
 * 样式链：docDefaults ← 段落样式 basedOn 链（基在前、派生在后覆盖）← rStyle 链 ← run 直 Formatting。
 * 已知近似（清单见 .scratch/wps-doc-preview/evidence/calibration.md）：禁则简化、tab 按 0.5" 制表位、
 * 表格缩进（tblInd）不读、垂直合并（vMerge）不渲染；段落原子排版（不跨页拆分），故无 widow/orphan 问题；表格跨页整行推
 * （单行高过整页照原样溢出，与 Word 一致）。
 * 已做：编号标签（numbering.xml，bullet PUA 换 Symbol）、justify 撑满、Title 段底边框、
 * 行高用真实行盒、单元格上下留白、w:color/w:shd 按属性读色。
 */
import type { WordColor, WordDoc, WordPara, WordParaProps, WordRun, WordSection, WordTable } from "./model.ts";

const PX_PER_TWIP = 96 / 72 / 20;
const PX_PER_EMU = 96 / 72 / 12700;
const pxTwip = (twip: number | undefined): number => (twip === undefined ? 0 : twip * PX_PER_TWIP);
const pxEmu = (emu: number): number => emu * PX_PER_EMU;
const pxPt = (pt: number): number => (pt * 96) / 72;
const TAB_PX = pxPt(36); // 默认制表位 0.5"
const CELL_PAD = pxTwip(108); // Word 默认单元格左右边距
// 单元格上下内边距：WPS 单元格 tblCellMar 上下为 0，行高=纯行距（单行 25px@96，实测对照见
// evidence/calibration.md）。留 1px 只防边框压字；防切字的主力是行高墨迹下限（CELL_LEADING）。
const CELL_PAD_V = 1;
// 行高下限的额外留白：行高取 max(计算行高, 字形墨迹 + 此值)，保证字形站得住不切边框/相邻行。
const CELL_LEADING = 4;

export interface RunStyle {
  family: string;
  /** 东亚字体（w:rFonts eastAsia）；缺省或与 family 相同时 undefined。CJK token 用它。 */
  eaFamily?: string;
  bold: boolean;
  italic: boolean;
  /** 字号 pt。 */
  sizePt: number;
  color?: WordColor;
  highlight?: string;
  underline?: boolean;
  strike?: boolean;
  vertAlign?: "superscript" | "subscript";
}

export interface MeasuredRun {
  widthPx: number;
  /** 真实行盒高（浏览器 line-height:normal，含 lineGap）。canvas 的 fontBoundingBox 系统性偏小（西文字体尤甚），不能拿来当行高。 */
  lineH: number;
  /** 字形墨迹高（actualBoundingBoxAscent+Descent），行高下限用。 */
  inkH: number;
}

/** 测量注入点：P3 用离屏 canvas 实现；单测可换桩。 */
export interface Measurer {
  measure(text: string, style: RunStyle): MeasuredRun;
}

export interface PlacedFrag {
  text: string;
  style: RunStyle;
  image?: { blob: Uint8Array; wPx: number; hPx: number };
  /** text 里每个 tab 的排版口径宽度：渲染层画 spacer span，不用浏览器 \t 展开。 */
  tabs?: number[];
}

export interface PlacedLine {
  xPx: number;
  yPx: number;
  widthPx: number;
  heightPx: number;
  align: WordParaProps["align"];
  frags: PlacedFrag[];
}

export interface PlacedCell {
  xPx: number;
  yPx: number;
  wPx: number;
  hPx: number;
  fill?: WordColor;
  lines: PlacedLine[];
}

export interface PlacedRow {
  yPx: number;
  hPx: number;
  cells: PlacedCell[];
  /** 整表首/末行标记：跨页拆 block 后 block 内行下标不再等于整表行下标，渲染层靠它画边框。 */
  tableFirst?: boolean;
  tableLast?: boolean;
}

export interface PlacedTable {
  xPx: number;
  yPx: number;
  colWidthsPx: number[];
  borders?: WordTable["borders"];
  rows: PlacedRow[];
}

export type PlacedBlock =
  | { kind: "para"; yPx: number; heightPx: number; lines: PlacedLine[]; border?: string }
  | { kind: "table"; yPx: number; heightPx: number; table: PlacedTable };

export interface WordPage {
  sectionIndex: number;
  section: WordSection;
  widthPx: number;
  heightPx: number;
  leftPx: number;
  topPx: number;
  rightPx: number;
  bottomPx: number;
  blocks: PlacedBlock[];
}

/** 断行禁则近似：行首不排这些 / 行尾不排这些（够覆盖中文常见标点）。 */
// i18n-ignore-start 断行禁则字符集：排版决策数据（行首/行尾禁排标点），不是界面文案，不随语言变
const NO_LINE_START = "。，、．；：！？］｝）】》〉」』…‥―—～·＝％§°〗〕〞”’、。";
const NO_LINE_END = "（［｛〈《「『【〔〖〘〚“‘〔［｛";
// i18n-ignore-end

type TokKind = "cjk" | "latin" | "space" | "tab" | "newline";

interface Tok {
  text: string;
  kind: TokKind;
  /** 归属 run 的有效样式（tokenize 时附上，断行不再回查）。 */
  style: RunStyle;
  image?: { blob: Uint8Array; wPx: number; hPx: number };
  /** 列表标签 tab 的固定制表位（行内相对）：直接跳到左缩进处；未给定时用默认 0.5" 制表位。 */
  tabStop?: number;
  /** 加入行时记下的宽度：tab 宽随位置变，禁则回拉用记录值避免漂移。 */
  widthPx?: number;
}

const CJK_RE = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\u3000-\u303F\uFF00-\uFFEF\u3040-\u30FF]/;
const LATIN_RE = /[0-9A-Za-zÀ-ÖØ-öø-ÿ'’\-_.]/;

function tokenizeRun(text: string, style: RunStyle): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\n") out.push({ text: ch, kind: "newline", style });
    else if (ch === "\t") out.push({ text: ch, kind: "tab", style });
    else if (ch === " ") out.push({ text: ch, kind: "space", style });
    else if (CJK_RE.test(ch)) out.push({ text: ch, kind: "cjk", style });
    else {
      let j = i;
      while (j < text.length && LATIN_RE.test(text[j])) j++;
      if (j === i) j = i + 1;
      out.push({ text: text.slice(i, j), kind: "latin", style });
      i = j;
      continue;
    }
    i++;
  }
  return out;
}

/** 段内 token 流（图片为原子 token）。 */
function paraTokens(para: WordPara, styleOf: (run: WordRun) => RunStyle): Tok[] {
  const flow: Tok[] = [];
  for (const run of para.runs) {
    const st = styleOf(run);
    if (run.image) {
      flow.push({
        text: "",
        kind: "latin",
        style: st,
        image: { blob: run.image.blob, wPx: pxEmu(run.image.cxEmu), hPx: pxEmu(run.image.cyEmu) },
      });
      continue;
    }
    // 按字符脚本拆：CJK token 用 eastAsia 字体对象、其余用西文（同对象保持 frag 合并）
    const ea = st.eaFamily ? { ...st, family: st.eaFamily } : st;
    for (const tk of tokenizeRun(run.t, st)) flow.push(tk.kind === "cjk" ? { ...tk, style: ea } : tk);
  }
  return flow;
}

interface LineBreak {
  frags: PlacedFrag[];
  widthPx: number;
  naturalH: number;
  /** 手动换行（w:br）结束的行：justify 不拉伸该行。 */
  br?: boolean;
}

/** 制表位宽：推到下一个 0.5" 刻度；curW 恰在刻度上（含行首 0）时推满一格，不是 0。 */
function tabWidth(curW: number): number {
  const rem = curW % TAB_PX;
  return rem === 0 ? TAB_PX : TAB_PX - rem;
}

/** 贪心断行 + 禁则回拉；同样式相邻 token 并成一个 frag。 */
function breakLines(measurer: Measurer, toks: Tok[], maxWidthPx: number): LineBreak[] {
  const lines: LineBreak[] = [];
  let frags: PlacedFrag[] = [];
  let curToks: Tok[] = [];
  let curW = 0;
  let curNatural = 0;
  const flush = (force = false) => {
    // force 给 w:br：frags 空也出行（连续/收尾软回车在 Word 里是空行）
    if (frags.length || force) lines.push({ frags, widthPx: curW, naturalH: curNatural, br: force });
    frags = [];
    curToks = [];
    curW = 0;
    curNatural = 0;
  };
  const tokWidth = (tk: Tok): number => {
    if (tk.image) return tk.image.wPx;
    if (tk.kind === "tab") return tk.tabStop !== undefined && tk.tabStop > curW ? tk.tabStop - curW : tabWidth(curW);
    return measurer.measure(tk.text, tk.style).widthPx;
  };
  for (const tk of toks) {
    if (tk.kind === "newline") {
      flush(true);
      continue;
    }
    // 行首吞空格（Word 行为：换行后的前导空格不显示）
    if (tk.kind === "space" && curToks.length === 0) continue;
    const w = tokWidth(tk);
    if (curToks.length && curW + w > maxWidthPx) {
      const prev = curToks[curToks.length - 1];
      const pull =
        curToks.length > 1 &&
        (NO_LINE_START.includes(tk.text[0]) || NO_LINE_END.includes(prev.text[prev.text.length - 1]));
      if (pull) {
        // 禁则回拉：把行尾 token 挪到下一行；先把它从当前行的 frags 与宽度里剥掉，
        // 否则 flush() 会把它推进上一行、appendTok 再写一遍，文本重复渲染。
        const moved = curToks[curToks.length - 1];
        const wMoved = moved.widthPx ?? tokWidth(moved);
        detachTail(moved);
        curW -= wMoved;
        curToks.pop();
        flush();
        appendTok(moved);
        appendTok(tk);
        continue;
      }
      flush();
    }
    appendTok(tk);
  }
  // 收尾软回车（段落以 w:br 结尾）：末 token 是 newline 时强制出一空行
  flush(toks[toks.length - 1]?.kind === "newline");
  return lines;

  function appendTok(tk: Tok) {
    const w = tokWidth(tk);
    tk.widthPx = w;
    const last = frags[frags.length - 1];
    if (tk.image) {
      frags.push({ text: "", style: tk.style, image: tk.image });
    } else if (last?.style === tk.style && last.text !== "" && !last.image) {
      // 合并时带上 last.tabs：丢 tabs 会让渲染层退回浏览器 \t 展开（tab 对齐回归）
      frags[frags.length - 1] = { text: last.text + tk.text, style: tk.style, tabs: last.tabs };
    } else {
      frags.push({ text: tk.text, style: tk.style });
    }
    curToks.push(tk);
    curW += w;
    if (tk.kind === "tab") frags[frags.length - 1].tabs = [...(frags[frags.length - 1].tabs ?? []), w];
    curNatural = Math.max(curNatural, tk.image ? tk.image.hPx : measureNat(tk));
  }
  function measureNat(tk: Tok): number {
    return measurer.measure(tk.text, tk.style).lineH;
  }
  function detachTail(tk: Tok) {
    const last = frags[frags.length - 1];
    if (!last) return;
    if (tk.image) {
      if (last.image) frags.pop();
      return;
    }
    if (last.image || last.text.length < tk.text.length || !last.text.endsWith(tk.text)) return;
    const rest = last.text.slice(0, last.text.length - tk.text.length);
    // tabs 随文本走：回拉的是 tab 则删它的宽度条目；rest 仍含 tab 则保留对应条目
    const kept = tk.kind === "tab" ? (last.tabs ?? []).slice(0, -1) : last.tabs;
    if (rest) frags[frags.length - 1] = { text: rest, style: last.style, tabs: kept };
    else frags.pop();
  }
}

function styleChainOf(doc: WordDoc, styleId: string | undefined): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  let id = styleId;
  for (let depth = 0; id && depth < 8; depth++) {
    if (seen.has(id)) break;
    seen.add(id);
    ids.push(id);
    id = doc.styles.get(id)?.basedOn;
  }
  return ids;
}

/** 样式链覆盖：浅拷贝后按非 undefined 覆盖；plain 对象值（spacing/indent/pBdr 等）
 *  按属性合并（Word 按属性继承），色对象（rgb/scheme 互斥）保持整词覆盖。 */
function mergeDefined<T extends object>(base: T, over: T): T {
  const out: T = { ...base };
  for (const [k, v] of Object.entries(over)) {
    if (v === undefined) continue;
    (out as Record<string, unknown>)[k] = mergeValue((out as Record<string, unknown>)[k], v);
  }
  return out;
}

function mergeValue(prev: unknown, over: unknown): unknown {
  if (isPlainObj(prev) && isPlainObj(over) && !isColorLike(prev) && !isColorLike(over)) {
    return { ...prev, ...over };
  }
  return over;
}

function isPlainObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isColorLike(v: Record<string, unknown>): boolean {
  return "rgb" in v || "scheme" in v;
}

function resolvedParaProps(doc: WordDoc, para: WordPara): WordParaProps {
  let props = doc.defaults.pPr ?? {};
  // 样式链：基样式在前、派生在后（后者覆盖）
  for (const id of [...styleChainOf(doc, para.styleId)].reverse()) {
    const st = doc.styles.get(id);
    if (st?.pPr) props = mergeDefined(props, st.pPr);
  }
  return mergeDefined(props, para);
}

/** 候选链里取第一个可用字体名（undefined/空串跳过）。 */
function pickFamily(cands: (string | undefined)[]): string {
  return cands.find((f) => f !== undefined && f !== "") ?? "sans-serif";
}

/** rFonts 主题占位（+mj-lt/+mj-ea/+mn-lt/+mn-ea）→ 主题字体名；其余原样透传。
 *  ea 占位用主题东亚字体（a:ea），缺失时回退西文主题字体（多数主题 a:ea 为空）。 */
function resolveThemeFont(doc: WordDoc, f: string | undefined): string | undefined {
  if (f === "+mj-lt") return doc.majorFont || undefined;
  if (f === "+mj-ea") return (doc.majorFontEa ?? "") || doc.majorFont || undefined;
  if (f === "+mn-lt") return doc.minorFont || undefined;
  if (f === "+mn-ea") return (doc.minorFontEa ?? "") || doc.minorFont || undefined;
  return f;
}

/** run 有效样式：defaults ← 段样式链（基→派生）← rStyle 链（基→派生）← run 自身。 */
function runStyleOf(doc: WordDoc, paraStyleIds: string[], run: WordRun) {
  let r: WordRun = doc.defaults.rPr ?? { t: "" };
  for (const id of [...paraStyleIds].reverse()) {
    const st = doc.styles.get(id);
    if (st?.rPr) r = mergeDefined(r, st.rPr);
  }
  for (const id of [...styleChainOf(doc, run.styleId)].reverse()) {
    const st = doc.styles.get(id);
    if (st?.rPr) r = mergeDefined(r, st.rPr);
  }
  r = mergeDefined(r, run);
  const sizePt = r.sz !== undefined ? r.sz / 2 : 10.5;
  // Word 按字符脚本选字体：西文用 ascii（w:rFonts ascii/hAnsi）、东亚用 eastAsia；
  // ascii 缺失时 eastAsia 才是西文链的兜底。
  const latin = pickFamily([resolveThemeFont(doc, r.font), resolveThemeFont(doc, r.eastAsiaFont), doc.minorFont]);
  const eaRaw = resolveThemeFont(doc, r.eastAsiaFont);
  return {
    family: latin,
    eaFamily: eaRaw && eaRaw !== latin ? eaRaw : undefined,
    bold: r.b === true,
    italic: r.i === true,
    sizePt,
    color: r.color,
    highlight: r.highlight,
    underline: r.u === true,
    strike: r.strike === true,
    vertAlign: r.vertAlign,
  } satisfies RunStyle;
}

export interface LaidPara {
  lines: PlacedLine[];
  heightPx: number;
  border?: string;
}

/** 行高：lineRule auto=倍率（line/240）、exact=固定、atLeast=下限。 */
function lineHeightPx(naturalH: number, spacing: WordParaProps["spacing"]): number {
  const lineVal = spacing?.line;
  const rule = spacing?.lineRule ?? "auto";
  let h = naturalH * (rule === "auto" && lineVal !== undefined ? lineVal / 240 : 1);
  if (rule === "exact" && lineVal !== undefined) h = pxTwip(lineVal);
  else if (rule === "atLeast" && lineVal !== undefined) h = Math.max(h, pxTwip(lineVal));
  return h;
}

function alignX(
  align: WordParaProps["align"],
  maxWidthPx: number,
  lineWidthPx: number,
  indentL: number,
  indentR: number,
): number {
  // 对齐在缩进后的版心宽里算：右/中拿完整 maxWidthPx 会越右界 indentL / 右偏半个缩进
  const contentW = maxWidthPx - indentL - indentR;
  let x = indentL;
  if (align === "center") x += (contentW - lineWidthPx) / 2;
  else if (align === "right") x += contentW - lineWidthPx;
  return x;
}

/** numFmt 编号标签输出（纯数字部分）：十进制/字母/罗马/中文计数；未知格式落十进制。 */
function numFmtLabel(fmt: string, n: number): string {
  if (fmt === "lowerLetter") return String.fromCharCode(97 + ((n - 1) % 26));
  if (fmt === "upperLetter") return String.fromCharCode(65 + ((n - 1) % 26));
  if (fmt === "lowerRoman") return romanNumeral(n);
  if (fmt === "upperRoman") return romanNumeral(n).toUpperCase();
  if (fmt === "chineseCounting" || fmt === "chineseCountingThousand") return chineseNumeral(n);
  return String(n);
}

// i18n-ignore-start lvlText 缺省后缀：排版数据（numFmt 标签标点），不随语言变
const NUM_SUFFIX: Record<string, string> = {
  decimal: ".",
  lowerLetter: ".",
  upperLetter: ".",
  lowerRoman: ".",
  upperRoman: ".",
  chineseCounting: "、",
  chineseCountingThousand: "、",
};
// i18n-ignore-end

const ROMAN: [number, string][] = [
  [1000, "m"],
  [900, "cm"],
  [500, "d"],
  [400, "cd"],
  [100, "c"],
  [90, "xc"],
  [50, "l"],
  [40, "xl"],
  [10, "x"],
  [9, "ix"],
  [5, "v"],
  [4, "iv"],
  [1, "i"],
];
function romanNumeral(n: number): string {
  let out = "";
  let v = n;
  for (const [val, sym] of ROMAN) {
    while (v >= val) {
      out += sym;
      v -= val;
    }
  }
  return out;
}

// i18n-ignore-start 数字字符集：排版数据（numFmt chineseCounting 标签生成），不随语言变
const CN_DIGITS = "零一二三四五六七八九十";
function chineseNumeral(n: number): string {
  if (n <= 10) return n === 10 ? "十" : CN_DIGITS[n];
  if (n < 20) return "十" + CN_DIGITS[n - 10];
  if (n < 100) {
    const t = Math.floor(n / 10);
    const r = n % 10;
    return CN_DIGITS[t] + "十" + (r ? CN_DIGITS[r] : "");
  }
  return String(n); // 百级以上文档罕见，暂落数字
}
// i18n-ignore-end

/** 编号标签文本：lvlText 缺省用 numFmt 输出拼默认后缀。 */
function listLabelTxt(lvl: { numFmt: string; lvlText: string }, cur: number): string {
  return lvl.lvlText || `${numFmtLabel(lvl.numFmt, cur)}${NUM_SUFFIX[lvl.numFmt] ?? "."}`;
}

/** 编号标签：按 (numId,ilvl) 计数；bullet 用 lvlText，其余替换 %N（按 numFmt 格式化）；升层时清掉深层计数。 */
function listLabelOf(
  doc: WordDoc,
  counters: Map<string, number>,
  num: { numId: number; ilvl: number } | undefined,
): string | undefined {
  const nb = doc.numbering;
  if (!num || !nb) return undefined;
  const absId = nb.nums.get(num.numId);
  if (absId === undefined) return undefined;
  const lvls = nb.abstracts.get(absId);
  if (!lvls?.length) return undefined;
  const lvl = lvls.find((l) => l.ilvl === num.ilvl) ?? lvls[lvls.length - 1];
  const start = lvl.start ?? 1;
  const key = `${num.numId}:${lvl.ilvl}`;
  const cur = (counters.get(key) ?? start - 1) + 1;
  counters.set(key, cur);
  for (const k of [...counters.keys()]) {
    const [nid, il] = k.split(":").map(Number);
    if (nid === num.numId && il > lvl.ilvl) counters.delete(k);
  }
  if (lvl.numFmt === "bullet") return lvl.lvlText || "•";
  // %N 与 lvlText 缺省都按 numFmt 输出（lowerLetter/罗马/中文计数不是十进制）
  const txt = listLabelTxt(lvl, cur);
  return txt.replace(/%(\d)/g, (_m, d) => {
    const n = Number(d);
    const k = `${num.numId}:${n - 1}`;
    return numFmtLabel(lvl.numFmt, counters.get(k) ?? (n - 1 === lvl.ilvl ? cur : 1));
  });
}

/** 把编号标签 + 制表位插到段首；bullet 的 PUA 字符换 Symbol 字体渲染。 */
function prependListLabel(toks: Tok[], listLabel: string, doc: WordDoc, tabStop?: number): void {
  const base = toks[0]?.style ?? { family: doc.minorFont, bold: false, italic: false, sizePt: 10.5 };
  const cp = listLabel.codePointAt(0) ?? 0;
  const st = cp >= 0xf020 && cp <= 0xf0ff ? { ...base, family: "Symbol" } : base;
  const kind = CJK_RE.test(listLabel[0] ?? "") ? "cjk" : "latin";
  toks.unshift({ text: "\t", kind: "tab", style: st, tabStop });
  toks.unshift({ text: listLabel, kind, style: st });
}

/** 一行内字形墨迹的最大值（行高下限用）。 */
function fragsInk(measurer: Measurer, frags: PlacedFrag[]): number {
  let ink = 0;
  for (const f of frags) ink = Math.max(ink, measurer.measure(f.text, f.style).inkH);
  return ink;
}

/** justify：非末行拉满版心宽，末行保持左对齐（Word 行为）；手动换行（w:br）结束的行 Word 不拉伸。 */
function applyJustifyAlign(lines: PlacedLine[], contentW: number, brEnded: boolean[]): void {
  for (let i = 0; i < lines.length - 1; i++) {
    if (brEnded[i]) continue;
    lines[i].widthPx = contentW;
    lines[i].align = "justify";
  }
  if (lines.length) lines[lines.length - 1].align = "left";
}

interface ParaIndent {
  firstL: number;
  indL: number;
  indR: number;
  contentW: number;
  tabStop: number | undefined;
}

/** 逐行缩进：首行 first=left+first、hanging=left−hanging（互斥，first 优先），其余行在 left；
 *  断行宽取两行宽里窄的，首行与续行都不溢出版心；tabStop 给列表标签 tab 跳到左缩进处。 */
function resolveIndent(props: WordParaProps, maxWidthPx: number): ParaIndent {
  const indL = pxTwip(props.indent?.left);
  const indR = pxTwip(props.indent?.right);
  const indFirst = pxTwip(props.indent?.first);
  const indHang = pxTwip(props.indent?.hanging);
  const firstL = indFirst !== 0 ? indL + indFirst : indL - indHang;
  const contentW = Math.min(Math.max(20, maxWidthPx - indL - indR), Math.max(20, maxWidthPx - firstL - indR));
  return { firstL, indL, indR, contentW, tabStop: indHang > 0 ? indHang : undefined };
}

/** 列表标签：拆段续段不给标签（Word：标签每段只出现一次）；正文段与单元格段同路。 */
function listLabelOfPara(doc: WordDoc, counters: Map<string, number>, para: WordPara): string | undefined {
  return para.splitCont ? undefined : listLabelOf(doc, counters, resolvedParaProps(doc, para).num);
}

/** 拆段边框归属：首段/中间段不画底边框（Word：边框每段只出现一次，归末段）；末段照画。 */
function splitBorderOf(para: WordPara, border: string | undefined): string | undefined {
  return para.splitPart && !para.splitEnd ? undefined : border;
}

/** 排一段（不判分页）：originY 起；行距/段距/缩进/对齐都在这层算。 */
function layoutParagraph(
  measurer: Measurer,
  doc: WordDoc,
  para: WordPara,
  maxWidthPx: number,
  originX: number,
  originY: number,
  listLabel?: string,
  suppressSpacing = false,
): LaidPara {
  const props = resolvedParaProps(doc, para);
  const paraStyleIds = styleChainOf(doc, para.styleId);
  const ind = resolveIndent(props, maxWidthPx);
  const st0 = runStyleOf(doc, paraStyleIds, { t: " " });
  // 空行自然高（空段 / w:br 空行）：段默认行高，不是一细线
  const emptyNat = measurer.measure(" ", st0).lineH;
  const toks = paraTokens(para, (run) => runStyleOf(doc, paraStyleIds, run));
  // 悬挂缩进：列表标签的 tab 直接跳到左缩进处（行内相对 = hanging），正文与续行对齐
  if (listLabel) prependListLabel(toks, listLabel, doc, ind.tabStop);
  const breaks = breakLines(measurer, toks, ind.contentW);
  // 空段（无 run）也要占一行高（Word 行为：空回车不塌）
  if (!breaks.length) breaks.push({ frags: [], widthPx: 0, naturalH: emptyNat });
  const lines: PlacedLine[] = [];
  const sp = suppressSpacing ? undefined : props.spacing;
  let y = originY + pxTwip(sp?.before);
  for (let li = 0; li < breaks.length; li++) {
    const lb = breaks[li];
    // 行高下限：字形墨迹 + CELL_LEADING，防单倍率/紧行距下行高小于字形、文字切边框。
    const h = Math.max(
      lineHeightPx(lb.frags.length ? lb.naturalH : emptyNat, props.spacing),
      fragsInk(measurer, lb.frags) + CELL_LEADING,
    );
    lines.push({
      xPx: originX + alignX(props.align ?? "left", maxWidthPx, lb.widthPx, li === 0 ? ind.firstL : ind.indL, ind.indR),
      yPx: y,
      widthPx: lb.widthPx,
      heightPx: h,
      align: props.align ?? "left",
      frags: lb.frags,
    });
    y += h;
  }
  y += pxTwip(sp?.after);
  if (props.align === "justify")
    applyJustifyAlign(
      lines,
      ind.contentW,
      breaks.map((lb) => !!lb.br),
    );
  return { lines, heightPx: y - originY, border: splitBorderOf(para, props.border?.bottom) };
}

export const DEFAULT_SECTION: WordSection = {
  pageWTwip: 12240,
  pageHTwip: 15840,
  marginTopTwip: 1440,
  marginRightTwip: 1440,
  marginBottomTwip: 1440,
  marginLeftTwip: 1440,
  orient: "portrait",
};

function sectionGeom(sec: WordSection) {
  const w = pxTwip(sec.pageWTwip);
  const h = pxTwip(sec.pageHTwip);
  const l = pxTwip(sec.marginLeftTwip);
  const t = pxTwip(sec.marginTopTwip);
  const r = pxTwip(sec.marginRightTwip);
  const b = pxTwip(sec.marginBottomTwip);
  return { w, h, left: l, top: t, right: w - r, bottom: h - b };
}

function newPage(sectionIndex: number, sec: WordSection): WordPage {
  const g = sectionGeom(sec);
  return {
    sectionIndex,
    section: sec,
    widthPx: g.w,
    heightPx: g.h,
    leftPx: g.left,
    topPx: g.top,
    rightPx: g.right,
    bottomPx: g.bottom,
    blocks: [],
  };
}

/** 排表格：行高 = 单元格段排版最大值；跨页整行推（单行高过整页则照排溢出）。 */
function layoutTable(
  measurer: Measurer,
  doc: WordDoc,
  table: WordTable,
  contentW: number,
  originX: number,
  originY: number,
  counters: Map<string, number>,
): { table: PlacedTable; heightPx: number } {
  const n = Math.max(1, table.colWidthsTwip.length || Math.max(...table.rows.map((r) => r.length), 1));
  let colW = table.colWidthsTwip.map((t) => pxTwip(t));
  if (!colW.length || colW.every((w) => w === 0)) {
    colW = Array.from({ length: n }, () => contentW / n);
  }
  const placedRows: PlacedRow[] = [];
  let y = originY;
  for (const row of table.rows) {
    const cells: PlacedCell[] = [];
    let rowH = 0;
    let x = originX;
    let gc = 0; // 网格列位置：合并单元格的行 cell 数比列数少，不能用 cell 下标当列下标
    for (const cell of row) {
      const span = Math.max(1, cell.gridSpan ?? 1);
      let w = 0;
      for (let s = 0; s < span && gc + s < colW.length; s++) w += colW[gc + s];
      const innerW = Math.max(10, w - CELL_PAD * 2);
      const cellLines: PlacedLine[] = [];
      let cellH = 0;
      for (const cp of cell.paras) {
        // 单元格内的编号/项目符号标签与正文段同路（counters 与正文共享）
        const label = listLabelOfPara(doc, counters, cp);
        const laid = layoutParagraph(measurer, doc, cp, innerW, x + CELL_PAD, y + CELL_PAD_V + cellH, label, true);
        cellLines.push(...laid.lines);
        cellH += laid.heightPx;
      }
      cellH += CELL_PAD_V * 2;
      if (cell.vMerge !== "continue") rowH = Math.max(rowH, cellH);
      cells.push({ xPx: x, yPx: y, wPx: w, hPx: Math.max(cellH, 1), fill: cell.fill, lines: cellLines });
      x += w;
      gc += span;
    }
    // Word/WPS 行为：一行里所有单元格拉伸到行高 rowH，边框才拼成整齐网格；
    // 用各自 cellH 会让矮格（单行）的底边框悬在半空、与高格错位。
    for (const c of cells) c.hPx = rowH;
    placedRows.push({ yPx: y, hPx: rowH, cells });
    y += rowH;
  }
  return {
    table: { xPx: originX, yPx: originY, colWidthsPx: colW, borders: table.borders, rows: placedRows },
    heightPx: y - originY,
  };
}

/** 整表首/末行的行级标记：跨页拆 block 后 block 内行下标不再等于整表行下标，渲染层靠它画边框。 */
function markTableRows(row: PlacedRow, ri: number, n: number): void {
  row.tableFirst = ri === 0;
  row.tableLast = ri === n - 1;
}

/** 整本文档 → 分页结果。分页只认「版心装不下」与分节符 / 段前分页。 */
export function layoutWord(doc: WordDoc, measurer: Measurer): WordPage[] {
  const sections = doc.sections.length ? doc.sections : [DEFAULT_SECTION];
  let sectionIndex = 0;
  let page = newPage(sectionIndex, sections[0]);
  let y = page.topPx;
  const out: WordPage[] = [page];
  const counters = new Map<string, number>();
  const cutPage = () => {
    const sec = sections[Math.min(sectionIndex, sections.length - 1)];
    page = newPage(sectionIndex, sec);
    y = page.topPx;
    out.push(page);
  };
  const ensure = (h: number) => {
    if (y + h > page.bottomPx && y > page.topPx) cutPage();
  };
  for (const block of doc.blocks) {
    if (block.kind === "para") {
      const para = block.para;
      // Word：pageBreakBefore（含样式链）在段落已处页顶时不产生新页
      if (resolvedParaProps(doc, para).pageBreakBefore && y > page.topPx) cutPage();
      const g = sectionGeom(page.section);
      const contentW = g.right - g.left;
      const label = listLabelOfPara(doc, counters, para);
      const origin = y;
      const laid = layoutParagraph(measurer, doc, para, contentW, g.left, origin, label);
      ensure(laid.heightPx);
      // 换页后 y 变了：行坐标整体平移（重排一遍代价高且无益）。判据必须是 ensure 前后的 y：
      // 拿首行 yPx 比会把 spacing.before 也当成换页，整体上移消除段前距。
      if (y !== origin) {
        const delta = y - origin;
        for (const ln of laid.lines) ln.yPx += delta;
      }
      page.blocks.push({ kind: "para", yPx: y, heightPx: laid.heightPx, lines: laid.lines, border: laid.border });
      y += laid.heightPx;
      if (para.sectBreak) {
        sectionIndex++;
        // w:type 描述「该节如何开始」：是否推新页看下一节（sections[sectionIndex]）的类型；
        // continuous = 同页换版面，不产生新页
        if (sections[Math.min(sectionIndex, sections.length - 1)].type !== "continuous") cutPage();
      }
    } else {
      const g = sectionGeom(page.section);
      const laid = layoutTable(measurer, doc, block.table, g.right - g.left, g.left, y, counters);
      // 逐行分页：装不下整行推新页（表格拆多 block）；旧实现整表一推、长表会溢出版心
      let cur: Extract<PlacedBlock, { kind: "table" }> | null = null;
      let curPage: WordPage | null = null;
      for (let ri = 0, n = laid.table.rows.length; ri < n; ri++) {
        const row = laid.table.rows[ri];
        markTableRows(row, ri, n);
        ensure(row.hPx);
        if (y !== row.yPx) {
          const delta = y - row.yPx;
          row.yPx += delta;
          for (const c of row.cells) {
            c.yPx += delta;
            for (const ln of c.lines) ln.yPx += delta;
          }
        }
        if (curPage !== page) {
          curPage = page;
          const gg = sectionGeom(page.section);
          const nb: Extract<PlacedBlock, { kind: "table" }> = {
            kind: "table",
            yPx: row.yPx,
            heightPx: 0,
            table: {
              xPx: gg.left,
              yPx: row.yPx,
              colWidthsPx: laid.table.colWidthsPx,
              borders: laid.table.borders,
              rows: [],
            },
          };
          cur = nb;
          page.blocks.push(nb);
        }
        // 不变量：curPage === page ⇒ cur 已在本轮 if 或前轮赋过；这里直接取
        const blk = cur!;
        blk.table.rows.push(row);
        blk.heightPx += row.hPx;
        y += row.hPx;
      }
    }
  }
  return out;
}
