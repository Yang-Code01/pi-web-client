/**
 * `/api/peer/game/*` 与 `/api/peer/pool/*` 的转发（D488 / #949）共用的两块小工具：
 * 读 POST 体（失败就地回响应）与把错误原样回给页面。
 *
 * 原本两处各写了一份（`peer-game.ts` 内联一份、`peer-pool.ts` 从这里 import 一份），
 * 抽出来是为了只有一份实现 —— 中八接进同一个桥之后两边走的是同一套错误语义。
 */
import type http from "node:http";
import { BodyTooLargeError } from "./http-io.ts";

/** 读请求体的结果：`ok:false` 表示「已经回好响应了，直接 return」。 */
export type BodyResult = { ok: true; body: unknown } | { ok: false };

export interface RouteCtx {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  readBody: (req: http.IncomingMessage) => Promise<unknown>;
  json: (res: http.ServerResponse, status: number, body: unknown) => void;
}

/**
 * 读 POST 体；失败就地回 413 / 400 并返回 `ok:false`。
 *
 * 客户端传一半就断了（关页面 / 断网）时 socket 已经没了，再写响应只会得到
 * ERR_STREAM_DESTROYED / 一条没人听的 error —— 和 http-io.readRawOr 同一道闸。
 */
export async function readBodyOrVoid(ctx: RouteCtx): Promise<BodyResult> {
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
export function respondError(ctx: RouteCtx, err: unknown): void {
  const anyErr = err as { status?: unknown; message?: unknown; state?: unknown };
  const status = typeof anyErr?.status === "number" ? anyErr.status : 400;
  const body: Record<string, unknown> = { error: String((err as Error).message ?? err) };
  // 409「状态落后」会把最新快照带回来，页面拿它重放那一下，别在这儿吃掉。
  if (anyErr?.state) body.state = anyErr.state;
  ctx.json(ctx.res, status, body);
}
