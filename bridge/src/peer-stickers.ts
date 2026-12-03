/**
 * `/api/peer/stickers/*` 的五条路由：表情列表 / 收藏 / 删除 / 取图 / 发送。
 *
 * 从 `bridge/src/index.ts` 整块搬出来的 —— 那个文件登记在 `size-budget.json` 里、只许变小（D498），
 * 而 #865 要在同一处挂 `/api/learning/*`。**行为一个字都没改** —— 路径、方法、状态码（列表与收藏失败
 * 400、取图失败 404）、文案、上限（收藏 5 MB、取图缓存一天）全照旧。
 */
import type http from "node:http";
import { json, readRawOr } from "./http-io.ts";
import type { PeerHost } from "./peer.ts";

export interface PeerStickersCtx {
  url: URL;
  req: http.IncomingMessage;
  res: http.ServerResponse;
  peer: PeerHost;
  /** 桥的读体函数（返回 any）：这里先收进 unknown 再收窄。 */
  readBody: (req: http.IncomingMessage) => Promise<unknown>;
}

const STICKER_MAX = 5 * 1024 * 1024;

type Body = Record<string, unknown>;

async function bodyOf(ctx: PeerStickersCtx): Promise<Body> {
  const raw = await ctx.readBody(ctx.req).catch(() => ({}));
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Body) : {};
}

/**
 * id / 对端节点名：只认字符串与数字。原来那处是 `String(body?.id ?? "")`，对象会变成
 * `[object Object]` 丢给 peer；这里直接当空 —— 正常调用方本来就只发字符串。
 */
function idOf(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  return "";
}

/** 认领了就返回 true（响应已经写完）；别的方法 / 路径交回给上层。 */
export async function handlePeerStickersRoute(ctx: PeerStickersCtx): Promise<boolean> {
  const path = ctx.url.pathname;
  const method = ctx.req.method ?? "GET";
  if (path === "/api/peer/stickers" && method === "GET") return list(ctx);
  if (path === "/api/peer/stickers/add" && method === "POST") return add(ctx);
  if (path === "/api/peer/stickers/remove" && method === "POST") return remove(ctx);
  if (path === "/api/peer/stickers/send" && method === "POST") return send(ctx);
  if (path === "/api/peer/stickers/raw" && method === "GET") return rawSticker(ctx);
  return false;
}

async function list(ctx: PeerStickersCtx): Promise<boolean> {
  try {
    json(ctx.res, 200, await ctx.peer.stickers());
  } catch (err) {
    json(ctx.res, 400, { error: (err as Error).message });
  }
  return true;
}

/** 收藏一张：原始字节，上限 5 MB。 */
async function add(ctx: PeerStickersCtx): Promise<boolean> {
  const data = await readRawOr(ctx.res, ctx.req, STICKER_MAX, "表情太大了（上限 5 MB）");
  if (!data) return true;
  // 名字带空了就用默认名：`?? "…"` 会把这个空串留下（原来那行是 `||`，行为不变）。
  const wanted = ctx.url.searchParams.get("name");
  const name = wanted && wanted.length > 0 ? wanted : "表情.png";
  try {
    json(ctx.res, 200, await ctx.peer.addSticker(name, data));
  } catch (err) {
    json(ctx.res, 400, { error: (err as Error).message });
  }
  return true;
}

async function remove(ctx: PeerStickersCtx): Promise<boolean> {
  const body = await bodyOf(ctx);
  try {
    json(ctx.res, 200, await ctx.peer.removeSticker(idOf(body.id)));
  } catch (err) {
    json(ctx.res, 400, { error: (err as Error).message });
  }
  return true;
}

async function send(ctx: PeerStickersCtx): Promise<boolean> {
  const body = await bodyOf(ctx);
  try {
    json(ctx.res, 200, await ctx.peer.sendSticker(idOf(body.peer), idOf(body.id)));
  } catch (err) {
    json(ctx.res, 400, { error: (err as Error).message });
  }
  return true;
}

/** 取图：二进制原样回，缓存一天（表情不会变，重复取图别每次都穿到 peer）。 */
async function rawSticker(ctx: PeerStickersCtx): Promise<boolean> {
  try {
    const upstream = await ctx.peer.stickerStream(ctx.url.searchParams.get("id") ?? "");
    if (!upstream.ok) {
      json(ctx.res, upstream.status, { error: "没有这个表情" });
      return true;
    }
    const buf = Buffer.from(await upstream.arrayBuffer());
    ctx.res.writeHead(200, {
      "content-type": upstream.headers.get("content-type") ?? "application/octet-stream",
      "content-length": buf.length,
      "cache-control": "private, max-age=86400",
    });
    ctx.res.end(buf);
  } catch (err) {
    json(ctx.res, 404, { error: (err as Error).message });
  }
  return true;
}
