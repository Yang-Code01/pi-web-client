import http from "node:http";

/**
 * peer HTTP 面的几件小工具：回环判定、写 JSON、读请求体。
 *
 * 从 `http.ts` 搬出来的（D498 行数棘轮）：它们跟路由表没关系，编辑 / 后续新端点都要用，
 * 而 `http.ts` 只能变小。
 */
export const MAX_BODY = 1024 * 1024;

export function isLoopback(req: http.IncomingMessage): boolean {
  const addr = req.socket.remoteAddress ?? "";
  return /^(::1|::ffff:127\.0\.0\.1|127\.0\.0\.1)$/.test(addr);
}

export function json(
  res: http.ServerResponse,
  status: number,
  body: unknown,
  extra: Record<string, string> = {},
): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extra });
  res.end(payload);
}
