/**
 * 笔记块编辑器的扩展块工具：待办清单、Callout 提示块、折叠块、代码块与内嵌图片。
 *
 * 存盘格式保持极简语义 HTML（见 `rich.ts` 白名单）：
 * - 待办：`<ul data-type="task-list"><li data-checked="false">…</li></ul>`
 * - 提示：`<aside data-callout="info|warn|danger">…</aside>`
 * - 折叠：`<details open="open"><summary>…</summary><p>…</p></details>`
 * - 图片：`<figure data-asset-id="..."><img src="/api/notes/asset?note=...&id=..." alt="..."><figcaption>…</figcaption></figure>`
 */
import { tr } from "../i18n/index.ts";
import { escapeHtml } from "./rich.ts";
import type { IconName } from "../icons.ts";

export interface SlashCommand {
  id: string;
  keywords: string;
  icon: IconName;
  label: string;
  hint: string;
  html: () => string;
}

export function todoListHtml(text = ""): string {
  return `<ul data-type="task-list"><li data-checked="false">${escapeHtml(text)}<br></li></ul><p><br></p>`;
}

export function calloutHtml(tone: "info" | "warn" | "danger" = "info", text = ""): string {
  const body = text ? escapeHtml(text) : tr("在这里写下重点结论或注意事项");
  return `<aside data-callout="${tone}"><p>${body}</p></aside><p><br></p>`;
}

export function detailsHtml(title = ""): string {
  const sum = title ? escapeHtml(title) : tr("折叠标题");
  return `<details open="open"><summary>${sum}</summary><p>${tr("在这里收纳补充说明或长日志…")}</p></details><p><br></p>`;
}

export function codeBlockHtml(lang = "ts"): string {
  return `<pre><code class="language-${lang}">\n</code></pre><p><br></p>`;
}

export function inlineImageHtml(opts: { noteId: string; assetId: string; name: string }): string {
  const src = `/api/notes/asset?note=${encodeURIComponent(opts.noteId)}&id=${encodeURIComponent(opts.assetId)}`;
  const alt = escapeHtml(opts.name);
  return `<figure data-asset-id="${escapeHtml(opts.assetId)}"><img src="${src}" alt="${alt}" data-asset-id="${escapeHtml(opts.assetId)}"><figcaption>${alt}</figcaption></figure><p><br></p>`;
}

export function slashCommands(): SlashCommand[] {
  return [
    {
      id: "h2",
      keywords: "h2 heading title",
      icon: "book",
      label: tr("二级标题"),
      hint: tr("章节小标题"),
      html: () => `<h2>${tr("小标题")}</h2><p><br></p>`,
    },
    {
      id: "todo",
      keywords: "todo task check checkbox",
      icon: "checklist",
      label: tr("待办事项"),
      hint: tr("可勾选的任务清单"),
      html: () => todoListHtml(),
    },
    {
      id: "callout",
      keywords: "callout info warn alert tip",
      icon: "alert",
      label: tr("提示块 Callout"),
      hint: tr("突出显示重要信息，点击左侧切换级别"),
      html: () => calloutHtml("info"),
    },
    {
      id: "details",
      keywords: "details toggle collapse fold",
      icon: "chevron",
      label: tr("折叠块"),
      hint: tr("收纳长日志或补充细节"),
      html: () => detailsHtml(),
    },
    {
      id: "code",
      keywords: "code pre snippet",
      icon: "file",
      label: tr("代码块"),
      hint: tr("等宽代码段（整行 ``` 也行）"),
      html: () => codeBlockHtml("ts"),
    },
    {
      id: "quote",
      keywords: "quote blockquote",
      icon: "bubble",
      label: tr("引用"),
      hint: tr("摘录或要点说明"),
      html: () => `<blockquote><p>${tr("引用内容…")}</p></blockquote><p><br></p>`,
    },
    {
      id: "table",
      keywords: "table grid",
      icon: "table",
      label: tr("表格"),
      hint: tr("两列对比表"),
      html: () =>
        `<table><tbody><tr><th>${tr("列 1")}</th><th>${tr("列 2")}</th></tr><tr><td></td><td></td></tr></tbody></table><p><br></p>`,
    },
    {
      id: "hr",
      keywords: "hr line divider",
      icon: "lozenge",
      label: tr("分隔线"),
      hint: tr("分隔不同段落"),
      html: () => `<hr><p><br></p>`,
    },
  ];
}

