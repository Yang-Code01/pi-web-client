/**
 * 笔记 HTTP 接口（`/api/notes/{measure,asset,index,search,item}`）：
 * 从 `bridge/src/index.ts` 抽出来，避免继续撑大 6000 行入口文件。
 */
import fs from "node:fs";
import type http from "node:http";
import { describeShots } from "./assets.ts";
import { searchNotes, type NoteSearchQuery } from "./search.ts";
import { addNoteAsset, getNote, getNoteAsset, listFolders, listIndex, listNotes } from "./store.ts";
import { errMsg, NOTE_STATUSES, type NoteStatus } from "./types.ts";

export interface NotesHttpDeps {
  readBody: (req: http.IncomingMessage) => Promise<unknown>;
  json: (res: http.ServerResponse, status: number, body: unknown) => void;
  broadcast: (msg: unknown) => void;
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
}

async function handleMeasure(req: http.IncomingMessage, res: http.ServerResponse, deps: NotesHttpDeps): Promise<void> {
  const body = asRecord(await deps.readBody(req).catch(() => ({})));
  const rawPaths = body.paths;
  const paths = Array.isArray(rawPaths) ? rawPaths.filter((x): x is string => typeof x === "string") : [];
  try {
    deps.json(res, 200, { shots: await describeShots(paths) });
  } catch (err) {
    deps.json(res, 400, { error: errMsg(err) });
  }
}

function handleGetAsset(url: URL, res: http.ServerResponse, deps: NotesHttpDeps): void {
  const found = getNoteAsset(url.searchParams.get("note") ?? "", url.searchParams.get("id") ?? "");
  if (!found) {
    deps.json(res, 404, { error: "找不到这个附件" });
    return;
  }
  let data: Buffer;
  try {
    data = fs.readFileSync(found.abs);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    deps.json(res, code === "ENOENT" ? 404 : 500, { error: code === "ENOENT" ? "附件已不存在" : errMsg(err) });
    return;
  }
  const headers: Record<string, string> = {
    "content-type": found.asset.mime || "application/octet-stream",
    "content-length": String(data.length),
    "cache-control": "private, max-age=3600",
    "x-content-type-options": "nosniff",
  };
  if (found.asset.kind === "file") {
    headers["content-disposition"] = `attachment; filename*=UTF-8''${encodeURIComponent(found.asset.name)}`;
  }
  res.writeHead(200, headers);
  res.end(data);
}

async function handlePostAsset(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  deps: NotesHttpDeps,
): Promise<void> {
  const body = asRecord(await deps.readBody(req).catch(() => ({})));
  try {
    const out = addNoteAsset(typeof body.noteId === "string" ? body.noteId : "", {
      name: typeof body.name === "string" ? body.name : "attachment",
      mime: typeof body.mime === "string" ? body.mime : undefined,
      dataUrl: typeof body.dataUrl === "string" ? body.dataUrl : undefined,
      inline: Boolean(body.inline),
    });
    deps.broadcast({ type: "notes", notes: listNotes(), folders: listFolders() });
    deps.json(res, 200, { asset: out.asset, url: out.url, note: out.note });
  } catch (err) {
    deps.json(res, 400, { error: errMsg(err) });
  }
}

function handleSearch(url: URL, res: http.ServerResponse, deps: NotesHttpDeps): void {
  const statusRaw = url.searchParams.get("status") ?? "";
  const status: NoteStatus | "all" | undefined = NOTE_STATUSES.includes(statusRaw as NoteStatus)
    ? (statusRaw as NoteStatus)
    : undefined;
  const viewRaw = url.searchParams.get("view") ?? "";
  const view: NoteSearchQuery["view"] =
    viewRaw === "archived" || viewRaw === "trash" || viewRaw === "all" ? viewRaw : "active";
  const notes = searchNotes({
    q: url.searchParams.get("q") ?? undefined,
    folderId: url.searchParams.get("folder") ?? undefined,
    tag: url.searchParams.get("tag") ?? undefined,
    status,
    view,
  });
  deps.json(res, 200, { notes });
}

function handleNotesGet(url: URL, res: http.ServerResponse, deps: NotesHttpDeps): boolean {
  if (url.pathname === "/api/notes/asset") {
    handleGetAsset(url, res, deps);
    return true;
  }
  if (url.pathname === "/api/notes/index") {
    deps.json(res, 200, listIndex());
    return true;
  }
  if (url.pathname === "/api/notes/search") {
    handleSearch(url, res, deps);
    return true;
  }
  if (url.pathname === "/api/notes/item") {
    const note = getNote(url.searchParams.get("id") ?? "");
    deps.json(res, note ? 200 : 404, note ? { note } : { error: "找不到这条笔记" });
    return true;
  }
  return false;
}

/** 返回 true 表示已处理该请求。 */
export async function handleNotesHttp(
  url: URL,
  req: http.IncomingMessage,
  res: http.ServerResponse,
  deps: NotesHttpDeps,
): Promise<boolean> {
  if (!url.pathname.startsWith("/api/notes/")) return false;
  if (req.method === "GET") return handleNotesGet(url, res, deps);
  if (req.method !== "POST") return false;
  if (url.pathname === "/api/notes/measure") {
    await handleMeasure(req, res, deps);
    return true;
  }
  if (url.pathname === "/api/notes/asset") {
    await handlePostAsset(req, res, deps);
    return true;
  }
  return false;
}
