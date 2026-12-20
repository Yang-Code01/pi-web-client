/** 按需展开的右侧信息抽屉：元数据、待办进度、内网通来源、独立存储路径与快捷导出。 */
import { createEl as el } from "../chat.ts";
import { tr } from "../i18n/index.ts";
import type { Note, NoteFolder } from "../types.ts";
import { findFolder, formatStamp, noteFolderId, noteTodoCount, noteWordCount, statusLabel } from "./model.ts";

export interface InfoDrawerActions {
  copyMarkdown: () => void;
  exportHtml: () => void;
}

export function renderInfoDrawer(
  container: HTMLElement,
  note: Note | null,
  folders: NoteFolder[],
  actions: InfoDrawerActions,
): void {
  if (!note) {
    container.replaceChildren(el("div", "nc-info-empty", tr("选择一篇笔记查看详情")));
    return;
  }
  const scroll = el("div", "nc-info-scroll");
  const folder = findFolder(folders, noteFolderId(note));
  const todos = noteTodoCount(note);
  const words = noteWordCount(note);

  const metaGroup = el("div", "nc-info-group");
  metaGroup.append(el("div", "nc-info-title", tr("属性")));
  const kv = el("div", "nc-info-kv");
  const addKv = (k: string, v: string): void => {
    kv.append(el("span", "nc-info-k", k), el("span", "nc-info-v", v));
  };
  addKv(tr("文件夹"), folder.name);
  addKv(tr("任务状态"), statusLabel(note.status));
  addKv(tr("字数"), tr("{p1} 字", { p1: words }));
  addKv(tr("待办进度"), todos.total ? `${todos.done} / ${todos.total}` : tr("无待办"));
  addKv(tr("创建于"), note.createdAt ? formatStamp(note.createdAt) : "—");
  addKv(tr("改动于"), note.updatedAt ? formatStamp(note.updatedAt) : "—");
  metaGroup.append(kv);
  scroll.append(metaGroup);

  if (note.origin) {
    const originGroup = el("div", "nc-info-group");
    originGroup.append(el("div", "nc-info-title", tr("来源（只读）")));
    const card = el("div", "nc-origin-card");
    const who = note.origin.nickname || note.origin.hostname || note.origin.nodeId.slice(0, 8);
    card.append(
      el("strong", "", tr("来自内网通 · {p1}", { p1: who })),
      el("span", "nc-origin-sub", `${note.origin.hostname} · ${formatStamp(note.origin.at)}`),
    );
    originGroup.append(card);
    scroll.append(originGroup);
  }

  if (note.id) {
    const pathGroup = el("div", "nc-info-group");
    pathGroup.append(el("div", "nc-info-title", tr("独立存储路径")));
    const box = el("div", "nc-info-path");
    const count = note.assets ? note.assets.length : note.shots.length;
    box.textContent = `notes/items/${note.id}/\n├── meta.json\n├── body.html\n└── assets/ (${count})`;
    pathGroup.append(box, el("div", "nc-info-hint", tr("每篇笔记独立落盘，Agent 可直接按路径读取。")));
    scroll.append(pathGroup);
  }

  const expGroup = el("div", "nc-info-group");
  expGroup.append(el("div", "nc-info-title", tr("导出")));
  const mdBtn = el("button", "btn sm", tr("复制 Markdown"));
  mdBtn.type = "button";
  mdBtn.onclick = () => actions.copyMarkdown();
  const htmlBtn = el("button", "btn sm", tr("下载单篇 HTML"));
  htmlBtn.type = "button";
  htmlBtn.onclick = () => actions.exportHtml();
  expGroup.append(mdBtn, htmlBtn);
  scroll.append(expGroup);

  container.replaceChildren(scroll);
}
