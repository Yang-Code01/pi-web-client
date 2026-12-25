/**
 * 内网通分享卡的分发入口：会话分享（#994）与模型配置分享。
 *
 * `peer/main.ts` 在 size-budget 里贴着上限：它只从这一个模块 import，由这里按消息字段分给
 * 各自的卡片模块（会话分享 / 模型配置分享），状态判断与渲染都在这两个模块里。
 */
import {
  claimedByShare,
  sessionShareCard as sessionShareCardOnly,
  sessionShareOf as sessionShareOnly,
  type SessionShareCardHost,
  type SessionShareInfo,
  type ShareEntry,
  type ShareThread,
} from "./session-share-card.ts";
import { providerShareCard, providerShareOf, type ProviderSharePayload } from "./provider-share-card.ts";

export { claimedByShare };
export type { SessionShareCardHost, SessionShareInfo };

export function sessionShareOf(e: ShareEntry): SessionShareInfo | ProviderSharePayload | null {
  return sessionShareOnly(e) ?? providerShareOf(e);
}

export function sessionShareCard(
  e: ShareEntry,
  t: ShareThread,
  mine: boolean,
  host: SessionShareCardHost,
): HTMLElement {
  if (providerShareOf(e)) return providerShareCard(e, t, mine, host);
  return sessionShareCardOnly(e, t, mine, host);
}
