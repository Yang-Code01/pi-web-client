/**
 * SSH 操作记录（AI 通过 MCP 做了什么）：按服务器 id 存最近 30 条，给 SSH 对话框的「AI 操作记录」用。
 * 只放进程内存：桥重启就清空，不落盘、不记密码。
 */
export interface SshActivityEntry {
  at: number;
  tool: string;
  detail: string;
  ok: boolean;
}

const CAP = 30;
const store = new Map<string, SshActivityEntry[]>();

export function pushSshActivity(serverId: string, tool: string, detail: string, ok = true): void {
  const list = store.get(serverId) ?? [];
  list.push({ at: Date.now(), tool, detail: detail.slice(0, 200), ok });
  if (list.length > CAP) list.splice(0, list.length - CAP);
  store.set(serverId, list);
}

export function listSshActivity(serverId: string): SshActivityEntry[] {
  return [...(store.get(serverId) ?? [])];
}
