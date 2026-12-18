/**
 * `/api/ssh*`：SSH 对话框的全部桥端接口（HTTP 路由 + 可复用的操作函数，MCP 也走这里）。
 *
 * - 服务器清单/凭据在 `ssh-store.ts`；执行走 `ssh-exec.ts`（pty 跑系统 ssh/scp）；
 * - 所有请求在公网隧道下一律 403；只本机 / 局域网可用；
 * - 执行器可注入（`ctx.runner`），单测用假 runner 覆盖路由与文件操作。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import { readRawOr, json } from "./http-io.ts";
import { statePath } from "./paths.ts";
import { dashboardCommand, findAction, parseDashboard } from "./ssh-actions.ts";
import {
  decodeB64Text,
  listingCommand,
  parsePosixListing,
  parseWindowsListing,
  probeRemoteOs,
  runScpTransfer,
  runSshCommand,
  SshExecError,
  shQuote,
  type ExecResult,
  type SshFileEntry,
} from "./ssh-exec.ts";
import {
  deleteSshCommand,
  deleteSshServer,
  getSshServer,
  listSshCommands,
  listSshServers,
  readSshCredentials,
  saveSshCommand,
  saveSshServer,
  SshStoreError,
  type SshCredentials,
  type SshCustomCommand,
  type SshOs,
  type SshServerInput,
  type SshServerView,
  type SshAuth,
} from "./ssh-store.ts";
import type { DashboardData } from "./ssh-actions.ts";
import { listSshActivity } from "./ssh-activity.ts";
import type { MonitorSnapshot } from "./ssh-monitor.ts";

const MAX_JSON_BYTES = 8 * 1024 * 1024;
const MAX_EDIT_BYTES = 2 * 1024 * 1024;
const MAX_UPLOAD_BYTES = 64 * 1024 * 1024;

export interface SshRunner {
  exec(server: SshServerView, creds: SshCredentials, cmd: string): Promise<ExecResult>;
  scp(
    direction: "upload" | "download",
    server: SshServerView,
    creds: SshCredentials,
    local: string,
    remote: string,
  ): Promise<void>;
  /** 首次连接探测系统（linux / windows）；不注入时走真实的 `uname -s` 探测。 */
  probe?(server: SshServerView, creds: SshCredentials): Promise<"linux" | "windows">;
}

export interface SshMonitorLike {
  start(): void;
  stop(): void;
  /** 是否已经在采：没在跑时 ssh_monitor 工具临时启动，取完就停。 */
  readonly running: boolean;
  snapshot(): MonitorSnapshot;
}

export interface SshCtx {
  publicReq: boolean;
  runner?: SshRunner;
  monitor?: SshMonitorLike;
  log?: (line: string) => void;
}

export class SshOpError extends Error {
  readonly code: string;
  readonly status: number;
  readonly extra: Record<string, unknown>;
  constructor(code: string, status: number, message: string, extra: Record<string, unknown> = {}) {
    super(message);
    this.code = code;
    this.status = status;
    this.extra = extra;
  }
}

const defaultRunner: SshRunner = {
  exec: (server, creds, cmd) => runSshCommand(server, creds, cmd),
  scp: (direction, server, creds, local, remote) => runScpTransfer(direction, server, creds, local, remote),
  probe: (server, creds) => probeRemoteOs(server, creds),
};

function fail(res: http.ServerResponse, status: number, code: string, error: string): void {
  json(res, status, { ok: false, code, error });
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const effectiveOs = (srv: SshServerView): string => (srv.os === "windows" ? "windows" : "linux");
const runnerOf = (ctx: SshCtx): SshRunner => ctx.runner ?? defaultRunner;
const psq = (p: string): string => `'${p.replaceAll("'", "''")}'`;

async function readJson(req: http.IncomingMessage, res: http.ServerResponse): Promise<Record<string, unknown> | null> {
  const raw = await readRawOr(res, req, MAX_JSON_BYTES, "请求体太大");
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw.toString("utf8") || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    fail(res, 400, "bad_json", "请求体不是 JSON");
    return null;
  }
}

