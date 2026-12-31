/**
 * DrawingML / OOXML 公共解析：颜色（clrMap / lumMod / tint / shade）、填充、线条、效果、
 * 富文本（run / 段落 / 多级默认样式继承）与几何（prstGeom + custGeom → SVG path）。
 * 结构按「标签名 → 小处理函数」分派，单一入口复杂度保持很低。
 */
import { child, children, findDeep, isTrue, localName, parseXml, textContent, type XmlNode } from "./xmltree.ts";
import { clampNum, defNum, defStr } from "./coerce.ts";
import type {
  SlidesEffect,
  SlidesFill,
  SlidesLine,
  SlidesPara,
  SlidesRun,
  SlidesTextBody,
  SlidesTheme,
} from "./protocol.ts";

export const PT_EMU = 12700;

export const DEFAULT_COLOR_MAP: Record<string, string> = {
  bg1: "lt1",
  tx1: "dk1",
  bg2: "lt2",
  tx2: "dk2",
  accent1: "accent1",
  accent2: "accent2",
  accent3: "accent3",
  accent4: "accent4",
  accent5: "accent5",
  accent6: "accent6",
  hlink: "hlink",
  folHlink: "folHlink",
};

const PRESET_COLORS: Record<string, string> = {
  black: "#000000",
  white: "#ffffff",
  red: "#ff0000",
  green: "#008000",
  blue: "#0000ff",
  yellow: "#ffff00",
  cyan: "#00ffff",
  magenta: "#ff00ff",
  gray: "#808080",
  dkGray: "#404040",
  ltGray: "#d3d3d3",
  dkRed: "#8b0000",
  navy: "#000080",
  orange: "#ffa500",
  purple: "#800080",
  silver: "#c0c0c0",
  maroon: "#800000",
  olive: "#808000",
  lime: "#00ff00",
  teal: "#008080",
  aqua: "#00ffff",
  fuchsia: "#ff00ff",
  coral: "#ff7f50",
  salmon: "#fa8072",
  gold: "#ffd700",
  khaki: "#f0e68c",
  ivory: "#fffff0",
  beige: "#f5f5dc",
  brown: "#a52a2a",
  pink: "#ffc0cb",
  indigo: "#4b0082",
  violet: "#ee82ee",
  tan: "#d2b48c",
  skyBlue: "#87ceeb",
};

export function normHex(v: string | undefined): string | undefined {
  const s = defStr(v).trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{6}$/.test(s)) return `#${s.toLowerCase()}`;
  if (/^[0-9a-fA-F]{3}$/.test(s))
    return `#${s
      .split("")
      .map((c) => c + c)
      .join("")}`;
  return undefined;
}

const clampByte = (n: number): number => clampNum(Math.round(n), 0, 255);

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

function rgbToHex(r: number, g: number, b: number): string {
  return `#${[r, g, b].map((x) => clampByte(x).toString(16).padStart(2, "0")).join("")}`;
}

function applyTintShade(hex: string, kind: string, val: number): string {
  const [r, g, b] = hexToRgb(hex);
  const f = val / 100000;
  if (kind === "tint") return rgbToHex(r * f + 255 * (1 - f), g * f + 255 * (1 - f), b * f + 255 * (1 - f));
  return rgbToHex(r * f, g * f, b * f);
}

interface Hsl {
  h: number;
  s: number;
  l: number;
}

function toHsl(r: number, g: number, b: number): Hsl {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return { h: h / 6, s, l };
}

function hueChannel(p: number, q: number, tIn: number): number {
  let t = tIn;
  if (t < 0) t += 1;
  if (t > 1) t -= 1;
  if (t < 1 / 6) return p + (q - p) * 6 * t;
  if (t < 1 / 2) return q;
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
  return p;
}

function applyLum(hex: string, mod: number, off: number): string {
  const [r, g, b] = hexToRgb(hex).map((x) => x / 255);
  const hsl = toHsl(r, g, b);
  const l = clampNum(hsl.l * mod + off, 0, 1);
  if (hsl.s === 0) return rgbToHex(l * 255, l * 255, l * 255);
  const q = l < 0.5 ? l * (1 + hsl.s) : l + hsl.s - l * hsl.s;
  const p = 2 * l - q;
  return rgbToHex(
    hueChannel(p, q, hsl.h + 1 / 3) * 255,
    hueChannel(p, q, hsl.h) * 255,
    hueChannel(p, q, hsl.h - 1 / 3) * 255,
  );
}

