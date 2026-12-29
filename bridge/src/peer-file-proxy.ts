/**
 * 把 peer 的文件字节原样转给页面：`/api/peer/file`（聊天里的附件）与 `/api/peer/fs/raw`
 * （发送前预览本机文件）共用一套。
 *
 * 关键是 `Range`：`<video>` 拖进度条要跳到还没缓冲的地方，浏览器会带 `Range` 重新取那一段。
 * 代理三件事都得做全，少一样都会退回「不能定位」：
 *   1. 把 `Range` 递给上游（`rangeHeaders`）；
 *   2. 上游回 206 / 416 就照原样回，不许一律改写成 200；
 *   3. `accept-ranges` / `content-range` / `content-length` 跟着透传。
 *
 * 以前这里写死 `writeHead(200)`，浏览器拿到的是「整份 200 但不认区间」的流 —— 表现就是
 * 内网通里视频的进度条一松手弹回原处。
 */
import { Readable } from "node:stream";
import type http from "node:http";

/** 上游的这几个头要原样带给浏览器；别的（`transfer-encoding` 之类）由本机这一次响应自己定。 */
const PASS_THROUGH = [
  "content-type",
  "content-length",
  "content-disposition",
  "content-security-policy",
  "x-content-type-options",
  "accept-ranges",
  "content-range",
];

/** 请求里带 `Range` 就递给上游，没带就别硬塞一个空的（空 `Range` 不合法）。 */
export function rangeHeaders(req: http.IncomingMessage): Record<string, string> {
  return req.headers.range ? { range: req.headers.range } : {};
}

/** 把上游的响应（含 206 / 416）流给浏览器；`base` 是本机这一跳自己的头。 */
export function streamPeerFile(
  res: http.ServerResponse,
  upstream: Response,
  base: Record<string, string>,
  onError?: (err: Error) => void,
): void {
  const headers: Record<string, string> = { ...base };
  for (const key of PASS_THROUGH) {
    const value = upstream.headers.get(key);
    if (value) headers[key] = value;
  }
  // 上游（peer）对媒体 / PDF / 带 Range 的响应说 `connection: close`（见 peer/src/file-response.ts）：
  // 这一跳也照说，别让中间的 keepAliveTimeout 在客户端还没读完时把连接硬关掉。
  if (upstream.headers.get("connection")?.toLowerCase() === "close") headers.connection = "close";
  res.writeHead(upstream.status, headers);
  if (!upstream.body) {
    res.end();
    return;
  }
  // undici 的 `body` 与 `node:stream/web` 的 `ReadableStream` 在类型上是同一个东西，直接转。
  const body = Readable.fromWeb(upstream.body);
  // 流断了（客户端断开 / peer 出错）要自己收尾：pipe 不转发 error，冒出去就是 uncaughtException。
  body.on("error", (err) => {
    onError?.(err);
    if (!res.writableEnded) res.destroy();
  });
  body.pipe(res);
}
