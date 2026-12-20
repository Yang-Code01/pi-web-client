/** 笔记系统（v2）前端类型定义：从 `web/src/types.ts` 拆出，控制巨石文件体积。 */
export type NoteKind = "bug" | "change" | "idea" | "chore";
export type NoteStatus = "none" | "pending" | "done" | "dropped";
export type FolderIcon = "inbox" | "folder" | "bug" | "sparkle" | "book" | "code" | "change" | "checklist";
export type NoteMode = "quick" | "form" | "long";

export interface NotesLayout {
  nav: "open" | "rail";
  list: "open" | "closed";
}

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

export interface Note {
  id: string;
  folderId?: string;
  kind: NoteKind;
  status: NoteStatus;
  mode?: NoteMode;
  title: string;
  body: string;
  tags?: string[];
  pinned?: boolean;
  shots: string[];
  assets?: NoteAsset[];
  excerpt?: string;
  todoDone?: number;
  todoTotal?: number;
  createdAt: number;
  updatedAt: number;
  archivedAt: number | null;
  deletedAt: number | null;
  origin?: NoteOrigin;
}