const COLOR_TRANSFORM: Record<string, (hex: string, v: number) => string> = {
  tint: (hex, v) => applyTintShade(hex, "tint", v),
  shade: (hex, v) => applyTintShade(hex, "shade", v),
};

function applyColorTransforms(hex: string, clrNode: XmlNode): { color: string; alpha?: number } {
  let c = hex;
  let mod = 1;
  let off = 0;
  let alpha: number | undefined;
  for (const ch of clrNode.kids) {
    if (typeof ch === "string") continue;
    const t = localName(ch.tag);
    const v = defNum(ch.attrs.val, 0);
    const fn = COLOR_TRANSFORM[t];
    if (fn) c = fn(c, v);
    if (t === "lumMod") mod = v / 100000;
    if (t === "lumOff") off += v / 100000;
    if (t === "alpha") alpha = clampNum(v / 100000, 0, 1);
  }
  if (mod !== 1 || off !== 0) c = applyLum(c, mod, off);
  return { color: c, alpha };
}

export function themeSlot(val: string, colorMap?: Record<string, string>): string {
  return colorMap?.[val] ?? val;
}

export interface ColorCtx {
  theme: SlidesTheme;
  colorMap?: Record<string, string>;
  rels?: Map<string, RelInfo>;
  resolvePart?: (target: string) => string;
  themeXml?: XmlNode;
}

export interface RelInfo {
  id: string;
  type: string;
  target: string;
  external: boolean;
}

type ColorBuilder = (el: XmlNode, ctx: ColorCtx) => { color: string; alpha?: number } | undefined;

const COLOR_BY_TAG: Record<string, ColorBuilder> = {
  srgbClr: (el) => {
    const hex = normHex(el.attrs.val);
    return hex ? applyColorTransforms(hex, el) : undefined;
  },
  schemeClr: (el, ctx) => {
    const raw = defStr(el.attrs.val, "tx1");
    const slot = themeSlot(raw, ctx.colorMap);
    const base = ctx.theme.colors[slot] ?? ctx.theme.colors[raw] ?? "#000000";
    return applyColorTransforms(base, el);
  },
  prstClr: (el) => {
    const hex = PRESET_COLORS[defStr(el.attrs.val)] ?? "#000000";
    return applyColorTransforms(hex, el);
  },
  sysClr: (el) => {
    const fallback = el.attrs.val === "windowText" ? "#000000" : "#ffffff";
    const hex = normHex(el.attrs.lastClr) ?? fallback;
    return applyColorTransforms(hex, el);
  },
  scrgbClr: (el) => ({
    color: rgbToHex(
      (defNum(el.attrs.r, 0) * 255) / 100000,
      (defNum(el.attrs.g, 0) * 255) / 100000,
      (defNum(el.attrs.b, 0) * 255) / 100000,
    ),
  }),
};

export function resolveColor(
  container: XmlNode | undefined,
  ctx: ColorCtx,
): { color: string; alpha?: number } | undefined {
  if (!container) return undefined;
  for (const c of container.kids) {
    if (typeof c === "string") continue;
    const fn = COLOR_BY_TAG[localName(c.tag)];
    if (fn) {
      const hit = fn(c, ctx);
      if (hit) return hit;
    }
  }
  return undefined;
}

export function parseRels(xml: string | Uint8Array | undefined): Map<string, RelInfo> {
  const out = new Map<string, RelInfo>();
  if (!xml) return out;
  const root = parseXml(xml);
  for (const r of children(root, "Relationship")) {
    out.set(defStr(r.attrs.Id), {
      id: defStr(r.attrs.Id),
      type: defStr(r.attrs.Type).split("/").pop() ?? "",
      target: defStr(r.attrs.Target),
      external: r.attrs.TargetMode === "External",
    });
  }
  return out;
}

