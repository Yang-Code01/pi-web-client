/**
 * #994 会话分享的三个 HTTP 入口：发送 / 预览 / 接受。
 *
 * 从 `index.ts` 拆出（那个文件在 size-budget 里贴着上限）：路由只做参数解包与错误码，
 * 快照、文件通道、fork 都在 `peer-session-share-api.ts` 里。
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { json } from "./http-io.ts";
import { acceptSessionShare, previewSessionShare, sendSessionShare } from "./peer-session-share-api.ts";
import type { PeerHost } from "./peer.ts";
import type { SessionManager } from "./sessions.ts";

export interface SessionShareRouteCtx {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  sessions: SessionManager;
  peer: PeerHost;
  readBody(req: IncomingMessage): Promise<unknown>;
}

export async function handleSessionShareRoutes(c: SessionShareRouteCtx): Promise<boolean> {
  const { url, req, res } = c;
  if (url.pathname === "/api/peer/session-share/send" && req.method === "POST") {
    const body = (await c.readBody(req).catch(() => ({}))) as Record<string, unknown>;
    try {
      json(res, 200, await sendSessionShare(c.sessions, c.peer, body));
    } catch (err) {
      json(res, 400, { error: (err as Error).message });
    }
    return true;
  }
  if (url.pathname === "/api/peer/session-share/preview" && req.method === "GET") {
    const who = url.searchParams.get("peer") ?? "";
    const id = url.searchParams.get("id") ?? "";
    if (!who || !id) json(res, 400, { error: "缺 peer 或 id" });
    else {
      try {
        json(res, 200, await previewSessionShare(c.peer, who, id));
      } catch (err) {
        json(res, 400, { error: (err as Error).message });
      }
    }
    return true;
  }
  if (url.pathname === "/api/peer/session-share/accept" && req.method === "POST") {
    const body = (await c.readBody(req).catch(() => ({}))) as Record<string, unknown>;
    try {
      json(res, 200, await acceptSessionShare(c.sessions, c.peer, body));
    } catch (err) {
      json(res, 400, { error: (err as Error).message });
    }
    return true;
  }
  return false;
}
