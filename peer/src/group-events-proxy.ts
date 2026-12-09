import type http from "node:http";

/** 客人把群事件长轮询转到主持人那边；主持人本机则直接走本地 SFU。 */
export async function proxyGroupEvents(
  hostAddr: string,
  hostPort: number,
  res: http.ServerResponse,
  query: string,
): Promise<void> {
  try {
    const upstream = await fetch(`http://${hostAddr}:${hostPort}/call/group/events?${query}`, {
      signal: AbortSignal.timeout(60_000),
    });
    const body = await upstream.text();
    res.writeHead(upstream.status, { "content-type": "application/json; charset=utf-8" }).end(body);
  } catch (err) {
    res
      .writeHead(502, { "content-type": "application/json; charset=utf-8" })
      .end(JSON.stringify({ error: (err as Error).message }));
  }
}
