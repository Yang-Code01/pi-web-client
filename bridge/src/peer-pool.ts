import type http from "node:http";
import type { PeerHost } from "./peer.ts";
import { readBodyOrVoid, respondError } from "./peer-route-util.ts";

/**
 * `/api/peer/pool/*` 的转发（#949）：页面只跟本机桥说话，桥转给本机 peer 的 `/pool/*`。
 * 错误状态（403/404/409）原样带回去，409 一起回来的最新快照也要透传到页面。
 */
export interface PeerPoolCtx {
  url: URL;
  req: http.IncomingMessage;
  res: http.ServerResponse;
  peer: PeerHost;
  readBody: (req: http.IncomingMessage) => Promise<unknown>;
  json: (res: http.ServerResponse, status: number, body: unknown) => void;
}

type Handler = (ctx: PeerPoolCtx & { body: Record<string, unknown> }) => unknown;

interface Route {
  method: "GET" | "POST";
  run: Handler;
}

const ROUTES: Record<string, Route> = {
  "/api/peer/pool/open": { method: "POST", run: (c) => c.peer.poolOpen() },
  "/api/peer/pool/state": { method: "GET", run: (c) => c.peer.poolState() },
  "/api/peer/pool/act": {
    method: "POST",
    run: (c) => c.peer.poolAct(c.body.act, Number(c.body.rev), keyOf(c.body.key)),
  },
  "/api/peer/pool/leave": { method: "POST", run: (c) => c.peer.poolLeave() },
  "/api/peer/pool/close": { method: "POST", run: (c) => c.peer.poolClose() },
};

/** 座位口令只认字符串：别的形状当没带，由 peer 那边的 403 说了算。 */
function keyOf(raw: unknown): string | undefined {
  return typeof raw === "string" ? raw : undefined;
}

/** 认领了就返回 true（响应已经写过），不认识的路径返回 false 交回 index.ts。 */
export async function handlePeerPoolRoute(ctx: PeerPoolCtx): Promise<boolean> {
  const path = ctx.url.pathname;
  if (!Object.hasOwn(ROUTES, path)) return false;
  const route = ROUTES[path];
  if (!route) return false;
  if ((ctx.req.method ?? "") !== route.method) return false;
  let raw: unknown = {};
  if (route.method === "POST") {
    const read = await readBodyOrVoid(ctx);
    if (!read.ok) return true;
    raw = read.body;
  }
  const body = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  try {
    ctx.json(ctx.res, 200, await route.run({ ...ctx, body }));
  } catch (err) {
    respondError(ctx, err);
  }
  return true;
}
