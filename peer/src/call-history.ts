import { randomUUID } from "node:crypto";
import type { CallPayload, Entry, History, PeerIdentity } from "./history.ts";
import type { CallSession } from "./call-types.ts";

interface HistoryDeps {
  history: History;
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
  const text = historyText(state, duration);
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
    to: { kind: "node", id: thread },
    kind: "call",
    text,
    call,
  };
  deps.history.append(thread, entry);
}

function historyText(state: CallPayload["state"], duration: number, noun = "语音通话"): string {
  if (state === "missed") return "未接来电";
  if (state === "declined") return "已拒绝";
  if (state === "busy") return "对方正在通话中";
  if (state === "dnd") return "对方勿扰";
  if (state === "failed") return "通话失败";
  if (state === "active" || state === "ended") return `${noun} ${durationText(duration)}`;
  return noun;
}

export function durationText(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(s).padStart(2, "0");
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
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
  const groupId = session.group?.id ?? "";
  if (!groupId) return;
  const entry: Entry = {
    id: randomUUID(),
    at: session.endedAt ?? Date.now(),
    from: deps.identity,
    to: { kind: "group", id: groupId },
    kind: "call",
    text: historyText(state, duration, "群通话"),
    call,
  };
  deps.history.append(groupId, entry);
}
