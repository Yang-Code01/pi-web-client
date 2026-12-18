/**
 * SSH 执行器：用 node-pty 跑系统自带的 `ssh` / `scp`，在伪终端里自动应答密码与 sudo 提示。
 *
 * 不引 Node SSH 库、不依赖 sshpass。所有进程交互都经 `ExecSpawner` 注入，单测用假 spawner；
 * 纯函数（参数拼装、远程标记、文件列表解析）单独导出。
 */
import * as pty from "node-pty";
import fs from "node:fs";
import path from "node:path";
import { expandTilde } from "./paths.ts";

/**
 * 找可执行文件的绝对路径。
 * Windows 上 node-pty 不能靠 PATH 解析裸命令名（`pty.spawn("ssh", …)` 会抛 `File not found: `），
 * 所以自己扫：先看系统自带 OpenSSH，再扫 PATH（按 PATHEXT）。非 Windows 直接用原名。
 */
export function resolveExecutable(name: string): string {
  if (process.platform !== "win32") return name;
  const dirs: string[] = [];
  if (process.env.SystemRoot) dirs.push(path.join(process.env.SystemRoot, "System32", "OpenSSH"));
  dirs.push(...(process.env.PATH ?? "").split(path.delimiter));
  const exts = (process.env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";").filter(Boolean);
  for (const dir of dirs) {
    if (!dir) continue;
    for (const ext of exts) {
      const cand = path.join(dir, `${name}${ext}`);
      try {
        if (fs.statSync(cand).isFile()) return cand;
      } catch {
        /* 这个目录没有 */
      }
    }
  }
  return name;
}

/** 把 PowerShell 输出的（可能按终端宽度折行的）base64 文本解码回 UTF-8；不是 base64 就原样返回。 */
export function decodeB64Text(text: string): string {
  const s = text.replace(/\s+/g, "");
  if (!s || !/^[A-Za-z0-9+/=]+$/.test(s)) return text;
  try {
    return Buffer.from(s, "base64").toString("utf8");
  } catch {
    return text;
  }
}

const BIN = { ssh: resolveExecutable("ssh"), scp: resolveExecutable("scp") };

export interface ExecServer {
  id: string;
  user: string;
  host: string;
  port: number;
  os: string;
  auth: string;
  keyPath: string;
}

export interface ExecCredentials {
  password: string;
  sudoPassword: string;
}

export interface ExecResult {
  output: string;
  exitCode: number;
}

export interface ExecHandle {
  write(data: string): void;
  kill(): void;
  onData(cb: (data: string) => void): void;
  onExit(cb: (code: number) => void): void;
}

export type ExecSpawner = (file: string, args: string[]) => ExecHandle;

export class SshExecError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const commonOptions = (): string[] => [
  "-o",
  "StrictHostKeyChecking=no",
  "-o",
  `UserKnownHostsFile=/dev/null`,
  "-o",
  "ConnectTimeout=8",
  "-o",
  "ServerAliveInterval=15",
  "-o",
  "ServerAliveCountMax=4",
];

function identityArgs(server: ExecServer): string[] {
  if (server.auth !== "key" || !server.keyPath) return [];
  return ["-i", expandTilde(server.keyPath), "-o", "IdentitiesOnly=yes"];
}

/** `ssh` 的连接参数（不含远程命令）。`_creds` 只为调用方对称，密码经 pty 提示喂入，不进 argv。 */
export function buildSshArgs(server: ExecServer, _creds?: ExecCredentials): string[] {
  return [
    "-p",
    String(server.port || 22),
    ...commonOptions(),
    ...identityArgs(server),
    `${server.user}@${server.host}`,
  ];
}

/** `scp` 的参数（-P 大写）。 */
export function buildScpArgs(
  direction: "upload" | "download",
  server: ExecServer,
  localPath: string,
  remotePath: string,
): string[] {
  const target = `${server.user}@${server.host}:${remotePath}`;
  return [
    "-P",
    String(server.port || 22),
    ...commonOptions(),
    ...identityArgs(server),
    direction === "upload" ? localPath : target,
    direction === "upload" ? target : localPath,
  ];
}

