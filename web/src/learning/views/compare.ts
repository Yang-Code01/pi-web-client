/**
 * 对比（#875）：几样东西 × 几个方面。
 *
 * 用真 `<table>`（`table-layout: fixed`）：读屏拿到的是表格的行列关系，窄窗里单元格换行而不是把表撑宽
 * —— 「三样东西比四个方面」是这一种图唯一有价值的语义，画成三条并排的卡片就把「哪个方面对哪个」
 * 弄丢了。
 */
import { el } from "../dom.ts";
import type { Block } from "../stream.ts";
import type { Compare } from "../validate.ts";
import { readCompare } from "../validate.ts";
import { drawFigure } from "./shared.ts";

function paintCompare(value: Compare, fig: HTMLElement): void {
  const table = el("table", "lp-cmp");
  const head = el("thead");
  const headRow = el("tr");
  // 左上角那格是空的：它上面是「方面」，右面是每样东西的名字。
  const corner = el("th", "lp-cmp-corner");
  corner.scope = "col";
  headRow.append(corner);
  for (const item of value.items) {
    const cell = el("th", "lp-cmp-name", item.name);
    cell.scope = "col";
    headRow.append(cell);
  }
  head.append(headRow);

  const body = el("tbody");
  for (const row of value.rows) {
    const tr = el("tr");
    const aspect = el("th", "lp-cmp-aspect", row.aspect);
    aspect.scope = "row";
    tr.append(aspect);
    for (const cell of row.values) tr.append(el("td", "lp-cmp-value", cell));
    body.append(tr);
  }
  table.append(head, body);
  const wrap = el("div", "lp-cmp-wrap");
  wrap.append(table);
  fig.append(wrap);
  if (value.bottom) fig.append(el("p", "lp-cmp-bottom", value.bottom));
}

/** `{"t":"view","kind":"compare","items":[{name}],"rows":[{aspect,values}],"bottom"}` → 一个 `<figure>`。 */
export function drawCompare(block: Block, live = false): HTMLElement | null {
  return drawFigure(block, readCompare(block), live, "lp-compare", paintCompare);
}
