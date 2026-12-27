/**
 * 群文件收发前的写权限校验（从 `files.ts` 拆出，守住行数预算）。
 */
import { canWriteGroup } from "./groups.ts";

export interface GroupGateInfo {
  announceOnly?: boolean;
  publisher?: string;
  owner?: string;
  members?: string[];
}

export function checkGroupFileSend(gate: GroupGateInfo | null | undefined, myNodeId: string): string | null {
  if (!gate) return null;
  if (gate.members && !gate.members.includes(myNodeId)) return "你不在这个群的名册里";
  if (
    !canWriteGroup({ announceOnly: gate.announceOnly, publisher: gate.publisher, owner: gate.owner ?? "" }, myNodeId)
  ) {
    return "这是只读的更新组：只有发布者能发文件";
  }
  return null;
}

export function checkGroupFileRecv(
  members: string[] | null | undefined,
  gate: GroupGateInfo | null | undefined,
  fromNodeId: string,
): { status: number; error: string } | null {
  if (!members) return { status: 404, error: "不认识这个群（或已退出）" };
  if (!members.includes(fromNodeId)) return { status: 403, error: "不是群成员" };
  if (
    gate &&
    !canWriteGroup({ announceOnly: gate.announceOnly, publisher: gate.publisher, owner: gate.owner ?? "" }, fromNodeId)
  ) {
    return { status: 403, error: "只读群：只有发布者能发消息" };
  }
  return null;
}