/** 把远程命令包一层，尾部打印 `__SSH_END__<退出码>__` 供解析。 */
export function wrapRemoteCommand(osName: string, command: string): string {
  if (osName === "windows") {
    // 标记由 PowerShell 自己输出（cmd 的 %ERRORLEVEL% 在 & 后展开的是旧值，不能用），
    // 并关掉 ProgressPreference，否则 Get-CimInstance / Get-WinEvent 等的 CLIXML 进度混进输出。
    const script = [
      "$ProgressPreference='SilentlyContinue'",
      `& { ${command} }`,
      "$__c = if ($LASTEXITCODE -ne $null -and $LASTEXITCODE -ne 0) { $LASTEXITCODE } elseif ($?) { 0 } else { 1 }",
      'Write-Output "__SSH_END__$($__c)__"',
    ].join("; ");
    const b64 = Buffer.from(script, "utf16le").toString("base64");
    return `powershell -NoProfile -NonInteractive -EncodedCommand ${b64}`;
  }
  return `${command}; printf '\\n__SSH_END__%d__\\n' $?`;
}

const ESC = String.fromCharCode(27);
const BEL = String.fromCharCode(7);
const ANSI_RE = new RegExp(`${ESC}\\[[0-9;?]*[A-Za-z]`, "g");
const OSC_RE = new RegExp(`${ESC}\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)`, "g");

function cleanOutput(text: string): string {
  const stripped = text.replace(OSC_RE, "").replace(/\r\n/g, "\n").replace(/\r/g, "").replace(ANSI_RE, "");
  return stripped
    .split("\n")
    .filter((line) => !line.startsWith("Warning: Permanently added "))
    .join("\n")
    .trim();
}

interface SessionHooks {
  marker?: (exitCode: number, output: string) => void;
  exit: (code: number, tail: string) => void;
  error: (err: Error) => void;
}

class PtySession {
  private buffer = "";
  private done = false;
  private passTried = false;
  private sudoTries = 0;
  private readonly handle: ExecHandle;
  private readonly timer: NodeJS.Timeout;
  private readonly creds: ExecCredentials;
  private readonly hooks: SessionHooks;

  constructor(
    spawner: ExecSpawner,
    file: string,
    args: string[],
    creds: ExecCredentials,
    timeoutMs: number,
    hooks: SessionHooks,
  ) {
    this.creds = creds;
    this.hooks = hooks;
    this.handle = spawner(file, args);
    this.timer = setTimeout(() => this.fail(new SshExecError("timeout", "SSH 命令超时")), timeoutMs);
    this.handle.onData((data) => this.feed(data));
    this.handle.onExit((code) => this.onExit(code));
  }

  private feed(data: string): void {
    if (this.done) return;
    this.buffer += data;
    if (this.answerPrompt()) return;
    this.detectMarker();
  }

  private answerPrompt(): boolean {
    const sudo = /(?:^|\n)[^\n]*\[sudo\] password for [^:\r\n]+:\s*$/.exec(this.buffer);
    if (sudo) {
      const pwd = this.creds.sudoPassword || this.creds.password;
      if (!pwd || this.sudoTries >= 3) {
        this.fail(new SshExecError("auth", "需要 sudo 密码，但没有保存"));
        return true;
      }
      this.sudoTries += 1;
      this.buffer = this.buffer.slice(0, sudo.index);
      this.handle.write(`${pwd}\r`);
      return true;
    }
    const pw = /(?:^|\n)[^\n]*password[^:\r\n]*:\s*$/i.exec(this.buffer);
    if (!pw || this.passTried) return false;
    if (!this.creds.password) {
      this.fail(new SshExecError("auth", "服务器要求密码，但没有保存密码"));
      return true;
    }
    this.passTried = true;
    this.buffer = this.buffer.slice(0, pw.index);
    this.handle.write(`${this.creds.password}\r`);
    return true;
  }

