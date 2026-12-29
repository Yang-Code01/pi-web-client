/**
 * 回一份文件字节：整份 200、单段 `Range` 206、越界 416。
 *
 * 为什么要有：内网通里的 `<video>` 拖动进度条时要跳到还没缓冲的位置，浏览器会带
 * `Range: bytes=…` 重新取那一段。一律回 200 整份的话 Chrome 把这条流当成「不能定位」，
 * 进度条一松手就弹回原处（用户报的「视频不能快进」）。
 *
 * 和 `bridge/src/preview.ts` 的 `parseRange` 是同一套语义的第二份实现：`bridge` 与 `peer`
 * 互不 import（AGENTS.md 的依赖方向），所以只能各留一份，改一处要记得两处一起改。
 */
import fs from "node:fs";
import type http from "node:http";

export type RangeSpec = [number, number] | "unsatisfiable" | null;

/**
 * One `Range: bytes=…` spec → inclusive [start, end], clamped to the file.
 *
 * `null` = 当没这回事、回整份（没这个头、不是 bytes、多段、格式不认识 —— RFC 9110 允许服务端
 * 忽略这些）；`"unsatisfiable"` = 格式对但起点在文件末尾之后（→ 416）。
 */
export function parseRange(header: string | undefined, size: number): RangeSpec {
  const m = /^bytes=(\d*)-(\d*)$/.exec((header ?? "").trim());
  if (!m || (m[1] === "" && m[2] === "")) return null;
  if (m[1] === "") {
    // `bytes=-500`：最后 500 字节。
    const n = Number(m[2]);
    if (n === 0) return "unsatisfiable";
    return size === 0 ? "unsatisfiable" : [Math.max(0, size - n), size - 1];
  }
  const start = Number(m[1]);
  const end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  if (start >= size) return "unsatisfiable";
  if (end < start) return null;
  return [start, end];
}

/**
 * 这类响应走 `Connection: close`：媒体元素 / PDF 查看器会读一段停一段，服务端很快就把整段字节
 * 写进了内核缓冲、响应先「写完」，可客户端还没读完。留在 keep-alive 上的话，keepAliveTimeout
 * 到期 Node 会直接销毁 socket（Windows 上会丢未读字节），对面 undici fetch 报
 * `UND_ERR_SOCKET other side closed`，视频在点进度条 / 缓冲刷新时就卡住。带 `Range` 的请求
 * 同理（都是分段取、随时可能被暂停）。图片之类的小响应照旧 keep-alive。
 */
function closesAfterResponse(headers: Record<string, string | number>, rangeHeader?: string): boolean {
  const type = String(headers["content-type"] ?? "").toLowerCase();
  return rangeHeader !== undefined || /^(video|audio)\//.test(type) || type.startsWith("application/pdf");
}

/**
 * 把 `file` 的字节写进 `res`。`headers` 里不要再放 `content-length` / `accept-ranges` /
 * `content-range` —— 这三样由这里按区间算，否则头会和实际写的字节对不上。
 */
export function sendFile(
  res: http.ServerResponse,
  file: string,
  size: number,
  headers: Record<string, string | number>,
  rangeHeader?: string,
): void {
  // 空文件先挡：`size - 1` 是负数，按区间算会把 content-length 算成 1，身子却是空的
  // （客户端报 ERR_CONTENT_LENGTH_MISMATCH）。空文件的 content-length 只能是 0。
  if (size === 0) {
    res.writeHead(200, { ...headers, "accept-ranges": "bytes", "content-length": 0 });
    res.end();
    return;
  }
  const range = parseRange(rangeHeader, size);
  if (range === "unsatisfiable") {
    res.writeHead(416, { ...headers, "accept-ranges": "bytes", "content-range": `bytes */${size}` });
    res.end();
    return;
  }
  const [start, end] = range ?? [0, size - 1];
  res.writeHead(range ? 206 : 200, {
    ...headers,
    ...(closesAfterResponse(headers, rangeHeader) ? { connection: "close" } : {}),
    "accept-ranges": "bytes",
    "content-length": end - start + 1,
    ...(range ? { "content-range": `bytes ${start}-${end}/${size}` } : {}),
  });
  const stream = fs.createReadStream(file, { start, end });
  // 拖进度条会一口气取消好几个区间请求：客户端走了就把读流也关掉，别让它在后台读完整份。
  res.on("close", () => stream.destroy());
  stream.on("error", () => res.destroy()).pipe(res);
}
