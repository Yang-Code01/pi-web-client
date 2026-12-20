/**
 * 内网通好友列表、体积护栏提示与记录包发送辅助（从 `notesheet.ts` 拆出，控制体积）。
 */
import { tr } from "../i18n/index.ts";
import type { PeerNoteBlock } from "./peer-guard.ts";

export interface PeerOnline {
  nodeId: string;
  nickname: string;
  hostname: string;
  port: number;
}

export interface PeerView {
  enabled: boolean;
  running: boolean;
  reason?: string;
  status?: { nodeId?: string; online?: PeerOnline[] } | null;
}

export interface PeerContact {
  nodeId: string;
  nickname: string;
  hostname: string;
  online?: boolean;
}

export interface PeerPerson {
  nodeId: string;
  nickname: string;
  hostname: string;
  online: boolean;
}

export interface ShotMeta {
  name: string;
  size: number;
  sha256: string;
}

export const PEER_LAST_KEY = "notes.peerLast";

export function peerGuardHint(b: PeerNoteBlock): string {
  if (b.blocked === "title") return tr("标题 {p1} 字，上限 {p2} 字", { p1: b.actual, p2: b.limit });
  if (b.blocked === "shots") return tr("截图 {p1} 张，上限 {p2} 张", { p1: b.actual, p2: b.limit });
  return tr("正文 {p1} KB，上限 {p2} KB", { p1: Math.ceil(b.actual / 1000), p2: b.limit / 1000 });
}

export async function peerJson<T>(url: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url, { headers: { "content-type": "application/json" }, ...init });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data;
}

export function readLastPeer(): string {
  try {
    return localStorage.getItem(PEER_LAST_KEY) ?? "";
  } catch {
    return "";
  }
}

export function writeLastPeer(nodeId: string): void {
  try {
    localStorage.setItem(PEER_LAST_KEY, nodeId);
  } catch {
    /* 存不了就下次重选 */
  }
}

export async function fetchPeerPeople(): Promise<PeerPerson[]> {
  const [view, contacts] = await Promise.all([
    peerJson<PeerView>("/api/peer"),
    peerJson<{ contacts?: PeerContact[] }>("/api/peer/contacts").catch(() => ({ contacts: [] })),
  ]);
  const self = view.status?.nodeId ?? "";
  const map = new Map<string, PeerPerson>();
  for (const p of view.status?.online ?? []) {
    if (!p.nodeId || p.nodeId === self) continue;
    map.set(p.nodeId, { nodeId: p.nodeId, nickname: p.nickname, hostname: p.hostname, online: true });
  }
  for (const c of contacts.contacts ?? []) {
    if (!c.nodeId || c.nodeId === self || map.has(c.nodeId)) continue;
    map.set(c.nodeId, { nodeId: c.nodeId, nickname: c.nickname, hostname: c.hostname, online: Boolean(c.online) });
  }
  const last = readLastPeer();
  return Array.from(map.values()).sort((a, b) => {
    if (a.online !== b.online) return a.online ? -1 : 1;
    if ((a.nodeId === last) !== (b.nodeId === last)) return a.nodeId === last ? -1 : 1;
    return (a.nickname || a.hostname).localeCompare(b.nickname || b.hostname, "zh-CN");
  });
}
