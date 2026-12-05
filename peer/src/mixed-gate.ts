/**
 * 「带附件的混合消息」发出去之前的那道门：对方得在线、并且声明支持这套，否则别发。
 *
 * 群里不发能力声明，按「都支持」处理；「自己」那个会话根本不发给人看，附件就在本机，
 * 所以也不等谁声明。
 *
 * 拆成模块只为给 `http.ts` 的行数预算让位（D498、`docs/PLAN-app-split.md` §3），判断逻辑没变。
 */
import { isGroupId } from "./groups.ts";
import { MIXED_CAPABILITY } from "./mixed-message.ts";

export interface MixedGateCtx {
  nodeId: string;
  /** 在线表里找一个人；不在线返回 null。 */
  online: (peerId: string) => { capabilities: string[] } | null;
}

export function assertMixedGate(peerId: string, ctx: MixedGateCtx): void {
  if (isGroupId(peerId) || peerId === ctx.nodeId) return;
  const peer = ctx.online(peerId);
  // 离线时根本拿不到对方的能力声明：别说成「对方不支持」，那会让人去催对方升级。
  if (!peer) throw new Error("对方不在线；带附件的混合消息要对方在线时发送（消息和附件已保留）");
  if (!peer.capabilities.includes(MIXED_CAPABILITY)) {
    throw new Error("对方尚不支持混合消息；升级后可发送（消息和附件已保留）");
  }
}
