/**
 * SSH 的 MCP 端点（`/mcp/ssh`）：照 `e2e/mcp.ts`（D562）的回环 streamable-HTTP JSON-RPC。
 *
 * 登记进 pi 全局 `mcp.json`（服务名 `ssh`、工具名 `mcp__ssh__*`、exposure deferred）。
 * **首次登记默认关（enabled:false）**，用户在 设置 → 插件与 MCP 里点开；之后重启桥不覆盖用户开关。
 * 危险命令由 `approval-gate.ts` 的 `sshGateDecision` 拦；这里只负责执行与返回。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type http from "node:http";
import { agentDir, ensureDir, readJsonChecked, stateDirIsDefault, statePath, writeJson } from "./paths.ts";
import { readRawOr, json } from "./http-io.ts";
import { getSshServer, listSshServers } from "./ssh-store.ts";
import { pushSshActivity } from "./ssh-activity.ts";
import { sshDownloadFile, sshExec, sshReadFile, sshUploadFile, sshWriteFile, type SshCtx } from "./ssh.ts";

export const SSH_MCP_PATH = "/mcp/ssh";
export const SSH_MCP_NAME = "ssh";
const SSH_MCP_DESCRIPTION = "SSH 服务器：列服务器、跑内置动作 / 自定义命令、执行命令、读写与上传下载远程文件（ssh）。";
const PROTOCOL_VERSION = "2025-06-18";
const TOKEN_FILE = "ssh-mcp-token";
const SESSION_ID = crypto.randomBytes(16).toString("hex");

function token(): string {
  const file = statePath(TOKEN_FILE);
  try {
    const t = fs.readFileSync(file, "utf8").trim();
    if (t.length >= 16) return t;
  } catch {
    /* 首次运行：下面生成 */
  }
  const t = crypto.randomBytes(24).toString("hex");
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, t, { mode: 0o600 });
  return t;
}

