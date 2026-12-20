/**
 * 笔记系统 v2 存储层：独立目录 `items/<id>/{meta.json,body.html,assets/}` + `folders.json` + `index.json`。
 *
 * 故障保护：
 * - 任何一次读盘失败（旧 `bug-notes.json`、`folders.json`、`index.json`）都会把该状态目录标成
 *   unreadable；期间所有写操作直接抛错，绝不拿空数据覆盖用户文件。
 * - `index.json` 缺失时可从 `items/*` 自动重建；删文件夹只把笔记移回 `inbox`，绝不连带删笔记。
 */
import fs from "node:fs";
import path from "node:path";
import { ensureDir, readJsonChecked, writeJson } from "../paths.ts";
import {
  assetAbsolutePaths,
  isImageMime,
  mimeForName,
  parseDataUrl,
  removeAssetFile,
  removeNoteAssetsDir,
  resolveAssetPath,
  sha256Buffer,
  writeAssetFile,
} from "./assets.ts";
import { migrateLegacyIfNeeded, writeFileAtomic } from "./migrate.ts";
import {
  foldersFile,
  indexFile,
  itemAssetsDir,
  itemBodyFile,
  itemDir,
  itemMetaFile,
  itemsRoot,
  notesRoot,
} from "./paths.ts";
import {
  FOLDER_ICONS,
  INBOX_FOLDER_ID,
  MAX_ASSETS,
  MAX_BODY,
  MAX_FOLDER_NAME,
  MAX_SHOTS,
  MAX_SHOT_BYTES,
  NOTE_KINDS,
  NOTE_LIVES,
  NOTE_MODES,
  NOTE_STATUSES,
  buildExcerpt,
  cleanText,
  countTodosFromHtml,
  defaultFolders,
  deriveTitle,
  folderIdToKind,
  isSafeId,
  kindToFolderId,
  newId,
  normalizeTags,
  pick,
  readOrigin,
  type FolderInput,
  type ImportShot,
  type Note,
  type NoteAsset,
  type NoteFolder,
  type NoteIndexEntry,
  type NoteInput,
  type NoteLife,
  type NoteMeta,
  type NoteOrigin,
  type NoteStatus,
} from "./types.ts";

interface FoldersStore {
  version: 2;
  folders: NoteFolder[];
}

interface IndexStore {
  version: 2;
  entries: NoteIndexEntry[];
}

/** 按状态目录隔离读失败原因，避免测试切换 PI_WEB_STATE 时互相串状态。 */
const unreadableByRoot = new Map<string, string>();

function setUnreadable(err: string | null): void {
  const root = notesRoot();
  if (!err) {
    unreadableByRoot.delete(root);
    return;
  }
  if (unreadableByRoot.get(root) !== err) {
    console.error(`[notes] 读不到 ${root}（${err}）；保存会被拒绝，直到下一次能读到`);
  }
  unreadableByRoot.set(root, err);
}

function assertWritable(): void {
  const err = unreadableByRoot.get(notesRoot());
  if (err) throw new Error(`读不到笔记存储（${err}），这次改动没有保存`);
}

function prepareStore(): boolean {
  const mig = migrateLegacyIfNeeded();
  if (mig.error) {
    setUnreadable(mig.error);
    return false;
  }
  // 旧文件已被移除或修复时，解除迁移阶段留下的拒写标记；若 index/folders 仍损坏，后续读盘会重新标上。
  if (unreadableByRoot.has(notesRoot())) setUnreadable(null);
  return true;
}

function toIndexEntry(meta: NoteMeta, body: string): NoteIndexEntry {
  const todos = countTodosFromHtml(body);
  return {
    id: meta.id,
    folderId: meta.folderId,
    kind: folderIdToKind(meta.folderId),
    title: meta.title,
    excerpt: buildExcerpt(body),
    tags: meta.tags,
    pinned: meta.pinned,
    status: meta.status,
    assetCount: meta.assets.length,
    imageCount: meta.assets.filter((a) => a.kind === "image").length,
    todoDone: todos.done,
    todoTotal: todos.total,
    hasOrigin: Boolean(meta.origin),
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
    archivedAt: meta.archivedAt,
    deletedAt: meta.deletedAt,
  };
}

