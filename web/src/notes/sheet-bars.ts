/** 编辑区的两条辅助条：只读提示横幅，以及面板底栏（保存提示 / 字数 / 清空垃圾箱）。 */
import { createEl as el } from "../chat.ts";
import { tr } from "../i18n/index.ts";
import { icon } from "../icons.ts";

export function makeReadonlyBanner(onRestore: () => void): { el: HTMLElement; textEl: HTMLElement } {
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

export interface NotesHeadBarRefs {
  el: HTMLElement;
  listToggle: HTMLButtonElement;
  badgeEl: HTMLElement;
  countEl: HTMLElement;
  maxBtn: HTMLButtonElement;
}

/** 笔记窗口顶栏：列表开关、标题徽标、搜索框、新建/模板、最大化、关闭。 */
export function buildNotesHeadBar(handlers: {
  searchWrap: HTMLElement;
  onToggleList(): void;
  onNew(): void;
  onTemplate(anchor: HTMLElement): void;
  onToggleMax(): void;
  onClose(): void;
  onMaxDblclick(head: HTMLElement): void;
  makeMaxButton(run: () => void): HTMLButtonElement;
}): NotesHeadBarRefs {
  const head = el("div", "sheet-head notes-head");
  const listToggle = el("button", "icon-btn notes-list-toggle");
  listToggle.type = "button";
  listToggle.append(icon("sidebar", { size: 15 }));
  listToggle.setAttribute("aria-controls", "notes-list");
  listToggle.onclick = () => handlers.onToggleList();

  const title = el("div", "notes-head-title");
  title.append(icon("notebook", { size: 15 }), el("span", "", tr("笔记")));
  const badgeEl = el("span", "notes-head-badge", "");
  const countEl = el("span", "notes-head-sub", "");

  const split = el("div", "nc-new-split");
  const nb = el("button", "btn primary nc-new-main");
  nb.type = "button";
  nb.append(icon("plus", { size: 13 }), el("span", "", tr("新建笔记")));
  nb.onclick = () => handlers.onNew();
  const caret = el("button", "btn primary nc-new-caret");
  caret.type = "button";
  caret.title = tr("从模板新建");
  caret.append(icon("chevron", { size: 12 }));
  caret.onclick = () => handlers.onTemplate(caret);
  split.append(nb, caret);

  const maxBtn = handlers.makeMaxButton(() => handlers.onToggleMax());
  const closeBtn = el("button", "icon-btn");
  closeBtn.type = "button";
  closeBtn.title = tr("关闭");
  closeBtn.setAttribute("aria-label", tr("关闭"));
  closeBtn.append(icon("close", { size: 15 }));
  closeBtn.onclick = () => handlers.onClose();

  head.append(listToggle, title, badgeEl, countEl, el("div", "grow"), handlers.searchWrap, split, maxBtn, closeBtn);
  handlers.onMaxDblclick(head);
  return { el: head, listToggle, badgeEl, countEl, maxBtn };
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
