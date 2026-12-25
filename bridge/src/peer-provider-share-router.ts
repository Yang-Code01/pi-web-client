/**
 * 模型配置分享的三个 HTTP 入口：
 *   POST /api/peer/provider-share/send
 *   POST /api/peer/provider-share/import
 *   GET  /api/peer/provider-share/local
 *
 * 与会话分享同一条安全线：只给已登录的本机页面，隧道（publicReq）一律拒绝。
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { json } from "./http-io.ts";
import type { PeerHost } from "./peer.ts";
import { importProviderShare, localShareContext, sendProviderShare } from "./provider-share-api.ts";

export interface ProviderShareRouteCtx {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  peer: PeerHost;
  publicReq: boolean;
  readBody(req: IncomingMessage): Promise<unknown>;
  cli: string;
  onModelsChanged?: () => void;
}

export async function handleProviderShareRoutes(c: ProviderShareRouteCtx): Promise<boolean> {
  const { url, req, res } = c;
  if (!url.pathname.startsWith("/api/peer/provider-share/")) return false;
  if (c.publicReq) {
    json(res, 403, { error: "通过公网访问时不能分享或导入模型配置", code: "provider_share_public" });
    return true;
  }
  if (url.pathname === "/api/peer/provider-share/send" && req.method === "POST") {
    const body = (await c.readBody(req).catch(() => ({}))) as Record<string, unknown>;
    try {
      json(res, 200, await sendProviderShare(c.cli, c.peer, body));
    } catch (err) {
      json(res, 400, { error: (err as Error).message });
    }
    return true;
  }
  if (url.pathname === "/api/peer/provider-share/import" && req.method === "POST") {
    const body = (await c.readBody(req).catch(() => ({}))) as Record<string, unknown>;
    try {
      const result = await importProviderShare(c.cli, c.peer, body);
      c.onModelsChanged?.();
      json(res, 200, result);
    } catch (err) {
      json(res, 400, { error: (err as Error).message });
    }
    return true;
  }
  if (url.pathname === "/api/peer/provider-share/local" && req.method === "GET") {
    try {
      json(res, 200, await localShareContext(c.cli));
    } catch (err) {
      json(res, 400, { error: (err as Error).message });
    }
    return true;
  }
  return false;
}
