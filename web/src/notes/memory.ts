import type { NoteKind, NotesLayout } from "../types.ts";

/** 左栏在看哪一堆：在列表里 / 归档 / 垃圾箱 / AI 出错记录（只读，不算笔记）。 */
export type NotesView = "active" | "archived" | "trash" | "failures";

export interface NotesMemory {
  kind: NoteKind;
  view: NotesView;
  sel: string | null;
}

const LAYOUT_KEY: Record<keyof NotesLayout, string> = { nav: "notes.nav", list: "notes.list" };
const MEMORY_KEY = "notes.memory";
const VIEWS: NotesView[] = ["active", "archived", "trash", "failures"];

export function readLayout(): NotesLayout {
  const read = (key: string, ok: string[], fallback: string): string => {
    try {
      const value = localStorage.getItem(key);
      return value && ok.includes(value) ? value : fallback;
    } catch {
      return fallback;
    }
  };
  return {
    nav: read(LAYOUT_KEY.nav, ["open", "rail"], "open") as NotesLayout["nav"],
    list: read(LAYOUT_KEY.list, ["open", "closed"], "open") as NotesLayout["list"],
  };
}

/** 保存布局；记住了就记住了，隐私模式下写不进去也不是错。 */
export function writeLayout(layout: NotesLayout): void {
  try {
    localStorage.setItem(LAYOUT_KEY.nav, layout.nav);
    localStorage.setItem(LAYOUT_KEY.list, layout.list);
  } catch {
    /* 存不了就按默认来 */
  }
}

/** 面板上次的样子（#510）：分区、去向、选中的记录。 */
export function readMemory(kinds: readonly string[]): NotesMemory {
  const fallback: NotesMemory = { kind: "bug", view: "active", sel: null };
  try {
    const raw = localStorage.getItem(MEMORY_KEY);
    if (!raw) return fallback;
    const v = JSON.parse(raw) as Partial<Record<keyof NotesMemory, unknown>>;
    const kind = kinds.includes(String(v.kind)) ? (v.kind as NoteKind) : fallback.kind;
    const view = VIEWS.find((x) => x === v.view) ?? fallback.view;
    return { kind, view, sel: typeof v.sel === "string" ? v.sel : null };
  } catch {
    return fallback;
  }
}

/** 记住面板的样子；隐私模式下写不进去也不是错。 */
export function writeMemory(memory: NotesMemory): void {
  try {
    localStorage.setItem(MEMORY_KEY, JSON.stringify(memory));
  } catch {
    /* 存不了就按默认来 */
  }
}
