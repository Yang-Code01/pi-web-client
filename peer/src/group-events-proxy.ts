import type http from "node:http";

/** 客人把群事件长轮询转到主持人那边；主持人本机则直接走本地 SFU。 */
export async function proxyGroupEvents(
  hostAddr: string,
  hostPort: number,
  res: http.ServerResponse,
  query: string,
): Promise<void> {
  const ctl = new AbortController();
  const onClose = (): void => ctl.abort();
  res.once("close", onClose);
  try {
    const upstream = await fetch(`http://${hostAddr}:${hostPort}/call/group/events?${query}`, {
      // 客户端先断开时立刻掐掉上游长轮询，别让 member.waiters 再挂 25 秒。
      signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(60_000)]),
    });
    const body = await upstream.text();
    if (!res.destroyed) res.writeHead(upstream.status, { "content-type": "application/json; charset=utf-8" }).end(body);
  } catch (err) {
    if (!res.destroyed && !res.writableEnded) {
      res
        .writeHead(502, { "content-type": "application/json; charset=utf-8" })
        .end(JSON.stringify({ error: (err as Error).message }));
    }
  } finally {
    res.off("close", onClose);
  }
}
