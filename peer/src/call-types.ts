import type { CallPayload } from "./history.ts";

/** 1:1 通话里的一条信令。长轮询按 `seq` 取，页面刷新后从 0 重来也不会漏。 */
export interface CallEvent {
  seq: number;
  type: string;
  from: string;
  data?: unknown;
  at: number;
}

export interface CallSession {
  callId: string;
  mode: "direct" | "group";
  group?: { id: string; title: string; participants?: { nodeId: string; nickname: string; state?: string }[] };
  role: "host" | "guest";
  title: string;
  /** 对端昵称（刷新后重建页面要用）。 */
  peerName: string;
  peerNodeId: string;
  peerAddr?: string;
  peerPort?: number;
  hostNodeId: string;
  hostAddr: string;
  hostPort: number;
  /** nodeId → token；一个成员一张，换 nodeId 直接 403。 */
  tokens: Map<string, string>;
  events: CallEvent[];
  seq: number;
  waiters: Set<() => void>;
  state: CallPayload["state"];
  /** 1:1 直连失败后切到本机 SFU 中转。 */
  relay?: boolean;
  relayCreds?: Record<string, unknown>;
  muted?: boolean;
  createdAt: number;
  startedAt?: number;
  endedAt?: number;
  reason?: CallPayload["reason"];
  timer?: NodeJS.Timeout;
}

export function settledCallState(state: CallPayload["state"]): boolean {
  return ["ended", "missed", "declined", "busy", "dnd", "failed"].includes(state);
}

export function declineCallState(reason: string): CallPayload["state"] {
  if (reason === "busy") return "busy";
  return reason === "dnd" ? "dnd" : "declined";
}