function needServer(raw: unknown, res: http.ServerResponse): SshServerView | null {
  const id = str(raw);
  const srv = id ? getSshServer(id) : null;
  if (!srv) {
    fail(res, 404, "not_found", "找不到这台服务器");
    return null;
  }
  return srv;
}

function needPath(raw: unknown, res: http.ServerResponse): string | null {
  const p = str(raw).trim();
  if (!p) {
    fail(res, 400, "invalid_path", "缺文件路径");
    return null;
  }
  return p;
}

async function credsOf(srv: SshServerView): Promise<SshCredentials> {
  const cred = await readSshCredentials(srv.id).catch(() => null);
  return cred ?? { password: "", sudoPassword: "" };
}

async function callExec(srv: SshServerView, ctx: SshCtx, cmd: string): Promise<ExecResult> {
  const creds = await credsOf(srv);
  return runnerOf(ctx).exec(srv, creds, cmd);
}

async function callScp(
  direction: "upload" | "download",
  srv: SshServerView,
  ctx: SshCtx,
  local: string,
  remote: string,
): Promise<void> {
  const creds = await credsOf(srv);
  await runnerOf(ctx).scp(direction, srv, creds, local, remote);
}

function tempFile(): string {
  const dir = statePath("ssh", "tmp");
  fs.mkdirSync(dir, { recursive: true });
  return `${dir}/${crypto.randomUUID()}`;
}

/* ---------------------------------------------------------------- 操作函数（HTTP / MCP 共用） */

export interface SshExecRequest {
  actionId?: string;
  command?: string;
  commandId?: string;
  label?: string;
}

export async function sshExec(
  srv: SshServerView,
  ctx: SshCtx,
  req: SshExecRequest,
): Promise<{ label: string; cmd: string; output: string; exitCode: number }> {
  let label = "自定义命令";
  let cmd = str(req.command).trim();
  if (!cmd && str(req.commandId)) {
    const saved = listSshCommands(srv.id).find((c) => c.id === str(req.commandId));
    if (!saved) throw new SshOpError("invalid_action", 400, "没有这条自定义命令");
    label = saved.label;
    cmd = saved.cmd;
  }
  if (cmd) {
    if (str(req.label).trim()) label = str(req.label).trim();
  } else {
    const act = findAction(str(req.actionId));
    if (!act) throw new SshOpError("invalid_action", 400, "没有这个动作");
    label = act.label;
    cmd = effectiveOs(srv) === "windows" ? act.windows : act.linux;
  }
  const result = await callExec(srv, ctx, cmd);
  return { label, cmd, output: result.output, exitCode: result.exitCode };
}

/** 首次连接探测 Linux / Windows 并落库（三台写死的 AI 服务器固定 Linux，不探测）。 */
export async function sshDetectOs(srv: SshServerView, ctx: SshCtx): Promise<"linux" | "windows"> {
  if (srv.monitor) return "linux";
  const creds = await credsOf(srv);
  const runner = runnerOf(ctx);
  const os = await (runner.probe ?? ((s: SshServerView, c: SshCredentials) => probeRemoteOs(s, c)))(srv, creds);
  if (srv.os !== os) await saveSshServer({ id: srv.id, host: srv.host, user: srv.user, os });
  return os;
}

export async function sshDashboard(srv: SshServerView, ctx: SshCtx): Promise<DashboardData> {
  const os = effectiveOs(srv);
  const result = await callExec(srv, ctx, dashboardCommand(os));
  return parseDashboard(os, result.output);
}

export async function sshListFiles(
  srv: SshServerView,
  ctx: SshCtx,
  dir: string,
): Promise<{ path: string; entries: SshFileEntry[] }> {
  const os = effectiveOs(srv);
  const result = await callExec(srv, ctx, listingCommand(os, dir));
  const entries = os === "windows" ? parseWindowsListing(result.output) : parsePosixListing(result.output);
  return { path: dir, entries };
}

export interface SshDrive {
  name: string;
  path: string;
  usedGb?: number;
  freeGb?: number;
}

