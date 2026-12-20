/** 笔记存储 v2 的路径定义：单篇独立目录 + 轻量索引，保留旧 bug-notes.json 路径常量供迁移与兼容。 */
import { statePath } from "../paths.ts";

export function notesRoot(): string {
  return statePath("notes");
}

/** v1 单文件记录库路径（迁移源；不主动删除，只读保留）。 */
export function notesFile(): string {
  return statePath("notes", "bug-notes.json");
}

export function legacyBackupFile(): string {
  return statePath("notes", ".backup", "bug-notes.v1.json.bak");
}

export function migratedMarkerFile(): string {
  return statePath("notes", ".migrated-v2");
}

export function foldersFile(): string {
  return statePath("notes", "folders.json");
}

export function indexFile(): string {
  return statePath("notes", "index.json");
}

export function itemsRoot(): string {
  return statePath("notes", "items");
}

export function itemDir(id: string): string {
  return statePath("notes", "items", id);
}

export function itemMetaFile(id: string): string {
  return statePath("notes", "items", id, "meta.json");
}

export function itemBodyFile(id: string): string {
  return statePath("notes", "items", id, "body.html");
}

export function itemAssetsDir(id: string): string {
  return statePath("notes", "items", id, "assets");
}

/** v1 截图目录（兼容旧路径查询/迁移）。 */
export function legacyAssetsDir(id: string): string {
  return statePath("notes", "assets", id);
}

/** 对外保持同名：返回笔记附件目录。 */
export function assetsDir(id: string): string {
  return itemAssetsDir(id);
}