function normalizeAsset(raw: unknown): NoteAsset | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "string" || typeof r.storedName !== "string") return null;
  const mime = typeof r.mime === "string" ? r.mime : mimeForName(r.storedName);
  return {
    id: r.id,
    name: typeof r.name === "string" ? r.name : r.storedName,
    storedName: r.storedName,
    mime,
    size: typeof r.size === "number" && Number.isFinite(r.size) ? r.size : 0,
    sha256: typeof r.sha256 === "string" ? r.sha256 : "",
    kind: r.kind === "image" || isImageMime(mime) ? "image" : "file",
    inline: Boolean(r.inline),
    createdAt: typeof r.createdAt === "number" && Number.isFinite(r.createdAt) ? r.createdAt : 0,
  };
}

function finiteOr(v: unknown, fallback = 0): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function nullableNum(v: unknown): number | null {
  return typeof v === "number" ? v : null;
}

function oneOf<T extends string>(list: readonly T[], v: unknown, fallback: T): T {
  return list.includes(v as T) ? (v as T) : fallback;
}

function normalizeMeta(raw: unknown): NoteMeta | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "string" || !isSafeId(r.id)) return null;
  const folderId = typeof r.folderId === "string" && isSafeId(r.folderId) ? r.folderId : INBOX_FOLDER_ID;
  const assets = Array.isArray(r.assets) ? r.assets.map(normalizeAsset).filter((a): a is NoteAsset => Boolean(a)) : [];
  const origin = readOrigin(r.origin);
  return {
    id: r.id,
    folderId,
    title: typeof r.title === "string" ? r.title : "未命名",
    tags: normalizeTags(r.tags),
    pinned: Boolean(r.pinned),
    status: oneOf(NOTE_STATUSES, r.status, "none"),
    mode: oneOf(NOTE_MODES, r.mode, "quick"),
    assets,
    createdAt: finiteOr(r.createdAt),
    updatedAt: finiteOr(r.updatedAt),
    archivedAt: nullableNum(r.archivedAt),
    deletedAt: nullableNum(r.deletedAt),
    ...(origin ? { origin } : {}),
  };
}

function normalizeFolder(raw: unknown, idx: number): NoteFolder | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "string" || !isSafeId(r.id)) return null;
  const name = cleanText(r.name, MAX_FOLDER_NAME).trim();
  if (!name) return null;
  const parentId = typeof r.parentId === "string" && isSafeId(r.parentId) && r.parentId !== r.id ? r.parentId : null;
  return {
    id: r.id,
    parentId,
    name,
    icon: oneOf(FOLDER_ICONS, r.icon, "folder"),
    order: finiteOr(r.order, idx),
    createdAt: finiteOr(r.createdAt),
    updatedAt: finiteOr(r.updatedAt),
  };
}

function ensureInboxFolder(folders: NoteFolder[]): NoteFolder[] {
  const hasInbox = folders.some((f) => f.id === INBOX_FOLDER_ID);
  const out = hasInbox ? folders.slice() : [defaultFolders()[0], ...folders];
  return out.sort((a, b) => a.order - b.order || a.createdAt - b.createdAt);
}

function loadFoldersInternal(): NoteFolder[] {
  if (!prepareStore()) return defaultFolders();
  const file = foldersFile();
  if (!fs.existsSync(file)) return ensureInboxFolder(defaultFolders());
  const res = readJsonChecked<Partial<FoldersStore>>(file, {});
  if (!res.ok) {
    setUnreadable(res.error ?? "unreadable folders");
    return defaultFolders();
  }
  const raw = Array.isArray(res.value.folders) ? res.value.folders : [];
  const parsed = raw.map((f, i) => normalizeFolder(f, i)).filter((f): f is NoteFolder => Boolean(f));
  return ensureInboxFolder(parsed.length ? parsed : defaultFolders());
}

