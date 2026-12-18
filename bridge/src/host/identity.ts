/**
 * 壳替换代留着的会话身份（#1068）。
 *
 * 壳不解释会话内容，也不读会话文件：身份由上一代脑推过来（`session-identity` 帧），随 `snapshot`
 * 交给下一代脑。形状不对的帧直接忽略 —— 宁可让新脑走盘上兜底，也不拿半截身份去重建会话。
 */
import { parseSessionIdentity, type SessionIdentity } from "../session-identity.ts";

export class SessionIdentities {
  private readonly map = new Map<string, SessionIdentity>();

  set(sessionId: string, raw: unknown): void {
    const identity = parseSessionIdentity(raw);
    if (!sessionId || !identity) return;
    this.map.set(sessionId, identity);
  }

  /** 拼进 snapshot 条目的那一点：有这个会话的身份就带 `identity`，没有就空对象。 */
  entry(sessionId: string): { identity?: SessionIdentity } {
    const identity = this.map.get(sessionId);
    return identity ? { identity } : {};
  }

  delete(sessionId: string): void {
    this.map.delete(sessionId);
  }
}
