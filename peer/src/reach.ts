/**
 * 入站自检。本机自己连自己不经过防火墙的入站拦截，所以请在线同事反向连回来
 * （`POST /peer/probe-back`）；一个能帮忙的都没有时退回读本机规则。
 *
 * 路由：`/peer/probe-back`（局域网）、`/reach`（只回环，本机桥用）。
 */
import type http from "node:http";
import net from "node:net";
import { normAddr } from "./addr.ts";
import type { PeerConfig } from "./config.ts";
import { PROBE_CAPABILITY, type Discovery, type SeenPeer } from "./discovery.ts";
import { programPath, readFirewall } from "./firewall-read.ts";
import { isLoopback, json, readRaw } from "./httpkit.ts";
import { reachVerdict, type Verdict } from "./reach-verdict.ts";

const HELPERS = 3;
const CACHE_MS = 10 * 60_000;
const CONNECT_MS = 4000;

export interface ReachReport extends Verdict {
  at: number;
  /** 桥做一键放行时要的两样。 */
  program: string;
  port: number;
}

export interface ReachContext {
  cfg: PeerConfig;
  discovery: Discovery;
  log?: (msg: string) => void;
}

/** 只连请求方自己的地址（端口它报）：不能被拿去扫别的机器。 */
function canConnect(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = net.connect({ host, port });
    const done = (ok: boolean): void => {
      sock.destroy();
      resolve(ok);
    };
    sock.setTimeout(CONNECT_MS, () => done(false));
    sock.once("connect", () => done(true));
    sock.once("error", () => done(false));
  });
}

async function askHelper(helper: SeenPeer, port: number): Promise<boolean | null> {
  try {
    const res = await fetch(`http://${helper.addr}:${helper.port}/peer/probe-back`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ port }),
      signal: AbortSignal.timeout(CONNECT_MS * 2),
    });
    const body = (await res.json()) as { reachable?: unknown };
    return res.ok && typeof body.reachable === "boolean" ? body.reachable : null;
  } catch {
    return null; // 连不上帮手说明不了我的入站怎么样
  }
}

async function check(ctx: ReachContext): Promise<ReachReport> {
  const port = ctx.cfg.port;
  const helpers = ctx.discovery
    .online()
    .filter((p) => p.capabilities.includes(PROBE_CAPABILITY))
    .sort(() => Math.random() - 0.5)
    .slice(0, HELPERS);
  const answers = (await Promise.all(helpers.map((h) => askHelper(h, port)))).filter((a) => a !== null);
  // 有人连得回来就不必起 PowerShell。
  const rules = answers.includes(true) ? null : await readFirewall(port, ctx.log ?? ((msg) => console.warn(msg)));
  const report = { ...reachVerdict(answers, rules), at: Date.now(), program: programPath(), port };
  if (report.state === "blocked")
    ctx.log?.(`别人连不进本机 ${port} 端口（依据 ${report.evidence}，回连 ${answers.length} 台都失败）`);
  return report;
}

let cached: Promise<ReachReport> | null = null;
let cachedAt = 0;

function report(ctx: ReachContext, force: boolean): Promise<ReachReport> {
  if (force || !cached || Date.now() - cachedAt > CACHE_MS) {
    cachedAt = Date.now();
    cached = check(ctx);
    cached.catch(() => (cached = null));
  }
  return cached;
}

/** 认领了就回 true。 */
export async function handleReachHttp(
  ctx: ReachContext,
  url: URL,
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<boolean> {
  if (url.pathname === "/peer/probe-back" && req.method === "POST") {
    const body = JSON.parse((await readRaw(req, 1024)).toString("utf8") || "{}") as { port?: unknown };
    const port = Number(body.port);
    const host = normAddr(req.socket.remoteAddress ?? "");
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535) json(res, 400, { error: "bad port" });
    else json(res, 200, { reachable: await canConnect(host, port) });
    return true;
  }
  if (url.pathname !== "/reach" || req.method !== "GET") return false;
  if (!isLoopback(req)) json(res, 403, { error: "只对回环开放" });
  else json(res, 200, await report(ctx, url.searchParams.get("force") === "1"));
  return true;
}
