import type http from "node:http";
import type { PeerHost } from "./peer.ts";
import { readBodyOrVoid, respondError } from "./peer-route-util.ts";

/**
 * `/api/peer/billiards/*` 的转发（#940）：页面只跟本机桥说话，桥转给本机 peer 的
 * `/game/billiards/*`。和 peer-game.ts 一样，错误状态（403/404/409）要原样带回去。
 */
export interface PeerBilliardsCtx {
  url: URL;
  req: http.IncomingMessage;
  res: http.ServerResponse;
  peer: PeerHost;
  readBody: (req: http.IncomingMessage) => Promise<unknown>;
  json: (res: http.ServerResponse, status: number, body: unknown) => void;
}

type Handler = (ctx: PeerBilliardsCtx & { body: Record<string, unknown> }) => unknown;

interface Route {
  method: "GET" | "POST";
  run: Handler;
}

const ROUTES: Record<string, Route> = {
  "/api/peer/billiards/open": { method: "POST", run: (c) => c.peer.billiardsOpen(c.body.ai === true) },
  "/api/peer/billiards/join": { method: "POST", run: (c) => c.peer.billiardsJoin(c.body) },
  "/api/peer/billiards/state": { method: "GET", run: (c) => c.peer.billiardsState() },
  "/api/peer/billiards/scores": { method: "GET", run: (c) => c.peer.billiardsScores() },
  "/api/peer/billiards/invite": {
    method: "POST",
    run: (c) => c.peer.billiardsInvite(Array.isArray(c.body.to) ? (c.body.to as string[]) : []),
  },
  "/api/peer/billiards/act": {
    method: "POST",
    run: (c) => c.peer.billiardsAct(c.body.act, Number(c.body.rev)),
  },
  "/api/peer/billiards/leave": { method: "POST", run: (c) => c.peer.billiardsLeave() },
  "/api/peer/billiards/close": { method: "POST", run: (c) => c.peer.billiardsClose() },
};

/** 认领了就返回 true（响应已经写过），不认识的路径返回 false 交回 index.ts。 */
export async function handlePeerBilliardsRoute(ctx: PeerBilliardsCtx): Promise<boolean> {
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
