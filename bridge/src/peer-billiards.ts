import type http from "node:http";
import { BodyTooLargeError } from "./http-io.ts";
import type { PeerHost } from "./peer.ts";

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
  "/api/peer/billiards/open": { method: "POST", run: (c) => c.peer.billiardsOpen() },
  "/api/peer/billiards/state": { method: "GET", run: (c) => c.peer.billiardsState() },
  "/api/peer/billiards/act": {
    method: "POST",
    run: (c) => c.peer.billiardsAct(c.body.act, Number(c.body.rev)),
  },
  "/api/peer/billiards/leave": { method: "POST", run: (c) => c.peer.billiardsLeave() },
  "/api/peer/billiards/close": { method: "POST", run: (c) => c.peer.billiardsClose() },
};

async function readBodyOrVoid(ctx: PeerBilliardsCtx): Promise<{ ok: true; body: unknown } | { ok: false }> {
  try {
    return { ok: true, body: await ctx.readBody(ctx.req) };
  } catch (err) {
    if (ctx.res.destroyed || ctx.res.headersSent) return { ok: false };
    const tooLarge = err instanceof BodyTooLargeError || /too large/i.test((err as Error)?.message ?? "");
    ctx.json(ctx.res, tooLarge ? 413 : 400, {
      error: tooLarge ? "请求体太大了" : `请求体读不出来：${(err as Error)?.message ?? "不是合法的 JSON"}`,
    });
    return { ok: false };
  }
}

function respondError(ctx: PeerBilliardsCtx, err: unknown): void {
  const anyErr = err as { status?: unknown; message?: unknown; state?: unknown };
  const status = typeof anyErr?.status === "number" ? anyErr.status : 400;
  const body: Record<string, unknown> = { error: String(anyErr?.message ?? err) };
  // 409 会带最新状态回来，页面拿它续上，别在桥这一层吃掉。
  if (anyErr?.state) body.state = anyErr.state;
  ctx.json(ctx.res, status, body);
}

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
