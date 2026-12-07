import type http from "node:http";
import type { PoolService } from "./service.ts";

/**
 * 中八的 HTTP 端点（#949）：现在只有本机的 `/pool/*`，必须来自回环地址。
 * 局域网 `/peer/pool/*` 与邀请是 #951 的活，这一票不开放任何远端入口。
 *
 * 405 不单独回：方法和端点对不上就返回 false，交给上层的 404 / 下一组路由。
 */
export type { PoolService } from "./service.ts";

export interface PoolHttpCtx {
  pool: PoolService;
  url: URL;
  req: http.IncomingMessage;
  res: http.ServerResponse;
  loopback: boolean;
  readBody: (req: http.IncomingMessage) => Promise<Record<string, unknown>>;
  json: (res: http.ServerResponse, status: number, body: unknown) => void;
}

interface Route {
  method: "GET" | "POST";
  body?: "required";
  run: (ctx: PoolHttpCtx, body: Record<string, unknown>) => unknown;
}

const LOCAL_ROUTES: Record<string, Route> = {
  "/pool/open": { method: "POST", run: (c) => c.pool.open() },
  "/pool/state": { method: "GET", run: (c) => c.pool.state() },
  "/pool/act": { method: "POST", body: "required", run: actRoute },
  "/pool/leave": { method: "POST", run: (c) => c.pool.leave() },
  "/pool/close": { method: "POST", run: (c) => c.pool.close() },
};

/** `act` / `rev` / `key` 三个字段一起交给服务层：`rev` 挡重复提交，`key` 挡替别人出杆。 */
function actRoute(ctx: PoolHttpCtx, body: Record<string, unknown>): unknown {
  const key = typeof body.key === "string" ? body.key : undefined;
  return ctx.pool.act(body.act, Number(body.rev), key);
}

function fail(ctx: PoolHttpCtx, err: unknown): void {
  const anyErr = err as { status?: unknown; message?: unknown; state?: unknown };
  const status = typeof anyErr?.status === "number" ? anyErr.status : 400;
  const message = typeof anyErr?.message === "string" ? anyErr.message : "球桌出错了";
  const body: Record<string, unknown> = { error: message };
  if (anyErr?.state) body.state = anyErr.state;
  ctx.json(ctx.res, status, body);
}

/** 认领了这条请求就返回 true（响应已经写过），否则 false。 */
export async function handlePoolHttp(ctx: PoolHttpCtx): Promise<boolean> {
  if (!ctx.url.pathname.startsWith("/pool/")) return false;
  if (!ctx.loopback) {
    ctx.json(ctx.res, 403, { error: "只对回环开放" });
    return true;
  }
  // `Object.hasOwn`：别让 /constructor、/toString 这类原型链路径混进路由表。
  if (!Object.hasOwn(LOCAL_ROUTES, ctx.url.pathname)) return false;
  const route = LOCAL_ROUTES[ctx.url.pathname];
  if (!route || ctx.req.method !== route.method) return false;

  let body: Record<string, unknown> = {};
  if (route.body === "required") {
    const raw = await ctx.readBody(ctx.req).catch(() => null);
    if (!raw) {
      ctx.json(ctx.res, 400, { error: "请求体读不出来", retryable: false });
      return true;
    }
    body = raw;
  }
  try {
    ctx.json(ctx.res, 200, route.run(ctx, body));
  } catch (err) {
    fail(ctx, err);
  }
  return true;
}
