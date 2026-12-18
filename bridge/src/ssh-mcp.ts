/**
 * SSH 的 MCP 端点（`/mcp/ssh`）：照 `e2e/mcp.ts`（D562）的回环 streamable-HTTP JSON-RPC。
 *
 * 登记进 pi 全局 `mcp.json`（服务名 `ssh`、工具名 `mcp__ssh__*`、exposure deferred）。
 * **首次登记默认关（enabled:false）**，用户在 设置 → 插件与 MCP 里点开；之后重启桥不覆盖用户开关。
 * 危险命令由 `approval-gate.ts` 的 `sshGateDecision` 拦；这里只负责执行与返回。
 * 工具集覆盖 SSH 对话框的全部能力：服务器与自定义命令的增删改、内置动作 / 任意命令、主机仪表盘、
 * 目录与盘符、文件读写传删改权限、建目录 / 重命名、AI 服务器的监视快照与操作记录。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type http from "node:http";
import { agentDir, ensureDir, readJsonChecked, stateDirIsDefault, statePath, writeJson } from "./paths.ts";
import { readRawOr, json } from "./http-io.ts";
import {
  deleteSshCommand,
  deleteSshServer,
  getSshServer,
  listSshCommands,
  listSshServers,
  saveSshCommand,
  saveSshServer,
  type SshServerInput,
} from "./ssh-store.ts";
import { listSshActivity, pushSshActivity } from "./ssh-activity.ts";
import type { MonitorSnapshot } from "./ssh-monitor.ts";
import {
  sshChmod,
  sshDashboard,
  sshDelete,
  sshDetectOs,
  sshDownloadFile,
  sshExec,
  sshListDrives,
  sshListFiles,
  sshMkdir,
  sshReadFile,
  sshRename,
  sshUploadFile,
  sshWriteFile,
  type SshCtx,
} from "./ssh.ts";

export const SSH_MCP_PATH = "/mcp/ssh";
export const SSH_MCP_NAME = "ssh";
const SSH_MCP_DESCRIPTION =
  "SSH 服务器：列服务器 / 改服务器与自定义命令、跑内置动作或任意命令、主机仪表盘、列目录 / 读写传删文件、AI 服务器监视快照（ssh）。";
const PROTOCOL_VERSION = "2025-06-18";
const TOKEN_FILE = "ssh-mcp-token";
const SESSION_ID = crypto.randomBytes(16).toString("hex");
/** 请求体上限：ssh_upload 的 64MB 文件 base64 后约 85MB，再留一点 JSON 外壳。 */
const MAX_MCP_BODY = 96 * 1024 * 1024;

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

const idStr = { type: "string", description: "ssh_servers 返回的 id" } as const;
const pathStr = { type: "string", description: "远程绝对路径" } as const;

