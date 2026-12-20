/**
 * v1（单文件 `bug-notes.json`）→ v2（独立目录 `items/<id>/` + `folders.json` + `index.json`）幂等迁移。
 *
 * 安全原则：
 * - 若旧 `bug-notes.json` 损坏：抛出/返回 unreadable，绝不覆写原文件、绝不丢数据；
 * - 迁移前复制只读备份到 `.backup/bug-notes.v1.json.bak`，保留原 `id` 让内网通已接受记录不断链；
 * - 写完所有条目与索引后才写 `.migrated-v2` 标记，中途崩溃可安全续迁。
 */
import fs from "node:fs";
import path from "node:path";
import { ensureDir, readJsonChecked, writeJson } from "../paths.ts";
import { isImageMime, mimeForName, sha256Buffer } from "./assets.ts";
import {
  foldersFile,
  indexFile,
  itemAssetsDir,
  itemBodyFile,
  itemDir,
  itemMetaFile,
  legacyAssetsDir,
  legacyBackupFile,
  migratedMarkerFile,
  notesFile,
} from "./paths.ts";
import {
  NOTE_KINDS,
  NOTE_MODES,
  NOTE_STATUSES,
  buildExcerpt,
  countTodosFromHtml,
  defaultFolders,
  deriveTitle,
  folderIdToKind,
  isSafeId,
  kindToFolderId,
  newId,
  pick,
  readOrigin,
  type NoteAsset,
  type NoteIndexEntry,
  type NoteKind,
  type NoteMeta,
} from "./types.ts";

interface LegacyStore {
  version?: number;
  notes?: Record<string, unknown>[];
}

export interface MigrateResult {
  migrated: boolean;
  count: number;
  error?: string;
}

export function writeFileAtomic(target: string, content: string): void {
  ensureDir(path.dirname(target));
  const tmp = `${target}.tmp-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  fs.writeFileSync(tmp, content, "utf8");
  fs.renameSync(tmp, target);
}

function copyLegacyShots(noteId: string, rawShots: unknown): NoteAsset[] {
  if (!Array.isArray(rawShots)) return [];
  const out: NoteAsset[] = [];
  const destDir = itemAssetsDir(noteId);
  for (const item of rawShots) {
    if (typeof item !== "string" || !item) continue;
    const baseName = path.basename(item);
    const srcCandidates = [item, path.join(legacyAssetsDir(noteId), baseName)];
    const src = srcCandidates.find((p) => {
      try {
        return fs.existsSync(p) && fs.statSync(p).isFile();
      } catch {
        return false;
      }
    });
    if (!src) continue;
    try {
      const data = fs.readFileSync(src);
      ensureDir(destDir);
      const dest = path.join(destDir, baseName);
      if (!fs.existsSync(dest)) fs.writeFileSync(dest, data);
      const mime = mimeForName(baseName);
      out.push({
        id: newId("a"),
        name: baseName,
        storedName: baseName,
        mime,
        size: data.length,
        sha256: sha256Buffer(data),
        kind: isImageMime(mime) ? "image" : "file",
        inline: false,
        createdAt: Date.now(),
      });
    } catch {
      /* 单张损坏图不阻断整条迁移 */
    }
  }
  return out;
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

function finiteNum(v: unknown, fallback = 0): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function buildLegacyMeta(id: string, raw: Record<string, unknown>, body: string): NoteMeta {
  const kind = NOTE_KINDS.includes(raw.kind as NoteKind) ? (raw.kind as NoteKind) : "bug";
  const status = pick(NOTE_STATUSES, raw.status, "status", "pending");
  const mode = pick(NOTE_MODES, raw.mode, "mode", "quick");
  const updatedAt = finiteNum(raw.updatedAt, Date.now());
  const createdAt = finiteNum(raw.createdAt, updatedAt);
  const origin = readOrigin(raw.origin);
  return {
    id,
    folderId: kindToFolderId(kind),
    title: deriveTitle(raw.title, body),
    tags: [],
    pinned: false,
    status,
    mode,
    assets: copyLegacyShots(id, raw.shots),
    createdAt,
    updatedAt,
    archivedAt: typeof raw.archivedAt === "number" ? raw.archivedAt : null,
    deletedAt: typeof raw.deletedAt === "number" ? raw.deletedAt : null,
    ...(origin ? { origin } : {}),
  };
}

function migrateOne(raw: Record<string, unknown>): NoteIndexEntry | null {
  const rawId = typeof raw.id === "string" ? raw.id.trim() : "";
  if (!rawId || !isSafeId(rawId)) return null;
  const metaPath = itemMetaFile(rawId);
  const bodyPath = itemBodyFile(rawId);
  if (fs.existsSync(metaPath) && fs.existsSync(bodyPath)) {
    const existing = readJsonChecked<NoteMeta | null>(metaPath, null);
    if (existing.ok && existing.value) {
      return toIndexEntry(existing.value, fs.readFileSync(bodyPath, "utf8"));
    }
  }
  const body = typeof raw.body === "string" ? raw.body : "";
  const meta = buildLegacyMeta(rawId, raw, body);
  ensureDir(itemDir(rawId));
  writeFileAtomic(bodyPath, body);
  writeJson(metaPath, meta);
  return toIndexEntry(meta, body);
}

/**
 * 如检测到未迁移的 `bug-notes.json` 则执行一次幂等迁移。
 * 旧文件损坏时返回 `{ migrated: false, count: 0, error }`，由上层进入拒写保护态。
 */
export function migrateLegacyIfNeeded(): MigrateResult {
  const src = notesFile();
  if (!fs.existsSync(src) || fs.existsSync(migratedMarkerFile())) {
    return { migrated: false, count: 0 };
  }
  const checked = readJsonChecked<LegacyStore>(src, {});
  if (!checked.ok) {
    return { migrated: false, count: 0, error: checked.error ?? "unreadable" };
  }
  const backup = legacyBackupFile();
  if (!fs.existsSync(backup)) {
    ensureDir(path.dirname(backup));
    fs.copyFileSync(src, backup);
  }
  if (!fs.existsSync(foldersFile())) {
    writeJson(foldersFile(), { version: 2, folders: defaultFolders(Date.now()) });
  }
  const rawNotes = Array.isArray(checked.value.notes) ? checked.value.notes : [];
  const entries: NoteIndexEntry[] = [];
  for (const raw of rawNotes) {
    if (!raw || typeof raw !== "object") continue;
    const entry = migrateOne(raw);
    if (entry) entries.push(entry);
  }
  entries.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  writeJson(indexFile(), { version: 2, entries });
  writeJson(migratedMarkerFile(), { version: 2, at: Date.now(), count: entries.length });
  return { migrated: true, count: entries.length };
}
