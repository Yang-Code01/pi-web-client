import type http from "node:http";
import type { PoolService } from "./service.ts";

/**
 * 中八的 HTTP 端点。
 *
 * - `/pool/*` 只对回环开放（页面 → 本机）。
 * - `/peer/pool/*` 是局域网入口（房主那台 → 客人那台的出站请求）。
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

/** 局域网入口：身份全靠自报 nodeId + 座位口令，桌面号与桌令牌是门票。 */
const LAN_ROUTES: Record<string, Route> = {
  "/peer/pool/join": { method: "POST", body: "required", run: (c, b) => c.pool.lanJoin(b) },
  "/peer/pool/state": { method: "GET", run: (c) => ({ state: c.pool.lanState(queryOf(c)) }) },
  "/peer/pool/act": { method: "POST", body: "required", run: (c, b) => ({ state: c.pool.lanAct(b) }) },
};

const LOCAL_ROUTES: Record<string, Route> = {
  "/pool/open": { method: "POST", run: (c) => c.pool.open() },
  "/pool/invite": { method: "POST", body: "required", run: (c, b) => c.pool.invite(toList(b.to)) },
  "/pool/join": { method: "POST", body: "required", run: (c, b) => c.pool.join(b.invite) },
  "/pool/state": { method: "GET", run: (c) => c.pool.state(sinceOf(c)) },
  "/pool/scores": { method: "GET", run: (c) => c.pool.scoresView() },
  "/pool/act": { method: "POST", body: "required", run: actRoute },
  "/pool/leave": { method: "POST", run: (c) => c.pool.leave() },
  "/pool/close": { method: "POST", run: (c) => c.pool.close() },
};

function queryOf(ctx: PoolHttpCtx): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of ctx.url.searchParams) out[k] = v;
  return out;
}

/** 页面已经看过第几杆：没带就等于「什么都没看过」，房主照带最近一杆。 */
function sinceOf(ctx: PoolHttpCtx): number | undefined {
  const raw = ctx.url.searchParams.get("since");
  if (raw === null || raw === "") return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

function toList(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : [raw];
  return list.map(asText).filter(Boolean);
}

/** `act` / `rev` / `key` 三个字段一起交给服务层：`rev` 挡重复提交，`key` 挡替别人出杆。 */
function actRoute(ctx: PoolHttpCtx, body: Record<string, unknown>): unknown {
  const key = typeof body.key === "string" ? body.key : undefined;
  return ctx.pool.act(body.act, Number(body.rev), key);
}

function asText(raw: unknown): string {
  return typeof raw === "string" ? raw : "";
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
  const path = ctx.url.pathname;
  const isLan = path.startsWith("/peer/pool/");
  if (!isLan && !path.startsWith("/pool/")) return false;
  if (!isLan && !ctx.loopback) {
    ctx.json(ctx.res, 403, { error: "只对回环开放" });
    return true;
  }
  // `Object.hasOwn`：别让 /constructor、/toString 这类原型链路径混进路由表。
  const table = isLan ? LAN_ROUTES : LOCAL_ROUTES;
  if (!Object.hasOwn(table, path)) return false;
  const route = table[path];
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
    ctx.json(ctx.res, 200, await route.run(ctx, body));
  } catch (err) {
    fail(ctx, err);
  }
  return true;
}