export function resolvePartPath(fromPart: string, target: string): string {
  const cleanTarget = defStr(target);
  if (!cleanTarget) return fromPart;
  if (/^[a-z][a-z0-9+.-]*:/i.test(cleanTarget)) return cleanTarget;
  if (cleanTarget.startsWith("/")) return cleanTarget.slice(1);
  const dir = fromPart.includes("/") ? fromPart.slice(0, fromPart.lastIndexOf("/")) : "";
  const stack: string[] = [];
  for (const p of (dir ? `${dir}/${cleanTarget}` : cleanTarget).split("/")) {
    if (!p || p === ".") continue;
    if (p === "..") stack.pop();
    else stack.push(p);
  }
  return stack.join("/");
}

export function relsPathOf(part: string): string {
  const slash = part.lastIndexOf("/");
  return slash < 0 ? `_rels/${part}.rels` : `${part.slice(0, slash)}/_rels/${part.slice(slash + 1)}.rels`;
}

// ------------------------------------------------------------------ 填充与线条

interface GradStop {
  pos: number;
  color: string;
  alpha?: number;
}

function gradStops(gsLst: XmlNode | undefined, ctx: ColorCtx): GradStop[] {
  const out: GradStop[] = [];
  for (const gs of children(gsLst, "gs")) {
    const c = resolveColor(gs, ctx);
    if (c) out.push({ pos: clampNum(defNum(gs.attrs.pos, 0) / 100000, 0, 1), color: c.color, alpha: c.alpha });
  }
  return out.sort((a, b) => a.pos - b.pos);
}

type FillBuilder = (el: XmlNode, ctx: ColorCtx) => SlidesFill | undefined;

const FILL_BY_TAG: Record<string, FillBuilder> = {
  noFill: () => ({ kind: "none" }),
  solidFill: (el, ctx) => {
    const c = resolveColor(el, ctx);
    return c ? { kind: "solid", color: c.color, alpha: c.alpha } : undefined;
  },
  gradFill: (el, ctx) => {
    const lin = child(el, "lin");
    const angle = lin ? (defNum(lin.attrs.ang, 0) / 60000) % 360 : 0;
    return { kind: "grad", angle, stops: gradStops(child(el, "gsLst"), ctx) };
  },
  blipFill: (el, ctx) => {
    const blip = child(el, "blip");
    const rId = blip?.attrs["r:embed"] ?? blip?.attrs["r:link"];
    const rel = rId ? ctx.rels?.get(rId) : undefined;
    if (!rel || rel.external || !ctx.resolvePart) return undefined;
    return { kind: "blip", src: ctx.resolvePart(rel.target) };
  },
  pattFill: (el, ctx) => ({
    kind: "pattern",
    preset: defStr(el.attrs.prst, "pct5"),
    fg: resolveColor(child(el, "fgClr"), ctx)?.color ?? "#000000",
    bg: resolveColor(child(el, "bgClr"), ctx)?.color ?? "#ffffff",
  }),
};

export function parseFillInner(el: XmlNode | undefined, ctx: ColorCtx): SlidesFill | undefined {
  if (!el) return undefined;
  for (const k of el.kids) {
    if (typeof k === "string") continue;
    const fn = FILL_BY_TAG[localName(k.tag)];
    if (!fn) continue;
    const hit = fn(k, ctx);
    if (hit !== undefined) return hit;
  }
  return undefined;
}

function tintFillGradient(
  fill: Extract<SlidesFill, { kind: "grad" }>,
  color: string,
  alpha: number | undefined,
): SlidesFill {
  return {
    kind: "grad",
    angle: fill.angle,
    stops: fill.stops.map((s) => ({ pos: s.pos, color, alpha: alpha ?? s.alpha })),
  };
}

function themeRefLine(idx: number, ctx: ColorCtx): SlidesLine | undefined {
  if (idx <= 0 || !ctx.themeXml) return undefined;
  const item = children(findDeep(ctx.themeXml, "lnStyleLst"))[idx - 1];
  return item ? parseLineProp(item, ctx) : undefined;
}

function themeRefFill(idx: number, ref: XmlNode, ctx: ColorCtx): SlidesFill | undefined {
  const c = resolveColor(ref, ctx);
  if (idx <= 0 || !ctx.themeXml) return c ? { kind: "solid", color: c.color, alpha: c.alpha } : undefined;
  const f = parseFillInnerByList("fillStyleLst", idx, ctx);
  if (!f) return c ? { kind: "solid", color: c.color, alpha: c.alpha } : undefined;
  if (f.kind === "solid" && c) return { ...f, color: c.color, alpha: c.alpha };
  if (f.kind === "grad" && c) return tintFillGradient(f, c.color, c.alpha);
  return f;
}

