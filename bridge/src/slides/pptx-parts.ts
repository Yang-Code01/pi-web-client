/**
 * PPTX 页面非形状属性：背景、切换（CT_SlideTransition）、动画（p:timing）、备注、批注与主题。
 */
import {
  aNum,
  child,
  children,
  findAllDeep,
  findDeep,
  isTrue,
  localName,
  textContent,
  type XmlNode,
} from "./xmltree.ts";
import { coalesce, defNum, defStr } from "./coerce.ts";
import { parseFillInner, resolveColor, resolvePartPath, type ColorCtx, type RelInfo } from "./ooxml-common.ts";
import type {
  SlidesAnimGroup,
  SlidesAnimTarget,
  SlidesBg,
  SlidesComment,
  SlidesSlideSummary,
  SlidesTheme,
  SlidesTransition,
} from "./protocol.ts";

/** 背景：`p:bgPr` 直接填充，或 `p:bgRef` 索引引用主题的 `bgFillStyleLst`。 */
function bgRefFill(bgRef: XmlNode, ctx: ColorCtx): SlidesBg | undefined {
  const idx = defNum(bgRef.attrs.idx, 0);
  const refColor = resolveColor(bgRef, ctx);
  if (ctx.themeXml) {
    const lst = findDeep(ctx.themeXml, "bgFillStyleLst");
    const item = lst ? children(lst)[idx === 0 ? 0 : idx - 1] : undefined;
    const f = item ? parseFillInner(item, ctx) : undefined;
    if (f) {
      if (f.kind === "solid" && refColor)
        return { fill: { ...f, color: refColor.color, alpha: refColor.alpha }, refIdx: idx };
      return { fill: f, refIdx: idx };
    }
  }
  return refColor ? { fill: { kind: "solid", color: refColor.color, alpha: refColor.alpha }, refIdx: idx } : undefined;
}

export function parseBg(parent: XmlNode | undefined, ctx: ColorCtx): SlidesBg | undefined {
  if (!parent) return undefined;
  const bg = child(parent, "bg") ?? (parent.tag.endsWith("bg") ? parent : undefined);
  if (!bg) return undefined;
  const bgPr = child(bg, "bgPr");
  if (bgPr) {
    const fill = parseFillInner(bgPr, ctx);
    return fill ? { fill } : undefined;
  }
  const bgRef = child(bg, "bgRef");
  return bgRef ? bgRefFill(bgRef, ctx) : undefined;
}

const TRANSITION_TAGS = new Set([
  "blinds",
  "checker",
  "circle",
  "dissolve",
  "fade",
  "push",
  "wipe",
  "split",
  "strips",
  "cut",
  "newsflash",
  "random",
  "randomBar",
  "cover",
  "uncover",
  "box",
  "fly",
  "flash",
  "conveyor",
  "cube",
  "doors",
  "flip",
  "gallery",
  "morph",
  "none",
]);

function transitionDurationMs(tr: XmlNode): number | undefined {
  const spdMs: Record<string, number> = { slow: 1000, fast: 350, med: 600 };
  const base = tr.attrs.spd ? spdMs[tr.attrs.spd] : undefined;
  const p14 = Object.entries(tr.attrs).find(([k]) => k.endsWith(":dur"))?.[1];
  if (p14 !== undefined && Number.isFinite(Number(p14))) return Number(p14);
  return base;
}

export function parseTransition(sldRoot: XmlNode): SlidesTransition {
  const tr = child(sldRoot, "transition");
  if (!tr) return { kind: "none", advClick: true };
  let kind = "fade";
  let dir: string | undefined;
  for (const k of tr.kids) {
    if (typeof k === "string") continue;
    const tag = localName(k.tag);
    if (TRANSITION_TAGS.has(tag) || tag === "prstTrans") {
      kind = tag === "prstTrans" ? defStr(k.attrs.prst, "fade") : tag;
      dir = k.attrs.dir || k.attrs.orient || k.attrs.side;
      break;
    }
  }
  const advTm =
    tr.attrs.advTm !== undefined && Number.isFinite(Number(tr.attrs.advTm)) ? Number(tr.attrs.advTm) : undefined;
  const snd = child(tr, "sndAc") ?? child(tr, "sndTgt");
  return {
    kind,
    dir,
    spd: tr.attrs.spd,
    durMs: transitionDurationMs(tr),
    advClick: isTrue(tr.attrs.advClick, true),
    advTm,
    sound: Boolean(snd),
  };
}

/** p:timing 里按交互序列（click 的 mainSeq 点击步、withPrev/afterPrev 并列步）分组。 */
function animTriggerOf(cTn: XmlNode): SlidesAnimGroup["trigger"] {
  const cond = children(child(cTn, "stCondLst"), "cond")[0];
  if (cond && child(cond, "tnLst")) return "withPrev";
  if (cond?.attrs.delay !== undefined) return "afterPrev";
  return "click";
}

