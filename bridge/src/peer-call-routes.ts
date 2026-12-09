import type http from "node:http";
import { json, readRawOr } from "./http-io.ts";

/** `/api/peer/call/*` 的转调：桥只管鉴权与广播，通话状态在 peer 里。 */
export interface PeerCallRouteCtx {
  url: URL;
  req: http.IncomingMessage;
  publicReq: boolean;
  loopbackPeer: boolean;
  send: (status: number, body: unknown) => unknown;
  broadcast: (msg: Record<string, unknown>) => void;
  peer: {
    startCall(peer: string, title: string): Promise<unknown>;
    startGroupCall(group: string, title: string, members: string[]): Promise<unknown>;
    startRelay(callId: string): Promise<unknown>;
    groupShare(callId: string, on: boolean, force?: boolean, audio?: boolean): Promise<unknown>;
    groupMuteAll(callId: string): Promise<unknown>;
    groupEnd(callId: string): Promise<unknown>;
    groupEvents(query: string): Promise<unknown>;
    acceptCall(callId: string): Promise<unknown>;
    declineCall(callId: string, reason: string): Promise<unknown>;
    callRtc(body: unknown): Promise<unknown>;
    callEvents(query: string): Promise<unknown>;
    callState(): Promise<unknown>;
    rejoinCall(): Promise<unknown>;
    ringingCalls(): Promise<unknown>;
  };
}

type Route = (ctx: PeerCallRouteCtx, body: () => Promise<Record<string, unknown>>) => Promise<void>;

const routes: Record<string, { method: string; run: Route }> = {
  "/api/peer/call/push": { method: "POST", run: push },
  "/api/peer/call/start": { method: "POST", run: start },
  "/api/peer/call/group-start": { method: "POST", run: groupStart },
  "/api/peer/call/relay": { method: "POST", run: relay },
  "/api/peer/call/group-events": { method: "GET", run: groupEvents },
  "/api/peer/call/group-share": { method: "POST", run: groupShare },
  "/api/peer/call/group-mute-all": { method: "POST", run: groupMuteAll },
  "/api/peer/call/group-end": { method: "POST", run: groupEnd },
  "/api/peer/call/accept": { method: "POST", run: accept },
  "/api/peer/call/decline": { method: "POST", run: decline },
  "/api/peer/call/rtc": { method: "POST", run: rtc },
  "/api/peer/call/events": { method: "GET", run: events },
  "/api/peer/call/state": { method: "GET", run: state },
  "/api/peer/call/rejoin": { method: "POST", run: rejoin },
  "/api/peer/call/ringing": { method: "GET", run: ringing },
};

/** index.ts 的薄入口：把 res 包成 send，路由细节留在本模块。 */
export async function handlePeerCallRequest(
  url: URL,
  req: http.IncomingMessage,
  res: http.ServerResponse,
  opts: Omit<PeerCallRouteCtx, "url" | "req" | "send">,
): Promise<boolean> {
  const origin = req.headers.origin;
  if (origin) {
    let same: boolean;
    try {
      same = new URL(origin).host === req.headers.host;
    } catch {
      same = false;
    }
    if (!same) {
      json(res, 403, { error: "cross-origin call" });
      return true;
    }
  }
  const send = (status: number, body: unknown): unknown => json(res, status, body);
  let body: Record<string, unknown> = {};
  if (req.method === "POST") {
    const raw = await readRawOr(res, req, 1_000_000, "请求体太大");
    if (raw === null) return true;
    const text = raw.toString("utf8");
    if (text) {
      try {
        body = (JSON.parse(text) as Record<string, unknown>) ?? {};
      } catch {
        json(res, 400, { error: "请求体不是合法 JSON" });
        return true;
      }
    }
  }
  return handlePeerCallRoute({ ...opts, url, req, send }, () => Promise.resolve(body));
}

