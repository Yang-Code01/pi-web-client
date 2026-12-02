import type http from "node:http";

/**
 * 桥这一侧的请求体 / 响应小工具：读原始字节、回 JSON。
 * 从 `bridge/src/index.ts` 搬出来的 —— 那是 `size-budget.json` 里只许变小的巨石文件（D498）。
 */

/** 请求体超过上限（readRaw 的拒绝原因之一；另一种是传到一半断开）。 */
export class BodyTooLargeError extends Error {}

/** 读原始字节（上传剪贴板图片）。和 readBody 的区别只有「不 JSON.parse」。 */
export function readRaw(req: http.IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    let tooLarge = false;
    req.on("data", (c: Buffer) => {
      // 超限只拒一次，其余字节继续收下再丢掉：req.destroy() 会连 socket 一起销毁，
      // 调用方那句 413 就写不出去了（评审 #6）。
      if (tooLarge) return;
      size += c.length;
      if (size > limit) {
        tooLarge = true;
        chunks.length = 0;
        reject(new BodyTooLargeError("body too large"));
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
    req.on("close", () => {
      if (!req.complete) reject(new Error("request aborted"));
    });
  });
}

/**
 * readRaw 的请求体错误自己回响应：超限 413、传到一半断开 400。
 * 返回 null 表示已经回过响应，调用方直接 return。
 * 以前调用方统一 `.catch(() => null)` 再回 413「太大了」，断网 / 关页面也会被说成文件太大，
 * 用户会照着去改文件大小（评审 7-1）。
 */
export async function readRawOr(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  limit: number,
  tooLarge: string,
): Promise<Buffer | null> {
  try {
    return await readRaw(req, limit);
  } catch (err) {
    // 客户端已经断开（传一半关页面 / 断网）时 res 也已经关了：再写响应没有意义，
    // 对已销毁的流写还会触发 ERR_STREAM_DESTROYED / 未处理的 error（评审 9-3）。
    if (res.destroyed || res.headersSent) return null;
    if (err instanceof BodyTooLargeError) json(res, 413, { error: tooLarge }, { connection: "close" });
    else json(res, 400, { error: "上传中断了，再试一次" });
    return null;
  }
}

export function json(
  res: http.ServerResponse,
  status: number,
  body: unknown,
  extra: Record<string, string | string[]> = {},
): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extra });
  res.end(payload);
}
