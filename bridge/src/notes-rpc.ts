/**
 * `notes.*` 那一组帧（D529 从 index.ts 搬出来）。
 *
 * 记录面板的读写都在这里：列表、存一条、改状态、挪文件夹、删除、截图、归档 / 复原、清垃圾箱。
 * 它们和 pi 的会话无关 —— 用户自己的随手记，不 step-up、不隧道拦截（登录进来的就是本人）。
 *
 * 搬出来的理由只有一条：index.ts 贴着行数棘轮（D498），而挪文件夹让它又多了一帧。
 * 行为一个字没改：每个 case 的 try/catch 回执、`notes.saved { error }` 的形状都照抄。
 */
import {
  addShot,
  deleteNote,
  listNotes,
  purgeTrash,
  removeShot,
  saveNote,
  setNoteFolder,
  setNoteLife,
  setNoteStatus,
  type NoteKind,
  type NoteLife,
  type NoteMode,
  type NoteStatus,
} from "./notes.ts";

/** 这一组帧的名字：index.ts 的 switch 用它一次认领全部（每个 case 都写一遍会多出十几行）。 */
export const NOTES_FRAMES = [
  "notes.list",
  "notes.save",
  "notes.status",
  "notes.folder",
  "notes.delete",
  "notes.shot",
  "notes.shot.remove",
  "notes.life",
  "notes.purge",
] as const;

export type NotesFrame = (typeof NOTES_FRAMES)[number];

export interface NotesRpcHost {
  /** 回一帧给发话的那个页面。 */
  send: (msg: Record<string, unknown>) => void;
  /** 给所有页面推一份新列表。 */
  broadcast: (msg: Record<string, unknown>) => void;
  log: (text: string) => void;
}

/** 帧里的字段一律当 unknown 读：不是字符串就当没有（`String(对象)` 会变成 "[object Object]"）。 */
const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** 异常的文字：`Error` 取 message，其它 `String()` 一下。 */
const errText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** 改一个字段的那两组（状态 / 文件夹）共用一套回执。 */
function field(type: NotesFrame, msg: Record<string, unknown>, host: NotesRpcHost): void {
  try {
    const id = str(msg.id);
    const note =
      type === "notes.folder" ? setNoteFolder(id, str(msg.folder)) : setNoteStatus(id, msg.status as NoteStatus);
    if (note) host.broadcast({ type: "notes", notes: listNotes() });
    else host.send({ type: "notes.saved", error: "这条记录已经不在了" });
  } catch (err: unknown) {
    host.send({ type: "notes.saved", error: errText(err) });
  }
}

function shot(type: NotesFrame, msg: Record<string, unknown>, host: NotesRpcHost): void {
  try {
    const id = str(msg.id);
    if (type === "notes.shot") {
      const out = addShot(id, str(msg.dataUrl) || str(msg.data));
      host.broadcast({ type: "notes", notes: listNotes() });
      host.send({ type: "notes.shot", id, path: out.path, shots: out.shots });
    } else {
      const shots = removeShot(id, str(msg.path));
      host.broadcast({ type: "notes", notes: listNotes() });
      host.send({ type: "notes.shot", id, shots });
    }
  } catch (err: unknown) {
    host.send({ type: "notes.shot", id: str(msg.id), error: errText(err) });
  }
}

/** 剩下的四件：存一条、删除、归档 / 复原、清垃圾箱。 */
function rest(type: NotesFrame, msg: Record<string, unknown>, host: NotesRpcHost): void {
  try {
    if (type === "notes.save") {
      const note = saveNote({
        id: typeof msg.id === "string" ? msg.id : undefined,
        kind: msg.kind as NoteKind | undefined,
        folder: typeof msg.folder === "string" ? msg.folder : undefined,
        mode: msg.mode as NoteMode | undefined,
        title: typeof msg.title === "string" ? msg.title : undefined,
        body: typeof msg.body === "string" ? msg.body : undefined,
      });
      host.broadcast({ type: "notes", notes: listNotes() });
      host.send({ type: "notes.saved", note });
      return;
    }
    if (type === "notes.life") {
      const note = setNoteLife(str(msg.id), str(msg.life) as NoteLife);
      host.broadcast({ type: "notes", notes: listNotes() });
      host.send({ type: "notes.saved", note });
      return;
    }
    if (type === "notes.delete") {
      const id = str(msg.id);
      if (!deleteNote(id)) host.send({ type: "notes.saved", error: "这条记录已经不在了" });
      else {
        host.log(`note deleted ${id}`);
        host.broadcast({ type: "notes", notes: listNotes() });
      }
      return;
    }
    // 落到这里只剩 notes.purge（`ids` 不传 = 清空整个垃圾箱）。
    purgeTrash(typeof msg.id === "string" && msg.id ? [msg.id] : undefined);
    host.broadcast({ type: "notes", notes: listNotes() });
  } catch (err: unknown) {
    host.send({ type: "notes.saved", error: errText(err) });
  }
}

export function handleNotesFrame(type: NotesFrame, msg: Record<string, unknown>, host: NotesRpcHost): void {
  if (type === "notes.list") {
    host.send({ type: "notes", notes: listNotes() });
    return;
  }
  if (type === "notes.status" || type === "notes.folder") {
    field(type, msg, host);
    return;
  }
  if (type === "notes.shot" || type === "notes.shot.remove") {
    shot(type, msg, host);
    return;
  }
  rest(type, msg, host);
}
