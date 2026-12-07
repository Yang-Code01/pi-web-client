import type http from "node:http";
import { BodyTooLargeError } from "./http-io.ts";

/**
 * 桥侧游戏转发共用的「读请求体 / 把错误原样回给页面」（#940 review）。
 * peer-game.ts 与 peer-billiards.ts 原先各有一份逐字重复的实现。
 */
export interface PeerRouteCtx {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  readBody: (req: http.IncomingMessage) => Promise<unknown>;
  json: (res: http.ServerResponse, status: number, body: unknown) => void;
}

export type BodyResult = { ok: true; body: unknown } | { ok: false };

/** 读 POST 体；失败就地回 413 / 400 并返回 `ok:false`。客户端传一半断了就别再写响应。 */
export async function readBodyOrVoid(ctx: PeerRouteCtx): Promise<BodyResult> {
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

/** 牌局 / 球桌错误原样回：`status` 与 409 一起带回来的最新快照都要透传到页面。 */
export function respondError(ctx: PeerRouteCtx, err: unknown): void {
  const anyErr = err as { status?: unknown; message?: unknown; state?: unknown };
  const status = typeof anyErr?.status === "number" ? anyErr.status : 400;
  const body: Record<string, unknown> = { error: String((err as Error)?.message ?? err) };
  if (anyErr?.state) body.state = anyErr.state;
  ctx.json(ctx.res, status, body);
}
