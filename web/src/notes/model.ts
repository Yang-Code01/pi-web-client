/** 笔记系统前端纯模型函数：文件夹树、筛选、搜索、标签统计、Markdown 导出。 */
import { tr } from "../i18n/index.ts";
import type { IconName } from "../icons.ts";
import type { FolderIcon, Note, NoteFolder, NoteKind, NoteStatus } from "../types.ts";
import { countTodos, plainText, richToMarkdown } from "./rich.ts";

export type NotesNavKey = "all" | "pinned" | "pending" | "archived" | "trash" | "failures" | `folder:${string}`;
export type NotesSeg = "all" | "pending" | "done" | "none" | "dropped";
export type NotesSort = "updated" | "created" | "title";
export type NotesDensity = "card" | "compact";

export const INBOX_ID = "inbox";

export function folderIconName(ic: FolderIcon | undefined): IconName {
  if (ic === "inbox") return "inbox";
  if (ic === "bug") return "bug";
  if (ic === "sparkle") return "sparkle";
  if (ic === "book") return "book";
  if (ic === "code") return "fileCode";
  if (ic === "change") return "lozenge";
  if (ic === "checklist") return "checklist";
  return "folder";
}

export function fallbackFolders(): NoteFolder[] {
  const now = 0;
  return [
    { id: "inbox", parentId: null, name: tr("收件箱"), icon: "inbox", order: 0, createdAt: now, updatedAt: now },
    { id: "bug", parentId: null, name: tr("Bug 追踪"), icon: "bug", order: 1, createdAt: now, updatedAt: now },
    { id: "change", parentId: null, name: tr("变更记录"), icon: "change", order: 2, createdAt: now, updatedAt: now },
    { id: "idea", parentId: null, name: tr("灵感随笔"), icon: "sparkle", order: 3, createdAt: now, updatedAt: now },
    { id: "chore", parentId: null, name: tr("杂项与资料"), icon: "book", order: 4, createdAt: now, updatedAt: now },
  ];
}

export function noteFolderId(note: Partial<Note>): string {
  return note.folderId ?? note.kind ?? INBOX_ID;
}

export function folderIdToKind(folderId: string): NoteKind {
  if (folderId === "bug" || folderId.startsWith("bug")) return "bug";
  if (folderId === "change") return "change";
  if (folderId === "idea") return "idea";
  return "chore";
}

export function findFolder(folders: NoteFolder[], id: string): NoteFolder {
  return folders.find((f) => f.id === id) ?? folders[0] ?? fallbackFolders()[0];
}

export function folderSubtreeIds(folders: NoteFolder[], rootId: string): Set<string> {
  const ids = new Set<string>([rootId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const f of folders) {
      if (f.parentId && ids.has(f.parentId) && !ids.has(f.id)) {
        ids.add(f.id);
        changed = true;
      }
    }
  }
  return ids;
}

export function activeNotesOf(notes: Note[]): Note[] {
  return notes.filter((n) => !n.archivedAt && !n.deletedAt);
}

export function collectTags(notes: Note[]): { tag: string; count: number }[] {
  const map = new Map<string, number>();
  for (const n of activeNotesOf(notes)) {
    for (const t of n.tags ?? []) {
      map.set(t, (map.get(t) ?? 0) + 1);
    }
  }
  return Array.from(map.entries())
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, "zh-CN"));
}

const summaryCache = new Map<string, { at: number; text: string }>();

export function noteSummary(note: Partial<Note>): string {
  if (note.id && note.updatedAt) {
    const hit = summaryCache.get(note.id);
    if (hit?.at === note.updatedAt) return hit.text;
  }
  const text = plainText(note.body ?? "");
  if (note.id && note.updatedAt) summaryCache.set(note.id, { at: note.updatedAt, text });
  return text;
}

export function noteWordCount(note: Partial<Note>): number {
  return noteSummary(note).replace(/\s+/g, "").length;
}

export function noteTodoCount(note: Partial<Note>): { done: number; total: number } {
  if (typeof note.body === "string") return countTodos(note.body);
  return { done: note.todoDone ?? 0, total: note.todoTotal ?? 0 };
}

/** 搜索查询解析：空串 / #标签子串 / 空格分隔的多个小写关键词（OR）。 */
export type NoteQuery = { kind: "empty" } | { kind: "tag"; tagNeedle: string } | { kind: "terms"; terms: string[] };

export interface TextSpan {
  start: number;
  end: number;
}

export function parseNoteQuery(rawQ: string): NoteQuery {
  const q = rawQ.trim();
  if (!q) return { kind: "empty" };
  if (q.startsWith("#")) {
    const tagNeedle = q.slice(1).trim().toLowerCase();
    return tagNeedle ? { kind: "tag", tagNeedle } : { kind: "empty" };
  }
  const terms = Array.from(new Set(q.toLowerCase().split(/\s+/).filter(Boolean)));
  return terms.length ? { kind: "terms", terms } : { kind: "empty" };
}

/** 判断 text 是否包含完整字符边界匹配的 term（与 findTermRanges 同口径，找到即返回、不分配区间数组）。 */
export function hasTerm(text: string, term: string): boolean {
  const needle = term.toLowerCase();
  if (!needle) return false;
  for (let i = 0; i < text.length; i++) {
    if (lowerMatchEnd(text, i, needle) > i) return true;
  }
  return false;
}

/** 从原串 from 起逐字小写累加，恰好等于 needle 时返回原串结束边界 j+1，否则返回 -1。 */
function lowerMatchEnd(text: string, from: number, needle: string): number {
  let acc = "";
  for (let j = from; j < text.length && acc.length < needle.length; j++) {
    acc += text[j].toLowerCase();
    if (acc === needle) return j + 1;
  }
  return -1;
}

