/**
 * 实物片段（#875）：贴一段代码并标出要看的那几行，或者一张「标签 - 值」表。
 *
 * 三条硬约束：
 * - **长代码截断而不是撑高**：一条回答里贴三百行代码，后面的问答就没人翻得到了。
 *   只铺前 `LIMITS.instanceLines` 行，末尾说清还有几行没显示；被截掉那几行的批注也照抄出来，不丢。
 * - **长行在代码块里横滚，不把整张图撑破**：代码不该自动换行（换行会把缩进弄乱），
 *   所以横滚只发生在代码这一格里面 —— 外面那层永远不横向溢出。
 * - **批注不跟着代码横滚**：批注写在代码下面、按行号点名（「第 3 行：…」）。挂在行尾的话，
 *   一行长代码就能把批注推到屏幕外面去，用户要横滚才读得到「为什么」。
 */
import { tr } from "../../i18n/index.ts";
import { el } from "../dom.ts";
import type { Block } from "../stream.ts";
import type { Instance } from "../validate.ts";
import { LIMITS, readInstance } from "../validate.ts";
import { drawFigure } from "./shared.ts";

/** 一段代码：行号 + 原文（要标的那几行加底色）。 */
function codeEl(value: Instance): HTMLElement {
  const block = el("div", "lp-inst");
  if (value.lang) block.append(el("p", "lp-inst-lang", value.lang));
  const marked = new Set(value.marks.map((mark) => mark.line));
  const shown = value.code.slice(0, LIMITS.instanceLines);
  const lines = el("div", "lp-inst-code");
  for (const [i, line] of shown.entries()) {
    const no = i + 1;
    const row = el("div", "lp-inst-line");
    if (marked.has(no)) row.dataset.marked = "1";
    row.append(el("span", "lp-inst-no", String(no)));
    row.append(el("span", "lp-inst-src", line));
    lines.append(row);
  }
  block.append(lines);

  const hidden = value.code.length - shown.length;
  if (hidden > 0) block.append(el("p", "lp-inst-more", tr("还有 {n} 行没显示", { n: hidden })));
  // 批注：没被截掉的写在代码下面，被截掉的那几行也照抄（代码不铺了，话不能丢）。
  for (const mark of value.marks) {
    const line = el("p", "lp-inst-note");
    line.append(el("span", "lp-inst-note-at", tr("第 {n} 行", { n: mark.line })));
    line.append(el("span", "lp-inst-note-text", mark.note));
    block.append(line);
  }
  return block;
}

/** 一张「标签 - 值」表。 */
function rowsEl(value: Instance): HTMLElement {
  const table = el("table", "lp-kv");
  const body = el("tbody");
  for (const row of value.rows) {
    const line = el("tr");
    const label = el("th", "lp-kv-label", row.label);
    label.scope = "row";
    line.append(label, el("td", "lp-kv-value", row.value));
    body.append(line);
  }
  table.append(body);
  const wrap = el("div", "lp-kv-wrap");
  wrap.append(table);
  return wrap;
}

function paintInstance(value: Instance, fig: HTMLElement): void {
  fig.append(value.code.length ? codeEl(value) : rowsEl(value));
}

/** `{"t":"view","kind":"instance","code":…,"lang":…,"marks":[{line,note}]}` 或 `rows:[{label,value}]`。 */
export function drawInstance(block: Block, live = false): HTMLElement | null {
  return drawFigure(block, readInstance(block), live, "lp-instance", paintInstance);
}
