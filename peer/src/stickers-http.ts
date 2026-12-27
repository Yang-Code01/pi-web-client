/**
 * 「我的表情」回环 HTTP 路由（从 `http.ts` 拆出，守住行数预算，并支持 `via: "pi"`）。
 */
import fs from "node:fs";
import type http from "node:http";
import type { Files } from "./files.ts";
import { mimeOf } from "./files.ts";
import { json, readRaw } from "./httpkit.ts";
import { MAX_STICKER_BYTES, addSticker, listStickers, removeSticker, stickerCopy, stickerPath } from "./stickers.ts";
import { viaOf } from "./via.ts";

export interface StickersHttpCtx {
  url: URL;
  req: http.IncomingMessage;
  res: http.ServerResponse;
  loopback: boolean;
  files: Files;
  readBody: (req: http.IncomingMessage) => Promise<unknown>;
}

const asRecord = (raw: unknown): Record<string, unknown> =>
  raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};

const asStr = (v: unknown): string => (typeof v === "string" ? v : "");

async function addStickerRoute(ctx: StickersHttpCtx): Promise<void> {
  const data = await readRaw(ctx.req, MAX_STICKER_BYTES).catch(() => null);
  if (!data) {
    json(ctx.res, 413, { error: "表情太大了（上限 5 MB）" });
    return;
  }
  try {
    json(ctx.res, 200, { ok: true, sticker: addSticker(ctx.url.searchParams.get("name") ?? "表情.png", data) });
  } catch (err) {
    json(ctx.res, 400, { error: (err as Error).message });
  }
}

async function sendStickerRoute(ctx: StickersHttpCtx): Promise<void> {
  const body = asRecord(await ctx.readBody(ctx.req).catch(() => ({})));
  const peerId = asStr(body.peer);
  if (!peerId) {
    json(ctx.res, 400, { error: "缺 peer" });
    return;
  }
  try {
    const copy = stickerCopy(asStr(body.id));
    json(ctx.res, 200, await ctx.files.send(peerId, copy.path, copy.name, viaOf(body.via)));
  } catch (err) {
    json(ctx.res, 400, { error: (err as Error).message });
  }
}

function rawStickerRoute(ctx: StickersHttpCtx): void {
  const file = stickerPath(ctx.url.searchParams.get("id") ?? "");
  if (!file) {
    json(ctx.res, 404, { error: "没有这个表情" });
    return;
  }
  const stat = fs.statSync(file);
  ctx.res.writeHead(200, {
    "content-type": mimeOf(file),
    "content-length": stat.size,
    "cache-control": "private, max-age=86400",
  });
  fs.createReadStream(file).pipe(ctx.res);
}

export async function handleStickersHttp(ctx: StickersHttpCtx): Promise<boolean> {
  const { url, req, res, loopback } = ctx;
  if (!url.pathname.startsWith("/stickers")) return false;
  if (!loopback) return (json(res, 403, { error: "只对回环开放" }), true);
  const key = `${req.method ?? ""} ${url.pathname}`;
  if (key === "GET /stickers") return (json(res, 200, { ok: true, stickers: listStickers() }), true);
  if (key === "POST /stickers/add") return (await addStickerRoute(ctx), true);
  if (key === "POST /stickers/remove") {
    const body = asRecord(await ctx.readBody(req).catch(() => ({})));
    return (json(res, 200, { ok: removeSticker(asStr(body.id)) }), true);
  }
  if (key === "GET /stickers/raw") return (rawStickerRoute(ctx), true);
  if (key === "POST /stickers/send") return (await sendStickerRoute(ctx), true);
  return false;
}
