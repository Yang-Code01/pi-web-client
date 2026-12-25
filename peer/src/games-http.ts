import { handleTk27Http } from "./tk27/service.ts";
import type { GameHttpCtx } from "./game/http.ts";
import { handleGameHttp } from "./game/http.ts";
import type { BilliardsHttpCtx } from "./billiards/http.ts";
import { handleBilliardsHttp } from "./billiards/http.ts";

/** 两个游戏共用的转调口：`peer/src/http.ts` 只留一行，避免巨石文件再涨。 */
export async function handleGamesHttp(
  ctx: GameHttpCtx & { billiards: BilliardsHttpCtx["billiards"] },
): Promise<boolean> {
  if (await handleTk27Http(ctx)) return true;
  if (await handleGameHttp(ctx)) return true;
  return handleBilliardsHttp({
    billiards: ctx.billiards,
    url: ctx.url,
    req: ctx.req,
    res: ctx.res,
    loopback: ctx.loopback,
    readBody: ctx.readBody,
    json: ctx.json,
  });
}
