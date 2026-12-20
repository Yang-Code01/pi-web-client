/**
 * 笔记 HTTP 接口（`/api/notes/measure`、`/api/notes/asset`）：
 * 从 `bridge/src/index.ts` 抽出来，避免继续撑大 6000 行入口文件。
 */
import fs from "node:fs";
import type http from "node:http";
import { describeShots } from "./assets.ts";
import { addNoteAsset, getNoteAsset, listFolders, listNotes } from "./store.ts";

export interface NotesHttpDeps {
  readBody: (req: http.IncomingMessage) => Promise<unknown>;
  json: (res: http.ServerResponse, status: number, body: unknown) => void;
  broadcast: (msg: unknown) => void;
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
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
  const data = fs.readFileSync(found.abs);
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

/** 返回 true 表示已处理该请求。 */
export async function handleNotesHttp(
  url: URL,
  req: http.IncomingMessage,
  res: http.ServerResponse,
  deps: NotesHttpDeps,
): Promise<boolean> {
  if (url.pathname === "/api/notes/measure" && req.method === "POST") {
    await handleMeasure(req, res, deps);
    return true;
  }
  if (url.pathname === "/api/notes/asset" && req.method === "GET") {
    handleGetAsset(url, res, deps);
    return true;
  }
  if (url.pathname === "/api/notes/asset" && req.method === "POST") {
    await handlePostAsset(req, res, deps);
    return true;
  }
  return false;
}
