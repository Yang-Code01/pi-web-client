/**
 * 笔记 WS 帧分发器：同时服务 v2 文件夹/标签/置顶/移动/附件帧与老版 notes.* 帧。
 * 广播始终带上 `{ type: "notes", notes, folders }`，兼容老客户端与探针。
 */
import {
  addShot,
  deleteFolder,
  deleteNote,
  listFolders,
  listNotes,
  moveNote,
  purgeTrash,
  removeNoteAsset,
  removeShot,
  saveFolder,
  saveNote,
  setNoteLife,
  setNotePin,
  setNoteStatus,
  setNoteTags,
} from "./store.ts";
import type { FolderIcon, NoteKind, NoteLife, NoteMode, NoteStatus } from "./types.ts";

export interface NotesWsDeps {
  send: (msg: unknown) => void;
  broadcast: (msg: unknown) => void;
  log: (msg: string) => void;
}

function asStr(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function pushNotes(broadcast: (msg: unknown) => void): void {
  broadcast({ type: "notes", notes: listNotes(), folders: listFolders() });
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function handleSave(msg: Record<string, unknown>, deps: NotesWsDeps): void {
  try {
    const note = saveNote({
      id: typeof msg.id === "string" ? msg.id : undefined,
      folderId: typeof msg.folderId === "string" ? msg.folderId : undefined,
      kind: msg.kind as NoteKind | undefined,
      status: msg.status as NoteStatus | undefined,
      mode: msg.mode as NoteMode | undefined,
      title: typeof msg.title === "string" ? msg.title : undefined,
      body: typeof msg.body === "string" ? msg.body : undefined,
      tags: Array.isArray(msg.tags) ? msg.tags.filter((x): x is string => typeof x === "string") : undefined,
      pinned: typeof msg.pinned === "boolean" ? msg.pinned : undefined,
    });
    pushNotes(deps.broadcast);
    deps.send({ type: "notes.saved", note });
  } catch (err) {
    deps.send({ type: "notes.saved", error: errMsg(err) });
  }
}

function handleNoteMutate(deps: NotesWsDeps, fn: () => unknown): void {
  try {
    const note = fn();
    if (note) {
      pushNotes(deps.broadcast);
      deps.send({ type: "notes.saved", note });
    } else {
      deps.send({ type: "notes.saved", error: "这条记录已经不在了" });
    }
  } catch (err) {
    deps.send({ type: "notes.saved", error: errMsg(err) });
  }
}

function handleFolder(type: string, msg: Record<string, unknown>, deps: NotesWsDeps): void {
  try {
    if (type === "notes.folder.save") {
      saveFolder({
        id: typeof msg.id === "string" ? msg.id : undefined,
        parentId: typeof msg.parentId === "string" ? msg.parentId : null,
        name: asStr(msg.name),
        icon: typeof msg.icon === "string" ? (msg.icon as FolderIcon) : undefined,
        order: typeof msg.order === "number" ? msg.order : undefined,
      });
    } else {
      deleteFolder(asStr(msg.id));
    }
    pushNotes(deps.broadcast);
  } catch (err) {
    deps.send({ type: "notes.saved", error: errMsg(err) });
  }
}

function handleShot(type: string, msg: Record<string, unknown>, deps: NotesWsDeps): void {
  const id = asStr(msg.id);
  try {
    if (type === "notes.shot") {
      const dataUrl = typeof msg.dataUrl === "string" ? msg.dataUrl : asStr(msg.data);
      const out = addShot(id, dataUrl);
      pushNotes(deps.broadcast);
      deps.send({ type: "notes.shot", id, path: out.path, shots: out.shots, asset: out.asset });
    } else {
      const shots = removeShot(id, asStr(msg.path));
      pushNotes(deps.broadcast);
      deps.send({ type: "notes.shot", id, shots });
    }
  } catch (err) {
    deps.send({ type: "notes.shot", id, error: errMsg(err) });
  }
}

function handleLifecycle(type: string, msg: Record<string, unknown>, deps: NotesWsDeps): boolean {
  if (type === "notes.delete") {
    const id = asStr(msg.id);
    if (deleteNote(id)) {
      deps.log(`note deleted ${id}`);
      pushNotes(deps.broadcast);
    } else deps.send({ type: "notes.saved", error: "这条记录已经不在了" });
    return true;
  }
  if (type === "notes.purge") {
    try {
      const id = asStr(msg.id);
      purgeTrash(id ? [id] : undefined);
      pushNotes(deps.broadcast);
    } catch (err) {
      deps.send({ type: "notes.saved", error: errMsg(err) });
    }
    return true;
  }
  if (type === "notes.shot" || type === "notes.shot.remove") {
    handleShot(type, msg, deps);
    return true;
  }
  if (type === "notes.asset.remove") {
    handleNoteMutate(deps, () => removeNoteAsset(asStr(msg.id), asStr(msg.assetId)));
    return true;
  }
  return false;
}

/** 处理 `notes.*` WS 帧；返回 true 表示已消费。 */
export function handleNotesWs(msg: Record<string, unknown>, deps: NotesWsDeps): boolean {
  const type = asStr(msg.type);
  if (!type.startsWith("notes.")) return false;
  if (type === "notes.list") {
    deps.send({ type: "notes", notes: listNotes(), folders: listFolders() });
    return true;
  }
  if (type === "notes.save") {
    handleSave(msg, deps);
    return true;
  }
  if (type === "notes.status") {
    handleNoteMutate(deps, () => setNoteStatus(asStr(msg.id), msg.status as NoteStatus));
    return true;
  }
  if (type === "notes.pin") {
    handleNoteMutate(deps, () => setNotePin(asStr(msg.id), Boolean(msg.pinned)));
    return true;
  }
  if (type === "notes.move") {
    handleNoteMutate(deps, () => moveNote(asStr(msg.id), asStr(msg.folderId)));
    return true;
  }
  if (type === "notes.tags") {
    const tags = Array.isArray(msg.tags) ? msg.tags.filter((x): x is string => typeof x === "string") : [];
    handleNoteMutate(deps, () => setNoteTags(asStr(msg.id), tags));
    return true;
  }
  if (type === "notes.life") {
    handleNoteMutate(deps, () => setNoteLife(asStr(msg.id), asStr(msg.life) as NoteLife));
    return true;
  }
  if (type === "notes.folder.save" || type === "notes.folder.delete") {
    handleFolder(type, msg, deps);
    return true;
  }
  return handleLifecycle(type, msg, deps);
}