/**
 * 在 text 中找出 terms 的所有出现区间（不区分大小写），去重叠：
 * 起点早的优先；同一起点长词优先。返回按起点升序的互不重叠区间。
 */
export function findTermRanges(text: string, terms: readonly string[]): TextSpan[] {
  // 直接在原串字符边界上匹配（逐字小写累加），任何命中区间都是完整的原字符区间 [start, end)，不会切进半个字符。
  const all: TextSpan[] = [];
  for (const term of terms) {
    const needle = term.toLowerCase();
    if (!needle) continue;
    for (let i = 0; i < text.length; i++) {
      const end = lowerMatchEnd(text, i, needle);
      if (end > i) all.push({ start: i, end });
    }
  }
  all.sort((a, b) => a.start - b.start || b.end - b.start - (a.end - a.start));
  const out: TextSpan[] = [];
  for (const span of all) {
    const prev = out.at(-1);
    if (prev && span.start < prev.end) continue;
    out.push(span);
  }
  return out;
}

export function matchesSearch(note: Note, rawQ: string): boolean {
  const query = parseNoteQuery(rawQ);
  if (query.kind === "empty") return true;
  if (query.kind === "tag") return (note.tags ?? []).some((t) => t.toLowerCase().includes(query.tagNeedle));
  // 与 findTermRanges 同口径（完整字符边界），但走找到即停的 hasTerm，避免每次按键分配全部区间再排序。
  const summary = noteSummary(note);
  const tags = note.tags ?? [];
  return query.terms.some(
    (term) => hasTerm(note.title, term) || hasTerm(summary, term) || tags.some((t) => hasTerm(t, term)),
  );
}

/** 中栏摘要：正文有命中时围绕最靠前的命中词截取上下文（带省略号），否则取正文开头。 */
export function noteSearchExcerpt(note: Partial<Note>, rawQ: string, maxLen = 100): string {
  const text = noteSummary(note) || (note.excerpt ?? "");
  if (!text) return "";
  const query = parseNoteQuery(rawQ);
  if (query.kind !== "terms") return text.slice(0, maxLen);
  const first = findTermRanges(text, query.terms)[0];
  const firstIdx = first?.start ?? -1;
  if (firstIdx < 0 || firstIdx < 30) return text.slice(0, maxLen);
  const start = Math.max(0, firstIdx - 28);
  const end = Math.min(text.length, start + maxLen);
  return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
}

export interface FilterInput {
  notes: Note[];
  folders: NoteFolder[];
  nav: NotesNavKey;
  seg: NotesSeg;
  tag: string | null;
  query: string;
  sort: NotesSort;
}

export function filterAndSortNotes(input: FilterInput): Note[] {
  const q = input.query.trim();
  let list = [...input.notes];
  if (q) {
    list = list.filter((n) => !n.deletedAt && matchesSearch(n, q));
  } else if (input.nav === "archived") {
    list = list.filter((n) => Boolean(n.archivedAt && !n.deletedAt));
  } else if (input.nav === "trash") {
    list = list.filter((n) => Boolean(n.deletedAt));
  } else {
    list = activeNotesOf(list);
    if (input.nav === "pinned") list = list.filter((n) => Boolean(n.pinned));
    else if (input.nav === "pending") list = list.filter((n) => n.status === "pending");
    else if (input.nav.startsWith("folder:")) {
      const ids = folderSubtreeIds(input.folders, input.nav.slice(7));
      list = list.filter((n) => ids.has(noteFolderId(n)));
    }
    if (input.tag) {
      const wantTag = input.tag;
      list = list.filter((n) => (n.tags ?? []).includes(wantTag));
    }
    if (input.seg !== "all") list = list.filter((n) => n.status === input.seg);
  }
  list.sort((a, b) => {
    if (input.sort === "title") return a.title.localeCompare(b.title, "zh-CN");
    if (input.sort === "created") return (b.createdAt || 0) - (a.createdAt || 0);
    return (b.updatedAt || 0) - (a.updatedAt || 0);
  });
  return list;
}

export function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function formatStamp(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function formatShortTime(at: number): string {
  if (!at) return "";
  const d = new Date(at);
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  if (sameDay) return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function statusLabel(status: NoteStatus): string {
  if (status === "pending") return tr("待处理");
  if (status === "done") return tr("已处理");
  if (status === "dropped") return tr("已忽略");
  return tr("无状态");
}

export function formatKb(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** 交给 Agent / 复制出去的正文：标题、状态与标签、Markdown 正文与截图/附件绝对路径。 */
export function buildNoteMarkdown(note: Note, folderName?: string): string {
  const status = note.status === "none" ? "" : statusLabel(note.status);
  const tags = (note.tags ?? []).map((t) => `#${t}`).join(" ");
  const meta = [folderName, status, tags, formatStamp(note.updatedAt)].filter(Boolean).join(" · ");
  const lines = [
    `## ${note.title}`,
    meta,
    "",
    richToMarkdown(note.body, (assetId, src) => {
      const asset = (note.assets ?? []).find((a) => a.id === assetId);
      if (!asset) return src;
      const hit = note.shots.find((p) => p.endsWith(`/${asset.storedName}`) || p.endsWith(`\\${asset.storedName}`));
      return hit ?? src;
    }),
  ];
  if (note.shots.length) {
    lines.push("", tr("截图："), ...note.shots.map((s) => `- ${s}`));
  }
  const extraFiles = (note.assets ?? []).filter((a) => a.kind === "file");
  if (extraFiles.length) {
    lines.push("", tr("附件："), ...extraFiles.map((f) => `- ${f.name} (${formatKb(f.size)})`));
  }
  return lines.join("\n").trim();
}
