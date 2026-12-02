import type { IncomingMessage } from "node:http";

/** 回环对端（`::1` / IPv4-mapped / `127.0.0.1`）。/api/ask、/api/preview/open 与 /api/peer 共用一份，
 *  将来放宽一处（比如局域网）不会再漏掉另一处。 */
export function isLoopbackPeer(addr: string): boolean {
  // 有壳时，壳会按真实对端写 `x-pi-peer: loopback|remote`（转发之后 socket 地址永远是 127.0.0.1）。
  return addr === "loopback" || /^(::1|::ffff:127\.0\.0\.1|127\.0\.0\.1)$/.test(addr);
}

/** 对端身份：壳标过的头优先，没有头（直连模式 / 测试）才看 socket 地址。 */
export function peerOf(req: IncomingMessage): string {
  // 只有「壳拉起来的脑」才看得见 x-pi-peer：壳建连前先剥掉客户端自带的这个头，
  // 再按真实 remoteAddress 重写。没有壳的时候信它，等于谁都能自称回环。
  const tagged = process.env.PI_HOST_LINK ? req.headers["x-pi-peer"] : undefined;
  if (typeof tagged === "string" && tagged) return tagged;
  return req.socket.remoteAddress ?? "";
}