  private detectMarker(): void {
    if (!this.hooks.marker) return;
    const m = /__SSH_END__(\d+)__/.exec(this.buffer);
    if (!m) return;
    const output = cleanOutput(this.buffer.slice(0, m.index));
    this.settle();
    this.hooks.marker(Number(m[1]), output);
  }

  private onExit(code: number): void {
    if (this.done) return;
    const tail = cleanOutput(this.buffer).slice(-500);
    this.settle();
    this.hooks.exit(code, tail);
  }

  private fail(err: SshExecError): void {
    if (this.done) return;
    this.settle();
    try {
      this.handle.kill();
    } catch {
      /* 已经退出 */
    }
    this.hooks.error(err);
  }

  private settle(): void {
    this.done = true;
    clearTimeout(this.timer);
  }
}

function ptyEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (typeof v === "string") env[k] = v;
  return env;
}

function defaultSpawner(file: string, args: string[]): ExecHandle {
  const bin = file === "ssh" ? BIN.ssh : file === "scp" ? BIN.scp : file;
  const proc = pty.spawn(bin, args, { name: "xterm-256color", cols: 200, rows: 50, env: ptyEnv() });
  return {
    write: (data) => proc.write(data),
    kill: () => {
      try {
        proc.kill();
      } catch {
        /* 已经退出 */
      }
    },
    onData: (cb) => {
      proc.onData(cb);
    },
    onExit: (cb) => {
      proc.onExit((e) => cb(e.exitCode));
    },
  };
}

export interface ExecOpts {
  spawner?: ExecSpawner;
  timeoutMs?: number;
}

export function runSshCommand(
  server: ExecServer,
  creds: ExecCredentials,
  command: string,
  opts: ExecOpts = {},
): Promise<ExecResult> {
  const osName = server.os === "windows" ? "windows" : "linux";
  const args = [...buildSshArgs(server, creds), wrapRemoteCommand(osName, command)];
  const spawner = opts.spawner ?? defaultSpawner;
  return new Promise((resolve, reject) => {
    new PtySession(spawner, "ssh", args, creds, opts.timeoutMs ?? 20_000, {
      marker: (exitCode, output) => resolve({ output, exitCode }),
      exit: (code, tail) => reject(new SshExecError("exit", `SSH 连接结束（退出码 ${code}）：${tail}`)),
      error: reject,
    });
  });
}

/** 首次连接探测系统类型（不依赖已知 os）：`uname -s` 成功或带 MINGW/MSYS 算 Linux，远端 shell 不认 `uname` 算 Windows。 */
export function probeRemoteOs(
  server: ExecServer,
  creds: ExecCredentials,
  opts: ExecOpts = {},
): Promise<"linux" | "windows"> {
  const args = [...buildSshArgs(server, creds), "uname -s"];
  const spawner = opts.spawner ?? defaultSpawner;
  return new Promise((resolve, reject) => {
    new PtySession(spawner, "ssh", args, creds, opts.timeoutMs ?? 15_000, {
      exit: (code, tail) => {
        if (code === 0) {
          resolve(/mingw|msys|cygwin/i.test(tail) ? "windows" : "linux");
          return;
        }
        // OpenSSH 自己失败（连不上 / 认证失败）统一 255；其余非 0 是远端 shell 执行了命令但不认 uname。
        // 不能靠报错文案判断：Windows cmd 的本地化报错常是 CP932/GBK，经 pty 按 UTF-8 解已成乱码。
        if (code !== 255) {
          resolve("windows");
          return;
        }
        reject(new SshExecError("exit", `SSH 连接结束（退出码 ${code}）：${tail}`));
      },
      error: reject,
    });
  });
}