function saveFoldersInternal(folders: NoteFolder[]): NoteFolder[] {
  assertWritable();
  const normalized = ensureInboxFolder(folders);
  writeJson(foldersFile(), { version: 2, folders: normalized } satisfies FoldersStore);
  return normalized;
}

function readMetaAndBody(id: string): { meta: NoteMeta; body: string } | null {
  if (!isSafeId(id)) return null;
  const metaPath = itemMetaFile(id);
  if (!fs.existsSync(metaPath)) return null;
  const res = readJsonChecked<unknown>(metaPath, null);
  if (!res.ok) return null;
  const meta = normalizeMeta(res.value);
  if (!meta) return null;
  let body = "";
  const bodyPath = itemBodyFile(id);
  if (fs.existsSync(bodyPath)) {
    try {
      body = fs.readFileSync(bodyPath, "utf8");
    } catch {
      body = "";
    }
  }
  return { meta, body };
}

function hydrateNote(meta: NoteMeta, body: string): Note {
  const todos = countTodosFromHtml(body);
  return {
    id: meta.id,
    folderId: meta.folderId,
    kind: folderIdToKind(meta.folderId),
    status: meta.status,
    mode: meta.mode,
    title: meta.title,
    body,
    tags: meta.tags,
    pinned: meta.pinned,
    shots: assetAbsolutePaths(meta.id, meta.assets),
    assets: meta.assets,
    excerpt: buildExcerpt(body),
    todoDone: todos.done,
    todoTotal: todos.total,
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
    archivedAt: meta.archivedAt,
    deletedAt: meta.deletedAt,
    ...(meta.origin ? { origin: meta.origin } : {}),
  };
}

/** 从 `items/` 目录全量扫描重建 `index.json`。 */
export function rebuildNotesIndex(): NoteIndexEntry[] {
  const root = itemsRoot();
  const entries: NoteIndexEntry[] = [];
  if (fs.existsSync(root)) {
    for (const dirName of fs.readdirSync(root)) {
      if (!isSafeId(dirName)) continue;
      const loaded = readMetaAndBody(dirName);
      if (loaded) entries.push(toIndexEntry(loaded.meta, loaded.body));
    }
  }
  entries.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  if (!unreadableByRoot.get(notesRoot())) {
    writeJson(indexFile(), { version: 2, entries } satisfies IndexStore);
  }
  return entries;
}

