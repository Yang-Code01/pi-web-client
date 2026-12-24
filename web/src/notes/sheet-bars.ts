/** 编辑区的两条辅助条：只读提示横幅，以及面板底栏（保存提示 / 字数 / 清空垃圾箱）。 */
import { createEl as el } from "../chat.ts";
import { tr } from "../i18n/index.ts";
import { icon } from "../icons.ts";

export function buildReadonlyBanner(onRestore: () => void): { el: HTMLElement; textEl: HTMLElement } {
  const bar = el("div", "nc-readonly");
  bar.hidden = true;
  bar.append(icon("alert", { size: 14 }));
  const textEl = el("span", "grow", "");
  const restore = el("button", "btn sm", tr("恢复"));
  restore.type = "button";
  restore.onclick = onRestore;
  bar.append(textEl, restore);
  return { el: bar, textEl };
}

export interface FootBar {
  el: HTMLElement;
  hintEl: HTMLElement;
  statsEl: HTMLElement;
  clear: HTMLButtonElement;
}

export function buildFootBar(onPurge: () => void): FootBar {
  const foot = el("div", "sheet-foot notes-foot");
  const hintEl = el("span", "notes-hint", tr("已保存 · 独立文件"));
  const statsEl = el("span", "notes-stats", "");
  const clear = el("button", "btn danger sm", tr("清空垃圾箱"));
  clear.type = "button";
  clear.onclick = onPurge;
  foot.append(hintEl, statsEl, el("div", "grow"), clear);
  return { el: foot, hintEl, statsEl, clear };
}
