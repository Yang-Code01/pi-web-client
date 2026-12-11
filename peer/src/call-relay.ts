import type { Discovery } from "./discovery.ts";
import type { GroupCallService } from "./group-call.ts";
import type { CallSession } from "./call-types.ts";
import { settledCallState } from "./call-types.ts";

interface RelayDeps {
  session: CallSession;
  group: GroupCallService;
  discovery: Discovery;
  send: (addr: string, port: number, path: string, body: unknown) => Promise<unknown>;
}

/** 1:1 直连 8 秒没建立：在本机 peer 起两方 SFU，把客人凭据通过直连信令送过去。 */
export async function startRelay(deps: RelayDeps, callId: string): Promise<Record<string, unknown>> {
  const session = deps.session;
  if (session.role !== "host") throw new Error("只有发起者能中转");
  if (settledCallState(session.state)) throw new Error("通话已经结束");
  if (session.relayCreds) return session.relayCreds;
  const peer = deps.discovery.byId(session.peerNodeId);
  if (!peer) throw new Error("对方不在线");
  const oldTokens = new Map(session.tokens);
  const oldGroup = session.group;
  const data = deps.group.startRelay(callId, session.peerName, {
    nodeId: session.peerNodeId,
    nickname: session.peerName,
    addr: peer.addr,
    port: peer.port,
  });
  session.relay = true;
  session.mode = "group";
  session.group = {
    id: `relay:${callId}`,
    title: session.peerName,
    participants: data.host.participants as NonNullable<CallSession["group"]>["participants"],
  };
  // 群通话那一套凭据默认「进会静音」；1:1 换中转不能把麦克风静默关掉 —— 用户原来说话就继续说话。
  const muted = session.muted === true;
  session.relayCreds = { ...data.host, muted };
  const oldGuestToken = session.tokens.get(session.peerNodeId) ?? "";
  session.tokens.set(session.hostNodeId, String(data.host.token));
  session.tokens.set(session.peerNodeId, String(data.guest.token));
  try {
    await deps.send(peer.addr, peer.port, "/call/signal", {
      callId,
      token: oldGuestToken,
      nodeId: session.peerNodeId,
      kind: "relay",
      relay: { ...data.guest, muted },
    });
  } catch (err) {
    deps.group.endRelay(callId);
    session.relay = false;
    session.mode = "direct";
    session.relayCreds = undefined;
    session.group = oldGroup;
    session.tokens = oldTokens;
    throw new Error(`切换中转失败：${(err as Error).message}`, { cause: err });
  }
  return data.host;
}
