/**
 * 笔记系统 v2 的类型、常量与纯校验函数。
 *
 * 兼容约定：
 * - `NOTE_KINDS` 仍保留用于与内网通记录包（peer/src/note.ts）和老客户端映射；
 * - `NOTE_STATUSES` 新增 `"none"`（普通笔记无任务状态），只有显式设为 `"pending"` 才计入待办红点；
 * - `folderId` 为唯一归属真值，预置 `inbox / bug / change / idea / chore`。
 */
export const NOTE_KINDS = ["bug", "change", "idea", "chore"] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];
export const NOTE_STATUSES = ["none", "pending", "done", "dropped"] as const;
export type NoteStatus = (typeof NOTE_STATUSES)[number];
export const NOTE_MODES = ["quick", "form", "long"] as const;
export type NoteMode = (typeof NOTE_MODES)[number];
export const NOTE_LIVES = ["active", "archived", "trashed"] as const;
export type NoteLife = (typeof NOTE_LIVES)[number];
export const FOLDER_ICONS = ["inbox", "folder", "bug", "sparkle", "book", "code", "change", "checklist"] as const;
export type FolderIcon = (typeof FOLDER_ICONS)[number];

export const MAX_TITLE = 200;
export const MAX_BODY = 200_000;
export const MAX_SHOTS = 24;
export const MAX_SHOT_BYTES = 20 * 1024 * 1024;
export const MAX_ASSET_BYTES = 25 * 1024 * 1024;
export const MAX_ASSETS = 48;
export const MAX_TAGS = 20;
export const MAX_TAG_LEN = 32;
export const MAX_FOLDER_NAME = 60;
export const INBOX_FOLDER_ID = "inbox";

export interface NoteOrigin {
  peerEntryId: string;
  nodeId: string;
  nickname: string;
  hostname: string;
  at: number;
}

export interface NoteFolder {
  id: string;
  parentId: string | null;
  name: string;
  icon: FolderIcon;
  order: number;
  createdAt: number;
  updatedAt: number;
}

export interface NoteAsset {
  id: string;
  name: string;
  storedName: string;
  mime: string;
  size: number;
  sha256: string;
  kind: "image" | "file";
  inline: boolean;
  createdAt: number;
}

export interface NoteMeta {
  id: string;
  folderId: string;
  title: string;
  tags: string[];
  pinned: boolean;
  status: NoteStatus;
  mode: NoteMode;
  assets: NoteAsset[];
  createdAt: number;
  updatedAt: number;
  archivedAt: number | null;
  deletedAt: number | null;
  origin?: NoteOrigin;
}

export interface NoteIndexEntry {
  id: string;
  folderId: string;
  kind: NoteKind;
  title: string;
  excerpt: string;
  tags: string[];
  pinned: boolean;
  status: NoteStatus;
  assetCount: number;
  imageCount: number;
  todoDone: number;
  todoTotal: number;
  hasOrigin: boolean;
  createdAt: number;
  updatedAt: number;
  archivedAt: number | null;
  deletedAt: number | null;
}

/** 对外完整视图（兼容老面板 / 内网通 / 交给 Agent，同时带 v2 新字段）。 */
export interface Note {
  id: string;
  folderId: string;
  kind: NoteKind;
  status: NoteStatus;
  mode: NoteMode;
  title: string;
  body: string;
  tags: string[];
  pinned: boolean;
  /** 桥这台机器上的绝对路径（仅图片类资产，兼容旧截图接口与交给 Agent）。 */
  shots: string[];
  assets: NoteAsset[];
  excerpt: string;
  todoDone: number;
  todoTotal: number;
  createdAt: number;
  updatedAt: number;
  archivedAt: number | null;
  deletedAt: number | null;
  origin?: NoteOrigin;
}

export interface ShotMeta {
  name: string;
  size: number;
  sha256: string;
}

export interface ImportShot {
  name: string;
  data: Buffer;
}

export interface NoteInput {
  id?: string;
  folderId?: string;
  kind?: NoteKind;
  status?: NoteStatus;
  mode?: NoteMode;
  title?: string;
  body?: string;
  tags?: string[];
  pinned?: boolean;
}

