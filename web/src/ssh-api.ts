/** SSH 对话框的桥端调用（`/api/ssh*`）。冲突 / 业务错误抛 `SshApiError`，页面按 code 分辨。 */
import type {
  SshActivityEntry,
  SshCustomCommand,
  SshDashboard,
  SshDrive,
  SshExecResult,
  SshFileEntry,
  SshFileRead,
  SshMonitorSnapshot,
  SshServerInput,
  SshServerView,
} from "./ssh-types.ts";

export class SshApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly data: Record<string, unknown>;
  constructor(message: string, code: string, status: number, data: Record<string, unknown>) {
    super(message);
    this.code = code;
    this.status = status;
    this.data = data;
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { credentials: "same-origin", ...init });
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    const parsed: unknown = text ? JSON.parse(text) : {};
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) data = parsed as Record<string, unknown>;
  } catch {
    data = {};
  }
  if (!res.ok) {
    const message = typeof data.error === "string" ? data.error : `HTTP ${res.status}`;
    const code = typeof data.code === "string" ? data.code : `http_${res.status}`;
    throw new SshApiError(message, code, res.status, data);
  }
  return data as T;
}

function post<T>(path: string, body: unknown): Promise<T> {
  return call<T>(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

const q = (params: Record<string, string>): string => new URLSearchParams(params).toString();

export async function listSshServers(): Promise<SshServerView[]> {
  const r = await call<{ servers: SshServerView[] }>("/api/ssh/servers");
  return r.servers ?? [];
}

export async function saveSshServer(input: SshServerInput): Promise<SshServerView> {
  const r = await post<{ server: SshServerView }>("/api/ssh/servers", input);
  return r.server;
}

export async function deleteSshServer(id: string): Promise<void> {
  await post("/api/ssh/servers/delete", { id });
}

export function runSshAction(serverId: string, actionId: string): Promise<SshExecResult> {
  return post<SshExecResult>("/api/ssh/exec", { serverId, actionId });
}

export function runSshCommand(serverId: string, command: string, label = ""): Promise<SshExecResult> {
  return post<SshExecResult>("/api/ssh/exec", { serverId, command, label });
}

export function runSshSavedCommand(serverId: string, commandId: string): Promise<SshExecResult> {
  return post<SshExecResult>("/api/ssh/exec", { serverId, commandId });
}

export async function saveSshCommand(
  serverId: string,
  command: { id?: string; label: string; cmd: string; confirm: boolean },
): Promise<SshCustomCommand[]> {
  const r = await post<{ commands: SshCustomCommand[] }>("/api/ssh/commands", { serverId, command });
  return r.commands ?? [];
}

export async function deleteSshCommand(serverId: string, id: string): Promise<SshCustomCommand[]> {
  const r = await post<{ commands: SshCustomCommand[] }>("/api/ssh/commands/delete", { serverId, id });
  return r.commands ?? [];
}

export async function detectSshOs(serverId: string): Promise<{ os: string; server: SshServerView }> {
  return post<{ os: string; server: SshServerView }>("/api/ssh/detect", { serverId });
}

export async function fetchSshDashboard(serverId: string): Promise<{ dashboard: SshDashboard; updatedAt: number }> {
  const r = await call<{ dashboard: SshDashboard; updatedAt: number }>(`/api/ssh/dashboard?${q({ serverId })}`);
  return { dashboard: r.dashboard, updatedAt: r.updatedAt };
}

export async function listSshFiles(serverId: string, path: string): Promise<{ path: string; entries: SshFileEntry[] }> {
  const r = await call<{ path: string; entries: SshFileEntry[] }>(`/api/ssh/files?${q({ serverId, path })}`);
  return { path: r.path, entries: r.entries ?? [] };
}

export async function listSshDrives(serverId: string): Promise<SshDrive[]> {
  const r = await call<{ drives: SshDrive[] }>(`/api/ssh/drives?${q({ serverId })}`);
  return r.drives ?? [];
}

export function cacheSshPreview(
  serverId: string,
  path: string,
): Promise<{ localPath: string; name: string; size: number }> {
  return post<{ localPath: string; name: string; size: number }>("/api/ssh/file/preview", { serverId, path });
}

export function readSshFile(serverId: string, path: string): Promise<SshFileRead> {
  return post<SshFileRead>("/api/ssh/file/read", { serverId, path });
}

export function writeSshFile(
  serverId: string,
  path: string,
  content: string,
  baseMtime?: number,
): Promise<{ mtime: number }> {
  return post<{ mtime: number }>("/api/ssh/file/write", { serverId, path, content, baseMtime });
}

export async function mkdirSsh(serverId: string, path: string): Promise<void> {
  await post("/api/ssh/file/mkdir", { serverId, path });
}

export async function renameSsh(serverId: string, from: string, to: string): Promise<void> {
  await post("/api/ssh/file/rename", { serverId, from, to });
}

export async function deleteSshFile(serverId: string, path: string): Promise<void> {
  await post("/api/ssh/file/delete", { serverId, path });
}

export async function chmodSsh(serverId: string, path: string, mode: string): Promise<void> {
  await post("/api/ssh/file/chmod", { serverId, path, mode });
}

export async function uploadSshFile(serverId: string, path: string, file: File): Promise<void> {
  const res = await fetch(`/api/ssh/file/upload?${q({ serverId, path })}`, {
    method: "POST",
    credentials: "same-origin",
    body: file,
  });
  if (!res.ok) {
    const text = await res.text();
    throw new SshApiError(text || `HTTP ${res.status}`, `http_${res.status}`, res.status, {});
  }
}

export function sshDownloadUrl(serverId: string, path: string): string {
  return `/api/ssh/file/download?${q({ serverId, path })}`;
}

export async function listSshActivity(serverId: string): Promise<SshActivityEntry[]> {
  const r = await call<{ entries: SshActivityEntry[] }>(`/api/ssh/activity?${q({ serverId })}`);
  return r.entries ?? [];
}

export async function fetchSshMonitorSnapshot(): Promise<SshMonitorSnapshot | null> {
  const r = await call<{ snapshot: SshMonitorSnapshot | null }>("/api/ssh/monitor");
  return r.snapshot ?? null;
}