/** 盘符 / 根目录列表（文件区的「此电脑」）：Windows 走 Get-PSDrive，Linux 给 `/` 与家目录。 */
function parseWindowsDrives(output: string): SshDrive[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(decodeB64Text(output).trim());
  } catch {
    return [];
  }
  const rows = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
  const out: SshDrive[] = [];
  for (const raw of rows) {
    if (!raw || typeof raw !== "object") continue;
    const o = raw as Record<string, unknown>;
    const name = typeof o.name === "string" ? o.name : "";
    const p = typeof o.path === "string" ? o.path : name ? `${name}\\` : "";
    if (!name || !p) continue;
    const usedGb = Number(o.usedGb);
    const freeGb = Number(o.freeGb);
    out.push({
      name,
      path: p,
      usedGb: Number.isFinite(usedGb) ? usedGb : undefined,
      freeGb: Number.isFinite(freeGb) ? freeGb : undefined,
    });
  }
  return out;
}

/** 盘符 / 根目录列表（文件区的「此电脑」）：Windows 走 Get-PSDrive，Linux 给 `/` 与家目录。 */
export async function sshListDrives(srv: SshServerView, ctx: SshCtx): Promise<SshDrive[]> {
  if (effectiveOs(srv) !== "windows") {
    const home = srv.user === "root" ? "/root" : `/home/${srv.user || "user"}`;
    const out: SshDrive[] = [{ name: "/", path: "/" }];
    if (home !== "/") out.push({ name: "~", path: home });
    return out;
  }
  const cmd =
    "$d=Get-PSDrive -PSProvider FileSystem | ForEach-Object { [pscustomobject]@{name=($_.Name+':');path=($_.Name+':\\');usedGb=[math]::Round(($_.Used/1GB),1);freeGb=[math]::Round(($_.Free/1GB),1)} }; " +
    "$j=$d|ConvertTo-Json -Compress; " +
    "$b=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($j)); " +
    "while ($b.Length -gt 0) { Write-Output $b.Substring(0,[Math]::Min(100,$b.Length)); $b=$b.Substring([Math]::Min(100,$b.Length)) }";
  const result = await callExec(srv, ctx, cmd);
  return parseWindowsDrives(result.output);
}

