import { randomUUID } from "node:crypto";
import type { CallPayload, Entry, History, PeerIdentity } from "./history.ts";
import type { CallSession } from "./call-types.ts";

interface HistoryDeps {
  nodeId: string;
  history: History;
  log: (msg: string) => void;
  identity: PeerIdentity;
}

export function appendDirect(
  deps: HistoryDeps,
  thread: string,
  state: CallPayload["state"],
  session: CallSession,
  reason?: CallPayload["reason"],
): void {
  const guest = session.role === "guest";
  const from = guest
    ? ({ nodeId: session.hostNodeId, nickname: session.title, port: session.hostPort } as PeerIdentity)
    : deps.identity;
  const at = session.endedAt ?? Date.now();
  const duration = Math.max(0, Math.floor((at - (session.startedAt ?? session.createdAt)) / 1000));
  const text =
    state === "missed"
      ? "未接来电"
      : state === "declined"
        ? "已拒绝"
        : state === "active" || state === "ended"
          ? `语音通话 ${String(Math.floor(duration / 60)).padStart(2, "0")}:${String(duration % 60).padStart(2, "0")}`
          : "语音通话";
  const call: CallPayload = {
    callId: session.callId,
    mode: "direct",
    state,
    host: session.hostNodeId,
    title: session.title,
    startedAt: session.startedAt ?? session.createdAt,
    ...(session.endedAt ? { endedAt: session.endedAt } : {}),
    ...(reason ? { reason } : {}),
  };
  const entry: Entry = {
    id: randomUUID(),
    at,
    from,
    to: { kind: "node", id: deps.nodeId },
    kind: "call",
    text,
    call,
  };
  try {
    deps.history.append(thread, entry);
  } catch (err) {
    deps.log(`通话记录落盘失败：${(err as Error).message}`);
  }
}

export function appendGroup(
  deps: HistoryDeps,
  session: CallSession,
  state: CallPayload["state"],
  reason?: CallPayload["reason"],
): void {
  const call: CallPayload = {
    callId: session.callId,
    mode: "group",
    state,
    host: session.hostNodeId,
    title: session.title,
    startedAt: session.startedAt ?? session.createdAt,
    ...(session.endedAt ? { endedAt: session.endedAt } : {}),
    ...(reason ? { reason } : {}),
  };
  const duration = Math.max(
    0,
    Math.floor(((session.endedAt ?? Date.now()) - (session.startedAt ?? session.createdAt)) / 1000),
  );
  const entry: Entry = {
    id: randomUUID(),
    at: session.endedAt ?? Date.now(),
    from: deps.identity,
    to: { kind: "group", id: session.group?.id ?? "" },
    kind: "call",
    text: `群通话 ${String(Math.floor(duration / 60)).padStart(2, "0")}:${String(duration % 60).padStart(2, "0")}`,
    call,
  };
  try {
    deps.history.append(session.group?.id ?? "", entry);
  } catch (err) {
    deps.log(`群通话记录落盘失败：${(err as Error).message}`);
  }
}