function parseFillInnerByList(listName: string, idx: number, ctx: ColorCtx): SlidesFill | undefined {
  if (!ctx.themeXml || idx <= 0) return undefined;
  const item = children(findDeep(ctx.themeXml, listName))[idx - 1];
  return item ? parseFillInner(item, ctx) : undefined;
}

export function parseStyleRef(
  sp: XmlNode,
  ctx: ColorCtx,
  refName: "fillRef" | "lnRef",
): { fill?: SlidesFill; line?: SlidesLine } {
  const ref = child(child(sp, "style"), refName);
  if (!ref) return {};
  const idx = defNum(ref.attrs.idx, 0);
  if (refName === "lnRef") return { line: themeRefLine(idx, ctx) };
  return { fill: themeRefFill(idx, ref, ctx) };
}

function lineCaps(ln: XmlNode, out: SlidesLine): void {
  const head = child(ln, "headEnd")?.attrs.type;
  const tail = child(ln, "tailEnd")?.attrs.type;
  if (head && head !== "none") out.headEnd = head;
  if (tail && tail !== "none") out.tailEnd = tail;
}

export function parseLineProp(ln: XmlNode | undefined, ctx: ColorCtx): SlidesLine | undefined {
  if (!ln) return undefined;
  const fill = parseFillInner(ln, ctx);
  const out: SlidesLine = {};
  if (ln.attrs.w !== undefined) out.width = defNum(ln.attrs.w, 9525);
  if (fill?.kind === "none") {
    return out;
  }
  if (fill?.kind === "solid") {
    out.color = fill.color;
    if (fill.alpha !== undefined) out.alpha = fill.alpha;
  }
  const dash = child(ln, "prstDash")?.attrs.val;
  if (dash && dash !== "solid") out.dash = dash;
  lineCaps(ln, out);
  return out;
}

function oneEffect(el: XmlNode, ctx: ColorCtx): SlidesEffect | undefined {
  const t = localName(el.tag);
  if (t !== "outerShdw" && t !== "glow") return undefined;
  const col = resolveColor(el, ctx);
  const dist = defNum(el.attrs.dist, 0);
  const dirRad = (defNum(el.attrs.dir, 0) * Math.PI) / 10800000;
  return {
    kind: t === "glow" ? "glow" : "shadow",
    color: col?.color ?? "#000000",
    alpha: col?.alpha ?? 0.4,
    blur: defNum(el.attrs.blurRad, 0) || undefined,
    dx: dist ? Math.round(dist * Math.cos(dirRad)) : undefined,
    dy: dist ? Math.round(dist * Math.sin(dirRad)) : undefined,
  };
}

export function parseEffects(
  spPr: XmlNode | undefined,
  ctx: ColorCtx,
  themeXml?: XmlNode,
  styleRef?: XmlNode,
): SlidesEffect[] {
  const containers: XmlNode[] = [];
  const effLst = spPr ? child(spPr, "effectLst") : undefined;
  if (effLst) containers.push(effLst);
  const themeRoot = themeXml ?? ctx.themeXml;
  const idx = defNum(child(styleRef, "effectRef")?.attrs.idx, 0);
  if (themeRoot && idx > 0) {
    const item = children(findDeep(themeRoot, "effectStyleLst"))[idx - 1];
    if (item) containers.push(item);
  }
  const out: SlidesEffect[] = [];
  for (const c of containers) {
    for (const el of c.kids) {
      if (typeof el === "string") continue;
      const e = oneEffect(el, ctx);
      if (e) out.push(e);
    }
  }
  return out;
}

// ------------------------------------------------------------------ 富文本与样式继承

export interface DefStyle {
  fontSize?: number;
  fontFamily?: string;
  color?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  align?: SlidesPara["align"];
  bullet?: string | null;
  lineSpacing?: number;
  spaceBefore?: number;
  spaceAfter?: number;
  marL?: number;
  indent?: number;
}

export type TextLevelStyle = DefStyle;

function normAlign(v: string | undefined): SlidesPara["align"] | undefined {
  const map: Record<string, SlidesPara["align"]> = {
    l: "l",
    left: "l",
    start: "l",
    ctr: "ctr",
    center: "ctr",
    r: "r",
    right: "r",
    end: "r",
    just: "just",
    dist: "dist",
  };
  return v ? map[v] : undefined;
}

