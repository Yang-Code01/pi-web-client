import type http from "node:http";
import type { PeerHost } from "./peer.ts";

/**
 * `/api/peer/game/*` 的转发（D488）：页面只跟本机桥说话，桥再转给本机 peer 进程，
 * 请求本身一次都不离开这台机器。从 `bridge/src/index.ts` 搬出来的 —— 那是
 * `size-budget.json` 里只许变小的巨石文件（D498），游戏这一坨直接写进去就超预算。
 *
 * 错误状态（403/404/409/410）要原样带回去：邀请卡靠它判断「这张桌已经满了 / 开打了 / 散了」。
 */
export interface PeerGameCtx {
  url: URL;
  req: http.IncomingMessage;
  res: http.ServerResponse;
  peer: PeerHost;
  /** 桥的读体函数（返回 any）：这里先把值收进 unknown 再收窄，别让 any 流进来。 */
  readBody: (req: http.IncomingMessage) => Promise<unknown>;
  json: (res: http.ServerResponse, status: number, body: unknown) => void;
}

/** 帧字段一律收成字符串：`String({})` 会变成 "[object Object]"，所以只认字符串 / 数字。 */
function asText(v: unknown): string {
  return typeof v === "string" ? v : typeof v === "number" ? String(v) : "";
}

type Handler = (ctx: PeerGameCtx & { body: Record<string, unknown> }) => unknown;

const ROUTES: Record<string, Handler> = {
  "/api/peer/game/scores": (c) => c.peer.gameScores(),
  "/api/peer/game/open": (c) => c.peer.gameOpen(),
  "/api/peer/game/invite": (c) =>
    c.peer.gameInvite((Array.isArray(c.body.to) ? c.body.to : [c.body.to]).map(asText).filter(Boolean)),
  "/api/peer/game/join": (c) => c.peer.gameJoin(c.body),
  "/api/peer/game/state": (c) => c.peer.gameState(),
  "/api/peer/game/act": (c) => c.peer.gameAct(c.body.act, Number(c.body.rev), asText(c.body.roundId)),
  "/api/peer/game/leave": (c) => c.peer.gameLeave(),
  "/api/peer/game/close": (c) => c.peer.gameClose(),
};

/** 认领了就返回 true（响应已经写过），不认识的路径返回 false 交回 index.ts。 */
export async function handlePeerGameRoute(ctx: PeerGameCtx): Promise<boolean> {
  const run = ROUTES[ctx.url.pathname];
  if (!run) return false;
  const method = ctx.req.method ?? "";
  if (method !== "GET" && method !== "POST") return false;
  const raw: unknown = method === "POST" ? await ctx.readBody(ctx.req).catch(() => null) : {};
  const body = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  try {
    ctx.json(ctx.res, 200, await run({ ...ctx, body }));
  } catch (err) {
    const anyErr = err as { status?: unknown; message?: unknown; state?: unknown };
    const status = typeof anyErr?.status === "number" ? anyErr.status : 400;
    const errBody: Record<string, unknown> = { error: String((err as Error).message ?? err) };
    // 409「状态落后」会把最新快照带回来，页面拿它重放那一下，别在这儿吃掉。
    if (anyErr?.state) errBody.state = anyErr.state;
    ctx.json(ctx.res, status, errBody);
  }
  return true;
}
