import type http from "node:http";
import { BodyTooLargeError } from "./http-io.ts";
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
  if (typeof v === "string") return v;
  if (typeof v === "number") return String(v);
  return "";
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
  // 中八 3D：与斗地主平行的另一块。
  "/api/peer/tk27/discover": { method: "GET", run: (c) => c.peer.tk27("GET", "/api/discover") },
  "/api/peer/tk27/me": { method: "GET", run: (c) => c.peer.tk27("GET", "/api/me") },
  "/api/peer/tk27/open": { method: "POST", run: (c) => c.peer.tk27("POST", "/api/open", c.body) },
  "/api/peer/tk27/close": { method: "POST", run: (c) => c.peer.tk27("POST", "/api/close", c.body) },
  "/api/peer/billiards/scores": { method: "GET", run: (c) => c.peer.billiardsScores() },
  "/api/peer/billiards/open": { method: "POST", run: (c) => c.peer.billiardsOpen() },
  "/api/peer/billiards/invite": {
    method: "POST",
    run: (c) =>
      c.peer.billiardsInvite((Array.isArray(c.body.to) ? c.body.to : [c.body.to]).map(asText).filter(Boolean)),
  },
  "/api/peer/billiards/join": { method: "POST", run: (c) => c.peer.billiardsJoin(c.body) },
  "/api/peer/billiards/state": { method: "GET", run: (c) => c.peer.billiardsState() },
  "/api/peer/billiards/act": {
    method: "POST",
    run: (c) => c.peer.billiardsAct(c.body.act, Number(c.body.rev), asText(c.body.roundId)),
  },
  "/api/peer/billiards/leave": { method: "POST", run: (c) => c.peer.billiardsLeave() },
  "/api/peer/billiards/close": { method: "POST", run: (c) => c.peer.billiardsClose() },
  "/api/peer/billiards/local-result": { method: "POST", run: (c) => c.peer.billiardsLocalResult(c.body) },
};

/** 读请求体的结果：`ok:false` 表示「已经回好响应了，直接 return」。 */
type BodyResult = { ok: true; body: unknown } | { ok: false };

/**
 * 读 POST 体；失败就地回 413 / 400 并返回 `ok:false`。
 *
 * 客户端传一半就断了（关页面 / 断网）时 socket 已经没了，再写响应只会得到
 * ERR_STREAM_DESTROYED / 一条没人听的 error —— 和 http-io.readRawOr 同一道闸。
 */
async function readBodyOrVoid(ctx: PeerGameCtx): Promise<BodyResult> {
  try {
    return { ok: true, body: await ctx.readBody(ctx.req) };
  } catch (err) {
    if (ctx.res.destroyed || ctx.res.headersSent) return { ok: false };
    // 两种原因分开报：太大是 413（用户能改），JSON 解析失败 / 断流是 400（客户端 bug）。
    const tooLarge = err instanceof BodyTooLargeError || /too large/i.test((err as Error)?.message ?? "");
    ctx.json(ctx.res, tooLarge ? 413 : 400, {
      error: tooLarge ? "请求体太大了" : `请求体读不出来：${(err as Error)?.message ?? "不是合法的 JSON"}`,
    });
    return { ok: false };
  }
}

/** 牌局错误原样回：`status` 与 409 一起带回来的最新快照都要透传到页面。 */
function respondError(ctx: PeerGameCtx, err: unknown): void {
  const anyErr = err as { status?: unknown; message?: unknown; state?: unknown };
  const status = typeof anyErr?.status === "number" ? anyErr.status : 400;
  const body: Record<string, unknown> = { error: String((err as Error).message ?? err) };
  // 409「状态落后」会把最新快照带回来，页面拿它重放那一下，别在这儿吃掉。
  if (anyErr?.state) body.state = anyErr.state;
  ctx.json(ctx.res, status, body);
}

/** 认领了就返回 true（响应已经写过），不认识的路径返回 false 交回 index.ts。 */
export async function handlePeerGameRoute(ctx: PeerGameCtx): Promise<boolean> {
  // `Object.hasOwn`：`ROUTES[path]` 会沿原型链认出 /toString、/constructor 这类路径。
  const path = ctx.url.pathname;
  if (!Object.hasOwn(ROUTES, path)) return false;
  const route = ROUTES[path];
  // 方法必须和 peer 侧的端点成对：否则一次 GET（图片 src、链接预取）就能开桌 / 关桌 / 代打一步。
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
