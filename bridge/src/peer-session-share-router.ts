/**
 * #994 会话分享的四个 HTTP 入口：发送 / 统计 / 预览 / 接受。
 *
 * 从 `index.ts` 拆出（那个文件在 size-budget 里贴着上限）：路由只做参数解包与错误码，
 * 快照、文件通道、fork 都在 `peer-session-share-api.ts` 里。
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { json } from "./http-io.ts";
import { handleProviderShareRoutes } from "./peer-provider-share-router.ts";
import {
  acceptSessionShare,
  previewSessionShare,
  sendSessionShare,
  statSessionShare,
} from "./peer-session-share-api.ts";
import type { PeerHost } from "./peer.ts";
import type { SessionManager } from "./sessions.ts";

export interface SessionShareRouteCtx {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  sessions: SessionManager;
  peer: PeerHost;
  publicReq: boolean;
  readBody(req: IncomingMessage): Promise<unknown>;
  cli: string;
  onModelsChanged?: () => void;
}

async function handleSend(c: SessionShareRouteCtx): Promise<void> {
  const body = (await c.readBody(c.req).catch(() => ({}))) as Record<string, unknown>;
  try {
    json(c.res, 200, await sendSessionShare(c.sessions, c.peer, body));
  } catch (err) {
    json(c.res, 400, { error: (err as Error).message });
  }
}

async function handleStats(c: SessionShareRouteCtx): Promise<void> {
  const id = c.url.searchParams.get("id") ?? "";
  if (!id) {
    json(c.res, 400, { error: "缺 id" });
    return;
  }
  try {
    json(c.res, 200, { stats: await statSessionShare(c.sessions, id) });
  } catch (err) {
    json(c.res, 400, { error: (err as Error).message });
  }
}

async function handlePreview(c: SessionShareRouteCtx): Promise<void> {
  const who = c.url.searchParams.get("peer") ?? "";
  const id = c.url.searchParams.get("id") ?? "";
  if (!who || !id) {
    json(c.res, 400, { error: "缺 peer 或 id" });
    return;
  }
  try {
    json(c.res, 200, await previewSessionShare(c.peer, who, id));
  } catch (err) {
    json(c.res, 400, { error: (err as Error).message });
  }
}

async function handleAccept(c: SessionShareRouteCtx): Promise<void> {
  const body = (await c.readBody(c.req).catch(() => ({}))) as Record<string, unknown>;
  try {
    json(c.res, 200, await acceptSessionShare(c.sessions, c.peer, body));
  } catch (err) {
    json(c.res, 400, { error: (err as Error).message });
  }
}

export async function handleSessionShareRoutes(c: SessionShareRouteCtx): Promise<boolean> {
  if (await handleProviderShareRoutes(c)) return true;
  const { url, req, res } = c;
  if (!url.pathname.startsWith("/api/peer/session-share/")) return false;
  if (c.publicReq) {
    json(res, 403, { error: "通过公网访问时不能发送、预览或接受会话分享", code: "session_share_public" });
    return true;
  }
  if (url.pathname === "/api/peer/session-share/send" && req.method === "POST") {
    await handleSend(c);
    return true;
  }
  if (url.pathname === "/api/peer/session-share/stats" && req.method === "GET") {
    await handleStats(c);
    return true;
  }
  if (url.pathname === "/api/peer/session-share/preview" && req.method === "GET") {
    await handlePreview(c);
    return true;
  }
  if (url.pathname === "/api/peer/session-share/accept" && req.method === "POST") {
    await handleAccept(c);
    return true;
  }
  return false;
}
