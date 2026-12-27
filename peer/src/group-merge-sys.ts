/**
 * 群名册合并后应该补哪些 `kind:"sys"` 灰条（从 `messages.ts` 拆出，守住行数预算并透传 `via: "pi"`）。
 */
import type { Group } from "./groups.ts";
import type { PeerIdentity, SysInfo } from "./history.ts";
import { viaOf } from "./via.ts";

export interface GroupSysItem {
  actor: PeerIdentity;
  sys: SysInfo;
  via?: "pi";
}

export function diffGroupSys(
  before: Group | null | undefined,
  after: Group,
  actor: PeerIdentity,
  me: PeerIdentity,
  nameOf: (m: PeerIdentity) => string,
  identityOf: (nodeId: string) => PeerIdentity,
  rawVia?: unknown,
): GroupSysItem[] {
  const via = viaOf(rawVia);
  const who = nameOf(actor);
  if (!before) {
    const others = after.members.filter((m) => m.nodeId !== after.owner).map(nameOf);
    const sys: SysInfo =
      after.v === 1
        ? { op: "create", actor: who, name: after.name, names: others }
        : { op: "invite", actor: who, names: [nameOf(me)] };
    return [{ actor, sys, ...via }];
  }
  const out: GroupSysItem[] = [];
  if (before.name !== after.name) out.push({ actor, sys: { op: "rename", actor: who, name: after.name }, ...via });
  if (before.publisher !== after.publisher && after.publisher) {
    out.push({ actor, sys: { op: "publisher", actor: who, name: nameOf(identityOf(after.publisher)) }, ...via });
  }
  const had = new Set(before.members.map((m) => m.nodeId));
  const has = new Set(after.members.map((m) => m.nodeId));
  const added = after.members.filter((m) => !had.has(m.nodeId)).map(nameOf);
  if (added.length) out.push({ actor, sys: { op: "invite", actor: who, names: added }, ...via });
  for (const m of before.members) {
    if (!has.has(m.nodeId)) out.push({ actor: m, sys: { op: "leave", actor: nameOf(m) }, ...via });
  }
  return out;
}
