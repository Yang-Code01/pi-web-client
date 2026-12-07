import type http from "node:http";
import type { BilliardsAction, BilliardsService } from "./service.ts";

/**
 * 中八的 HTTP 端点（#940）。和斗地主一样分两类：
 * - `/game/billiards/*`：只给本机页面用，必须来自回环地址；
 * - `/peer/game/billiards/*`：局域网形状先摆好，等 #942 接邀请与远端座位，现在还没挂到 http.ts。
 *
 * 405 不单独回：方法和端点对不上就返回 false，交给上层的 404 / 下一组路由。
 */
export type { BilliardsService } from "./service.ts";

export interface BilliardsHttpCtx {
  billiards: BilliardsService;
  url: URL;
  req: http.IncomingMessage;
  res: http.ServerResponse;
  loopback: boolean;
  readBody: (req: http.IncomingMessage) => Promise<Record<string, unknown>>;
  json: (res: http.ServerResponse, status: number, body: unknown) => void;
}

interface Route {
  method: "GET" | "POST";
  body?: "required" | "optional";
  run: (ctx: BilliardsHttpCtx, body: Record<string, unknown>) => unknown;
}

const LAN_ROUTES: Record<string, Route> = {
  "/peer/game/billiards/join": { method: "POST", body: "required", run: (c, b) => c.billiards.join(b) },
  "/peer/game/billiards/state": { method: "GET", run: (c) => c.billiards.state() },
  "/peer/game/billiards/act": { method: "POST", body: "required", run: actRoute },
};

const LOCAL_ROUTES: Record<string, Route> = {
  "/game/billiards/open": { method: "POST", body: "optional", run: (c) => c.billiards.open() },
  "/game/billiards/state": { method: "GET", run: (c) => c.billiards.state() },
  "/game/billiards/act": { method: "POST", body: "required", run: actRoute },
  "/game/billiards/leave": { method: "POST", body: "optional", run: (c) => c.billiards.leave() },
  "/game/billiards/close": { method: "POST", body: "optional", run: (c) => c.billiards.close() },
};

function actRoute(ctx: BilliardsHttpCtx, body: Record<string, unknown>): unknown {
  const act = body.act;
  if (!act || typeof act !== "object" || typeof (act as { kind?: unknown }).kind !== "string") {
    throw new HttpError(400, "act 格式不对");
  }
  const rev = Number(body.rev);
  // 缺 rev 就没法挡重复击球 / 落后状态，入口直接 400（与斗地主同一道门）。
  if (!Number.isInteger(rev)) throw new HttpError(400, "缺少 rev");
  return ctx.billiards.act(act as BilliardsAction, rev);
}

class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function fail(ctx: BilliardsHttpCtx, err: unknown): void {
  const anyErr = err as { status?: unknown; message?: unknown; state?: unknown };
  const status = typeof anyErr?.status === "number" ? anyErr.status : 400;
  const message = typeof anyErr?.message === "string" ? anyErr.message : "球桌出错了";
  const body: Record<string, unknown> = { error: message };
  if (anyErr?.state) body.state = anyErr.state;
  ctx.json(ctx.res, status, body);
}

/** 认领了这条请求就返回 true（响应已经写过），否则 false。 */
export async function handleBilliardsHttp(ctx: BilliardsHttpCtx): Promise<boolean> {
  const local = ctx.url.pathname.startsWith("/game/");
  if (local && !ctx.loopback) {
    ctx.json(ctx.res, 403, { error: "只对回环开放" });
    return true;
  }
  // `Object.hasOwn`：别让 /constructor、/toString 这类原型链路径混进路由表。
  const routes = local ? LOCAL_ROUTES : LAN_ROUTES;
  if (!Object.hasOwn(routes, ctx.url.pathname)) return false;
  const route = routes[ctx.url.pathname];
  if (!route || ctx.req.method !== route.method) return false;

  const raw = route.body ? await ctx.readBody(ctx.req).catch(() => null) : {};
  if (route.body === "required" && !raw) {
    ctx.json(ctx.res, 400, { error: "请求体读不出来", retryable: false });
    return true;
  }
  try {
    ctx.json(ctx.res, 200, await route.run(ctx, raw ?? {}));
  } catch (err) {
    fail(ctx, err);
  }
  return true;
}