function spacingPt(node: XmlNode | undefined, kind: "before" | "after"): number | undefined {
  void kind;
  const pts = node ? child(node, "spcPts") : undefined;
  return pts?.attrs.val !== undefined ? defNum(pts.attrs.val, 0) / 100 : undefined;
}

function defFontFromRPr(rPr: XmlNode | undefined, ctx: ColorCtx): Partial<DefStyle> {
  if (!rPr) return {};
  const out: Partial<DefStyle> = {};
  if (rPr.attrs.sz !== undefined) out.fontSize = defNum(rPr.attrs.sz, 1800) / 100;
  if (rPr.attrs.b !== undefined) out.bold = isTrue(rPr.attrs.b);
  if (rPr.attrs.i !== undefined) out.italic = isTrue(rPr.attrs.i);
  if (rPr.attrs.u !== undefined) out.underline = rPr.attrs.u !== "none";
  const latin = child(rPr, "latin")?.attrs.typeface;
  if (latin && !latin.startsWith("+")) out.fontFamily = latin;
  const col = resolveColor(child(rPr, "solidFill"), ctx);
  if (col) out.color = col.color;
  return out;
}

function defParaFromPPr(pPr: XmlNode | undefined, ctx: ColorCtx): DefStyle {
  if (!pPr) return {};
  const out: DefStyle = {};
  const al = normAlign(pPr.attrs.algn);
  if (al) out.align = al;
  if (pPr.attrs.marL !== undefined) out.marL = defNum(pPr.attrs.marL, 0);
  if (pPr.attrs.indent !== undefined) out.indent = defNum(pPr.attrs.indent, 0);
  const spcPct = child(child(pPr, "lnSpc"), "spcPct");
  if (spcPct?.attrs.val !== undefined) out.lineSpacing = defNum(spcPct.attrs.val, 100000) / 100000;
  const sb = spacingPt(child(pPr, "spcBef"), "before");
  if (sb !== undefined) out.spaceBefore = sb;
  const sa = spacingPt(child(pPr, "spcAft"), "after");
  if (sa !== undefined) out.spaceAfter = sa;
  if (child(pPr, "buNone")) out.bullet = null;
  const buChar = child(pPr, "buChar")?.attrs.char;
  if (buChar) out.bullet = buChar;
  const autoType = child(pPr, "buAutoNum")?.attrs.type;
  if (autoType) out.bullet = `auto:${autoType}`;
  return { ...out, ...defFontFromRPr(child(pPr, "defRPr"), ctx) };
}

export function readLevelStyles(node: XmlNode | undefined, ctx: ColorCtx): DefStyle[] {
  const out: DefStyle[] = [];
  if (!node) return out;
  const kids = children(node);
  for (let i = 1; i <= 9; i++) {
    const lv = kids.find((c) => localName(c.tag) === `lvl${i}pPr`);
    out.push(defParaFromPPr(lv, ctx));
  }
  return out;
}

export interface TextParseOpts {
  baseLevels?: TextLevelStyle[];
  defaultFontSize?: number;
  defaultColor?: string;
  defaultFontFamily?: string;
  defaultBullet?: string | null;
  slideIndex?: number;
  hyperlinks?: Map<string, { href?: string; linkPart?: string }>;
}

function mergeStyleLayers(...layers: (DefStyle | undefined)[]): DefStyle {
  const out: DefStyle = {};
  for (const layer of layers) {
    if (!layer) continue;
    for (const [k, v] of Object.entries(layer)) {
      if (v !== undefined) (out as Record<string, unknown>)[k] = v;
    }
  }
  return out;
}

const RUN_SETTERS: { attr: string; apply: (run: SlidesRun, v: string) => void }[] = [
  {
    attr: "b",
    apply: (r, v) => {
      r.bold = isTrue(v) || undefined;
    },
  },
  {
    attr: "i",
    apply: (r, v) => {
      r.italic = isTrue(v) || undefined;
    },
  },
  {
    attr: "u",
    apply: (r, v) => {
      r.underline = v !== "none" || undefined;
    },
  },
  {
    attr: "strike",
    apply: (r, v) => {
      r.strike = v !== "noStrike" || undefined;
    },
  },
  {
    attr: "sz",
    apply: (r, v) => {
      r.fontSize = defNum(v, 1800) / 100;
    },
  },
  {
    attr: "baseline",
    apply: (r, v) => {
      r.baseline = defNum(v, 0) / 1000;
    },
  },
];

