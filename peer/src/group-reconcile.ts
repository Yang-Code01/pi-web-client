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

/** 启动对账的纯逻辑：文件里有、本次进程没有对应活会话 → 标记中断。 */
export function reconcileGroupCalls(file: PersistedGroupCall[]): { interrupted: PersistedGroupCall[] } {
  return { interrupted: file };
}