/**
 * 代理点击编辑器里的块控件：
 * - 点击 `<li data-checked>` 左侧复选框区域（前 24px）切换勾选状态；
 * - 点击 `<aside data-callout>` 左侧图标区域（前 28px）循环切换 info / warn / danger。
 * 返回 true 表示已处理并修改了正文。
 */
export function handleBlockClick(ev: MouseEvent, body: HTMLElement): boolean {
  if (body.contentEditable === "false") return false;
  const target = ev.target;
  if (!(target instanceof HTMLElement)) return false;

  const taskLi = target.closest<HTMLElement>('ul[data-type="task-list"] > li');
  if (taskLi && body.contains(taskLi)) {
    const rect = taskLi.getBoundingClientRect();
    if (ev.clientX - rect.left <= 28) {
      ev.preventDefault();
      taskLi.dataset.checked = taskLi.dataset.checked === "true" ? "false" : "true";
      return true;
    }
  }

  const callout = target.closest<HTMLElement>("aside[data-callout]");
  if (callout && body.contains(callout) && target === callout) {
    const rect = callout.getBoundingClientRect();
    if (ev.clientX - rect.left <= 34) {
      const tones = ["info", "warn", "danger"] as const;
      const cur = (callout.dataset.callout ?? "info") as (typeof tones)[number];
      callout.dataset.callout = tones[(tones.indexOf(cur) + 1) % tones.length];
      return true;
    }
  }

  return false;
}

function activeTaskItem(body: HTMLElement): HTMLElement | null {
  const sel = window.getSelection();
  if (!sel?.rangeCount) return null;
  const node = sel.anchorNode;
  const el = node instanceof HTMLElement ? node : node?.parentElement;
  const li = el?.closest<HTMLElement>('ul[data-type="task-list"] > li') ?? null;
  return li && body.contains(li) ? li : null;
}

/** 在待办列表里按 Enter 自动续一项带 `data-checked="false"` 的 `<li>`。 */
export function handleTaskEnter(ev: KeyboardEvent, body: HTMLElement): boolean {
  if (ev.key !== "Enter" || ev.shiftKey || ev.isComposing) return false;
  const li = activeTaskItem(body);
  if (!li) return false;
  ev.preventDefault();
  if (!(li.textContent ?? "").trim()) {
    const p = document.createElement("p");
    p.append(document.createElement("br"));
    const ul = li.parentElement;
    ul?.after(p);
    li.remove();
    if (ul && !ul.children.length) ul.remove();
    placeCaret(p);
    return true;
  }
  const next = document.createElement("li");
  next.dataset.checked = "false";
  next.append(document.createElement("br"));
  li.after(next);
  placeCaret(next);
  return true;
}

function placeCaret(el: Element): void {
  const r = document.createRange();
  r.selectNodeContents(el);
  r.collapse(true);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(r);
}

/** 行首 `[ ] ` / `- [ ] ` / `[x] ` 触发待办清单替换。 */
export function tryConvertTaskBlock(
  block: HTMLElement,
  text: string,
  caret: number,
  dropPrefix: (b: Element, count: number) => void,
): boolean {
  const m = /^(?:-\s)?\[([\sxX]?)\]\s/.exec(text.slice(0, caret));
  if (m?.[0].length !== caret) return false;
  const ul = document.createElement("ul");
  ul.dataset.type = "task-list";
  const li = document.createElement("li");
  li.dataset.checked = m[1]?.toLowerCase() === "x" ? "true" : "false";
  dropPrefix(block, m[0].length);
  while (block.firstChild) li.append(block.firstChild);
  if (!li.firstChild) li.append(document.createElement("br"));
  ul.append(li);
  block.replaceWith(ul);
  placeCaret(li);
  return true;
}

/** 仅在空行或空白后敲 `/` 时允许弹出斜杠命令菜单。 */
export function canOpenSlashAt(text: string, caret: number): boolean {
  if (caret < 1 || text[caret - 1] !== "/") return false;
  return caret < 2 || /\s/.test(text[caret - 2]);
}

/** 绑定拖入文件上传到正文。 */
export function bindDropFiles(body: HTMLElement, onFiles: ((files: File[]) => void) | null): void {
  if (!onFiles) return;
  body.addEventListener("dragover", (ev) => {
    if (ev.dataTransfer?.types.includes("Files")) ev.preventDefault();
  });
  body.addEventListener("drop", (ev) => {
    if (body.contentEditable === "false") return;
    const files = [...(ev.dataTransfer?.files ?? [])];
    if (!files.length) return;
    ev.preventDefault();
    ev.stopPropagation();
    onFiles(files);
  });
}
