/**
 * 内网通的几个小入口：输入中、页面心跳、入站自检与一键放行防火墙（D646）。
 *
 * 一键放行在**跑内网通的这台机器**上弹 UAC，得有人坐在电脑前点「是」；隧道请求一律拒。
 */
import fs from "node:fs";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { json } from "./http-io.ts";
import type { PeerHost } from "./peer.ts";
import { psQuote, runElevated } from "./ps.ts";

export interface PeerMiscCtx {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  peer: PeerHost;
  publicReq: boolean;
  readBody(req: IncomingMessage): Promise<unknown>;
}

interface Reach {
  state: string;
  fixable: boolean;
  program: string;
  port: number;
}

const reach = (peer: PeerHost, force: boolean): Promise<Reach> =>
  peer.request("GET", `/reach${force ? "?force=1" : ""}`, undefined, { timeoutMs: 60_000 }) as Promise<Reach>;

/** 只放行域 / 专用网络：TCP 按端口，UDP（发现与通话媒体）按程序；顺手停掉拦本程序的入站阻止规则。 */
export function firewallScript(program: string, port: number): string {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("端口不对");
  if (path.basename(program).toLowerCase() !== "node.exe" || !fs.existsSync(program)) throw new Error("程序路径不对");
  return `$program=${psQuote(program)}
Get-NetFirewallRule -DisplayName 'pi-peer TCP','pi-peer UDP' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule -DisplayName 'pi-peer TCP' -Direction Inbound -Protocol TCP -LocalPort ${port} -Action Allow -Profile Domain,Private | Out-Null
New-NetFirewallRule -DisplayName 'pi-peer UDP' -Direction Inbound -Protocol UDP -Program $program -Action Allow -Profile Domain,Private | Out-Null
Get-NetFirewallApplicationFilter -Program $program -ErrorAction SilentlyContinue | Get-NetFirewallRule | Where-Object {"$($_.Direction)" -eq 'Inbound' -and "$($_.Action)" -eq 'Block' -and "$($_.Enabled)" -eq 'True'} | Disable-NetFirewallRule
Write-Receipt ([pscustomobject]@{ok=$true})`;
}

let fixing = false;

async function fix(c: PeerMiscCtx): Promise<void> {
  if (fixing) return json(c.res, 409, { error: "另一个提权操作还在等 UAC" });
  fixing = true;
  try {
    // 参数只取本机 peer 报的，页面传什么都不看。
    const info = await reach(c.peer, false);
    const receipt = await runElevated("firewall", firewallScript(info.program, info.port), "firewall_failed");
    if (!receipt.ok) return json(c.res, receipt.code === "uac_denied" ? 403 : 500, receipt);
    json(c.res, 200, await reach(c.peer, true));
  } finally {
    fixing = false;
  }
}

type Route = (c: PeerMiscCtx) => Promise<void>;

const ROUTES: Record<string, Route> = {
  "POST /api/peer/typing": async (c) => {
    const body = (await c.readBody(c.req).catch(() => ({}))) as { peer?: unknown } | null;
    json(c.res, 200, await c.peer.typing(typeof body?.peer === "string" ? body.peer : ""));
  },
  // P4：页面心跳（away 由 peer 按最后一次活动推）。
  "POST /api/peer/presence": async (c) => json(c.res, 200, await c.peer.presence()),
  "GET /api/peer/reach": async (c) => json(c.res, 200, await reach(c.peer, c.url.searchParams.get("force") === "1")),
  "POST /api/peer/reach/fix": async (c) => {
    if (c.publicReq || process.platform !== "win32")
      return json(c.res, 403, { error: "只能在 Windows 本机网络上改防火墙" });
    await fix(c);
  },
};

export async function handlePeerMiscRoutes(c: PeerMiscCtx): Promise<boolean> {
  const route = ROUTES[`${c.req.method} ${c.url.pathname}`];
  if (!route) return false;
  try {
    await route(c);
  } catch (err) {
    json(c.res, 400, { error: (err as Error).message });
  }
  return true;
}
