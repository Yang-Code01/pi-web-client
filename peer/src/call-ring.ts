import type { CallPayload } from "./history.ts";
import type { CallSession } from "./call-types.ts";

const RING_MS = 30_000;

type Send = (addr: string, port: number, path: string, body: unknown) => Promise<unknown>;
type Finish = (state: CallPayload["state"], reason?: CallPayload["reason"]) => void;

/** 被叫侧的来电超时：主叫崩溃/断网没发 /call/end 时，不能让会话永远占着 busy()。 */
export function armRing(session: CallSession, nodeId: string, send: Send, finish: Finish): void {
  session.timer = setTimeout(() => {
    if (session.state !== "ringing") return;
    finish("missed", "timeout");
    const token = session.tokens.get(nodeId) ?? "";
    const group = session.mode === "group" && !session.relay;
    void send(session.hostAddr, session.hostPort, group ? "/call/group/leave" : "/call/end", {
      callId: session.callId,
      token,
      nodeId,
      from: nodeId,
      state: "missed",
      reason: "timeout",
    }).catch(() => undefined);
  }, RING_MS);
  session.timer.unref?.();
}

/** 主叫侧等应答的超时：30 秒没人接，自己收尾并通知对方。 */
export function armCallerRing(
  session: CallSession,
  peerAddr: string,
  peerPort: number,
  token: string,
  nodeId: string,
  send: Send,
  finish: Finish,
): void {
  session.timer = setTimeout(() => {
    if (session.state !== "ringing") return;
    finish("missed", "timeout");
    void send(peerAddr, peerPort, "/call/end", {
      callId: session.callId,
      token,
      from: nodeId,
      state: "missed",
      reason: "timeout",
    }).catch(() => undefined);
  }, RING_MS);
  session.timer.unref?.();
}