const TOOLS = [
  {
    name: "ssh_servers",
    description: "列出 SSH 服务器清单（含 id / 主机 / 用户 / 系统类型 / 是否 AI 监视 / 自定义命令；不含密码）。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "ssh_action",
    description:
      "在一台 SSH 服务器上跑内置只读动作（actionId: sys/disk/mem/proc/svc/log/port）或已保存的自定义命令（commandId，见 ssh_servers 的 commands）。",
    inputSchema: {
      type: "object",
      properties: {
        serverId: idStr,
        actionId: { type: "string", description: "内置动作 id：sys / disk / mem / proc / svc / log / port" },
        commandId: { type: "string", description: "已保存的自定义命令 id（与 actionId 二选一）" },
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
        serverId: idStr,
        command: { type: "string", description: "要执行的命令" },
        label: { type: "string", description: "可选：这次执行的显示名" },
      },
      required: ["serverId", "command"],
      additionalProperties: false,
    },
  },
  {
    name: "ssh_dashboard",
    description:
      "取这台服务器的主机仪表盘（系统概况 / 磁盘 / 内存 / 进程 TOP / 服务 / 端口 / 日志，已解析的结构化数据）。",
    inputSchema: {
      type: "object",
      properties: { serverId: idStr },
      required: ["serverId"],
      additionalProperties: false,
    },
  },
  {
    name: "ssh_monitor",
    description:
      "读三台 AI 推理服务器的监视快照：AI 模型 KPI / 池 / 最近请求、主机与 GPU、日志。不传 serverId 返回全部。" +
      "监视原本没在跑时会临时启动，取到第一轮数据后停下（不占着持久 ssh）。",
    inputSchema: {
      type: "object",
      properties: {
        serverId: { type: "string", description: "可选：只看这一台（必须是有监视的 AI 服务器）" },
        logs: { type: "number", description: "每台返回最近多少行日志（0 = 不带，默认 40，上限 300）" },
        waitMs: { type: "number", description: "临时启动监视时最多等多久拿第一轮数据（默认 8000，上限 20000）" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "ssh_activity",
    description: "读 AI 在这台服务器上的操作记录（最近 30 条，存在桥进程内存里，桥重启清空）。",
    inputSchema: {
      type: "object",
      properties: { serverId: idStr },
      required: ["serverId"],
      additionalProperties: false,
    },
  },
  {
    name: "ssh_list_files",
    description: "列远程目录，返回每个条目的 name / dir / size / mtime / perm（盘符列表用 ssh_list_drives）。",
    inputSchema: {
      type: "object",
      properties: { serverId: idStr, path: pathStr },
      required: ["serverId", "path"],
      additionalProperties: false,
    },
  },
  {
    name: "ssh_list_drives",
    description: "列盘符 / 根目录：Windows 给各盘（含已用 / 剩余 GB），Linux 给 / 与 ~。",
    inputSchema: {
      type: "object",
      properties: { serverId: idStr },
      required: ["serverId"],
      additionalProperties: false,
    },
  },
  {
    name: "ssh_read_file",
    description: "读远程服务器上的文本文件（上限 2MB，返回内容与 mtime 供写回时做冲突检测）。",
    inputSchema: {
      type: "object",
      properties: { serverId: idStr, path: pathStr },
      required: ["serverId", "path"],
      additionalProperties: false,
    },
  },
  {
    name: "ssh_write_file",
    description: "把文本写回远程文件；带 baseMtime（读时的 mtime）时若服务器文件已变，回 conflict（isError）不覆盖。",
    inputSchema: {
      type: "object",
      properties: {
        serverId: idStr,
        path: pathStr,
        content: { type: "string" },
        baseMtime: { type: "number", description: "读文件时拿到的 mtime" },
      },
      required: ["serverId", "path", "content"],
      additionalProperties: false,
    },
  },
  {
    name: "ssh_upload",
    description: "上传一个文件到远程服务器（contentBase64 为文件字节的 base64，单个文件上限 64MB）。",
    inputSchema: {
      type: "object",
      properties: { serverId: idStr, path: pathStr, contentBase64: { type: "string" } },
      required: ["serverId", "path", "contentBase64"],
      additionalProperties: false,
    },
  },
  {
    name: "ssh_download",
    description: "下载远程文件（回包 contentBase64 为文件字节的 base64）。",
    inputSchema: {
      type: "object",
      properties: { serverId: idStr, path: pathStr },
      required: ["serverId", "path"],
      additionalProperties: false,
    },
  },
  {
    name: "ssh_mkdir",
    description: "在远程服务器上新建目录（含父目录；已存在不报错）。",
    inputSchema: {
      type: "object",
      properties: { serverId: idStr, path: pathStr },
      required: ["serverId", "path"],
      additionalProperties: false,
    },
  },
  {
    name: "ssh_rename",
    description: "重命名 / 移动远程文件或目录（目标已存在时会被覆盖）。",
    inputSchema: {
      type: "object",
      properties: { serverId: idStr, from: pathStr, to: pathStr },
      required: ["serverId", "from", "to"],
      additionalProperties: false,
    },
  },
  {
    name: "ssh_delete_file",
    description: "删除远程文件或目录（递归删除，不可恢复；会走审批）。",
    inputSchema: {
      type: "object",
      properties: { serverId: idStr, path: pathStr },
      required: ["serverId", "path"],
      additionalProperties: false,
    },
  },
  {
    name: "ssh_chmod",
    description: "改远程文件权限（Linux，mode 写成 644 / 755 这样的数字；Windows 服务器不支持）。",
    inputSchema: {
      type: "object",
      properties: { serverId: idStr, path: pathStr, mode: { type: "string", description: "八进制权限，如 644" } },
      required: ["serverId", "path", "mode"],
      additionalProperties: false,
    },
  },
  {
    name: "ssh_save_command",
    description:
      "新增或编辑这台服务器的自定义命令（带 commandId 是编辑）。confirm 默认 true = 执行前要确认；" +
      "勾了确认的命令经 ssh_action 调用时审批闸会弹审批卡。",
    inputSchema: {
      type: "object",
      properties: {
        serverId: idStr,
        commandId: { type: "string", description: "可选：要编辑的命令 id（不传 = 新增）" },
        label: { type: "string", description: "命令名称" },
        cmd: { type: "string", description: "命令正文" },
        confirm: { type: "boolean", description: "执行前确认，默认 true" },
      },
      required: ["serverId", "label", "cmd"],
      additionalProperties: false,
    },
  },
  {
    name: "ssh_delete_command",
    description: "删除这台服务器的一条自定义命令。",
    inputSchema: {
      type: "object",
      properties: { serverId: idStr, commandId: { type: "string", description: "要删除的命令 id" } },
      required: ["serverId", "commandId"],
      additionalProperties: false,
    },
  },
  {
    name: "ssh_save_server",
    description:
      "新增或修改一台 SSH 服务器（三台写死的 AI 服务器不能改）。带 serverId 是编辑且要重新给 host / user；" +
      "密码只写进本机 DPAPI secret，回包不含密码。",
    inputSchema: {
      type: "object",
      properties: {
        serverId: { type: "string", description: "可选：要编辑的服务器 id（不传 = 新增）" },
        name: { type: "string", description: "显示名（可选）" },
        label: { type: "string", description: "标签（可选）" },
        host: { type: "string", description: "地址" },
        user: { type: "string", description: "用户名" },
        port: { type: "number", description: "端口，默认 22" },
        os: { type: "string", description: "linux / windows / auto" },
        auth: { type: "string", description: "password / key" },
        keyPath: { type: "string", description: "私钥路径（可选）" },
        password: { type: "string", description: "登录密码（不传 = 不改）" },
        sudoPassword: { type: "string", description: "sudo 密码（不传 = 不改）" },
        clearPassword: { type: "boolean", description: "true = 清掉已存的登录密码" },
        clearSudoPassword: { type: "boolean", description: "true = 清掉已存的 sudo 密码" },
      },
      required: ["host", "user"],
      additionalProperties: false,
    },
  },
  {
    name: "ssh_delete_server",
    description: "删除一台自己加的 SSH 服务器（写死的三台 AI 服务器不能删）。",
    inputSchema: {
      type: "object",
      properties: { serverId: idStr },
      required: ["serverId"],
      additionalProperties: false,
    },
  },
  {
    name: "ssh_detect_os",
    description: "连上去探测服务器系统（Linux / Windows）并写回系统类型；写死的 AI 服务器固定 Linux。",
    inputSchema: {
      type: "object",
      properties: { serverId: idStr },
      required: ["serverId"],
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

/* ---------------------------------------------------------------- 监视快照 */

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function clampInt(v: unknown, fallback: number, min: number, max: number): number {
  const n = typeof v === "number" ? Math.round(v) : fallback;
  return Math.max(min, Math.min(max, n));
}

interface MonitorServerView {
  id: string;
  label: string;
  host: string;
  user: string;
  status: string;
  err: string;
  last: number;
  sys: Record<string, unknown> | null;
  sys_static: Record<string, unknown> | null;
  gpus: unknown[];
  procs: unknown[];
  load: unknown;
  gpu_err: string;
  log_err: string;
  model: Record<string, unknown> | null;
  logs: [number, string][];
  hist_points: number;
}

interface MonitorView {
  now: number;
  interval: number;
  servers: MonitorServerView[];
}

/** 只把模型 / 主机 / GPU 这些关键字段带出去，日志按行数截断，历史只给点数。 */
function trimMonitorSnapshot(snap: MonitorSnapshot, serverId: string, logs: number): MonitorView {
  const servers = snap.servers
    .filter((s) => !serverId || s.id === serverId)
    .map((s) => ({
      id: s.id,
      label: s.label,
      host: s.host,
      user: s.user,
      status: s.status,
      err: s.err,
      last: s.last,
      sys: s.sys,
      sys_static: s.sys_static,
      gpus: s.gpus,
      procs: s.procs,
      load: s.load,
      gpu_err: s.gpu_err,
      log_err: s.log_err,
      model: s.model,
      logs: logs > 0 ? s.logs.slice(-logs) : [],
      hist_points: s.hist.length,
    }));
  return { now: snap.now, interval: snap.interval, servers };
}

async function waitMonitorUp(getSnap: () => MonitorSnapshot, ids: string[], waitMs: number): Promise<void> {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const states = getSnap().servers.filter((s) => ids.includes(s.id));
    if (states.length && states.every((s) => s.status === "up" || s.status === "down")) return;
    if (Date.now() >= deadline) return;
    await sleep(250);
  }
}

async function monitorTool(args: Record<string, unknown>, ctx: SshCtx): Promise<ToolResult> {
  const mon = ctx.monitor;
  if (!mon) throw new Error("桥没有接入监视");
  const snap0 = mon.snapshot();
  const serverId = str(args.serverId);
  const ids = snap0.servers.map((s) => s.id);
  let only: string[] = ids;
  if (serverId) {
    const srv = needServerArg(args);
    if (!srv.monitor || !ids.includes(serverId)) throw new Error("这台服务器没有监视（只有三台 AI 推理服务器有）");
    only = [serverId];
  }
  const logs = clampInt(args.logs, 40, 0, 300);
  const waitMs = clampInt(args.waitMs, 8000, 0, 20000);
  const temporary = !mon.running;
  try {
    if (temporary) {
      mon.start();
      await waitMonitorUp(() => mon.snapshot(), only, waitMs);
    }
    return text(trimMonitorSnapshot(mon.snapshot(), serverId, logs));
  } finally {
    if (temporary) mon.stop();
  }
}

/* ---------------------------------------------------------------- 工具执行 */

interface ToolOutcome {
  result: ToolResult;
  detail: string;
}

async function runExecTool(
  name: string,
  args: Record<string, unknown>,
  ctx: SshCtx,
  srv: ReturnType<typeof needServerArg>,
): Promise<ToolOutcome> {
  const command = str(args.command);
  if (name === "ssh_exec" && !command.trim()) throw new Error("缺参数 command");
  const out = await sshExec(
    srv,
    ctx,
    name === "ssh_exec"
      ? { command, label: str(args.label) || "AI 执行命令" }
      : { actionId: str(args.actionId), commandId: str(args.commandId), label: str(args.label) },
  );
  return { result: text(out), detail: out.cmd };
}

/** 文件类：列目录、盘符、读、写、传、下、建目录、重命名、删除、改权限。 */
async function runFileTool(
  name: string,
  args: Record<string, unknown>,
  ctx: SshCtx,
  srv: ReturnType<typeof needServerArg>,
): Promise<ToolOutcome> {
  if (name === "ssh_list_files") {
    const p = needArg(args, "path");
    return { result: text(await sshListFiles(srv, ctx, p)), detail: p };
  }
  if (name === "ssh_list_drives")
    return { result: text({ drives: await sshListDrives(srv, ctx) }), detail: "盘符列表" };
  if (name === "ssh_mkdir") {
    const p = needArg(args, "path");
    await sshMkdir(srv, ctx, p);
    return { result: text({ ok: true, path: p }), detail: p };
  }
  if (name === "ssh_delete_file") {
    const p = needArg(args, "path");
    await sshDelete(srv, ctx, p);
    return { result: text({ ok: true, path: p }), detail: p };
  }
  if (name === "ssh_chmod") {
    const p = needArg(args, "path");
    const mode = needArg(args, "mode");
    await sshChmod(srv, ctx, p, mode);
    return { result: text({ ok: true, path: p, mode }), detail: `${p} ${mode}` };
  }
  if (name === "ssh_rename") {
    const from = needArg(args, "from");
    const to = needArg(args, "to");
    await sshRename(srv, ctx, from, to);
    return { result: text({ ok: true, from, to }), detail: `${from} → ${to}` };
  }
  return runFilePayloadTool(name, args, ctx, srv);
}

async function runFilePayloadTool(
  name: string,
  args: Record<string, unknown>,
  ctx: SshCtx,
  srv: ReturnType<typeof needServerArg>,
): Promise<ToolOutcome> {
  if (name === "ssh_read_file") {
    const p = needArg(args, "path");
    return { result: text(await sshReadFile(srv, ctx, p)), detail: p };
  }
  if (name === "ssh_write_file") {
    const p = needArg(args, "path");
    const baseMtime = typeof args.baseMtime === "number" ? args.baseMtime : undefined;
    const out = await sshWriteFile(srv, ctx, p, str(args.content), baseMtime);
    if (!out.ok) {
      const body = { ...out, error: "服务器上的文件已被别人修改；先重新读文件再决定要不要强制覆盖" };
      return { result: { ...text(body), isError: true }, detail: p };
    }
    return { result: text(out), detail: p };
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

/** 配置类：仪表盘、操作记录、自定义命令增删改、服务器增删改 / 探测。 */
async function runConfigTool(
  name: string,
  args: Record<string, unknown>,
  ctx: SshCtx,
  srv: ReturnType<typeof needServerArg>,
): Promise<ToolOutcome> {
  if (name === "ssh_dashboard") return { result: text(await sshDashboard(srv, ctx)), detail: srv.name };
  if (name === "ssh_activity") return { result: text({ entries: listSshActivity(srv.id) }), detail: srv.id };
  if (name === "ssh_save_command") {
    const command = saveSshCommand(srv.id, {
      id: str(args.commandId) || undefined,
      label: str(args.label),
      cmd: str(args.cmd),
      confirm: args.confirm !== false,
    });
    return { result: text({ command, commands: listSshCommands(srv.id) }), detail: `${command.label} (${command.id})` };
  }
  if (name === "ssh_delete_command") {
    const id = needArg(args, "commandId");
    deleteSshCommand(srv.id, id);
    return { result: text({ ok: true, commands: listSshCommands(srv.id) }), detail: id };
  }
  if (name === "ssh_delete_server") {
    await deleteSshServer(srv.id);
    return { result: text({ ok: true, deleted: srv.id }), detail: srv.name };
  }
  if (name === "ssh_detect_os") {
    const os = await sshDetectOs(srv, ctx);
    return { result: text({ os, server: getSshServer(srv.id) }), detail: `${srv.id} → ${os}` };
  }
  throw new Error(`没有这个工具：${name}`);
}

function saveServerInput(args: Record<string, unknown>): SshServerInput {
  const os = str(args.os);
  const auth = str(args.auth);
  return {
    id: str(args.serverId) || undefined,
    name: str(args.name) || undefined,
    label: str(args.label) || undefined,
    host: str(args.host) || undefined,
    user: str(args.user) || undefined,
    port: typeof args.port === "number" ? args.port : undefined,
    os: os === "linux" || os === "windows" || os === "auto" ? os : undefined,
    auth: auth === "key" || auth === "password" ? auth : undefined,
    keyPath: str(args.keyPath) || undefined,
    password: typeof args.password === "string" ? args.password : undefined,
    sudoPassword: typeof args.sudoPassword === "string" ? args.sudoPassword : undefined,
    clearPassword: args.clearPassword === true,
    clearSudoPassword: args.clearSudoPassword === true,
  };
}

async function saveServerTool(args: Record<string, unknown>): Promise<ToolOutcome & { serverId: string }> {
  const saved = await saveSshServer(saveServerInput(args));
  return {
    result: text({ server: saved }),
    detail: `${saved.name} ${saved.user}@${saved.host}:${saved.port}`,
    serverId: saved.id,
  };
}

async function runServerTool(
  name: string,
  args: Record<string, unknown>,
  ctx: SshCtx,
  srv: ReturnType<typeof needServerArg>,
): Promise<ToolOutcome> {
  if (name === "ssh_action" || name === "ssh_exec") return runExecTool(name, args, ctx, srv);
  if (
    name === "ssh_list_files" ||
    name === "ssh_list_drives" ||
    name === "ssh_mkdir" ||
    name === "ssh_rename" ||
    name === "ssh_delete_file" ||
    name === "ssh_chmod" ||
    name === "ssh_read_file" ||
    name === "ssh_write_file" ||
    name === "ssh_upload" ||
    name === "ssh_download"
  ) {
    return runFileTool(name, args, ctx, srv);
  }
  return runConfigTool(name, args, ctx, srv);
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

async function callTool(name: string, args: Record<string, unknown>, ctx: SshCtx): Promise<ToolResult> {
  if (name === "ssh_servers") return text({ servers: listSshServers() });
  if (name === "ssh_monitor") {
    const result = await monitorTool(args, ctx);
    const sid = str(args.serverId);
    if (sid) pushSshActivity(sid, name, sid, true);
    return result;
  }
  // ssh_save_server 是唯一一个「还没有这台服务器的 id」就要调的工具（新增场景），
  // 不能走 callServerTool 的 needServerArg。
  if (name === "ssh_save_server") {
    const out = await saveServerTool(args);
    pushSshActivity(out.serverId, name, out.detail, true);
    return out.result;
  }
  return callServerTool(name, args, ctx);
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
      "SSH 对话框的服务器清单与操作。先 ssh_servers 看服务器，再用 ssh_action（内置动作）或 ssh_exec（任意命令）；" +
      "仪表盘用 ssh_dashboard，三台 AI 服务器的监视快照用 ssh_monitor，AI 操作记录用 ssh_activity；" +
      "文件用 ssh_list_files / ssh_list_drives / ssh_read_file / ssh_write_file / ssh_upload / ssh_download / " +
      "ssh_mkdir / ssh_rename / ssh_delete_file / ssh_chmod；自定义命令与服务器清单用 ssh_save_command / " +
      "ssh_delete_command / ssh_save_server / ssh_delete_server / ssh_detect_os（会改配置或写远程文件，走审批）；" +
      "危险命令会走页面审批；这个 MCP 默认关闭，用户可在 设置 → 插件与 MCP 里打开。",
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
