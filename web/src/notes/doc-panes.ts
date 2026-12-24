/** 编辑区的两个块：固定头（标题 + 格式工具栏）与滚动区（正文 + 附件，空态也在里面）。 */
import { createEl as el } from "../chat.ts";
import { tr } from "../i18n/index.ts";

export interface DocPanesHandlers {
  onTitleInput(value: string): void;
  onTitleEnter(): void;
}

export interface DocPanes {
  fixedEl: HTMLElement;
  titleEl: HTMLInputElement;
  toolbarEl: HTMLElement;
  scrollEl: HTMLElement;
  emptyEl: HTMLElement;
  bodyHost: HTMLElement;
  attachEl: HTMLElement;
  innerEl: HTMLElement;
}

export function buildDocPanes(h: DocPanesHandlers): DocPanes {
  // 固定头：标题 + 格式工具栏，不跟着正文滚。
  const fixedEl = el("div", "nc-doc-fixed");
  const fixedInner = el("div", "nc-doc-inner");
  const titleEl = el("input", "nc-title");
  titleEl.placeholder = tr("无标题笔记");
  titleEl.oninput = () => h.onTitleInput(titleEl.value);
  titleEl.onkeydown = (ev) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      h.onTitleEnter();
    }
  };
  const toolbarEl = el("div", "nc-toolbar");
  fixedInner.append(titleEl, toolbarEl);
  fixedEl.append(fixedInner);

  // 滚动区：只有正文与附件区滚动。
  const scrollEl = el("div", "nc-doc-scroll");
  const emptyEl = el("div", "nc-empty", tr("选择一篇笔记，或点击右上角「新建笔记」"));
  const innerEl = el("div", "nc-doc-inner");
  const bodyHost = el("div", "nc-body");
  bodyHost.setAttribute("aria-label", tr("正文"));
  bodyHost.dataset.ph = tr("输入 / 插入待办、提示块、折叠块或图片；截图直接粘进来");
  const attachEl = el("div", "nc-attach");
  innerEl.append(bodyHost, attachEl);
  scrollEl.append(emptyEl, innerEl);

  return { fixedEl, titleEl, toolbarEl, scrollEl, emptyEl, bodyHost, attachEl, innerEl };
}
