/**
 * 顶栏那颗「笔记」按钮的徽标（从 `app.ts` 搬出来，D498 的行数棘轮）。
 *
 * 图标由瓢虫换成 `notebook`；红点只统计「未归档、未删除且状态为 pending」的任务，
 * 普通无状态笔记与已归档/垃圾箱里的旧记录不计入。
 */
import { createEl as el } from "./chat.ts";
import { icon } from "./icons.ts";
import { tr } from "./i18n/index.ts";
import type { Note, NoteFolder } from "./types.ts";

export function parseNotesFrame(raw: unknown): { notes?: Note[]; folders?: NoteFolder[] } {
  const m = raw as { notes?: Note[]; folders?: NoteFolder[]; noteFolders?: NoteFolder[] };
  const f = m.folders ?? m.noteFolders;
  return { notes: Array.isArray(m.notes) ? m.notes : undefined, folders: Array.isArray(f) ? f : undefined };
}

export function paintNotesBadge(btn: HTMLElement | undefined, notes: Note[]): void {
  if (!btn) return;
  const count = notes.filter((n) => n.status === "pending" && !n.archivedAt && !n.deletedAt).length;
  const noteGlyph = el("span", "notes-glyph");
  noteGlyph.append(icon("notebook", { size: 15 }));
  btn.replaceChildren(noteGlyph);
  btn.classList.toggle("has-pending", count > 0);
  btn.title = count ? tr("笔记：{p1} 条待处理任务（Ctrl+Shift+B）", { p1: count }) : tr("笔记（Ctrl+Shift+B）");
}