function runColors(run: SlidesRun, rPr: XmlNode, ctx: ColorCtx): void {
  const col = resolveColor(child(rPr, "solidFill"), ctx);
  if (col) {
    run.color = col.color;
    if (col.alpha !== undefined) run.alpha = col.alpha;
  }
  const hl = resolveColor(child(rPr, "highlight"), ctx);
  if (hl) run.highlight = hl.color;
  const latin = child(rPr, "latin")?.attrs.typeface ?? child(rPr, "ea")?.attrs.typeface;
  if (latin && !latin.startsWith("+")) run.fontFamily = latin;
}

function runStyleProps(run: SlidesRun, rPr: XmlNode | undefined, ctx: ColorCtx): void {
  if (!rPr) return;
  for (const spec of RUN_SETTERS) {
    const val = rPr.attrs[spec.attr];
    if (val !== undefined) spec.apply(run, val);
  }
  runColors(run, rPr, ctx);
}

function applyRunLink(run: SlidesRun, rPr: XmlNode | undefined, opts: TextParseOpts): void {
  const rId = child(rPr, "hlinkClick")?.attrs["r:id"];
  if (!rId) return;
  const h = opts.hyperlinks?.get(rId);
  if (!h) return;
  if (h.href) run.href = h.href;
  if (h.linkPart) run.linkPart = h.linkPart;
}

function buildOneRun(t: string, rPr: XmlNode | undefined, st: DefStyle, opts: TextParseOpts, ctx: ColorCtx): SlidesRun {
  const run: SlidesRun = { t: t.replace(/\r/g, "\n") };
  run.fontSize = defNum(undefined, 0) || (st.fontSize ?? opts.defaultFontSize ?? 18);
  if (st.bold) run.bold = true;
  if (st.italic) run.italic = true;
  if (st.underline) run.underline = true;
  run.fontFamily = st.fontFamily ?? opts.defaultFontFamily;
  run.color = st.color ?? opts.defaultColor;
  runStyleProps(run, rPr, ctx);
  applyRunLink(run, rPr, opts);
  return run;
}

function collectEndParaDefaults(p: XmlNode, ctx: ColorCtx): DefStyle {
  const end = child(p, "endParaRPr");
  if (!end) return {};
  return defFontFromRPr(end, ctx);
}

function paraBullet(pPr: XmlNode | undefined, merged: DefStyle, opts: TextParseOpts): string | null | undefined {
  if (pPr && child(pPr, "buNone")) return null;
  const ch = child(pPr, "buChar")?.attrs.char;
  if (ch !== undefined) return ch;
  const autoType = child(pPr, "buAutoNum")?.attrs.type;
  if (autoType) return `auto:${autoType}`;
  if (merged.bullet !== undefined) return merged.bullet;
  return opts.defaultBullet;
}

function pushParaChild(para: SlidesPara, k: XmlNode, st: DefStyle, opts: TextParseOpts, ctx: ColorCtx): void {
  const tag = localName(k.tag);
  if (tag === "r") {
    para.runs.push(buildOneRun(textContent(child(k, "t")), child(k, "rPr"), st, opts, ctx));
    return;
  }
  if (tag === "fld") {
    const raw = textContent(child(k, "t"));
    const fallback = raw || String(opts.slideIndex ?? "");
    para.runs.push(buildOneRun(fallback, child(k, "rPr"), st, opts, ctx));
    return;
  }
  if (tag === "br") para.runs.push({ t: "\n", fontSize: st.fontSize ?? opts.defaultFontSize });
}

function copyDefined<S extends object, T extends object>(src: S, dst: T, keys: (keyof S & keyof T)[]): void {
  for (const k of keys) {
    if (src[k] !== undefined) (dst as Record<string, unknown>)[k as string] = src[k];
  }
}

