import type http from "node:http";

/**
 * peer HTTP 面的几样小工具：读请求体 / 回 JSON / 判回环。从 `http.ts` 搬出来的 ——
 * 那边的 `max-lines` 棘轮（D498）只许变小，游戏端点搬走之后还差几行额度。
 */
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

/**
 * 请求体超过上限。和「传到一半断开」（ECONNRESET / req 的 error）区分开：
 * 只有这一种才该回 413，别的失败得让页面提示「重试」而不是「图太大」。
 */
export class BodyTooLargeError extends Error {}

/** 读原始字节（文件分块用），不做 JSON 解析。 */
export function readRaw(req: http.IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    let tooLarge = false;
    req.on("data", (c: Buffer) => {
      // 同上：不 destroy，让处理器还能回 413。
      if (tooLarge) return;
      size += c.length;
      if (size > limit) {
        tooLarge = true;
        chunks.length = 0;
        reject(new BodyTooLargeError("body too large"));
        // 同上：不再继续吞字节，响应写完由 Node 收尾。
        req.pause();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
    // 同上：传一半断开也走失败回调。
    req.on("close", () => {
      if (!req.complete) reject(new Error("request aborted"));
    });
  });
}