function loadIndexInternal(): NoteIndexEntry[] {
  if (!prepareStore()) return [];
  const file = indexFile();
  if (!fs.existsSync(file)) {
    setUnreadable(null);
    return fs.existsSync(itemsRoot()) ? rebuildNotesIndex() : [];
  }
  const res = readJsonChecked<Partial<IndexStore>>(file, {});
  if (!res.ok) {
    setUnreadable(res.error ?? "unreadable index");
    return [];
  }
  setUnreadable(null);
  const raw = Array.isArray(res.value.entries) ? res.value.entries : [];
  return raw
    .filter((e): e is NoteIndexEntry => Boolean(e) && typeof e.id === "string")
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

function persistNote(meta: NoteMeta, body: string): Note {
  assertWritable();
  ensureDir(itemDir(meta.id));
  writeFileAtomic(itemBodyFile(meta.id), body);
  writeJson(itemMetaFile(meta.id), meta);
  const current = loadIndexInternal();
  const entry = toIndexEntry(meta, body);
  const next = [entry, ...current.filter((e) => e.id !== meta.id)].sort(
    (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0),
  );
  writeJson(indexFile(), { version: 2, entries: next } satisfies IndexStore);
  if (!fs.existsSync(foldersFile())) {
    writeJson(foldersFile(), { version: 2, folders: defaultFolders(Date.now()) } satisfies FoldersStore);
  }
  return hydrateNote(meta, body);
}

function resolveFolderId(input: NoteInput, existing?: NoteMeta): string {
  const folders = loadFoldersInternal();
  const validIds = new Set(folders.map((f) => f.id));
  if (typeof input.folderId === "string" && input.folderId && validIds.has(input.folderId)) {
    return input.folderId;
  }
  if (input.kind !== undefined) {
    const mapped = kindToFolderId(pick(NOTE_KINDS, input.kind, "kind", "bug"));
    if (validIds.has(mapped)) return mapped;
  }
  if (existing && validIds.has(existing.folderId)) return existing.folderId;
  return INBOX_FOLDER_ID;
}

// ---------------------------------------------------------------- 对外 API

export function listFolders(): NoteFolder[] {
  return loadFoldersInternal();
}

export function saveFolder(input: FolderInput): NoteFolder {
  const folders = loadFoldersInternal();
  assertWritable();
  const name = cleanText(input.name, MAX_FOLDER_NAME).trim();
  if (!name) throw new Error("文件夹名称不能为空");
  const icon = pick(FOLDER_ICONS, input.icon, "icon", "folder");
  const at = Date.now();
  const parentId =
    typeof input.parentId === "string" && input.parentId && folders.some((f) => f.id === input.parentId)
      ? input.parentId
      : null;
  const existing = input.id ? folders.find((f) => f.id === input.id) : undefined;
  if (existing) {
    existing.name = name;
    existing.icon = icon;
    if (existing.id !== INBOX_FOLDER_ID && parentId !== existing.id) {
      existing.parentId = parentId;
    }
    if (typeof input.order === "number" && Number.isFinite(input.order)) existing.order = input.order;
    existing.updatedAt = at;
    saveFoldersInternal(folders);
    return existing;
  }
  const folder: NoteFolder = {
    id: newId("f"),
    parentId,
    name,
    icon,
    order: typeof input.order === "number" && Number.isFinite(input.order) ? input.order : folders.length,
    createdAt: at,
    updatedAt: at,
  };
  saveFoldersInternal([...folders, folder]);
  return folder;
}

/** 删除文件夹：禁止删收件箱；子文件夹上提一级，其中笔记全部移回 `inbox`（不删笔记）。 */
export function deleteFolder(id: string): { deleted: boolean; movedNotes: number } {
  if (id === INBOX_FOLDER_ID) throw new Error("收件箱不能删除");
  const folders = loadFoldersInternal();
  assertWritable();
  const target = folders.find((f) => f.id === id);
  if (!target) return { deleted: false, movedNotes: 0 };
  const nextFolders = folders
    .filter((f) => f.id !== id)
    .map((f) => (f.parentId === id ? { ...f, parentId: target.parentId } : f));
  saveFoldersInternal(nextFolders);

  const entries = loadIndexInternal();
  let movedNotes = 0;
  const movedAt = Date.now();
  for (const e of entries) {
    if (e.folderId !== id) continue;
    const loaded = readMetaAndBody(e.id);
    if (!loaded) continue;
    loaded.meta.folderId = INBOX_FOLDER_ID;
    loaded.meta.updatedAt = movedAt;
    ensureDir(itemDir(e.id));
    writeJson(itemMetaFile(e.id), loaded.meta);
    e.folderId = INBOX_FOLDER_ID;
    e.kind = folderIdToKind(INBOX_FOLDER_ID);
    e.updatedAt = movedAt;
    movedNotes += 1;
  }
  if (movedNotes > 0) {
    entries.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    writeJson(indexFile(), { version: 2, entries } satisfies IndexStore);
  }
  return { deleted: true, movedNotes };
}

export function listIndex(): { folders: NoteFolder[]; entries: NoteIndexEntry[] } {
  return { folders: loadFoldersInternal(), entries: loadIndexInternal() };
}

export function listNotes(): Note[] {
  const entries = loadIndexInternal();
  const out: Note[] = [];
  for (const e of entries) {
    const loaded = readMetaAndBody(e.id);
    if (loaded) out.push(hydrateNote(loaded.meta, loaded.body));
  }
  return out.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

export function getNote(id: string): Note | null {
  if (!prepareStore()) return null;
  const loaded = readMetaAndBody(id);
  return loaded ? hydrateNote(loaded.meta, loaded.body) : null;
}

function defaultStatusFor(folderId: string, existing: NoteMeta | null): NoteStatus {
  if (existing) return existing.status;
  return folderId === "bug" || folderId.startsWith("bug") ? "pending" : "none";
}

function buildSavedMeta(input: NoteInput, existing: NoteMeta | null, folderId: string, body: string): NoteMeta {
  const mode = pick(NOTE_MODES, input.mode, "mode", existing?.mode ?? "quick");
  const status = pick(NOTE_STATUSES, input.status, "status", defaultStatusFor(folderId, existing));
  const title = deriveTitle(input.title ?? existing?.title ?? "", body);
  const tags = input.tags !== undefined ? normalizeTags(input.tags) : (existing?.tags ?? []);
  const pinned = input.pinned !== undefined ? Boolean(input.pinned) : (existing?.pinned ?? false);
  const at = Date.now();
  if (existing) return { ...existing, folderId, mode, status, title, tags, pinned, updatedAt: at };
  return {
    id: newId("n"),
    folderId,
    title,
    tags,
    pinned,
    status,
    mode,
    assets: [],
    createdAt: at,
    updatedAt: at,
    archivedAt: null,
    deletedAt: null,
  };
}

export function saveNote(input: NoteInput): Note {
  if (!prepareStore()) assertWritable();
  // 先校验当前索引与目录是否可读，确保坏文件永不被覆写。
  loadIndexInternal();
  assertWritable();
  const existingLoaded = input.id ? readMetaAndBody(input.id) : null;
  if (input.kind !== undefined) pick(NOTE_KINDS, input.kind, "kind", "bug");
  const folderId = resolveFolderId(input, existingLoaded?.meta);
  const body = cleanText(input.body ?? existingLoaded?.body ?? "", MAX_BODY);
  const meta = buildSavedMeta(input, existingLoaded?.meta ?? null, folderId, body);
  return persistNote(meta, body);
}

export function setNoteStatus(id: string, status: NoteStatus): Note | null {
  prepareStore();
  assertWritable();
  const loaded = readMetaAndBody(id);
  if (!loaded) return null;
  loaded.meta.status = pick(NOTE_STATUSES, status, "status", loaded.meta.status);
  loaded.meta.updatedAt = Date.now();
  return persistNote(loaded.meta, loaded.body);
}

export function setNotePin(id: string, pinned: boolean): Note | null {
  prepareStore();
  assertWritable();
  const loaded = readMetaAndBody(id);
  if (!loaded) return null;
  loaded.meta.pinned = Boolean(pinned);
  loaded.meta.updatedAt = Date.now();
  return persistNote(loaded.meta, loaded.body);
}

export function moveNote(id: string, folderId: string): Note | null {
  prepareStore();
  assertWritable();
  const loaded = readMetaAndBody(id);
  if (!loaded) return null;
  const folders = loadFoldersInternal();
  if (!folders.some((f) => f.id === folderId)) throw new Error("目标文件夹不存在");
  loaded.meta.folderId = folderId;
  loaded.meta.updatedAt = Date.now();
  return persistNote(loaded.meta, loaded.body);
}

export function setNoteTags(id: string, tags: string[]): Note | null {
  prepareStore();
  assertWritable();
  const loaded = readMetaAndBody(id);
  if (!loaded) return null;
  loaded.meta.tags = normalizeTags(tags);
  loaded.meta.updatedAt = Date.now();
  return persistNote(loaded.meta, loaded.body);
}

export function setNoteLife(id: string, life: NoteLife): Note | null {
  prepareStore();
  assertWritable();
  const loaded = readMetaAndBody(id);
  if (!loaded) return null;
  const at = Date.now();
  const want = pick(NOTE_LIVES, life, "life", "active");
  if (want === "active") {
    loaded.meta.archivedAt = null;
    loaded.meta.deletedAt = null;
  } else if (want === "archived") {
    loaded.meta.archivedAt = at;
    loaded.meta.deletedAt = null;
  } else {
    loaded.meta.deletedAt = at;
  }
  loaded.meta.updatedAt = at;
  return persistNote(loaded.meta, loaded.body);
}

function removeNoteDir(id: string): void {
  removeNoteAssetsDir(id);
  try {
    fs.rmSync(itemDir(id), { recursive: true, force: true });
  } catch {
    /* 已删除 */
  }
}

export function purgeTrash(ids?: string[]): string[] {
  const entries = loadIndexInternal();
  assertWritable();
  const doomed = entries.filter((e) => e.deletedAt && (!ids || ids.includes(e.id)));
  if (!doomed.length) return [];
  const doomedIds = new Set(doomed.map((e) => e.id));
  const keep = entries.filter((e) => !doomedIds.has(e.id));
  writeJson(indexFile(), { version: 2, entries: keep } satisfies IndexStore);
  for (const id of doomedIds) removeNoteDir(id);
  return Array.from(doomedIds);
}

export function deleteNote(id: string): boolean {
  const entries = loadIndexInternal();
  assertWritable();
  const keep = entries.filter((e) => e.id !== id);
  if (keep.length === entries.length) return false;
  writeJson(indexFile(), { version: 2, entries: keep } satisfies IndexStore);
  removeNoteDir(id);
  return true;
}

export function importNote(input: {
  title: string;
  body: string;
  kind?: string;
  shots?: ImportShot[];
  origin: NoteOrigin;
}): Note {
  prepareStore();
  assertWritable();
  const at = Date.now();
  const body = cleanText(input.body, MAX_BODY);
  const title = deriveTitle(input.title, body);
  const kind = pick(NOTE_KINDS, input.kind, "kind", "bug");
  const id = newId("n");
  const destAssets = itemAssetsDir(id);
  const tmp = `${destAssets}.tmp-${at.toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  ensureDir(path.dirname(destAssets));
  fs.mkdirSync(tmp, { recursive: true });
  const assets: NoteAsset[] = [];
  try {
    for (const shot of input.shots ?? []) {
      if (assets.length >= MAX_SHOTS) break;
      if (shot.data.length > MAX_SHOT_BYTES) {
        throw new Error(`图片太大（${Math.round(shot.data.length / 1024 / 1024)} MB）`);
      }
      const ext = /^\.[a-z0-9]{1,5}$/i.exec(path.extname(shot.name))?.[0] ?? ".png";
      const storedName = `shot-${assets.length + 1}${ext.toLowerCase()}`;
      fs.writeFileSync(path.join(tmp, storedName), shot.data);
      const mime = mimeForName(storedName);
      assets.push({
        id: newId("a"),
        name: shot.name,
        storedName,
        mime,
        size: shot.data.length,
        sha256: sha256Buffer(shot.data),
        kind: isImageMime(mime) ? "image" : "file",
        inline: false,
        createdAt: at,
      });
    }
    fs.renameSync(tmp, destAssets);
  } catch (err) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw err;
  }
  const meta: NoteMeta = {
    id,
    folderId: kindToFolderId(kind),
    title,
    tags: [],
    pinned: false,
    status: "pending",
    mode: "quick",
    assets,
    createdAt: at,
    updatedAt: at,
    archivedAt: null,
    deletedAt: null,
    origin: input.origin,
  };
  try {
    return persistNote(meta, body);
  } catch (err) {
    removeNoteDir(id);
    throw err;
  }
}

export function addShot(id: string, dataUrl: string): { shots: string[]; path: string; asset: NoteAsset } {
  prepareStore();
  assertWritable();
  const loaded = readMetaAndBody(id);
  if (!loaded) throw new Error("这条记录已经不在了");
  const parsed = parseDataUrl(dataUrl);
  if (!isImageMime(parsed.mime)) throw new Error(`不支持的图片类型：${parsed.mime}`);
  const imgCount = loaded.meta.assets.filter((a) => a.kind === "image").length;
  if (imgCount >= MAX_SHOTS) throw new Error(`一条最多 ${MAX_SHOTS} 张图`);
  const { asset, absPath } = writeAssetFile(id, {
    name: `shot${parsed.ext}`,
    mime: parsed.mime,
    data: parsed.data,
    inline: false,
    isShot: true,
  });
  loaded.meta.assets = [...loaded.meta.assets, asset];
  loaded.meta.updatedAt = Date.now();
  try {
    const saved = persistNote(loaded.meta, loaded.body);
    return { shots: saved.shots, path: absPath, asset };
  } catch (err) {
    removeAssetFile(id, absPath);
    throw err;
  }
}

export function removeShot(id: string, file: string): string[] {
  prepareStore();
  assertWritable();
  const loaded = readMetaAndBody(id);
  if (!loaded) throw new Error("这条记录已经不在了");
  const base = path.basename(file);
  const removed = loaded.meta.assets.find(
    (a) => a.storedName === base || resolveAssetPath(id, a.storedName) === path.resolve(file),
  );
  loaded.meta.assets = loaded.meta.assets.filter((a) => a !== removed);
  loaded.meta.updatedAt = Date.now();
  const saved = persistNote(loaded.meta, loaded.body);
  if (removed) removeAssetFile(id, removed.storedName);
  return saved.shots;
}

export function addNoteAsset(
  id: string,
  input: { name: string; mime?: string; dataUrl?: string; data?: Buffer; inline?: boolean },
): { asset: NoteAsset; url: string; note: Note } {
  prepareStore();
  assertWritable();
  const loaded = readMetaAndBody(id);
  if (!loaded) throw new Error("这条记录已经不在了");
  if (loaded.meta.assets.length >= MAX_ASSETS) throw new Error(`单篇最多 ${MAX_ASSETS} 个附件`);
  const payload = input.data
    ? { mime: input.mime ?? mimeForName(input.name), data: input.data }
    : parseDataUrl(String(input.dataUrl ?? ""));
  const { asset, absPath } = writeAssetFile(id, {
    name: input.name || "attachment",
    mime: payload.mime,
    data: payload.data,
    inline: Boolean(input.inline),
    isShot: false,
  });
  loaded.meta.assets = [...loaded.meta.assets, asset];
  loaded.meta.updatedAt = Date.now();
  try {
    const note = persistNote(loaded.meta, loaded.body);
    return { asset, url: `/api/notes/asset?note=${encodeURIComponent(id)}&id=${encodeURIComponent(asset.id)}`, note };
  } catch (err) {
    removeAssetFile(id, absPath);
    throw err;
  }
}

export function removeNoteAsset(id: string, assetId: string): Note | null {
  prepareStore();
  assertWritable();
  const loaded = readMetaAndBody(id);
  if (!loaded) return null;
  const target = loaded.meta.assets.find((a) => a.id === assetId);
  if (!target) return hydrateNote(loaded.meta, loaded.body);
  loaded.meta.assets = loaded.meta.assets.filter((a) => a.id !== assetId);
  loaded.meta.updatedAt = Date.now();
  const saved = persistNote(loaded.meta, loaded.body);
  removeAssetFile(id, target.storedName);
  return saved;
}

export function getNoteAsset(id: string, assetId: string): { abs: string; asset: NoteAsset } | null {
  if (!prepareStore() || !isSafeId(id) || !isSafeId(assetId)) return null;
  const loaded = readMetaAndBody(id);
  if (!loaded) return null;
  const asset = loaded.meta.assets.find((a) => a.id === assetId);
  if (!asset) return null;
  const abs = resolveAssetPath(id, asset.storedName);
  if (!abs || !fs.existsSync(abs)) return null;
  return { abs, asset };
}
