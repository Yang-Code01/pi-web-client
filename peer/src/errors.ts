/**
 * fetch 失败时要往 `cause` 里看一层：Node 只把 `fetch failed` 摆在最外面，
 * 真正的原因（`connect ECONNREFUSED 127.0.0.1:7865` / `getaddrinfo ENOTFOUND`）在 cause 上。
 * 页面要把这句翻成人话（D325），所以这里就要给出有用的那句，而不是「fetch failed」。
 *
 * 从 `messages.ts` 搬出来的（D498 的行数棘轮）：它跟消息协议无关，只有补投队列在用。
 */
export function why(err: unknown): string {
  const seen = new Set<unknown>();
  const parts: string[] = [];
  let cur = err as { message?: unknown; code?: unknown; cause?: unknown } | undefined;
  while (cur && typeof cur === "object" && !seen.has(cur) && parts.length < 3) {
    seen.add(cur);
    const msg = typeof cur.message === "string" ? cur.message : "";
    const code = typeof cur.code === "string" ? cur.code : "";
    // 外层那句「fetch failed」没有信息量，有 cause 时丢掉它。
    const noise = !code && /^fetch failed$/i.test(msg) && Boolean(cur.cause);
    if (!noise) parts.push(code && !msg.includes(code) ? `${code}: ${msg}` : msg || code);
    cur = cur.cause as typeof cur;
  }
  return parts.join(" ← ") || "fetch failed";
}