export async function handlePeerCallRoute(
  ctx: PeerCallRouteCtx,
  read: () => Promise<Record<string, unknown>>,
): Promise<boolean> {
  const route = routes[ctx.url.pathname];
  if (!route || route.method !== ctx.req.method) return false;
  await route.run(ctx, read);
  return true;
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");

async function push(ctx: PeerCallRouteCtx, body: () => Promise<Record<string, unknown>>): Promise<void> {
  if (ctx.publicReq || !ctx.loopbackPeer) {
    ctx.send(403, { error: "loopback only" });
    return;
  }
  ctx.broadcast({ ...(await body()), type: "peer.call" });
  ctx.send(200, { ok: true });
}

async function start(ctx: PeerCallRouteCtx, body: () => Promise<Record<string, unknown>>): Promise<void> {
  try {
    const data = await body();
    ctx.send(200, await ctx.peer.startCall(text(data.peer), text(data.title)));
  } catch (err) {
    ctx.send(400, { error: (err as Error).message });
  }
}

async function relay(ctx: PeerCallRouteCtx, body: () => Promise<Record<string, unknown>>): Promise<void> {
  if (ctx.publicReq || !ctx.loopbackPeer) {
    ctx.send(403, { error: "loopback only" });
    return;
  }
  try {
    const data = await body();
    ctx.send(200, await ctx.peer.startRelay(text(data.callId)));
  } catch (err) {
    ctx.send(400, { error: (err as Error).message });
  }
}

async function groupStart(ctx: PeerCallRouteCtx, body: () => Promise<Record<string, unknown>>): Promise<void> {
  try {
    const data = await body();
    const members = Array.isArray(data.members) ? data.members.map(String) : [];
    ctx.send(200, await ctx.peer.startGroupCall(text(data.group), text(data.title), members));
  } catch (err) {
    ctx.send(400, { error: (err as Error).message });
  }
}

async function groupEvents(ctx: PeerCallRouteCtx): Promise<void> {
  try {
    ctx.send(200, await ctx.peer.groupEvents(ctx.url.searchParams.toString()));
  } catch (err) {
    ctx.send(400, { error: (err as Error).message });
  }
}

async function groupShare(ctx: PeerCallRouteCtx, body: () => Promise<Record<string, unknown>>): Promise<void> {
  try {
    const data = await body();
    ctx.send(
      200,
      await ctx.peer.groupShare(text(data.callId), data.on !== false, data.force === true, data.audio === true),
    );
  } catch (err) {
    ctx.send(400, { error: (err as Error).message });
  }
}

async function groupMuteAll(ctx: PeerCallRouteCtx, body: () => Promise<Record<string, unknown>>): Promise<void> {
  try {
    ctx.send(200, await ctx.peer.groupMuteAll(text((await body()).callId)));
  } catch (err) {
    ctx.send(400, { error: (err as Error).message });
  }
}

async function groupEnd(ctx: PeerCallRouteCtx, body: () => Promise<Record<string, unknown>>): Promise<void> {
  try {
    ctx.send(200, await ctx.peer.groupEnd(text((await body()).callId)));
  } catch (err) {
    ctx.send(400, { error: (err as Error).message });
  }
}

async function accept(ctx: PeerCallRouteCtx, body: () => Promise<Record<string, unknown>>): Promise<void> {
  try {
    ctx.send(200, await ctx.peer.acceptCall(text((await body()).callId)));
  } catch (err) {
    ctx.send(400, { error: (err as Error).message });
  }
}

async function decline(ctx: PeerCallRouteCtx, body: () => Promise<Record<string, unknown>>): Promise<void> {
  try {
    const data = await body();
    ctx.send(200, await ctx.peer.declineCall(text(data.callId), text(data.reason) || "declined"));
  } catch (err) {
    ctx.send(400, { error: (err as Error).message });
  }
}

async function rtc(ctx: PeerCallRouteCtx, body: () => Promise<Record<string, unknown>>): Promise<void> {
  try {
    ctx.send(200, await ctx.peer.callRtc(await body()));
  } catch (err) {
    ctx.send(400, { error: (err as Error).message });
  }
}

async function events(ctx: PeerCallRouteCtx): Promise<void> {
  try {
    ctx.send(200, await ctx.peer.callEvents(ctx.url.searchParams.toString()));
  } catch (err) {
    ctx.send(400, { error: (err as Error).message });
  }
}

async function state(ctx: PeerCallRouteCtx): Promise<void> {
  try {
    ctx.send(200, await ctx.peer.callState());
  } catch (err) {
    ctx.send(400, { error: (err as Error).message });
  }
}

async function rejoin(ctx: PeerCallRouteCtx): Promise<void> {
  try {
    ctx.send(200, await ctx.peer.rejoinCall());
  } catch (err) {
    ctx.send(400, { error: (err as Error).message });
  }
}

async function ringing(ctx: PeerCallRouteCtx): Promise<void> {
  try {
    ctx.send(200, await ctx.peer.ringingCalls());
  } catch (err) {
    ctx.send(400, { error: (err as Error).message });
  }
}
