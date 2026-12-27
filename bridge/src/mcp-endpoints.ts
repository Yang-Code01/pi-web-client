/**
 * 桥内置的全部回环 MCP 端点统一登记与分派（从 `index.ts` 拆出，守住 `size-budget.json`）。
 */
import type http from "node:http";
import { registerE2eMcp, serveE2eMcp } from "./e2e/mcp.ts";
import { registerSshMcp, serveSshMcp } from "./ssh-mcp.ts";
import { registerPeerMcp, servePeerMcp } from "./peer-mcp.ts";
import type { SshMonitor } from "./ssh-monitor.ts";
import type { PeerHost } from "./peer.ts";
import type { SessionManager } from "./sessions.ts";

export function registerAllMcpEndpoints(port: number, log: (line: string) => void): void {
  if (!registerE2eMcp(port)) log("e2e: MCP 端点没登记进 mcp.json（名字被占或写不进去）");
  if (!registerSshMcp(port)) log("ssh: MCP 端点没登记进 mcp.json（名字被占或写不进去）");
  if (!registerPeerMcp(port)) log("peer: MCP 端点没登记进 mcp.json（名字被占或写不进去）");
}

export async function serveAllMcpEndpoints(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  loopback: boolean,
  deps: { publicReq: boolean; monitor: SshMonitor; peerPort: number; peer: PeerHost; sessions: SessionManager },
): Promise<boolean> {
  if (await serveE2eMcp(req, res, url, loopback)) return true;
  if (await serveSshMcp(req, res, url, loopback, { publicReq: deps.publicReq, monitor: deps.monitor })) return true;
  return servePeerMcp(req, res, url, loopback, {
    peerPort: deps.peerPort,
    peer: deps.peer,
    sessions: deps.sessions,
  });
}
