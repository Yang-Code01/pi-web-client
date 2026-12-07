import type http from "node:http";
import { handleBilliardsHttp } from "./billiards/http.ts";
import type { BilliardsService } from "./billiards/http.ts";
import { asText } from "./card.ts";
import type { GameService } from "./service.ts";
import type { TableAction } from "./table.ts";

/**
 * 斗地主的 HTTP 端点（D510）。从 `peer/src/http.ts` 搬出来的：那边的 `max-lines` 棘轮
 * （D498）只许变小，游戏这一坨放进去就超预算，而它本来就自成一块（桌号 + 桌令牌自己校验）。
 *
 * 三类口：
 * - `/peer/game/{join,state,act}`：局域网面，和 `/peer/inbox` 同信任模型（来源地址 + 自报 nodeId）。
 * - `/game/*`：只给本机页面用 —— 页面永远不直连远端 peer。
 * - 错误状态（403/404/409/410）要原样带回去，邀请卡靠它判断「满了 / 开打了 / 散了」。
 */
export interface GameHttpCtx {
  game: GameService;
  /** #940 的中八练习桌；斗地主的测试可以不传。 */
  billiards?: BilliardsService;
  url: URL;
  req: http.IncomingMessage;
  res: http.ServerResponse;
  loopback: boolean;
  readBody: (req: http.IncomingMessage) => Promise<Record<string, unknown>>;
  json: (res: http.ServerResponse, status: number, body: unknown) => void;
}

interface Route {
  method: string;
  /** `required`：读不到请求体就 400；`optional`：读不到当空对象。 */
  body?: "required" | "optional";
  /** 请求体坏掉时的报错文案（老端点各有说法，别改）。 */
  badBody?: string;
  run: (ctx: GameHttpCtx, body: Record<string, unknown>) => unknown;
}

/** 参数不对就地 400：抛出去由 `fail` 统一回，省一堆 `return json(...)`。 */
class BadRequest extends Error {
  readonly status = 400;
}

const LAN_ROUTES: Record<string, Route> = {
  "/peer/game/join": {
    method: "POST",
    body: "required",
    badBody: "bad join",
    // 回 `{ state, key }`：key 是这一座自己的口令，之后的 state / act 都要带上。
    run: (c, b) => c.game.lanJoin(b),
  },
  "/peer/game/state": {
    method: "GET",
    run: (c) => ({
      state: c.game.lanState({
        tableId: c.url.searchParams.get("tableId"),
        token: c.url.searchParams.get("token"),
        nodeId: c.url.searchParams.get("nodeId"),
        key: c.url.searchParams.get("key"),
      }),
    }),
  },
  "/peer/game/act": {
    method: "POST",
    body: "required",
    badBody: "bad act",
    run: (c, b) => ({ state: c.game.lanAct(b) }),
  },
};

const LOCAL_ROUTES: Record<string, Route> = {
  "/game/scores": { method: "GET", run: (c) => c.game.scoresView() },
  "/game/open": { method: "POST", run: (c) => c.game.open() },
  "/game/invite": {
    method: "POST",
    body: "optional",
    run: (c, b) => {
      const list = Array.isArray(b.to) ? b.to : [b.to];
      const targets = list.map(asText).filter(Boolean);
      if (!targets.length) throw new BadRequest("要发给谁？");
      return c.game.invite(targets);
    },
  },
  "/game/join": { method: "POST", body: "optional", run: (c, b) => c.game.join(b) },
  "/game/state": { method: "GET", run: (c) => c.game.state() },
  "/game/act": {
    method: "POST",
    body: "optional",
    run: (c, b) => {
      const act = b.act;
      if (!act || typeof act !== "object" || typeof (act as TableAction).kind !== "string") {
        throw new BadRequest("act 格式不对");
      }
      const rev = Number(b.rev);
      // 缺省的 rev 会让「落后 409」与重复提交去重都失效（同一个请求会被执行两次），入口直接 400。
      if (!Number.isInteger(rev)) throw new BadRequest("缺少 rev");
      return c.game.act(act as TableAction, rev, asText(b.roundId));
    },
  },
  "/game/leave": { method: "POST", run: (c) => c.game.leave() },
  "/game/close": { method: "POST", run: (c) => c.game.close() },
};

/**
 * 牌局 / 牌桌的错：`GameError` 与 `TableError` 都带 `status`，TableError 还带最新快照
 * —— 409「状态落后了」时把最新 state 一起回给页面，省一次往返。
 */
function fail(ctx: GameHttpCtx, err: unknown): void {
  const anyErr = err as { status?: unknown; message?: unknown; snapshot?: unknown };
  const status = typeof anyErr?.status === "number" ? anyErr.status : 400;
  const body: Record<string, unknown> = { error: asText(anyErr?.message) || "牌桌出错了" };
  if (anyErr?.snapshot) body.state = anyErr.snapshot;
  ctx.json(ctx.res, status, body);
}

/** 认领了这条请求就返回 true（已经写过响应），否则 false 交回 http.ts 的分派。 */
export async function handleGameHttp(ctx: GameHttpCtx): Promise<boolean> {
  if (ctx.billiards && (await handleBilliardsHttp({ ...ctx, billiards: ctx.billiards }))) return true;
  const local = ctx.url.pathname.startsWith("/game/");
  if (local && !ctx.loopback) {
    ctx.json(ctx.res, 403, { error: "只对回环开放" });
    return true;
  }
  const route = (local ? LOCAL_ROUTES : LAN_ROUTES)[ctx.url.pathname];
  if (!route || ctx.req.method !== route.method) return false;
  const raw = route.body ? await ctx.readBody(ctx.req).catch(() => null) : {};
  if (route.body === "required" && !raw) {
    ctx.json(ctx.res, 400, { error: route.badBody ?? "bad body", retryable: false });
    return true;
  }
  try {
    ctx.json(ctx.res, 200, await route.run(ctx, raw ?? {}));
  } catch (err) {
    fail(ctx, err);
  }
  return true;
}
