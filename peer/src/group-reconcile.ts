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

/**
 * 启动对账的纯逻辑：文件里有、本次进程没有对应活会话 → 标记中断。
 * `live` 是本次进程里仍在跑的 callId：文件缺失时它们不能被误杀，只记进 `untracked` 让调用方补落盘。
 */
export function reconcileGroupCalls(
  file: PersistedGroupCall[],
  live: Iterable<string> = [],
): { interrupted: PersistedGroupCall[]; untracked: string[] } {
  const liveIds = new Set(live);
  const fileIds = new Set(file.map((call) => call.callId));
  return {
    interrupted: file.filter((call) => !liveIds.has(call.callId)),
    untracked: [...liveIds].filter((callId) => !fileIds.has(callId)),
  };
}
