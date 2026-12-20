/** 笔记面板的本地记忆：兼容读取旧 `notes.memory`（kind/view/sel）并扩展为 v2 导航/密度/排序/抽屉状态。 */
import type { NotesLayout } from "../types.ts";
import type { NotesDensity, NotesNavKey, NotesSort } from "./model.ts";

/** 保留旧导出名以防别处引用。 */
export type NotesView = "active" | "archived" | "trash" | "failures";

export interface NotesMemory {
  nav: NotesNavKey;
  sel: string | null;
  sort: NotesSort;
  density: NotesDensity;
  infoOpen: boolean;
  expanded: Record<string, boolean>;
}

const LAYOUT_KEY: Record<keyof NotesLayout, string> = { nav: "notes.nav", list: "notes.list" };
const MEMORY_KEY = "notes.memory";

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

export function writeLayout(layout: NotesLayout): void {
  try {
    localStorage.setItem(LAYOUT_KEY.nav, layout.nav);
    localStorage.setItem(LAYOUT_KEY.list, layout.list);
  } catch {
    /* 存不了就按默认来 */
  }
}

export function readMemory(): NotesMemory {
  const fallback: NotesMemory = {
    nav: "all",
    sel: null,
    sort: "updated",
    density: "card",
    infoOpen: false,
    expanded: { bug: true },
  };
  try {
    const raw = localStorage.getItem(MEMORY_KEY);
    if (!raw) return fallback;
    const v = JSON.parse(raw) as Record<string, unknown>;
    let nav: NotesNavKey = fallback.nav;
    if (typeof v.nav === "string") nav = v.nav as NotesNavKey;
    else if (v.view === "archived" || v.view === "trash" || v.view === "failures") nav = v.view;
    else if (typeof v.kind === "string") nav = `folder:${v.kind}`;
    const sort: NotesSort = v.sort === "created" || v.sort === "title" ? v.sort : "updated";
    const density: NotesDensity = v.density === "compact" ? "compact" : "card";
    const expanded =
      v.expanded && typeof v.expanded === "object" ? (v.expanded as Record<string, boolean>) : { bug: true };
    return {
      nav,
      sel: typeof v.sel === "string" ? v.sel : null,
      sort,
      density,
      infoOpen: Boolean(v.infoOpen),
      expanded,
    };
  } catch {
    return fallback;
  }
}

export function writeMemory(memory: NotesMemory): void {
  try {
    localStorage.setItem(MEMORY_KEY, JSON.stringify(memory));
  } catch {
    /* 存不了就按默认来 */
  }
}
