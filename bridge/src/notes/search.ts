/** 笔记检索：基于标题、标签、纯文本正文（按 updatedAt 缓存）做多维过滤。 */
import { listNotes } from "./store.ts";
import { stripHtmlText, type Note, type NoteStatus } from "./types.ts";

export interface NoteSearchQuery {
  q?: string;
  folderId?: string;
  tag?: string;
  status?: NoteStatus | "all";
  view?: "active" | "archived" | "trash" | "all";
}

const textCache = new Map<string, { at: number; text: string }>();

function bodyText(note: Note): string {
  const hit = textCache.get(note.id);
  if (hit?.at === note.updatedAt) return hit.text;
  const text = stripHtmlText(note.body).toLowerCase();
  textCache.set(note.id, { at: note.updatedAt, text });
  return text;
}

function matchView(note: Note, view: NoteSearchQuery["view"]): boolean {
  if (view === "archived") return Boolean(note.archivedAt && !note.deletedAt);
  if (view === "trash") return Boolean(note.deletedAt);
  if (view === "all") return !note.deletedAt;
  return !note.archivedAt && !note.deletedAt;
}

export function searchNotes(query: NoteSearchQuery): Note[] {
  const rawQ = (query.q ?? "").trim().toLowerCase();
  const tagQ = rawQ.startsWith("#") ? rawQ.slice(1) : "";
  const wantTag = (query.tag ?? "").trim().replace(/^#+/, "").toLowerCase();
  return listNotes().filter((n) => {
    if (!matchView(n, query.view ?? "active")) return false;
    if (query.folderId && n.folderId !== query.folderId) return false;
    if (query.status && query.status !== "all" && n.status !== query.status) return false;
    if (wantTag && !n.tags.some((t) => t.toLowerCase() === wantTag)) return false;
    if (!rawQ) return true;
    if (tagQ) return n.tags.some((t) => t.toLowerCase().includes(tagQ));
    return (
      n.title.toLowerCase().includes(rawQ) ||
      n.tags.some((t) => t.toLowerCase().includes(rawQ)) ||
      bodyText(n).includes(rawQ)
    );
  });
}
