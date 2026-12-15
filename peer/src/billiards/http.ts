import type http from "node:http";
import type { BilliardsService, BilliardsAct } from "./service.ts";

/**
 * 中八的 HTTP 端点：与斗地主同一种外壳（D510）——
 * `/peer/billiards/*` 走局域网，`/billiards/*` 只给本机页面，非回环一律 403。
 */
export interface BilliardsHttpCtx {
  billiards: BilliardsService;
  url: URL;
  req: http.IncomingMessage;
  res: http.ServerResponse;
  loopback: boolean;
  readBody: (req: http.IncomingMessage) => Promise<Record<string, unknown>>;
  json: (res: http.ServerResponse, status: number, body: unknown) => void;
}

interface Route {
  method: string;
  body?: "required" | "optional";
  badBody?: string;
  run: (ctx: BilliardsHttpCtx, body: Record<string, unknown>) => unknown;
}

class BadRequest extends Error {
  readonly status = 400;
}

const asText = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

const LAN_ROUTES: Record<string, Route> = {
  "/peer/billiards/join": {
    method: "POST",
    body: "required",
    badBody: "bad join",
    run: (c, b) => c.billiards.lanJoin(b),
  },
  "/peer/billiards/state": {
    method: "GET",
    run: (c) => ({
      state: c.billiards.lanState({
        tableId: c.url.searchParams.get("tableId"),
        token: c.url.searchParams.get("token"),
        nodeId: c.url.searchParams.get("nodeId"),
        key: c.url.searchParams.get("key"),
      }),
    }),
  },
  "/peer/billiards/act": {
    method: "POST",
    body: "required",
    badBody: "bad act",
    run: (c, b) => ({ state: c.billiards.lanAct(b) }),
  },
};

function inviteTargets(body: Record<string, unknown>): string[] {
  const list = Array.isArray(body.to) ? body.to : [body.to];
  const targets = list.map(asText).filter(Boolean);
  if (!targets.length) throw new BadRequest("要发给谁？");
  return targets;
}

function actOf(body: Record<string, unknown>): { act: BilliardsAct; rev: number; roundId: string } {
  const act = body.act;
  if (!act || typeof act !== "object" || typeof (act as BilliardsAct).kind !== "string") {
    throw new BadRequest("act 格式不对");
  }
  const rev = Number(body.rev);
  if (!Number.isInteger(rev)) throw new BadRequest("缺少 rev");
  return { act: act as BilliardsAct, rev, roundId: asText(body.roundId) };
}

const LOCAL_ROUTES: Record<string, Route> = {
  "/billiards/scores": { method: "GET", run: (c) => c.billiards.scoresView() },
  "/billiards/open": { method: "POST", run: (c) => c.billiards.open() },
  "/billiards/invite": {
    method: "POST",
    body: "optional",
    run: (c, b) => c.billiards.invite(inviteTargets(b)),
  },
  "/billiards/join": { method: "POST", body: "optional", run: (c, b) => c.billiards.join(b) },
  "/billiards/state": { method: "GET", run: (c) => c.billiards.state() },
  "/billiards/act": {
    method: "POST",
    body: "optional",
    run: (c, b) => {
      const { act, rev, roundId } = actOf(b);
      return c.billiards.act(act, rev, roundId);
    },
  },
  "/billiards/leave": { method: "POST", run: (c) => c.billiards.leave() },
  "/billiards/close": { method: "POST", run: (c) => c.billiards.close() },
  "/billiards/local-result": {
    method: "POST",
    body: "optional",
    run: (c, b) => c.billiards.recordLocalResult(b),
  },
};

function fail(ctx: BilliardsHttpCtx, err: unknown): void {
  const anyErr = err as { status?: unknown; message?: unknown; snapshot?: unknown };
  const status = typeof anyErr?.status === "number" ? anyErr.status : 400;
  const body: Record<string, unknown> = { error: asText(anyErr?.message) || "牌桌出错了" };
  if (anyErr?.snapshot) body.state = anyErr.snapshot;
  ctx.json(ctx.res, status, body);
}

export async function handleBilliardsHttp(ctx: BilliardsHttpCtx): Promise<boolean> {
  const local = ctx.url.pathname.startsWith("/billiards/");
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
