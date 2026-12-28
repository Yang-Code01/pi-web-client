/**
 * 内网通的内置 MCP 端点（`/mcp/peer`，D639）：回环 Streamable HTTP JSON-RPC。
 *
 * 对齐 `e2e/mcp.ts`（默认开）与 `ssh-mcp.ts`（deferred + token 文件 + 撞名不覆盖）：
 * - 服务名 `peer`（工具名 `mcp__peer__*`）、`exposure: "deferred"`、首次登记**默认开启**；
 * - 替换原有常驻在 `approval-gate.ts` 里的 `peer_find` / `peer_history` / `peer_send`；
 * - 只认本机回环 + 状态目录一次性 token（`peer-mcp-token`，权限 `0600`）。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type http from "node:http";
import { agentDir, ensureDir, readJsonChecked, stateDirIsDefault, statePath, writeJson } from "./paths.ts";
import { json, readRawOr } from "./http-io.ts";
import { PEER_MCP_TOOLS } from "./peer-mcp-tools.ts";
import { callPeerMcpTool, type PeerMcpCtx } from "./peer-mcp-handlers.ts";

export const PEER_MCP_PATH = "/mcp/peer";
export const PEER_MCP_NAME = "peer";
const PEER_MCP_DESCRIPTION =
  "内网通（局域网同事聊天）：找人 / 通讯录 / 跨对话搜资料 / 发文字与文件 / 建群管理 / 编辑撤回 / 表情 / 记录包 / 会话分享预览与发送（peer）。";
const PROTOCOL_VERSION = "2025-06-18";
const TOKEN_FILE = "peer-mcp-token";
const SESSION_ID = crypto.randomBytes(16).toString("hex");
const MAX_MCP_BODY = 8 * 1024 * 1024;

function token(): string {
  const file = statePath(TOKEN_FILE);
  try {
    const t = fs.readFileSync(file, "utf8").trim();
    if (t.length >= 16) return t;
  } catch {
    /* 首次运行 */
  }
  const t = crypto.randomBytes(24).toString("hex");
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, t, { mode: 0o600 });
  return t;
}

export function peerMcpUrl(port: number): string {
  return `http://127.0.0.1:${port}${PEER_MCP_PATH}?t=${token()}`;
}

function mcpFile(): string {
  return path.join(agentDir(), "mcp.json");
}

interface McpEntry {
  url?: string;
  exposure?: string;
  description?: string;
  enabled?: boolean;
  [k: string]: unknown;
}
interface McpConfig {
  mcpServers?: Record<string, McpEntry>;
}

function readConfig(): { ok: boolean; cfg: McpConfig } {
  const one = readJsonChecked<McpConfig>(mcpFile(), {});
  if (!one.ok) return { ok: false, cfg: {} };
  const cfg = one.value && typeof one.value === "object" ? one.value : {};
  if (!cfg.mcpServers || typeof cfg.mcpServers !== "object") cfg.mcpServers = {};
  return { ok: true, cfg };
}

/**
 * 桥启动时登记进 pi 全局 `mcp.json`（默认开启，不写 `enabled:false`；保留用户已改的开关）。
 * 撞名（`peer` 指向其它端点）时一个字也不改。
 */
export function registerPeerMcp(port: number): boolean {
  if (!stateDirIsDefault() && !process.env.PI_AGENT_DIR) return false;
  try {
    const url = peerMcpUrl(port);
    const { ok, cfg } = readConfig();
    if (!ok) return false;
    const servers = (cfg.mcpServers ??= {});
    const cur = servers[PEER_MCP_NAME];
    if (cur && !String(cur.url ?? "").includes(PEER_MCP_PATH)) return false;
    servers[PEER_MCP_NAME] = { ...cur, url, exposure: "deferred", description: PEER_MCP_DESCRIPTION };
    writeJson(mcpFile(), cfg);
    return true;
  } catch {
    return false;
  }
}

/**
 * `mcp.json` 里那份 `peer` 是不是我们自己登记的、而且没被停用（spawn 会话时决定要不要挂「内网通 = peer」那段叫法提示）。
 * 撞名（别人占了 `peer` 指向别处）或写不进去时返回 false —— 没接上的时候提示词说了反而误导（同 `e2eMcpInfo().registered`）。
 */