export interface FolderInput {
  id?: string;
  parentId?: string | null;
  name: string;
  icon?: FolderIcon;
  order?: number;
}

const DEFAULT_META_TIME = 1_700_000_000_000;

export function defaultFolders(now = DEFAULT_META_TIME): NoteFolder[] {
  return [
    { id: "inbox", parentId: null, name: "收件箱", icon: "inbox", order: 0, createdAt: now, updatedAt: now },
    { id: "bug", parentId: null, name: "Bug 追踪", icon: "bug", order: 1, createdAt: now, updatedAt: now },
    { id: "change", parentId: null, name: "变更记录", icon: "change", order: 2, createdAt: now, updatedAt: now },
    { id: "idea", parentId: null, name: "灵感随笔", icon: "sparkle", order: 3, createdAt: now, updatedAt: now },
    { id: "chore", parentId: null, name: "杂项与资料", icon: "book", order: 4, createdAt: now, updatedAt: now },
  ];
}

export function kindToFolderId(kind: NoteKind): string {
  return kind;
}

export function folderIdToKind(folderId: string): NoteKind {
  if (folderId === "bug" || folderId.startsWith("bug")) return "bug";
  if (folderId === "change") return "change";
  if (folderId === "idea") return "idea";
  return "chore";
}

export function pick<T extends string>(list: readonly T[], value: unknown, what: string, fallback: T): T {
  if (value === undefined || value === null || value === "") return fallback;
  if (!list.includes(value as T)) {
    const show = typeof value === "string" || typeof value === "number" ? String(value) : typeof value;
    throw new Error(`不认识的 ${what}：${show}`);
  }
  return value as T;
}

export function cleanText(value: unknown, max: number): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}

export function newId(prefix = "n"): string {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export function isSafeId(id: string): boolean {
  return /^[a-zA-Z0-9_-]{1,80}$/.test(id);
}

export function normalizeTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const tag = item.trim().replace(/^#+/, "").slice(0, MAX_TAG_LEN).trim();
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
    if (out.length >= MAX_TAGS) break;
  }
  return out;
}

export function readOrigin(raw: unknown): NoteOrigin | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const o = raw as Record<string, unknown>;
  if (typeof o.peerEntryId !== "string" || typeof o.nodeId !== "string") return undefined;
  return {
    peerEntryId: o.peerEntryId,
    nodeId: o.nodeId,
    nickname: typeof o.nickname === "string" ? o.nickname : "",
    hostname: typeof o.hostname === "string" ? o.hostname : "",
    at: typeof o.at === "number" && Number.isFinite(o.at) ? o.at : 0,
  };
}

/** 从富文本 HTML 里提取纯文本摘要（不引入 DOM 依赖，供索引与搜索用）。 */
export function stripHtmlText(html: string): string {
  return html
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\/(p|div|li|h[1-6]|tr|blockquote|aside|details|summary|pre|figure|figcaption)>/gi, " ")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&amp;/gi, "&")
    .replace(/\s+/g, " ")
    .trim();
}

export function buildExcerpt(body: string, max = 160): string {
  return stripHtmlText(body).slice(0, max);
}

/** 统计待办清单项（`<li ... data-checked="true|false">`）。 */
export function countTodosFromHtml(html: string): { done: number; total: number } {
  const re = /<li\b[^>]*data-checked="(true|false)"[^>]*>/gi;
  let total = 0;
  let done = 0;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    total += 1;
    if (m[1].toLowerCase() === "true") done += 1;
  }
  return { done, total };
}

export function deriveTitle(title: unknown, body: string): string {
  const clean = cleanText(title, MAX_TITLE).trim();
  if (clean) return clean;
  const first = stripHtmlText(body).slice(0, 60).trim();
  return first || "未命名";
}

export function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function oneOf<T extends string>(list: readonly T[], v: unknown, fallback: T): T {
  return list.includes(v as T) ? (v as T) : fallback;
}
