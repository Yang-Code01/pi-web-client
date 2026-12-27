/**
 * 只读更新组（D451）的 `rejoin` 与 `claimPublisher` 逻辑（从 `messages.ts` 拆出，守住 `size-budget.json`）。
 */
import { MAX_GROUP_MEMBERS, isGroupId, setOptOut, type Group, type Groups } from "./groups.ts";
import type { Entry, PeerIdentity, SysInfo } from "./history.ts";
import type { Discovery } from "./discovery.ts";
import type { Outbox } from "./outbox.ts";
import type { History } from "./history.ts";

export interface GroupUpdatesHost {
  nodeId: string;
  groups: Groups;
  me: () => PeerIdentity;
  identity: (nodeId: string) => PeerIdentity;
  nameOf: (m: PeerIdentity) => string;
  mine: (groupId: string) => Group;
  appendSys: (groupId: string, actor: PeerIdentity, sys: SysInfo) => void;
  broadcastGroup: (group: Group) => void;
}

export function rejoinUpdateGroup(host: GroupUpdatesHost, groupId: string): { ok: true; pending?: boolean } {
  if (!isGroupId(groupId)) throw new Error("不是合法的群 id");
  const group = host.groups.get(groupId);
  if (!group) throw new Error("这个更新组还没同步到本机");
  if (group.announceOnly !== true) throw new Error("这不是只读的更新组");
  setOptOut(groupId, false);
  if (group.members.some((m) => m.nodeId === host.nodeId)) {
    host.groups.put({ ...group, left: false });
    return { ok: true };
  }
  return { ok: true, pending: true };
}

export function claimUpdatePublisher(host: GroupUpdatesHost, groupId: string): Group {
  const group = host.mine(groupId);
  if (!group.announceOnly) throw new Error("这不是只读的更新组");
  if (group.publisher === host.nodeId) return group;
  let members = group.members;
  if (!members.some((m) => m.nodeId === host.nodeId)) {
    const keepId = group.publisher && group.publisher.length > 0 ? group.publisher : group.owner;
    const kept = members.filter((m) => m.nodeId === keepId);
    const others = members.filter((m) => m.nodeId !== keepId).slice(0, MAX_GROUP_MEMBERS - kept.length - 1);
    members = [...kept, ...others, host.me()].slice(0, MAX_GROUP_MEMBERS);
  }
  if (!group.publisher && group.owner && !members.some((m) => m.nodeId === group.owner)) {
    const rest = members.filter((m) => m.nodeId !== host.nodeId).slice(0, MAX_GROUP_MEMBERS - 2);
    members = [host.identity(group.owner), ...rest, host.me()].slice(0, MAX_GROUP_MEMBERS);
  }
  const next: Group = { ...group, members, publisher: host.nodeId, v: group.v + 1, at: Date.now() };
  host.groups.put(next);
  host.appendSys(groupId, host.me(), { op: "publisher", actor: host.nameOf(host.me()), name: host.nameOf(host.me()) });
  host.broadcastGroup(next);
  return next;
}

export function replayUpdateAnnouncements(
  deps: {
    groups: Groups;
    discovery: Discovery;
    history: History;
    outbox: Outbox | null | undefined;
    replayed: Map<string, Set<string>>;
    assertWritable: (groupId: string) => void;
    enqueue: (
      thread: string,
      id: string,
      kind: "text",
      payload: Entry,
      at: number,
      targets: { peerId: string; addr: string; port: number }[],
    ) => void;
  },
  groupId: string,
  peerNodeId: string,
  limit: number,
): { ok: true; sent: number } {
  const group = deps.groups.get(groupId);
  if (!group?.announceOnly) throw new Error("不是更新组");
  deps.assertWritable(groupId);
  if (!group.members.some((m) => m.nodeId === peerNodeId)) throw new Error("这个人不是更新组成员");
  const want = Math.max(0, Math.floor(limit));
  if (!want) return { ok: true, sent: 0 };
  const peer = deps.discovery.byId(peerNodeId);
  if (!peer) throw new Error("这个人不在线");
  const entries = deps.history
    .read(groupId, 5000)
    .filter((entry) => entry.kind === "text" && entry.announce)
    .slice(-want);
  const replayKey = `${groupId}@${peerNodeId}`;
  const sentBefore = deps.replayed.get(replayKey) ?? new Set<string>();
  let sent = 0;
  for (const entry of entries) {
    if (sentBefore.has(entry.id) || deps.outbox?.has(`${entry.id}@${peerNodeId}`)) continue;
    deps.enqueue(groupId, entry.id, "text", entry, Date.now(), [
      { peerId: peerNodeId, addr: peer.addr, port: peer.port },
    ]);
    sentBefore.add(entry.id);
    sent++;
  }
  deps.replayed.set(replayKey, sentBefore);
  const live = new Set(group.members.map((m) => `${groupId}@${m.nodeId}`));
  for (const key of deps.replayed.keys()) {
    if (key.startsWith(`${groupId}@`) && !live.has(key)) deps.replayed.delete(key);
  }
  return { ok: true, sent };
}
