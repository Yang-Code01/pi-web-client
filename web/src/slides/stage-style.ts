/**
 * 舞台渲染的样式辅助（D658）：EMU → base px、填充 CSS/SVG、项目符号（含 `auto:` 自动编号展开）、阴影与虚线。
 */
import type { SlidesFill, SlidesLine, SlidesPara, SlidesTextBody } from "../../../bridge/src/slides/protocol.ts";

/** base 像素与 EMU 的换算：96 DPI 下 1 inch = 914400 EMU = 96 px → 1 px = 9525 EMU。 */
export const EMU_PER_PX = 9525;

export const toBasePx = (emu: number) => emu / EMU_PER_PX;
export const ptToPx = (pt: number) => (pt * 4) / 3;

export function alphaColor(hex: string, alpha = 1): string {
  const h = hex.replace("#", "");
  if (h.length !== 6 || alpha >= 1) return `#${h}`;
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, alpha)).toFixed(3)})`;
}

export function fillToCss(fill: SlidesFill | undefined, mediaUrl?: (key: string) => string): string | undefined {
  if (!fill || fill.kind === "none") return undefined;
  if (fill.kind === "solid") return alphaColor(fill.color, fill.alpha);
  if (fill.kind === "grad") {
    if (!fill.stops.length) return undefined;
    // OOXML 角度：0° 指向右，顺时针；CSS 0° 指向上，所以 +90° 对齐
    const deg = (fill.angle + 90) % 360;
    const stops = fill.stops.map((s) => `${alphaColor(s.color, s.alpha)} ${Math.round(s.pos * 100)}%`).join(", ");
    return `linear-gradient(${deg}deg, ${stops})`;
  }
  if (fill.kind === "blip" && mediaUrl) {
    return `url("${mediaUrl(fill.src).replace(/"/g, "%22")}")`;
  }
  if (fill.kind === "pattern") {
    const fg = encodeURIComponent(fill.fg);
    const bg = encodeURIComponent(fill.bg);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="${bg}"/><circle cx="2" cy="2" r="1" fill="${fg}"/><circle cx="6" cy="6" r="1" fill="${fg}"/></svg>`;
    return `url("data:image/svg+xml;utf8,${svg}")`;
  }
  return undefined;
}

export function dashArrayOf(dash?: string): string {
  switch (dash) {
    case "dash":
      return "8 5";
    case "dashDot":
      return "8 4 2 4";
    case "lgDash":
      return "14 6";
    case "lgDashDot":
      return "14 5 2 5";
    case "sysDash":
      return "4 3";
    case "sysDot":
      return "2 3";
    default:
      return "";
  }
}

export function lineCssBorder(line: SlidesLine | undefined, scale = 1): string | undefined {
  if (!line?.color) return undefined;
  const w = Math.max(0.75, toBasePx(line.width ?? 12700) * scale);
  const style = line.dash !== undefined && line.dash !== "solid" ? "dashed" : "solid";
  return `${w.toFixed(2)}px ${style} ${alphaColor(line.color, line.alpha)}`;
}

export function shadowFilter(
  effects?: { kind: string; color: string; alpha?: number; blur?: number; dx?: number; dy?: number }[],
): string | undefined {
  if (!effects?.length) return undefined;
  const parts = effects.slice(0, 2).map((e) => {
    const dx = toBasePx(e.dx ?? 38100);
    const dy = toBasePx(e.dy ?? 38100);
    const blur = toBasePx(e.blur ?? 40000);
    return `drop-shadow(${dx.toFixed(1)}px ${dy.toFixed(1)}px ${blur.toFixed(1)}px ${alphaColor(e.color, e.alpha ?? 0.35)})`;
  });
  return parts.join(" ");
}

const ROMAN = [
  "",
  "I",
  "II",
  "III",
  "IV",
  "V",
  "VI",
  "VII",
  "VIII",
  "IX",
  "X",
  "XI",
  "XII",
  "XIII",
  "XIV",
  "XV",
  "XVI",
  "XVII",
  "XVIII",
  "XIX",
  "XX",
];

function toAlpha(n: number, upper: boolean): string {
  let s = "";
  let x = Math.max(1, n);
  while (x > 0) {
    const r = (x - 1) % 26;
    s = String.fromCharCode((upper ? 65 : 97) + r) + s;
    x = Math.floor((x - 1) / 26);
  }
  return s;
}

export function autoNumLabel(kind: string, index: number): string {
  switch (kind) {
    case "arabicPeriod":
      return `${index}.`;
    case "arabicParenR":
      return `${index})`;
    case "arabicParenBoth":
      return `(${index})`;
    case "romanUcPeriod":
      return `${ROMAN[index] ?? index}.`;
    case "romanLcPeriod":
      return `${(ROMAN[index] ?? "").toLowerCase() || index}.`;
    case "alphaUcPeriod":
      return `${toAlpha(index, true)}.`;
    case "alphaLcPeriod":
      return `${toAlpha(index, false)}.`;
    case "alphaLcParenBoth":
      return `(${toAlpha(index, false)})`;
    case "alphaLcParenR":
      return `${toAlpha(index, false)})`;
    case "circleNumPlain":
      return `${index})`;
    case "circleNumDBPlain":
      return `（${index}）`;
    default:
      return `${index}.`;
  }
}

export interface RenderParaItem {
  para: SlidesPara;
  /** 段首显示的项目符号（已经展开自动编号）。 */
  bulletText: string | null;
}

/** 把 `SlidesTextBody` 展开成段落视图模型：处理 `auto:xxx` 自动编号跨段递增、同级重置。 */
export function expandParas(body: SlidesTextBody | undefined): RenderParaItem[] {
  if (!body?.paras.length) return [];
  const out: RenderParaItem[] = [];
  const counters = new Map<number, number>();
  for (const p of body.paras) {
    const lvl = p.level ?? 0;
    let bulletText: string | null = p.bullet ?? null;
    if (typeof bulletText === "string" && bulletText.startsWith("auto:")) {
      for (const k of [...counters.keys()]) if (k > lvl) counters.delete(k);
      const next = (counters.get(lvl) ?? 0) + 1;
      counters.set(lvl, next);
      bulletText = autoNumLabel(bulletText.slice(5), next);
    } else if (bulletText === null || bulletText === "") {
      for (const k of [...counters.keys()]) if (k >= lvl) counters.delete(k);
    }
    out.push({ para: p, bulletText });
  }
  return out;
}
