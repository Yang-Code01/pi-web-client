/**
 * 富文本渲染：把 `SlidesTextBody` 画成可缩放的段落 + run DOM（字号按 pt 折算，外层纸张 transform 缩放）。
 */
import { alphaColor, expandParas, ptToPx, toBasePx } from "./stage-style.ts";
import type { SlidesPara, SlidesRun, SlidesTextBody } from "../../../bridge/src/slides/protocol.ts";

export interface TextEnv {
  onOpenLink?: (target: {
    href?: string;
    linkPart?: string;
    slideIndex?: number;
    action?: import("../../../bridge/src/slides/protocol.ts").SlidesShape["action"];
  }) => void;
}

const ALIGN_CSS: Record<string, string> = { l: "left", ctr: "center", r: "right", just: "justify", dist: "justify" };

function applyBodyBoxStyle(inner: HTMLElement, body: SlidesTextBody): void {
  inner.className = "stg-txt";
  inner.style.position = "absolute";
  inner.style.inset = "0";
  inner.style.display = "flex";
  inner.style.flexDirection = "column";
  inner.style.justifyContent = body.anchor === "ctr" ? "center" : body.anchor === "b" ? "flex-end" : "flex-start";
  inner.style.paddingLeft = `${toBasePx(body.lIns ?? 91440)}px`;
  inner.style.paddingRight = `${toBasePx(body.rIns ?? 91440)}px`;
  inner.style.paddingTop = `${toBasePx(body.tIns ?? 45720)}px`;
  inner.style.paddingBottom = `${toBasePx(body.bIns ?? 45720)}px`;
  if (body.wrap === false) inner.style.whiteSpace = "nowrap";
  if (body.vert === "eaVert" || body.vert === "vert") inner.style.writingMode = "vertical-rl";
  else if (body.vert === "vert270") inner.style.writingMode = "vertical-lr";
}

function runDecoration(r: SlidesRun): string {
  const parts: string[] = [];
  if (r.underline) parts.push("underline");
  if (r.strike) parts.push("line-through");
  return parts.join(" ");
}

function applyRunFont(span: HTMLElement, r: SlidesRun, normScale: number): void {
  span.style.fontSize = `${(ptToPx(r.fontSize ?? 18) * normScale).toFixed(2)}px`;
  if (r.bold) span.style.fontWeight = "700";
  if (r.italic) span.style.fontStyle = "italic";
  const deco = runDecoration(r);
  if (deco) span.style.textDecoration = deco;
  if (r.color) span.style.color = alphaColor(r.color, r.alpha);
  if (r.highlight) span.style.backgroundColor = r.highlight;
  if (r.fontFamily) span.style.fontFamily = `"${r.fontFamily}", var(--sans)`;
}

function makeRunEl(r: SlidesRun, normScale: number, env: TextEnv): HTMLElement {
  const base = r.baseline ?? 0;
  const tag = base > 0 ? "sup" : base < 0 ? "sub" : "span";
  const span = document.createElement(tag);
  span.textContent = r.t;
  applyRunFont(span, r, normScale);
  span.style.whiteSpace = "pre-wrap";
  if (r.baseline) span.style.verticalAlign = base > 0 ? "super" : "sub";
  if (r.href || r.linkPart || r.linkSlideIndex !== undefined) {
    span.dataset.runLink = "1";
    span.style.cursor = "pointer";
    if (!r.color) span.style.color = "#0563c1";
    span.style.textDecoration = span.style.textDecoration || "underline";
    span.addEventListener("click", (ev) => {
      ev.stopPropagation();
      env.onOpenLink?.({ href: r.href, linkPart: r.linkPart, slideIndex: r.linkSlideIndex });
    });
  }
  return span;
}

function applyParaBoxStyle(p: HTMLElement, para: SlidesPara, normScale: number): void {
  p.className = "stg-p";
  p.style.textAlign = ALIGN_CSS[para.align ?? ""] || "left";
  if (para.lineSpacing && para.lineSpacing > 0.2) p.style.lineHeight = String(para.lineSpacing);
  if (para.spaceBefore) p.style.marginTop = `${(para.spaceBefore * normScale).toFixed(1)}pt`;
  if (para.spaceAfter) p.style.marginBottom = `${(para.spaceAfter * normScale).toFixed(1)}pt`;
  const lvl = para.level ?? 0;
  const marLpx = para.marL !== undefined ? toBasePx(para.marL) : lvl > 0 ? lvl * 24 : 0;
  if (marLpx) p.style.marginLeft = `${marLpx}px`;
  if (para.indent) p.style.textIndent = `${toBasePx(para.indent)}px`;
}

export function renderTextBody(box: HTMLElement, body: SlidesTextBody, env: TextEnv): void {
  const paras = expandParas(body);
  if (!paras.length) return;
  const inner = document.createElement("div");
  applyBodyBoxStyle(inner, body);
  const normScale = body.normFontScale && body.normFontScale > 0 && body.normFontScale < 1 ? body.normFontScale : 1;

  for (const { para, bulletText } of paras) {
    const p = document.createElement("div");
    applyParaBoxStyle(p, para, normScale);

    if (bulletText) {
      const b = document.createElement("span");
      b.className = "stg-bullet";
      b.textContent = `${bulletText}\u00A0`;
      if (para.bulletColor) b.style.color = para.bulletColor;
      p.append(b);
    }
    for (const r of para.runs) {
      if (!r.t && para.runs.length > 1) continue;
      p.append(makeRunEl(r, normScale, env));
    }
    inner.append(p);
  }
  box.append(inner);
}
