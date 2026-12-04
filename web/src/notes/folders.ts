/**
 * 记录的文件夹（D529）：分类从「固定四类」换成自己建的树，一条记录只带一个路径字段。
 *
 * 为什么不存一份文件夹表：空文件夹只在「刚建完还没放东西」时才有意义，为了它要同步一份
 * 增删改 + 排序 + 冲突合并，比省下的那点推导麻烦得多。这里树是照所有记录的 `folder` 推出来的，
 * 所以只有一条规则要守：**路径等于树**（`构建与部署/热部署` 就是两层），挪一条记录 = 改它的路径。
 */
import type { Note } from "../types.ts";

/** 收件箱 = 空路径。随手记的默认归宿，也是老数据（没有 folder 字段）读出来的样子。 */
export const INBOX = "";

/** 归一：折反斜杠、去空层、每层 trim，最长 120。与服务端 `normFolder` 同一套规则。 */
export function normFolder(raw: string): string {
  return String(raw ?? "")
    .replace(/\\/g, "/")
    .split("/")
    .map((part) => part.replace(/\p{Cc}/gu, "").trim())
    .filter(Boolean)
    .join("/")
    .slice(0, 120)
    .replace(/\/+$/, "");
}

export function noteFolder(n: Pick<Note, "folder">): string {
  return normFolder(n.folder ?? INBOX);
}

/** 一条记录在不在这个文件夹里（含所有子组）。 */
export function inFolder(n: Pick<Note, "folder">, path: string): boolean {
  const f = noteFolder(n);
  if (!path) return f === INBOX;
  return f === path || f.startsWith(path + "/");
}

/** 路径的最后一段（树上显示的那几个字）；收件箱没有路径，给它的名字。 */
export function leafOf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** 路径的每一级，用来显示「构建与部署 / 热部署」。 */
export function pathParts(path: string): string[] {
  return path ? path.split("/") : [];
}

export interface FolderNode {
  /** 全路径，也是这一行在树里的键。 */
  path: string;
  /** 这一层叫什么。 */
  name: string;
  depth: number;
  /** 连同子组一共几条。 */
  total: number;
  /** 连同子组还有几条待处理。 */
  pending: number;
  hasChildren: boolean;
}

/**
 * 把一堆记录折成一棵扁平的树（前序），行里带上深度、总数、待处理数。
 * 收件箱永远排在第一个：没有它，随手记的那几条就没有落脚的入口。
 */
export function treeRows(notes: Note[]): FolderNode[] {
  const liveNotes = notes.filter((n) => !n.deletedAt && !n.archivedAt);
  const totals = new Map<string, { total: number; pending: number }>();
  const bump = (path: string, pending: boolean): void => {
    const cur = totals.get(path) ?? { total: 0, pending: 0 };
    cur.total += 1;
    if (pending) cur.pending += 1;
    totals.set(path, cur);
  };
  // 一条记录会给它自己的路径以及每一个祖先各记一次：所以「构建与部署」的数字包含「热部署」。
  for (const n of liveNotes) {
    const path = noteFolder(n);
    const isPending = n.status === "pending";
    if (!path) {
      bump(INBOX, isPending);
      continue;
    }
    const parts = path.split("/");
    for (let i = 1; i <= parts.length; i++) bump(parts.slice(0, i).join("/"), isPending);
  }

  const parentOf = (path: string): string => {
    const at = path.lastIndexOf("/");
    return at < 0 ? "" : path.slice(0, at);
  };
  const paths = [...totals.keys()].filter(Boolean).sort((a, b) => a.localeCompare(b, "zh-Hans-CN"));
  const rows: FolderNode[] = [];
  const add = (path: string, depth: number): void => {
    const stat = totals.get(path) ?? { total: 0, pending: 0 };
    const kids = paths.filter((p) => parentOf(p) === path);
    rows.push({
      path,
      name: leafOf(path),
      depth,
      total: stat.total,
      pending: stat.pending,
      hasChildren: kids.length > 0,
    });
    for (const child of kids) add(child, depth + 1);
  };

  const inbox = totals.get(INBOX);
  if (inbox) {
    rows.push({ path: INBOX, name: "", depth: 0, total: inbox.total, pending: inbox.pending, hasChildren: false });
  }
  for (const top of paths.filter((p) => parentOf(p) === "")) add(top, 0);
  return rows;
}

/** 所有能当「移到…」目标的路径（含每一级祖先），给菜单用。 */
export function folderChoices(notes: Note[]): string[] {
  return treeRows(notes).map((r) => r.path);
}
