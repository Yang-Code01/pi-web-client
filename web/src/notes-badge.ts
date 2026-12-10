/**
 * 顶栏那颗「记录」按钮的徽标（从 `app.ts` 搬出来，D498 的行数棘轮）。
 *
 * 它只有一个状态：有没有待处理的记录。顶栏只要图标 —— 小字「bug N」会把这一行挤得没地方，
 * 计数放 title 里（这条取舍原样保留）。
 */
import { createEl as el } from "./chat.ts";
import { icon } from "./icons.ts";
import { tr } from "./i18n/index.ts";
import type { Note } from "./types.ts";

export function paintNotesBadge(btn: HTMLElement | undefined, notes: Note[]): void {
  if (!btn) return;
  const count = notes.filter((n) => n.status === "pending").length;
  const noteGlyph = el("span", "notes-glyph");
  noteGlyph.append(icon("bug", { size: 15 }));
  btn.replaceChildren(noteGlyph);
  btn.classList.toggle("has-pending", count > 0);
  btn.title = count
    ? tr("记录：{p1} 条待处理（Ctrl+Shift+B）", { p1: count })
    : tr("记录 bug / 变更 / 想法 / 杂事（Ctrl+Shift+B）");
}