export function runScpTransfer(
  direction: "upload" | "download",
  server: ExecServer,
  creds: ExecCredentials,
  localPath: string,
  remotePath: string,
  opts: ExecOpts = {},
): Promise<void> {
  const args = buildScpArgs(direction, server, localPath, remotePath);
  const spawner = opts.spawner ?? defaultSpawner;
  return new Promise((resolve, reject) => {
    new PtySession(spawner, "scp", args, creds, opts.timeoutMs ?? 60_000, {
      exit: (code, tail) =>
        code === 0 ? resolve() : reject(new SshExecError("exit", `传输失败（退出码 ${code}）：${tail}`)),
      error: reject,
    });
  });
}

/** POSIX shell 单引号转义。 */
export function shQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function psQuote(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

/** 列目录命令：Linux 走 stat 管道格式，Windows 走 Get-ChildItem → JSON（由宿主 PowerShell 执行）。 */
export function listingCommand(osName: string, dir: string): string {
  if (osName === "windows") {
    const q = psQuote(dir);
    return (
      `$j=Get-ChildItem -Force -LiteralPath ${q} | Select-Object Name,PSIsContainer,Length,@{n='LastWriteTime';e={$_.LastWriteTime.ToString('o')}} | ConvertTo-Json -Compress; ` +
      `if (-not $j) { $j = '' }; ` +
      `$b=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($j)); ` +
      `while ($b.Length -gt 0) { Write-Output $b.Substring(0, [Math]::Min(100, $b.Length)); $b = $b.Substring([Math]::Min(100, $b.Length)) }`
    );
  }
  const q = shQuote(dir);
  return (
    `cd -- ${q} && for f in * .[!.]*; do [ -e "$f" ] || continue; ` +
    `if [ -d "$f" ]; then printf '%s|d|-|%s|%s\\n' "$f" "$(stat -c %a "$f")" "$(stat -c %Y "$f")"; ` +
    `else printf '%s|f|%s|%s|%s\\n' "$f" "$(stat -c %s "$f")" "$(stat -c %a "$f")" "$(stat -c %Y "$f")"; fi; done`
  );
}

export interface SshFileEntry {
  name: string;
  dir: boolean;
  size: number;
  perm: string;
  mtime: number;
}

function sortEntries(list: SshFileEntry[]): SshFileEntry[] {
  return list.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1));
}

/** 解析 Linux 列目录的 `name|d/f|size|perm|mtime` 行。 */
export function parsePosixListing(text: string): SshFileEntry[] {
  const out: SshFileEntry[] = [];
  for (const line of text.split(/\r?\n/)) {
    const s = line.trim();
    if (!s) continue;
    const parts = s.split("|");
    if (parts.length < 5) continue;
    const dir = parts[1] === "d";
    out.push({
      name: parts[0],
      dir,
      size: dir ? 0 : Number(parts[2]) || 0,
      perm: dir || parts[3] === "-" ? "" : parts[3],
      mtime: Number(parts[4]) || 0,
    });
  }
  return sortEntries(out);
}

interface WinEntry {
  Name?: unknown;
  PSIsContainer?: unknown;
  Length?: unknown;
  LastWriteTime?: unknown;
}

function epochSec(v: unknown): number {
  if (typeof v !== "string") return 0;
  const t = Date.parse(v);
  return Number.isFinite(t) ? Math.floor(t / 1000) : 0;
}

/** 解析 Windows `Get-ChildItem | ConvertTo-Json` 的输出（数组或单个对象）。 */
export function parseWindowsListing(text: string): SshFileEntry[] {
  const s = decodeB64Text(text).trim();
  if (!s) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(s);
  } catch {
    return [];
  }
  const items = Array.isArray(parsed) ? parsed : [parsed];
  const out: SshFileEntry[] = [];
  for (const raw of items) {
    if (!raw || typeof raw !== "object") continue;
    const e = raw as WinEntry;
    if (typeof e.Name !== "string") continue;
    const dir = e.PSIsContainer === true;
    out.push({
      name: e.Name,
      dir,
      size: dir ? 0 : Number(e.Length) || 0,
      perm: "",
      mtime: epochSec(e.LastWriteTime),
    });
  }
  return sortEntries(out);
}
