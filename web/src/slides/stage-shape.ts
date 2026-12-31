/**
 * 单形状 DOM 组装（D658）：按 `kind` 分派到矢量 SVG / 图片 / 表格 / 矢量图表，
 * 文本 body 叠加在上层；空占位提示框只在编辑视图显示，放映时不画。
 */
import { icon, type IconName } from "../icons.ts";
import { tr } from "../i18n/index.ts";
import { alphaColor, fillToCss, lineCssBorder, toBasePx } from "./stage-style.ts";
import { buildVectorLayer } from "./stage-svg.ts";
import { renderTextBody, type TextEnv } from "./stage-text.ts";
import { renderVectorChart } from "./stage-chart.ts";
import type { SlidesShape, SlidesTableCell } from "../../../bridge/src/slides/protocol.ts";

export interface ShapeRenderEnv extends TextEnv {
  showPrompts: boolean;
  mediaUrl: (key: string) => string;
  hiddenSpids?: Set<string>;
}

function applyBoxStyle(el: HTMLElement, sh: SlidesShape): void {
  el.style.position = "absolute";
  el.style.left = `${toBasePx(sh.x).toFixed(2)}px`;
  el.style.top = `${toBasePx(sh.y).toFixed(2)}px`;
  el.style.width = `${Math.max(1, toBasePx(sh.w)).toFixed(2)}px`;
  el.style.height = `${Math.max(1, toBasePx(sh.h)).toFixed(2)}px`;
  const tf: string[] = [];
  if (sh.rot) tf.push(`rotate(${sh.rot}deg)`);
  if (sh.flipH) tf.push("scaleX(-1)");
  if (sh.flipV) tf.push("scaleY(-1)");
  if (tf.length) {
    el.style.transform = tf.join(" ");
    el.style.transformOrigin = "50% 50%";
  }
  el.dataset.sid = sh.id;
}

function renderPicture(box: HTMLElement, sh: SlidesShape, env: ShapeRenderEnv): void {
  const holder = document.createElement("div");
  holder.style.position = "absolute";
  holder.style.inset = "0";
  holder.style.overflow = "hidden";
  const img = document.createElement("img");
  img.alt = sh.name || "";
  img.draggable = false;
  img.src = env.mediaUrl(sh.src ?? "");
  const c = sh.crop;
  if (c && (c.l || c.t || c.r || c.b)) {
    const visW = Math.max(0.05, 1 - c.l - c.r);
    const visH = Math.max(0.05, 1 - c.t - c.b);
    img.style.position = "absolute";
    img.style.width = `${(100 / visW).toFixed(2)}%`;
    img.style.height = `${(100 / visH).toFixed(2)}%`;
    img.style.left = `${((-c.l / visW) * 100).toFixed(2)}%`;
    img.style.top = `${((-c.t / visH) * 100).toFixed(2)}%`;
    img.style.maxWidth = "none";
  } else {
    img.style.width = "100%";
    img.style.height = "100%";
    img.style.objectFit = "fill";
  }
  holder.append(img);
  const lb = lineCssBorder(sh.line);
  if (lb) holder.style.border = lb;
  box.append(holder);
}

function renderPlaceholderCard(box: HTMLElement, sh: SlidesShape): void {
  const card = document.createElement("div");
  card.className = "stg-gph";
  const icName: IconName =
    sh.graphicKind === "chart"
      ? "pie"
      : sh.graphicKind === "media"
        ? "monitor"
        : sh.graphicKind === "diagram"
          ? "branch"
          : "box";
  card.append(icon(icName, { size: 24 }));
  const label = document.createElement("span");
  label.textContent = sh.graphicLabel ?? tr("图形对象");
  card.append(label);
  card.title = tr("{p1}（{p2}：站内预览为近似卡片，可切到「纸面对照」或用本机程序查看原排版）", {
    p1: sh.name,
    p2: sh.graphicLabel ?? tr("图形对象"),
  });
  if (sh.fill?.kind === "solid") card.style.backgroundColor = alphaColor(sh.fill.color, 0.12);
  box.append(card);
}

function cellSpans(cell: SlidesTableCell, td: HTMLTableCellElement): void {
  if (cell.gridSpan && cell.gridSpan > 1) td.colSpan = cell.gridSpan;
  if (cell.rowSpan && cell.rowSpan > 1) td.rowSpan = cell.rowSpan;
}

