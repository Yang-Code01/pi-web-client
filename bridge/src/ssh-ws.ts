/**
 * SSH 的 WS 客户端帧（`ssh.monitor`）：页面打开监视子页时开始采集，切走 / 关掉时停。
 * 采集快照由 `SshMonitor` 的 onEvent 经 broadcast 以 `ssh.monitor` 帧推给所有页面。
 */
import type { SshMonitor, MonitorSnapshot } from "./ssh-monitor.ts";

export interface SshWsCtx {
  ws: { publicReq?: boolean };
  sshMonitor: SshMonitor;
  broadcast?: (payload: { type: "ssh.monitor"; snapshot: MonitorSnapshot }) => void;
}

export function handleSshFrame(msg: unknown, ctx: SshWsCtx): boolean {
  const m = msg && typeof msg === "object" ? (msg as { type?: unknown; on?: unknown }) : null;
  if (m?.type !== "ssh.monitor") return false;
  if (ctx.ws.publicReq) return true;
  if (m.on === true) ctx.sshMonitor.start();
  else ctx.sshMonitor.stop();
  ctx.broadcast?.({ type: "ssh.monitor", snapshot: ctx.sshMonitor.snapshot() });
  return true;
}
