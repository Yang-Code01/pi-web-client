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

interface Route {
  /** 和 peer 侧的端点成对（peer/src/game/http.ts 的 LAN_ROUTES / LOCAL_ROUTES）。 */
  method: "GET" | "POST";
  run: Handler;
}

const ROUTES: Record<string, Route> = {
  "/api/peer/game/scores": { method: "GET", run: (c) => c.peer.gameScores() },
  "/api/peer/game/open": { method: "POST", run: (c) => c.peer.gameOpen() },
  "/api/peer/game/invite": {
    method: "POST",
    run: (c) => c.peer.gameInvite((Array.isArray(c.body.to) ? c.body.to : [c.body.to]).map(asText).filter(Boolean)),
  },
  "/api/peer/game/join": { method: "POST", run: (c) => c.peer.gameJoin(c.body) },
  "/api/peer/game/state": { method: "GET", run: (c) => c.peer.gameState() },
  "/api/peer/game/act": {
    method: "POST",
    run: (c) => c.peer.gameAct(c.body.act, Number(c.body.rev), asText(c.body.roundId)),
  },
  "/api/peer/game/leave": { method: "POST", run: (c) => c.peer.gameLeave() },
  "/api/peer/game/close": { method: "POST", run: (c) => c.peer.gameClose() },
};

/** 认领了就返回 true（响应已经写过），不认识的路径返回 false 交回 index.ts。 */
export async function handlePeerGameRoute(ctx: PeerGameCtx): Promise<boolean> {
  // `Object.hasOwn`：`ROUTES[path]` 会沿原型链认出 /toString、/constructor 这类路径。
  const path = ctx.url.pathname;
  if (!Object.hasOwn(ROUTES, path)) return false;
  const route = ROUTES[path]!;
  const method = ctx.req.method ?? "";
  // 方法必须和 peer 侧的端点成对：否则一次 GET（图片 src、链接预取）就能开桌 / 关桌 / 代打一步。
  if (method !== route.method) return false;
  let raw: unknown = {};
  if (method === "POST") {
    try {
      raw = await ctx.readBody(ctx.req);
    } catch (err) {
      // 读体失败（超过 30MB / 传一半断了）就地报错：吞成空对象会让 join/act 回「格式不对」，
      // 真正的原因（太大、断了）既不在响应里也不在日志里。
      const status =
        typeof (err as { status?: unknown })?.status === "number" ? (err as { status: number }).status : 413;
      ctx.json(ctx.res, status, { error: `请求体没读完：${(err as Error).message}` });
      return true;
    }
  }
  const body = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  try {
    ctx.json(ctx.res, 200, await route.run({ ...ctx, body }));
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