export function peerMcpRegistered(): boolean {
  const { ok, cfg } = readConfig();
  const entry = ok ? cfg.mcpServers?.[PEER_MCP_NAME] : undefined;
  if (!entry) return false;
  return String(entry.url ?? "").includes(PEER_MCP_PATH) && entry.enabled !== false;
}

interface Rpc {
  id?: string | number | null;
  method?: string;
  params?: { name?: unknown; arguments?: unknown };
}

const rpcResult = (id: Rpc["id"], result: unknown) => ({ jsonrpc: "2.0", id: id ?? null, result });
const rpcError = (id: Rpc["id"], code: number, message: string) => ({
  jsonrpc: "2.0",
  id: id ?? null,
  error: { code, message },
});

function initializeResult() {
  return {
    protocolVersion: PROTOCOL_VERSION,
    capabilities: { tools: {} },
    serverInfo: { name: "pi-web-client-peer", version: "1" },
    instructions:
      "内网通（局域网协作）MCP 服务。先用 peer_find / peer_groups 拿到精确 nodeId 或 groupId，再执行写操作（禁止按昵称猜人）。" +
      "搜资料用 peer_search（跨全部对话，排除撤回原文，返回路径元信息与 exists）。所有 AI 发送标「AI 代发」，变更与群操作标「AI 代办」。" +
      "凭据文件在所有模式下均被硬拒发；目录外文件与高风险动作在询问/严格模式下走审批确认。",
  };
}

async function handleMessage(msg: Rpc, ctx: PeerMcpCtx): Promise<{ reply?: unknown; notify?: boolean }> {
  switch (msg.method) {
    case "initialize":
      return { reply: rpcResult(msg.id, initializeResult()) };
    case "notifications/initialized":
    case "notifications/cancelled":
      return { notify: true };
    case "ping":
      return { reply: rpcResult(msg.id, {}) };
    case "tools/list":
      return { reply: rpcResult(msg.id, { tools: PEER_MCP_TOOLS }) };
    case "tools/call": {
      const name = typeof msg.params?.name === "string" ? msg.params.name : "";
      const args = (msg.params?.arguments ?? {}) as Record<string, unknown>;
      return { reply: rpcResult(msg.id, await callPeerMcpTool(name, args, ctx)) };
    }
    default:
      return { reply: rpcError(msg.id, -32601, `Method not found: ${msg.method ?? ""}`) };
  }
}

function methodGuard(req: http.IncomingMessage, res: http.ServerResponse): boolean {
  if (req.method === "GET") {
    res.writeHead(405, { allow: "POST, DELETE" });
    res.end();
    return true;
  }
  if (req.method === "DELETE") {
    res.writeHead(204);
    res.end();
    return true;
  }
  if (req.method !== "POST") {
    json(res, 405, { error: "只支持 POST / DELETE" });
    return true;
  }
  return false;
}

export async function servePeerMcp(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  loopback: boolean,
  ctx: PeerMcpCtx = {},
): Promise<boolean> {
  if (url.pathname !== PEER_MCP_PATH) return false;
  let expected: string;
  try {
    expected = token();
  } catch {
    json(res, 500, { error: "桥的内网通 MCP token 写不进去（状态目录只读？）" });
    return true;
  }
  if (!loopback || url.searchParams.get("t") !== expected) {
    json(res, 403, { error: "这个端点只给本机的 pi 用" });
    return true;
  }
  if (methodGuard(req, res)) return true;
  const body = await readRawOr(res, req, MAX_MCP_BODY, "MCP 请求体太大");
  if (body === null) return true;
  let msg: Rpc;
  try {
    msg = JSON.parse(body.toString("utf8")) as Rpc;
  } catch {
    json(res, 400, rpcError(null, -32700, "Parse error"));
    return true;
  }
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) {
    json(res, 400, rpcError(null, -32600, "Invalid Request"));
    return true;
  }
  const { reply, notify } = await handleMessage(msg, ctx);
  if (notify || reply === undefined) {
    res.writeHead(202, { "mcp-session-id": SESSION_ID });
    res.end();
    return true;
  }
  json(res, 200, reply, { "mcp-session-id": SESSION_ID });
  return true;
}
