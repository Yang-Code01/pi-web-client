export interface PersistedGroupCall {
  callId: string;
  groupId: string;
  title: string;
  hostNodeId: string;
  hostAddr: string;
  hostPort: number;
  createdAt: number;
  startedAt?: number;
  members: {
    nodeId: string;
    nickname: string;
    addr: string;
    port: number;
    token: string;
    state: string;
    away: boolean;
  }[];
}

/** 启动对账的纯逻辑：文件里但没有活会话 → 中断；活会话但没有文件 → 补写。 */
export function reconcileGroupCalls(
  file: PersistedGroupCall[],
  live: PersistedGroupCall[],
): { interrupted: PersistedGroupCall[]; missing: PersistedGroupCall[] } {
  const liveIds = new Set(live.map((call) => call.callId));
  const fileIds = new Set(file.map((call) => call.callId));
  return {
    interrupted: file.filter((call) => !liveIds.has(call.callId)),
    missing: live.filter((call) => !fileIds.has(call.callId)),
  };
}