function renderTable(box: HTMLElement, tbl: NonNullable<SlidesShape["table"]>, env: ShapeRenderEnv): void {
  const table = document.createElement("table");
  table.style.cssText = "width:100%;height:100%;border-collapse:collapse;table-layout:fixed";
  const totalW = tbl.cols.reduce((a, b) => a + b, 0) || 1;
  const cg = document.createElement("colgroup");
  for (const cw of tbl.cols) {
    const col = document.createElement("col");
    col.style.width = `${((cw / totalW) * 100).toFixed(2)}%`;
    cg.append(col);
  }
  table.append(cg);
  const tbody = document.createElement("tbody");
  const totalH = tbl.rows.reduce((a, r) => a + r.h, 0) || 1;
  for (const row of tbl.rows) {
    const tr = document.createElement("tr");
    tr.style.height = `${((row.h / totalH) * 100).toFixed(2)}%`;
    for (const cell of row.cells) {
      if (cell.covered) continue;
      const td = document.createElement("td");
      cellSpans(cell, td);
      td.style.cssText = "border:1px solid #d1d5db;padding:4px 6px;position:relative;overflow:hidden";
      td.style.verticalAlign = cell.text.anchor === "ctr" ? "middle" : cell.text.anchor === "b" ? "bottom" : "top";
      const bg = fillToCss(cell.fill, env.mediaUrl);
      if (bg) td.style.background = bg;
      renderTextBody(td, cell.text, env);
      tr.append(td);
    }
    tbody.append(tr);
  }
  table.append(tbody);
  box.append(table);
}

function applyShapeFillBg(box: HTMLElement, sh: SlidesShape, env: ShapeRenderEnv): void {
  if (sh.fill?.kind === "pattern" || sh.fill?.kind === "blip") {
    const bg = fillToCss(sh.fill, env.mediaUrl);
    if (bg) box.style.backgroundImage = bg;
    if (sh.fill?.kind === "blip") box.style.backgroundSize = "100% 100%";
  }
}

function renderFallbackLine(box: HTMLElement, sh: SlidesShape): void {
  box.style.borderTop = lineCssBorder(sh.line) ?? "1px solid #7f7f7f";
}

function renderPicOrShape(box: HTMLElement, sh: SlidesShape, env: ShapeRenderEnv): void {
  if (sh.kind === "table" && sh.table) {
    renderTable(box, sh.table, env);
    return;
  }
  if (sh.kind === "pic" && sh.src) {
    renderPicture(box, sh, env);
    return;
  }
  if (sh.kind === "graphic" && sh.chart) {
    renderVectorChart(box, sh.chart);
    return;
  }
  if (sh.kind === "graphic") {
    renderPlaceholderCard(box, sh);
    if (sh.text) renderTextBody(box, sh.text, env);
    return;
  }
  const vec = buildVectorLayer(sh);
  if (vec) box.append(vec);
  else if (sh.kind === "line" || sh.geom === "line") renderFallbackLine(box, sh);
  applyShapeFillBg(box, sh, env);
  if (sh.text) renderTextBody(box, sh.text, env);
}

function attachShapeClick(box: HTMLElement, sh: SlidesShape, env: ShapeRenderEnv): void {
  if (!sh.href && !sh.linkPart && !sh.action) return;
  box.style.cursor = "pointer";
  box.addEventListener("click", (ev) => {
    const target = ev.target as HTMLElement | null;
    if (target?.closest("[data-run-link]")) return;
    ev.stopPropagation();
    env.onOpenLink?.({ href: sh.href, linkPart: sh.linkPart, action: sh.action });
  });
}

export function renderShapeNode(sh: SlidesShape, env: ShapeRenderEnv): HTMLElement | null {
  if (sh.hidden) return null;
  if (env.hiddenSpids?.has(sh.id)) return null;

  const box = document.createElement("div");
  box.className = `stg-sh stg-sh-${sh.kind}`;
  applyBoxStyle(box, sh);

  if (sh.emptyPlaceholder) {
    if (!env.showPrompts) return null;
    if (["sldNum", "dt", "ftr"].includes(sh.phType ?? "") && sh.text) {
      renderTextBody(box, sh.text, env);
      return box;
    }
    box.classList.add("stg-ph-empty");
    box.textContent = sh.placeholderText ?? "";
    return box;
  }

  renderPicOrShape(box, sh, env);
  attachShapeClick(box, sh, env);
  return box;
}
