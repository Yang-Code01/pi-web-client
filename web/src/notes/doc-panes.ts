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
  searchHintEl: HTMLElement;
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
  titleEl.oninput = (ev) => {
    // 组字中的拼音是输入法还没上屏的中间态：别写进笔记，也别起自动保存。
    if ((ev as InputEvent).isComposing) return;
    h.onTitleInput(titleEl.value);
  };
  // Chrome 上屏的最后一个 input 仍带着 isComposing=true，之后只有 compositionend，
  // 不在 compositionend 补一次，选完候选的最后那个字会进不了模型。
  // 记下组字前的值：Esc 取消组字后值没变，别再多发一次保存。
  let composeBase = titleEl.value;
  titleEl.addEventListener("compositionstart", () => {
    composeBase = titleEl.value;
  });
  titleEl.addEventListener("compositionend", () => {
    if (titleEl.value !== composeBase) h.onTitleInput(titleEl.value);
  });
  titleEl.onkeydown = (ev) => {
    // 输入法组字期间的回车（选候选）归输入法，不能抢来当「下到正文」。
    if (ev.isComposing || ev.keyCode === 229) return;
    if (ev.key === "Enter") {
      ev.preventDefault();
      h.onTitleEnter();
    }
  };
  const toolbarEl = el("div", "nc-toolbar");
  const searchHintEl = el("div", "nc-search-hint");
  searchHintEl.hidden = true;
  fixedInner.append(titleEl, toolbarEl, searchHintEl);
  fixedEl.append(fixedInner);

  // 滚动区：只有正文与附件区滚动。
  const scrollEl = el("div", "nc-doc-scroll");
  const emptyEl = el("div", "nc-empty", tr("选择一篇笔记，或点击右上角「新建笔记」"));
  const innerEl = el("div", "nc-doc-inner");
  const bodyHost = el("div", "nc-body");
  bodyHost.setAttribute("aria-label", tr("正文"));
  const attachEl = el("div", "nc-attach");
  innerEl.append(bodyHost, attachEl);
  scrollEl.append(emptyEl, innerEl);

  return { fixedEl, titleEl, toolbarEl, searchHintEl, scrollEl, emptyEl, bodyHost, attachEl, innerEl };
}
