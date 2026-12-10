import type http from "node:http";
import os from "node:os";
import { MAX_BODY, readRaw } from "./httpkit.ts";
import type { CallPayload, PeerIdentity } from "./history.ts";
import { settledCallState } from "./call-types.ts";
import type { CallSession } from "./call-types.ts";
import type { PeerConfig } from "./config.ts";

const END_REASONS = new Set<NonNullable<CallPayload["reason"]>>([
  "hangup",
  "timeout",
  "declined",
  "busy",
  "dnd",
  "error",
  "interrupted",
]);

/** 只接受协议里的终态；拼错 / 旧客户端传来的 ringing、active 一律落成 ended。 */
export function endState(value: unknown): CallPayload["state"] {
  const raw = text(value);
  return settledCallState(raw as CallPayload["state"]) ? (raw as CallPayload["state"]) : "ended";
}

export function canEndCall(session: CallSession, token: string, from: string): boolean {
  if (!token || ![...session.tokens.values()].includes(token)) return false;
  if (session.role === "host") {
    // 群会议不能由客人结束；1:1（含切到本机 SFU 的中转）只认被叫那一份 token。
    if (session.mode === "group" && !session.relay) return false;
    return token === text(session.tokens.get(session.peerNodeId));
  }
  return from === session.hostNodeId;
}

export function endReason(value: unknown): CallPayload["reason"] | undefined {
  const raw = text(value);
  return END_REASONS.has(raw as NonNullable<CallPayload["reason"]>)
    ? (raw as NonNullable<CallPayload["reason"]>)
    : undefined;
}

export async function readJson(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const raw = (await readRaw(req, MAX_BODY)).toString("utf8") || "{}";
  return JSON.parse(raw) as Record<string, unknown>;
}

export function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function signalData(body: Record<string, unknown>): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  if (typeof body.sdp === "string") data.sdp = body.sdp;
  if (body.candidate) data.candidate = body.candidate;
  if (typeof body.muted === "boolean") data.muted = body.muted;
  if (typeof body.on === "boolean") data.on = body.on;
  if (typeof body.audio === "boolean") data.audio = body.audio;
  if (body.relay && typeof body.relay === "object") data.relay = body.relay;
  return data;
}

export function lanAddress(): string {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const item of list ?? []) {
      if (item.family === "IPv4" && !item.internal) return item.address;
    }
  }
  return "127.0.0.1";
}

/** 本机在通话信令/履历里的身份（nickname、hostname、peer 端口）。 */
export function identityOf(nodeId: string, cfg: Pick<PeerConfig, "nickname" | "port">): PeerIdentity {
  return { nodeId, nickname: cfg.nickname, hostname: os.hostname(), port: cfg.port };
}