export function sshMcpUrl(port: number): string {
  return `http://127.0.0.1:${port}${SSH_MCP_PATH}?t=${token()}`;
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
 * 桥启动时登记到 pi 的全局 mcp.json。撞名（ssh 指向别的端点）就一个字都不改。
 * 第一次创建写 `enabled:false`；已有条目保留用户的 `enabled` 与其它字段。
 */
export function registerSshMcp(port: number): boolean {
  if (!stateDirIsDefault() && !process.env.PI_AGENT_DIR) return false;
  try {
    const url = sshMcpUrl(port);
    const { ok, cfg } = readConfig();
    if (!ok) return false;
    const servers = (cfg.mcpServers ??= {});
    const cur = servers[SSH_MCP_NAME];
    if (cur && !String(cur.url ?? "").includes(SSH_MCP_PATH)) return false;
    const entry: McpEntry = { ...cur, url, exposure: "deferred", description: SSH_MCP_DESCRIPTION };
    if (!cur) entry.enabled = false;
    servers[SSH_MCP_NAME] = entry;
    writeJson(mcpFile(), cfg);
    return true;
  } catch {
    return false;
  }
}

const TOOLS = [
  {
    name: "ssh_servers",
    description: "列出 SSH 服务器清单（含 id / 主机 / 用户 / 系统类型 / 是否 AI 监视；不含密码）。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "ssh_action",
    description:
      "在一台 SSH 服务器上跑内置只读动作（actionId: sys/disk/mem/proc/svc/log/port）、已保存的自定义命令（commandId，见 ssh_servers 的 commands）或临时命令（command）。",
    inputSchema: {
      type: "object",
      properties: {
        serverId: { type: "string", description: "ssh_servers 返回的 id" },
        actionId: { type: "string", description: "内置动作 id：sys / disk / mem / proc / svc / log / port" },
        commandId: { type: "string", description: "已保存的自定义命令 id（与 actionId/command 三选一）" },
        command: { type: "string", description: "自定义命令文本（与 actionId 二选一）" },
        label: { type: "string", description: "可选：这次执行的显示名" },
      },
      required: ["serverId"],
      additionalProperties: false,
    },
  },
  {
    name: "ssh_exec",
    description: "在 SSH 服务器上执行任意命令（底层是系统 ssh；危险命令会走审批）。",
    inputSchema: {
      type: "object",
      properties: {
        serverId: { type: "string" },
        command: { type: "string", description: "要执行的命令" },
      },
      required: ["serverId", "command"],
      additionalProperties: false,
    },
  },
  {
    name: "ssh_read_file",
    description: "读远程服务器上的文本文件（上限 2MB，返回内容与 mtime 供写回时做冲突检测）。",
    inputSchema: {
      type: "object",
      properties: { serverId: { type: "string" }, path: { type: "string" } },
      required: ["serverId", "path"],
      additionalProperties: false,
    },
  },
  {
    name: "ssh_write_file",
    description: "把文本写回远程文件；带 baseMtime（读时的 mtime）时若服务器文件已变，回 conflict 不覆盖。",
    inputSchema: {
      type: "object",
      properties: {
        serverId: { type: "string" },
        path: { type: "string" },
        content: { type: "string" },
        baseMtime: { type: "number", description: "读文件时拿到的 mtime" },
      },
      required: ["serverId", "path", "content"],
      additionalProperties: false,
    },
  },
  {
    name: "ssh_upload",
    description: "上传一个文件到远程服务器（contentBase64 为文件字节的 base64）。",
    inputSchema: {
      type: "object",
      properties: {
        serverId: { type: "string" },
        path: { type: "string" },
        contentBase64: { type: "string" },
      },
      required: ["serverId", "path", "contentBase64"],
      additionalProperties: false,
    },
  },
  {
    name: "ssh_download",
    description: "下载远程文件（回包 contentBase64 为文件字节的 base64）。",
    inputSchema: {
      type: "object",
      properties: { serverId: { type: "string" }, path: { type: "string" } },
      required: ["serverId", "path"],
      additionalProperties: false,
    },
  },
] as const;

interface ToolResult {
  content: { type: "text"; text: string }[];
  isError?: boolean;
}

function text(payload: unknown): ToolResult {
  return {
    content: [{ type: "text", text: typeof payload === "string" ? payload : JSON.stringify(payload, null, 2) }],
  };
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");

function needServerArg(args: Record<string, unknown>) {
  const srv = getSshServer(str(args.serverId));
  if (!srv) throw new Error("找不到这台服务器");
  return srv;
}

function needArg(args: Record<string, unknown>, key: string): string {
  const v = str(args[key]);
  if (!v) throw new Error(`缺参数 ${key}`);
  return v;
}

async function callTool(name: string, args: Record<string, unknown>, ctx: SshCtx): Promise<ToolResult> {
  if (name === "ssh_servers") return text({ servers: listSshServers() });
  const result = await callServerTool(name, args, ctx);
  return result;
}

async function callServerTool(name: string, args: Record<string, unknown>, ctx: SshCtx): Promise<ToolResult> {
  const srv = needServerArg(args);
  try {
    const { result, detail } = await runServerTool(name, args, ctx, srv);
    pushSshActivity(srv.id, name, detail, true);
    return result;
  } catch (err) {
    pushSshActivity(srv.id, name, (err as Error)?.message ?? String(err), false);
    throw err;
  }
}

async function runServerTool(
  name: string,
  args: Record<string, unknown>,
  ctx: SshCtx,
  srv: ReturnType<typeof needServerArg>,
): Promise<{ result: ToolResult; detail: string }> {
  if (name === "ssh_action" || name === "ssh_exec") {
    const command = str(args.command);
    if (name === "ssh_exec" && !command.trim()) throw new Error("缺参数 command");
    const out = await sshExec(srv, ctx, {
      actionId: str(args.actionId),
      command,
      commandId: str(args.commandId),
      label: name === "ssh_exec" ? str(args.label) || "AI 执行命令" : str(args.label),
    });
    return { result: text(out), detail: out.cmd };
  }
  if (name === "ssh_read_file") {
    const p = needArg(args, "path");
    return { result: text(await sshReadFile(srv, ctx, p)), detail: p };
  }
  if (name === "ssh_write_file") {
    const p = needArg(args, "path");
    const baseMtime = typeof args.baseMtime === "number" ? args.baseMtime : undefined;
    return { result: text(await sshWriteFile(srv, ctx, p, str(args.content), baseMtime)), detail: p };
  }
  if (name === "ssh_upload") {
    const p = needArg(args, "path");
    const data = Buffer.from(str(args.contentBase64), "base64");
    await sshUploadFile(srv, ctx, p, data);
    return { result: text({ ok: true, size: data.length }), detail: p };
  }
  if (name === "ssh_download") {
    const p = needArg(args, "path");
    const buf = await sshDownloadFile(srv, ctx, p);
    return { result: text({ contentBase64: buf.toString("base64"), size: buf.length }), detail: p };
  }
  throw new Error(`没有这个工具：${name}`);
}

interface Rpc {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: Record<string, unknown>;
}

interface RpcReply {
  jsonrpc: "2.0";
  id: number | string | null;
  result?: unknown;
  error?: { code: number; message: string };
}

const rpcResult = (id: Rpc["id"], result: unknown): RpcReply => ({ jsonrpc: "2.0", id: id ?? null, result });
const rpcError = (id: Rpc["id"], code: number, message: string): RpcReply => ({
  jsonrpc: "2.0",
  id: id ?? null,
  error: { code, message },
});

function initializeResult() {
  return {
    protocolVersion: PROTOCOL_VERSION,
    capabilities: { tools: {} },
    serverInfo: { name: "pi-web-client-ssh", version: "1" },
    instructions:
      "SSH 对话框的服务器清单与操作。先用 ssh_servers 看服务器，再用 ssh_action（内置动作）或 ssh_exec（任意命令）；" +
      "文件用 ssh_read_file / ssh_write_file / ssh_upload / ssh_download。危险命令会走页面审批；" +
      "这个 MCP 默认关闭，用户可在 设置 → 插件与 MCP 里打开。",
  };
}

async function handleMessage(msg: Rpc, ctx: SshCtx): Promise<{ reply?: RpcReply; notify?: boolean }> {
  switch (msg.method) {
    case "initialize":
      return { reply: rpcResult(msg.id, initializeResult()) };
    case "notifications/initialized":
    case "notifications/cancelled":
      return { notify: true };
    case "ping":
      return { reply: rpcResult(msg.id, {}) };
    case "tools/list":
      return { reply: rpcResult(msg.id, { tools: TOOLS }) };
    case "tools/call": {
      const args = (msg.params?.arguments ?? {}) as Record<string, unknown>;
      const name = str(msg.params?.name);
      try {
        return { reply: rpcResult(msg.id, await callTool(name, args, ctx)) };
      } catch (err) {
        return {
          reply: rpcResult(msg.id, {
            content: [{ type: "text", text: `失败：${(err as Error)?.message ?? String(err)}` }],
            isError: true,
          }),
        };
      }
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

/**
 * 处理 `/mcp/ssh`。`loopback` 由调用方判好传进来（这条端点永远不给隧道 / 局域网访客）。
 * 工具执行走 `ctx.runner`（默认的真实 ssh/scp），单测注入假 runner。
 */
export async function serveSshMcp(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  loopback: boolean,
  ctx: SshCtx = { publicReq: false },
): Promise<boolean> {
  if (url.pathname !== SSH_MCP_PATH) return false;
  let expected: string;
  try {
    expected = token();
  } catch {
    json(res, 500, { error: "桥的 SSH MCP token 写不进去（状态目录只读？）" });
    return true;
  }
  if (!loopback || url.searchParams.get("t") !== expected) {
    json(res, 403, { error: "这个端点只给本机的 pi 用" });
    return true;
  }
  if (methodGuard(req, res)) return true;
  const body = await readRawOr(res, req, 4 * 1024 * 1024, "MCP 请求体太大");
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