function animGroupFromCtn(cTn: XmlNode, seen: Set<string>): SlidesAnimGroup | undefined {
  if (cTn.attrs.presetClass === undefined) return undefined;
  const targets: SlidesAnimTarget[] = [];
  const spids = new Set<string>();
  collectSpids(cTn, spids);
  let durMs: number | undefined;
  for (const sub of findAllDeep(cTn, "cTn")) {
    if (sub.attrs.dur && Number(sub.attrs.dur) > 0) {
      durMs = Number(sub.attrs.dur);
      break;
    }
  }
  const conds = findAllDeep(cTn, "cond");
  const delayCond = conds.find((c) => c.attrs.delay !== undefined && c.attrs.delay !== "indefinite");
  const delayMs = delayCond ? Number(delayCond.attrs.delay) : 0;
  for (const spid of spids) {
    const key = `${spid}:${cTn.attrs.presetClass}:${cTn.attrs.presetID ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    targets.push({
      spid,
      presetClass: Number(cTn.attrs.presetClass),
      presetId: cTn.attrs.presetID !== undefined ? Number(cTn.attrs.presetID) : undefined,
      presetSubtype: cTn.attrs.presetSubtype !== undefined ? Number(cTn.attrs.presetSubtype) : undefined,
      delayMs: delayMs || undefined,
      durMs,
    });
  }
  if (!targets.length) return undefined;
  return { trigger: animTriggerOf(cTn), targets };
}

export function parseAnimGroups(sldRoot: XmlNode): SlidesAnimGroup[] {
  const timing = child(sldRoot, "timing");
  if (!timing) return [];
  const out: SlidesAnimGroup[] = [];
  const seen = new Set<string>();
  for (const par of findAllDeep(timing, "par")) {
    const cTn = child(par, "cTn");
    const g = cTn ? animGroupFromCtn(cTn, seen) : undefined;
    if (g) out.push(g);
    if (out.length >= 500) break;
  }
  return out;
}

function collectSpids(n: XmlNode | undefined, into: Set<string>, budget = { n: 200 }): void {
  if (!n || budget.n <= 0) return;
  budget.n--;
  for (const k of n.kids) {
    if (typeof k === "string") continue;
    if (k.tag.endsWith("spTgt") && k.attrs.spid) into.add(k.attrs.spid);
    collectSpids(k, into, budget);
  }
}

export function notesTextFromXml(root: XmlNode): string {
  const out: string[] = [];
  for (const sp of findAllDeep(root, "sp")) {
    const nv = child(sp, "nvSpPr");
    const ph = nv ? findDeep(child(nv, "nvPr"), "ph") : undefined;
    const t = ph?.attrs.type;
    if (t === "body" || (!t && !ph)) {
      const txBody = child(sp, "txBody");
      if (!txBody) continue;
      const paras = children(txBody, "p").map((p) =>
        children(p)
          .filter((c) => c.tag.endsWith("r") || c.tag.endsWith("fld"))
          .map((r) => textContent(child(r, "t")))
          .join(""),
      );
      const s = paras.join("\n").trim();
      if (s && s !== "*" && !/^\d+$/.test(s)) out.push(s);
    }
  }
  return out.join("\n\n");
}

export function parseComments(roots: XmlNode[], authorMap: Map<number, string>): SlidesComment[] {
  const out: SlidesComment[] = [];
  for (const root of roots) {
    for (const cm of findAllDeep(root, "cm")) {
      const pos = cm.kids.find((k) => typeof k !== "string" && k.tag.endsWith("pos"));
      const x = pos && typeof pos !== "string" ? aNum(pos, "x") : undefined;
      const y = pos && typeof pos !== "string" ? aNum(pos, "y") : undefined;
      out.push({
        author: authorMap.get(Number(cm.attrs.authorId ?? -1)) ?? "批注者",
        text: textContent(child(cm, "text")).trim(),
        dt: cm.attrs.dt,
        x,
        y,
      });
    }
    // 旧式 p:cm 同级 text / pos
    for (const c of children(root)) {
      if (c.tag.endsWith("cm") && !out.some((o) => o.text === textContent(child(c, "text")).trim())) {
        out.push({
          author: authorMap.get(Number(c.attrs.authorId ?? -1)) ?? "批注者",
          text: textContent(child(c, "text")).trim(),
          dt: c.attrs.dt,
        });
      }
    }
  }
  return out;
}

export function parseAuthors(xml: string | undefined): Map<number, string> {
  const map = new Map<number, string>();
  if (!xml) return map;
  return parseAuthorsImpl(xml);
}

import { parseXml } from "./xmltree.ts";
function parseAuthorsImpl(xml: string): Map<number, string> {
  const map = new Map<number, string>();
  const root = parseXml(xml);
  for (const el of findAllDeep(root, "cmAuthor")) {
    map.set(Number(el.attrs.id), el.attrs.name || "批注者");
  }
  return map;
}

const THEME_SLOTS = [
  "dk1",
  "lt1",
  "dk2",
  "lt2",
  "accent1",
  "accent2",
  "accent3",
  "accent4",
  "accent5",
  "accent6",
  "hlink",
  "folHlink",
];

function fillThemeColors(root: XmlNode, colors: Record<string, string>): string | undefined {
  const scheme = findDeep(root, "clrScheme");
  for (const slot of THEME_SLOTS) {
    const el = scheme ? child(scheme, slot) : undefined;
    const c = el ? resolveColor(el, { theme: { name: "", colors: {}, fonts: {} } }) : undefined;
    if (c) colors[slot] = c.color;
  }
  return scheme?.attrs.name;
}

function fillDefaultColors(colors: Record<string, string>): void {
  colors.dk1 ??= "#000000";
  colors.lt1 ??= "#ffffff";
  colors.dk2 ??= "#44546a";
  colors.lt2 ??= "#e7e6e6";
  const fallbacks = ["#4472c4", "#ed7d31", "#a5a5a5", "#ffc000", "#5b9bd5", "#70ad47"];
  for (let i = 1; i <= 6; i++) colors[`accent${i}`] ??= fallbacks[i - 1];
  colors.hlink ??= "#0563c1";
  colors.folHlink ??= "#954f72";
}

export function parseTheme(themeXml: string | Uint8Array | undefined, fallbackName = "Office 主题"): SlidesTheme {
  const colors: Record<string, string> = {};
  const fonts: { major?: string; minor?: string } = {};
  let name = fallbackName;
  if (themeXml) {
    const root = parseXml(themeXml);
    name = coalesce(root.attrs.name, children(root)[0]?.attrs.name) ?? fallbackName;
    name = fillThemeColors(root, colors) ?? name;
    const fScheme = findDeep(root, "fontScheme");
    fonts.major = child(child(fScheme, "majorFont"), "latin")?.attrs.typeface;
    fonts.minor = child(child(fScheme, "minorFont"), "latin")?.attrs.typeface;
  }
  fillDefaultColors(colors);
  return { name, colors, fonts };
}

export interface ParsedSections {
  id: string;
  name: string;
  slideIds: number[];
}

export function parseSections(root: XmlNode): ParsedSections[] {
  const out: ParsedSections[] = [];
  const lists = findAllDeep(root, "sectionLst");
  for (const lst of lists) {
    for (const sec of children(lst, "section")) {
      const slideIds = children(child(sec, "sldIdLst"), "sldId").map((s) => Number(s.attrs.id || 0));
      out.push({ id: sec.attrs.id ?? `sec-${out.length}`, name: sec.attrs.name ?? "节", slideIds });
    }
  }
  return out;
}

export function hyperlinkMapFromRels(
  rels: Map<string, RelInfo>,
  fromPart: string,
  resolve: (t: string) => string,
  partToIndex?: Map<string, number>,
): Map<string, { href?: string; linkPart?: string }> {
  const out = new Map<string, { href?: string; linkPart?: string }>();
  for (const [id, rel] of rels) {
    if (rel.type === "hyperlink" && rel.external) {
      out.set(id, { href: rel.target });
    } else if (rel.type === "slide") {
      const part = rel.target.startsWith("/") ? rel.target.slice(1) : resolvePartPath(fromPart, rel.target);
      const item: { href?: string; linkPart?: string } = { linkPart: part };
      if (partToIndex?.has(part)) item.linkPart = part;
      void resolve;
      out.set(id, item);
    } else if (rel.target.startsWith("#") && partToIndex) {
      const m = /slide(\d+)\.xml/.exec(rel.target);
      if (m) out.set(id, { linkPart: partToIndex.has(rel.target) ? rel.target : `ppt/slides/slide${m[1]}.xml` });
    }
  }
  return out;
}

/** 由完整幻灯片生成左栏大纲（标题 + 正文段，按段级别）。 */
export function outlineOfShapes(
  shapes: { id: string; phType?: string; text?: { paras: { level?: number; runs: { t: string }[] }[] } }[],
): SlidesSlideSummary["outline"] {
  const out: SlidesSlideSummary["outline"] = [];
  for (const s of shapes) {
    if (!s.text) continue;
    const isTitle = s.phType === "title" || s.phType === "ctrTitle";
    const isBody = s.phType === "body" || s.phType === "subTitle" || s.phType === "obj" || !s.phType;
    if (!isTitle && !isBody) continue;
    for (const p of s.text.paras) {
      const t = p.runs
        .map((r) => r.t)
        .join("")
        .trim();
      if (!t) continue;
      out.push({ text: t, level: isTitle ? 0 : Math.min(9, (p.level ?? 0) + 1), shapeId: s.id });
    }
  }
  return out;
}
