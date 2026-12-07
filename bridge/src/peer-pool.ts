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
  "/api/peer/pool/invite": { method: "POST", run: (c) => c.peer.poolInvite(toList(c.body.to)) },
  "/api/peer/pool/join": { method: "POST", run: (c) => c.peer.poolJoin(c.body.invite) },
  "/api/peer/pool/state": { method: "GET", run: (c) => c.peer.poolState(sinceOf(c.url)) },
  "/api/peer/pool/scores": { method: "GET", run: (c) => c.peer.poolScores() },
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

/** 页面已经看过第几杆：没带或不是数字就等于「什么都没看过」，peer 那边照带最近一杆。 */
function sinceOf(url: URL): number | undefined {
  const raw = url.searchParams.get("since");
  if (raw === null || raw === "") return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

/** 勾的人：单个 nodeId 也当一个列表收下，别的形状交给 peer 那边的 400。 */
function toList(raw: unknown): string[] {
  return Array.isArray(raw)
    ? raw.map((id) => (typeof id === "string" ? id : ""))
    : [typeof raw === "string" ? raw : ""];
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