/** 把远程文件下载到桥端缓存目录（`ssh/preview/<id>/<文件名>`），给项目自带的预览面板读。 */
export async function sshCacheForPreview(
  srv: SshServerView,
  ctx: SshCtx,
  p: string,
): Promise<{ localPath: string; name: string; size: number }> {
  const data = await sshDownloadFile(srv, ctx, p);
  const dir = statePath("ssh", "preview", srv.id);
  fs.mkdirSync(dir, { recursive: true });
  const base = p.split(/[\\/]/).filter(Boolean).pop() ?? "file";
  const name = base.replace(/[\\/:*?"<>|]/g, "_") || "file";
  const localPath = path.join(dir, name);
  fs.writeFileSync(localPath, data);
  return { localPath, name, size: data.length };
}

async function remoteStat(srv: SshServerView, ctx: SshCtx, p: string): Promise<{ size: number; mtime: number }> {
  const os = effectiveOs(srv);
  const cmd =
    os === "windows"
      ? `$f=Get-Item -LiteralPath ${psq(p)}; "$($f.Length)|$([int]([datetimeoffset]$f.LastWriteTimeUtc).ToUnixTimeSeconds())"`
      : `stat -c '%s|%Y' -- ${shQuote(p)}`;
  const result = await callExec(srv, ctx, cmd);
  const m = /^(\d+)\|(\d+)$/.exec(result.output.trim());
  if (!m) throw new Error(`读不到文件信息：${result.output.slice(0, 120)}`);
  return { size: Number(m[1]), mtime: Number(m[2]) };
}

function readCmd(srv: SshServerView, p: string): string {
  return effectiveOs(srv) === "windows"
    ? `[Convert]::ToBase64String([IO.File]::ReadAllBytes(${psq(p)}))`
    : `base64 -w0 -- ${shQuote(p)}`;
}

function looksBinary(buf: Buffer): boolean {
  const sample = buf.subarray(0, 4096);
  let ctrl = 0;
  for (const b of sample) {
    if (b === 0) return true;
    if (b < 7 || (b > 13 && b < 32)) ctrl += 1;
  }
  if (sample.toString("utf8").includes("\uFFFD")) return true;
  return sample.length > 0 && ctrl / sample.length > 0.1;
}

export async function sshReadFile(
  srv: SshServerView,
  ctx: SshCtx,
  p: string,
): Promise<{ content: string; mtime: number; size: number }> {
  const st = await remoteStat(srv, ctx, p);
  if (st.size > MAX_EDIT_BYTES) throw new SshOpError("too_large", 413, "文件太大，只能下载，不在网页里编辑");
  const result = await callExec(srv, ctx, readCmd(srv, p));
  const raw = Buffer.from(result.output.trim(), "base64");
  if (looksBinary(raw)) throw new SshOpError("binary", 415, "这是二进制文件，只能下载，不在网页里编辑");
  return { content: raw.toString("utf8"), mtime: st.mtime, size: st.size };
}

async function uploadBuffer(srv: SshServerView, ctx: SshCtx, p: string, data: Buffer): Promise<void> {
  const tmp = tempFile();
  fs.writeFileSync(tmp, data);
  try {
    await callScp("upload", srv, ctx, tmp, p);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

export type SshWriteResult = { ok: true; mtime: number } | { ok: false; code: "conflict"; mtime: number };

export async function sshWriteFile(
  srv: SshServerView,
  ctx: SshCtx,
  p: string,
  content: string,
  baseMtime?: number,
): Promise<SshWriteResult> {
  const st = await remoteStat(srv, ctx, p);
  if (typeof baseMtime === "number" && baseMtime !== st.mtime) return { ok: false, code: "conflict", mtime: st.mtime };
  await uploadBuffer(srv, ctx, p, Buffer.from(content, "utf8"));
  const after = await remoteStat(srv, ctx, p).catch(() => st);
  return { ok: true, mtime: after.mtime };
}

export async function sshUploadFile(srv: SshServerView, ctx: SshCtx, p: string, data: Buffer): Promise<void> {
  if (data.length > MAX_UPLOAD_BYTES) {
    throw new SshOpError("too_large", 413, `文件太大（上限 ${MAX_UPLOAD_BYTES / 1024 / 1024}MB）`);
  }
  await uploadBuffer(srv, ctx, p, data);
}

export async function sshDownloadFile(srv: SshServerView, ctx: SshCtx, p: string): Promise<Buffer> {
  const tmp = tempFile();
  try {
    await callScp("download", srv, ctx, tmp, p);
    return fs.readFileSync(tmp);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

async function execChecked(srv: SshServerView, ctx: SshCtx, cmd: string, what: string): Promise<void> {
  const result = await callExec(srv, ctx, cmd);
  if (result.exitCode !== 0) {
    throw new SshOpError(
      "remote_failed",
      502,
      `${what}失败（exit ${result.exitCode}）：${result.output.slice(0, 200)}`,
    );
  }
}

export async function sshMkdir(srv: SshServerView, ctx: SshCtx, p: string): Promise<void> {
  const cmd =
    effectiveOs(srv) === "windows"
      ? `New-Item -ItemType Directory -Force -Path ${psq(p)} | Out-Null`
      : `mkdir -p -- ${shQuote(p)}`;
  await execChecked(srv, ctx, cmd, "建目录");
}

export async function sshRename(srv: SshServerView, ctx: SshCtx, from: string, to: string): Promise<void> {
  const cmd =
    effectiveOs(srv) === "windows"
      ? `Move-Item -LiteralPath ${psq(from)} -Destination ${psq(to)} -Force`
      : `mv -- ${shQuote(from)} ${shQuote(to)}`;
  await execChecked(srv, ctx, cmd, "重命名");
}

export async function sshDelete(srv: SshServerView, ctx: SshCtx, p: string): Promise<void> {
  const cmd =
    effectiveOs(srv) === "windows" ? `Remove-Item -LiteralPath ${psq(p)} -Recurse -Force` : `rm -rf -- ${shQuote(p)}`;
  await execChecked(srv, ctx, cmd, "删除");
}

export async function sshChmod(srv: SshServerView, ctx: SshCtx, p: string, mode: string): Promise<void> {
  if (!/^[0-7]{3,4}$/.test(mode)) throw new SshOpError("invalid_mode", 400, "权限要写成 644 这样的数字");
  if (effectiveOs(srv) === "windows") throw new SshOpError("unsupported", 400, "Windows 服务器不支持 chmod");
  await execChecked(srv, ctx, `chmod ${mode} -- ${shQuote(p)}`, "改权限");
}

const optStr = (v: unknown): string | undefined => str(v) || undefined;
const optOs = (v: unknown): SshOs | undefined => (v === "linux" || v === "windows" || v === "auto" ? v : undefined);
const optAuth = (v: unknown): SshAuth | undefined => (v === "key" || v === "password" ? v : undefined);

/** 把 `/api/ssh/servers` 与 MCP `ssh_save_server` 的入参（id 或 serverId）统一成 `SshServerInput`。 */
export function sshServerInputFrom(b: Record<string, unknown>): SshServerInput {
  return {
    id: optStr(b.id) ?? optStr(b.serverId),
    name: optStr(b.name),
    label: optStr(b.label),
    host: optStr(b.host),
    user: optStr(b.user),
    port: typeof b.port === "number" ? b.port : undefined,
    os: optOs(b.os),
    auth: optAuth(b.auth),
    keyPath: optStr(b.keyPath),
    password: typeof b.password === "string" ? b.password : undefined,
    sudoPassword: typeof b.sudoPassword === "string" ? b.sudoPassword : undefined,
    clearPassword: b.clearPassword === true,
    clearSudoPassword: b.clearSudoPassword === true,
  };
}

/* ---------------------------------------------------------------- HTTP 路由 */

type Route = (req: http.IncomingMessage, res: http.ServerResponse, url: URL, ctx: SshCtx) => Promise<void> | void;

const listServersRoute: Route = (_req, res) => {
  json(res, 200, { ok: true, servers: listSshServers() });
};

const saveServerRoute: Route = async (req, res) => {
  const b = await readJson(req, res);
  if (!b) return;
  json(res, 200, { ok: true, server: await saveSshServer(sshServerInputFrom(b)) });
};

const deleteServerRoute: Route = async (req, res) => {
  const b = await readJson(req, res);
  if (!b) return;
  await deleteSshServer(str(b.id));
  json(res, 200, { ok: true });
};

const saveCommandRoute: Route = async (req, res) => {
  const b = await readJson(req, res);
  if (!b) return;
  const srv = needServer(b.serverId, res);
  if (!srv) return;
  const c = isObj(b.command) ? b.command : {};
  const command: SshCustomCommand = saveSshCommand(srv.id, {
    id: str(c.id) || undefined,
    label: str(c.label),
    cmd: str(c.cmd),
    confirm: c.confirm !== false,
  });
  json(res, 200, { ok: true, command, commands: listSshCommands(srv.id) });
};

const deleteCommandRoute: Route = async (req, res) => {
  const b = await readJson(req, res);
  if (!b) return;
  const srv = needServer(b.serverId, res);
  if (!srv) return;
  deleteSshCommand(srv.id, str(b.id));
  json(res, 200, { ok: true, commands: listSshCommands(srv.id) });
};

const execRoute: Route = async (req, res, _url, ctx) => {
  const b = await readJson(req, res);
  if (!b) return;
  const srv = needServer(b.serverId, res);
  if (!srv) return;
  const result = await sshExec(srv, ctx, {
    actionId: str(b.actionId),
    command: str(b.command),
    commandId: str(b.commandId),
    label: str(b.label),
  });
  json(res, 200, { ok: true, ...result });
};

const detectRoute: Route = async (req, res, _url, ctx) => {
  const b = await readJson(req, res);
  if (!b) return;
  const srv = needServer(b.serverId, res);
  if (!srv) return;
  const os = await sshDetectOs(srv, ctx);
  json(res, 200, { ok: true, os, server: getSshServer(srv.id) });
};

const dashboardRoute: Route = async (_req, res, url, ctx) => {
  const srv = needServer(url.searchParams.get("serverId"), res);
  if (!srv) return;
  json(res, 200, { ok: true, dashboard: await sshDashboard(srv, ctx), updatedAt: Date.now() });
};

const filesRoute: Route = async (_req, res, url, ctx) => {
  const srv = needServer(url.searchParams.get("serverId"), res);
  if (!srv) return;
  const dir = url.searchParams.get("path") ?? "/";
  json(res, 200, { ok: true, ...(await sshListFiles(srv, ctx, dir)) });
};

const drivesRoute: Route = async (_req, res, url, ctx) => {
  const srv = needServer(url.searchParams.get("serverId"), res);
  if (!srv) return;
  json(res, 200, { ok: true, drives: await sshListDrives(srv, ctx) });
};

const previewCacheRoute: Route = async (req, res, _url, ctx) => {
  const b = await readJson(req, res);
  if (!b) return;
  const srv = needServer(b.serverId, res);
  if (!srv) return;
  const p = needPath(b.path, res);
  if (!p) return;
  json(res, 200, { ok: true, ...(await sshCacheForPreview(srv, ctx, p)) });
};

const readFileRoute: Route = async (req, res, _url, ctx) => {
  const b = await readJson(req, res);
  if (!b) return;
  const srv = needServer(b.serverId, res);
  if (!srv) return;
  const p = needPath(b.path, res);
  if (!p) return;
  json(res, 200, { ok: true, ...(await sshReadFile(srv, ctx, p)) });
};

const writeFileRoute: Route = async (req, res, _url, ctx) => {
  const b = await readJson(req, res);
  if (!b) return;
  const srv = needServer(b.serverId, res);
  if (!srv) return;
  const p = needPath(b.path, res);
  if (!p) return;
  const content = typeof b.content === "string" ? b.content : "";
  const baseMtime = typeof b.baseMtime === "number" ? b.baseMtime : undefined;
  const out = await sshWriteFile(srv, ctx, p, content, baseMtime);
  if (!out.ok) {
    json(res, 409, { ...out, error: "服务器上的文件已被别人修改" });
    return;
  }
  json(res, 200, out);
};

const mkdirRoute: Route = async (req, res, _url, ctx) => {
  const b = await readJson(req, res);
  if (!b) return;
  const srv = needServer(b.serverId, res);
  if (!srv) return;
  const p = needPath(b.path, res);
  if (!p) return;
  await sshMkdir(srv, ctx, p);
  json(res, 200, { ok: true });
};

const renameRoute: Route = async (req, res, _url, ctx) => {
  const b = await readJson(req, res);
  if (!b) return;
  const srv = needServer(b.serverId, res);
  if (!srv) return;
  const from = needPath(b.from, res);
  if (!from) return;
  const to = needPath(b.to, res);
  if (!to) return;
  await sshRename(srv, ctx, from, to);
  json(res, 200, { ok: true });
};

const deleteFileRoute: Route = async (req, res, _url, ctx) => {
  const b = await readJson(req, res);
  if (!b) return;
  const srv = needServer(b.serverId, res);
  if (!srv) return;
  const p = needPath(b.path, res);
  if (!p) return;
  await sshDelete(srv, ctx, p);
  json(res, 200, { ok: true });
};

const chmodRoute: Route = async (req, res, _url, ctx) => {
  const b = await readJson(req, res);
  if (!b) return;
  const srv = needServer(b.serverId, res);
  if (!srv) return;
  const p = needPath(b.path, res);
  if (!p) return;
  await sshChmod(srv, ctx, p, str(b.mode).trim());
  json(res, 200, { ok: true });
};

const uploadRoute: Route = async (req, res, url, ctx) => {
  const srv = needServer(url.searchParams.get("serverId"), res);
  if (!srv) return;
  const p = needPath(url.searchParams.get("path"), res);
  if (!p) return;
  const raw = await readRawOr(res, req, MAX_UPLOAD_BYTES, "文件太大");
  if (raw === null) return;
  await sshUploadFile(srv, ctx, p, raw);
  json(res, 200, { ok: true });
};

const downloadRoute: Route = async (_req, res, url, ctx) => {
  const srv = needServer(url.searchParams.get("serverId"), res);
  if (!srv) return;
  const p = needPath(url.searchParams.get("path"), res);
  if (!p) return;
  const buf = await sshDownloadFile(srv, ctx, p);
  const name = p.split(/[\\/]/).filter(Boolean).pop() ?? "download";
  res.writeHead(200, {
    "content-type": "application/octet-stream",
    "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
    "content-length": String(buf.length),
    "cache-control": "no-store",
  });
  res.end(buf);
};

const monitorRoute: Route = async (req, res, _url, ctx) => {
  const b = await readJson(req, res);
  if (!b) return;
  const on = b.on === true;
  if (on) ctx.monitor?.start();
  else ctx.monitor?.stop();
  json(res, 200, { ok: true, on, snapshot: ctx.monitor?.snapshot() ?? null });
};

const activityRoute: Route = (_req, res, url) => {
  const id = url.searchParams.get("serverId") ?? "";
  json(res, 200, { ok: true, entries: listSshActivity(id) });
};

const snapshotRoute: Route = (_req, res, _url, ctx) => {
  json(res, 200, { ok: true, snapshot: ctx.monitor?.snapshot() ?? null });
};

const ROUTES: Record<string, Route> = {
  "GET /api/ssh/servers": listServersRoute,
  "POST /api/ssh/servers": saveServerRoute,
  "POST /api/ssh/servers/delete": deleteServerRoute,
  "POST /api/ssh/commands": saveCommandRoute,
  "POST /api/ssh/commands/delete": deleteCommandRoute,
  "POST /api/ssh/detect": detectRoute,
  "POST /api/ssh/exec": execRoute,
  "GET /api/ssh/dashboard": dashboardRoute,
  "GET /api/ssh/files": filesRoute,
  "GET /api/ssh/drives": drivesRoute,
  "POST /api/ssh/file/preview": previewCacheRoute,
  "POST /api/ssh/file/read": readFileRoute,
  "POST /api/ssh/file/write": writeFileRoute,
  "POST /api/ssh/file/mkdir": mkdirRoute,
  "POST /api/ssh/file/rename": renameRoute,
  "POST /api/ssh/file/delete": deleteFileRoute,
  "POST /api/ssh/file/chmod": chmodRoute,
  "POST /api/ssh/file/upload": uploadRoute,
  "GET /api/ssh/file/download": downloadRoute,
  "POST /api/ssh/monitor": monitorRoute,
  "GET /api/ssh/monitor": snapshotRoute,
  "GET /api/ssh/activity": activityRoute,
};

function failFromError(res: http.ServerResponse, err: unknown, ctx: SshCtx): void {
  if (err instanceof SshOpError) {
    json(res, err.status, { ok: false, code: err.code, error: err.message, ...err.extra });
    return;
  }
  if (err instanceof SshStoreError) {
    fail(res, err.code === "missing" ? 404 : 400, err.code, err.message);
    return;
  }
  if (err instanceof SshExecError) {
    const status = err.code === "timeout" ? 504 : err.code === "auth" ? 401 : 502;
    fail(res, status, err.code, err.message);
    return;
  }
  const message = (err as Error)?.message ?? String(err);
  ctx.log?.(`ssh failed: ${message}`);
  fail(res, 500, "ssh_failed", message || "SSH 操作失败");
}

/**
 * 处理 `/api/ssh*`（鉴权闸之后调用，调用方保证已登录）。返回 true 表示已处理。
 * 公网访问一律 403：SSH 存着本机保存的凭据，只能本机 / 局域网用。
 */
export async function handleSsh(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  ctx: SshCtx,
): Promise<boolean> {
  if (url.pathname !== "/api/ssh" && !url.pathname.startsWith("/api/ssh/")) return false;
  if (ctx.publicReq) {
    fail(res, 403, "public_forbidden", "公网不能使用 SSH；请回本机或局域网");
    return true;
  }
  const route = ROUTES[`${req.method ?? "GET"} ${url.pathname}`];
  if (!route) {
    fail(res, 404, "not_found", "没有这个接口");
    return true;
  }
  try {
    await route(req, res, url, ctx);
  } catch (err) {
    failFromError(res, err, ctx);
  }
  return true;
}
