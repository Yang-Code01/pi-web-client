/**
 * 内网通选人面板共用的「通讯录 + 在线表」读取口径（会话分享 / 模型配置分享共用）。
 */
import { tr } from "./i18n/index.ts";

export interface PeerOnline {
  nodeId: string;
  nickname?: string;
  hostname?: string;
  online?: boolean;
}

export interface PeerView {
  enabled: boolean;
  running: boolean;
  reason?: string;
  status?: { nodeId?: string; online?: PeerOnline[] } | null;
}

export interface PeerContact {
  nodeId: string;
  nickname?: string;
  hostname?: string;
  online?: boolean;
}

export interface PeerPerson {
  nodeId: string;
  nickname: string;
  hostname: string;
  online: boolean;
}

export async function peerJson<T>(url: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url, { headers: { "content-type": "application/json" }, ...init });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data;
}

export function peerDisabledReason(view: PeerView): string {
  if (view.reason) return view.reason;
  return view.running ? tr("内网通正在重启，等它起来再试") : tr("内网通没启用");
}

function addContact(
  people: Map<string, PeerPerson>,
  c: PeerContact,
  me: string | undefined,
  online: Map<string, PeerOnline>,
): void {
  if (!c.nodeId || c.nodeId === me) return;
  const nickname = c.nickname ?? c.hostname ?? c.nodeId;
  people.set(c.nodeId, {
    nodeId: c.nodeId,
    nickname,
    hostname: c.hostname ?? "",
    online: c.online === true || online.has(c.nodeId),
  });
}

/** 与记录包选人同一套合并口径：通讯录 + 在线表，排除自己，在线优先。 */
export function mergePeerPeople(view: PeerView, contacts: PeerContact[]): PeerPerson[] {
  const me = view.status?.nodeId;
  const online = new Map((view.status?.online ?? []).map((p) => [p.nodeId, p]));
  const people = new Map<string, PeerPerson>();
  for (const c of contacts) addContact(people, c, me, online);
  for (const [id, p] of online) {
    if (id === me) continue;
    people.set(id, {
      nodeId: id,
      nickname: p.nickname ?? p.hostname ?? id,
      hostname: p.hostname ?? "",
      online: true,
    });
  }
  return [...people.values()].sort(
    (a, b) => Number(b.online) - Number(a.online) || a.nickname.localeCompare(b.nickname, "zh"),
  );
}

export async function loadPeerPeople(): Promise<PeerPerson[]> {
  const view = await peerJson<PeerView>("/api/peer");
  if (!view.enabled) throw new Error(peerDisabledReason(view));
  const contacts = await peerJson<{ contacts: PeerContact[] }>("/api/peer/contacts").catch(() => ({ contacts: [] }));
  return mergePeerPeople(view, contacts.contacts ?? []);
}