function paraFromNode(p: XmlNode, localLevels: DefStyle[], opts: TextParseOpts, ctx: ColorCtx): SlidesPara {
  const pPr = child(p, "pPr");
  const lvl = clampNum(defNum(pPr?.attrs.lvl, 0), 0, 8);
  const merged = mergeStyleLayers(
    opts.baseLevels?.[lvl],
    localLevels[lvl],
    defParaFromPPr(pPr, ctx),
    collectEndParaDefaults(p, ctx),
  );
  const para: SlidesPara = { level: lvl, runs: [] };
  copyDefined(merged, para, ["align", "marL", "indent", "lineSpacing", "spaceBefore", "spaceAfter"]);
  const bullet = paraBullet(pPr, merged, opts);
  if (bullet !== undefined) para.bullet = bullet;
  const bc = resolveColor(child(pPr, "buClr"), ctx);
  if (bc) para.bulletColor = bc.color;
  if (pPr?.attrs.rtl === "1") para.rtl = true;

  for (const k of p.kids) {
    if (typeof k !== "string") pushParaChild(para, k, merged, opts, ctx);
  }
  if (!para.runs.length) {
    para.runs.push({
      t: "",
      fontSize: merged.fontSize ?? opts.defaultFontSize,
      fontFamily: merged.fontFamily,
      color: merged.color,
    });
  }
  return para;
}

export function parseTextBody(
  txBody: XmlNode | undefined,
  ctx: ColorCtx,
  opts: TextParseOpts = {},
): SlidesTextBody | undefined {
  if (!txBody) return undefined;
  const local = readLevelStyles(child(txBody, "lstStyle"), ctx);
  const paras = children(txBody, "p").map((p) => paraFromNode(p, local, opts, ctx));
  const out: SlidesTextBody = { paras };
  const bodyPr = child(txBody, "bodyPr");
  if (bodyPr) fillBodyPr(out, bodyPr);
  return out;
}

function fillBodyPr(out: SlidesTextBody, bodyPr: XmlNode): void {
  const anchor = bodyPr.attrs.anchor;
  if (anchor === "ctr" || anchor === "b" || anchor === "t") out.anchor = anchor;
  out.wrap = bodyPr.attrs.wrap !== "none";
  if (bodyPr.attrs.vert && bodyPr.attrs.vert !== "horz") out.vert = bodyPr.attrs.vert;
  out.lIns = defNum(bodyPr.attrs.lIns, 91440);
  out.tIns = defNum(bodyPr.attrs.tIns, 45720);
  out.rIns = defNum(bodyPr.attrs.rIns, 91440);
  out.bIns = defNum(bodyPr.attrs.bIns, 45720);
  out.anchorCtr = isTrue(bodyPr.attrs.anchorCtr);
  if (child(bodyPr, "spAutoFit")) out.autofit = "sp";
  else if (child(bodyPr, "normAutofit")) {
    out.autofit = "norm";
    out.normFontScale = defNum(child(bodyPr, "normAutofit")?.attrs.fontScale, 100000) / 100000;
  } else out.autofit = "none";
}

export function bodyPlainText(b: SlidesTextBody | undefined): string {
  if (!b) return "";
  return b.paras
    .map((p) => p.runs.map((r) => r.t).join(""))
    .join("\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function placeholderDefaultBullet(phType: string | undefined, text: string): string | null | undefined {
  if (!text) return null;
  if (phType === "body" || phType === "obj" || phType === "subTitle") return "•";
  return null;
}

export function defaultFontForPh(phType: string | undefined, slideH: number): number {
  const ratio = slideH / 6858000;
  if (phType === "title" || phType === "ctrTitle") return Math.round(32 * ratio);
  if (phType === "subTitle") return Math.round(20 * ratio);
  return Math.round(18 * ratio);
}

export function txStylesForPh(
  masterRoot: XmlNode | undefined,
  phType: string | undefined,
  ctx: ColorCtx,
): DefStyle[] | undefined {
  const txStyles = masterRoot ? child(masterRoot, "txStyles") : undefined;
  if (!txStyles) return undefined;
  let name = "otherStyle";
  if (phType === "title" || phType === "ctrTitle") name = "titleStyle";
  else if (phType === "body" || phType === "subTitle" || phType === "obj") name = "bodyStyle";
  return readLevelStyles(child(txStyles, name), ctx);
}

export { parseGeom, shapeStyleRef, type GeomInfo } from "./ooxml-geom.ts";
