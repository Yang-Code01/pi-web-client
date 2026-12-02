/**
 * Local shells for the web UI.
 *
 * This is the only place in the bridge that hands a remote caller an interactive shell, so the
 * rules live here in one block instead of being scattered through the message switch:
 *
 * - only loopback / LAN clients ever reach it (the ws switch refuses tunnel traffic before calling),
 *   and `term.open` additionally needs a fresh passphrase (step-up, 1 day since D186);
 * - at most `MAX_TERMS` shells at a time, killed with the bridge or when the client asks;
 * - a shell is a child of this process: it keeps working across a page reload (the buffer is
 *   replayed on `attach`) but never survives the bridge.
 *
 * Elevation: Windows cannot hand a non-elevated parent the console of an elevated child, so an
 * admin tab is not spawned here directly. The bridge opens a one-off named pipe and lets UAC start
 * `term-elevated-host` elevated; that process spawns the shell under its own ConPTY and relays it back
 * over the pipe (see `spawnElevated`). To the page it is just another tab, marked `admin`.
 * `openConsole` (a real desktop window) is still used for "run this script as administrator".
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import * as pty from "node-pty";
import { TermLog } from "./term-log.ts";

export interface TermHooks {
  onData: (id: string, data: string) => void;
  onExit: (id: string, code: number) => void;
  /** The tab is gone for good (an old AI tab dropped to make room): the page closes it. */
  onGone?: (id: string) => void;
}

export interface OpenedTerm {
  id: string;
  shell: string;
  cwd: string;
  cols: number;
  rows: number;
  /** Runs elevated (through `term-elevated-host`). */
  admin?: boolean;
  /** An AI tab (#815): one command started by `term_run`, kept after it exits. */
  ai?: boolean;
  /** Session id that started the AI tab; only that session's tools may read / drive it. */
  owner?: string;
  command?: string;
  running?: boolean;
  exitCode?: number | null;
  startedAt?: number;
  endedAt?: number | null;
  /** AI 标签的完整输出文件（#815）。 */
  logPath?: string;
}

/** What `open` accepts. `command` turns the tab into a single-command AI tab. */
export interface TermOpenSpec {
  cols?: number;
  rows?: number;
  cwd?: string;
  shell?: string;
  command?: string;
  owner?: string;
  /** Admin AI command (#816): the user just granted it, so UAC may be raised if no broker is live. */
  grant?: boolean;
}

/** What `describe` returns. */
export type TermMeta = Omit<OpenedTerm, "id" | "cols" | "rows">;

/** What a tab drives: a local pty, or the pipe to an elevated host. */
export interface TermProc {
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
}

interface Term {
  proc: TermProc;
  shell: string;
  cwd: string;
  admin: boolean;
  /** Recent output, replayed when the page reconnects. */
  buf: string;
  ai?: {
    owner: string;
    command: string;
    startedAt: number;
    endedAt: number | null;
    exitCode: number | null;
    pid?: number;
    log?: TermLog;
  };
}

const MAX_TERMS = 4;
/** AI tabs (running or kept after exit) per session; they do not count against `MAX_TERMS`. */
export const MAX_AI_TERMS = 6;
const KEEP_BYTES = 200_000;

export interface ShellChoice {
  /** Stable key the page sends back in `term.open`. */
  id: string;
  label: string;
  file: string;
  args: string[];
}

/**
 * Shells this machine actually has, best first (#23). Windows: PowerShell 7, Windows PowerShell,
 * Git Bash (the shell pi's own `bash` tool uses, docs/windows.md), cmd. Elsewhere: the user's
 * `$SHELL`, then zsh / bash / sh — the old list only knew Windows paths and fell back to cmd.exe.
 */
export function availableShells(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  exists: (f: string) => boolean = fs.existsSync,
): ShellChoice[] {
  const out: ShellChoice[] = [];
  const add = (id: string, label: string, file: string | undefined, args: string[]) => {
    if (!file || !exists(file) || out.some((s) => s.file === file || s.id === id)) return;
    out.push({ id, label, file, args });
  };
  if (platform === "win32") {
    const pf = env.ProgramFiles ?? "C:/Program Files";
    const pf86 = env["ProgramFiles(x86)"] ?? "C:/Program Files (x86)";
    const sys = path.join(env.SystemRoot ?? "C:/Windows", "System32");
    add("pwsh", "pwsh", path.join(pf, "PowerShell", "7", "pwsh.exe"), ["-NoLogo"]);
    add("powershell", "powershell", path.join(sys, "WindowsPowerShell", "v1.0", "powershell.exe"), ["-NoLogo"]);
    add("git-bash", "Git Bash", path.join(pf, "Git", "bin", "bash.exe"), ["--login", "-i"]);
    add("git-bash", "Git Bash", path.join(pf86, "Git", "bin", "bash.exe"), ["--login", "-i"]);
    add("cmd", "cmd", env.ComSpec ?? path.join(sys, "cmd.exe"), []);
    return out;
  }
  const login = env.SHELL;
  if (login) add(path.basename(login), path.basename(login), login, ["-l"]);
  add("zsh", "zsh", "/bin/zsh", ["-l"]);
  add("bash", "bash", "/bin/bash", ["-l"]);
  add("sh", "sh", "/bin/sh", []);
  return out;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}

function pickShell(wanted?: string): ShellChoice | null {
  const all = availableShells();
  return all.find((s) => s.id === wanted) ?? all[0] ?? null;
}

/** The environment a shell starts with: the bridge's own, minus pi's private `PI_*` keys. */
function shellEnv(): Record<string, string> {
  const env = { ...process.env } as Record<string, string>;
  for (const key of Object.keys(env)) if (key.startsWith("PI_") || env[key] === undefined) delete env[key];
  env.TERM = "xterm-256color";
  env.COLORTERM = "truecolor";
  return env;
}

/**
 * The process an AI tab runs (#815): the command itself under a non-interactive shell, still in a
 * pty (ConPTY: no window). PowerShell's own exit code for `-Command` is 0/1, so the wrapper hands
 * back the last native exit code when there is one.
 */
export function commandShell(
  command: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  exists: (f: string) => boolean = fs.existsSync,
): ShellChoice | null {
  if (platform === "win32") {
    const ps = availableShells(platform, env, exists).find((s) => s.id === "pwsh" || s.id === "powershell");
    if (!ps) return null;
    const script = `$global:LASTEXITCODE = 0\n${command}\n$__ok = $?\nif ($global:LASTEXITCODE) { exit $global:LASTEXITCODE }\nif (-not $__ok) { exit 1 }\nexit 0`;
    return {
      id: ps.id,
      label: ps.label,
      file: ps.file,
      args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
    };
  }
  const sh = env.SHELL && exists(env.SHELL) ? env.SHELL : "/bin/sh";
  return { id: "sh", label: sh.split("/").pop() ?? "sh", file: sh, args: ["-lc", command] };
}

/** Windows: take the whole process tree of an AI tab's shell (see `Terminals.kill`). */
function killTree(pid: number | undefined): void {
  if (process.platform !== "win32" || !pid) return;
  try {
    spawn("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).on("error", () => {});
  } catch {
    /* pty.kill still runs */
  }
}

function metaOf(term: Term): TermMeta {
  const meta: TermMeta = { shell: term.shell, cwd: term.cwd };
  if (term.admin) meta.admin = true;
  if (term.ai) {
    Object.assign(meta, {
      ai: true,
      owner: term.ai.owner,
      command: term.ai.command,
      running: term.ai.endedAt == null,
      exitCode: term.ai.exitCode,
      startedAt: term.ai.startedAt,
      endedAt: term.ai.endedAt,
      ...(term.ai.log ? { logPath: term.ai.log.path } : {}),
    });
  }
  return meta;
}

function resolveCwd(wanted: string | undefined): string {
  if (wanted) {
    try {
      if (fs.statSync(wanted).isDirectory()) return wanted;
    } catch {
      /* not there any more: fall through to the home directory */
    }
  }
  return os.homedir();
}

export class Terminals {
  private terms = new Map<string, Term>();
  private seq = 0;

  private hooks: TermHooks;
  /** Per-session elevated brokers (D496): the grant lives as long as the broker does. */
  private brokers = new Map<string, ElevatedBroker>();
  private readonly makeBroker: (onClosed: () => void) => ElevatedBroker;
  /** Tests inject a broker that needs no UAC; only then may admin commands run off Windows. */
  private readonly customBroker: boolean;

  constructor(hooks: TermHooks, opts: { makeBroker?: (onClosed: () => void) => ElevatedBroker } = {}) {
    this.hooks = hooks;
    this.customBroker = !!opts.makeBroker;
    this.makeBroker =
      opts.makeBroker ?? ((onClosed) => new ElevatedBroker(launchElevatedHost, ADMIN_IDLE_MS, onClosed));
  }

  /** Whether `owner` holds a live admin grant (an elevated broker that is still up). */
  adminGranted(owner: string): boolean {
    return this.brokers.get(owner)?.live === true;
  }

  /** Revoke `owner`'s admin grant (session closed): the elevated host exits with its commands. */
  dropAdmin(owner: string): void {
    const broker = this.brokers.get(owner);
    if (!broker) return;
    this.brokers.delete(owner);
    broker.close();
  }

  list(): OpenedTerm[] {
    return [...this.terms].map(([id, term]) => ({ id, cols: 0, rows: 0, ...metaOf(term) }));
  }

  /** Tabs a user opened (AI tabs have their own per-session quota). */
  private userCount(): number {
    let n = 0;
    for (const t of this.terms.values()) if (!t.ai) n += 1;
    return n;
  }

  /**
   * Room for one more AI tab of `owner`: drop its oldest finished tab when at the limit;
   * false when every one of them is still running.
   */
  private makeRoomForAi(owner: string): boolean {
    const mine = [...this.terms].filter(([, t]) => t.ai?.owner === owner);
    if (mine.length < MAX_AI_TERMS) return true;
    const done = mine
      .filter(([, t]) => t.ai?.endedAt != null)
      .sort((a, b) => (a[1].ai!.endedAt ?? 0) - (b[1].ai!.endedAt ?? 0));
    if (!done.length) return false;
    const [oldId] = done[0];
    this.terms.delete(oldId);
    this.hooks.onGone?.(oldId);
    return true;
  }

  /** What the ＋ menu offers. */
  shells(): { id: string; label: string }[] {
    return availableShells().map(({ id, label }) => ({ id, label }));
  }

  open(
    opts: TermOpenSpec,
  ): OpenedTerm | { error: string; errCode?: string; errParams?: Record<string, string | number> } {
    if (typeof opts.command === "string" && opts.command.trim())
      return this.openCommand({ ...opts, command: opts.command });
    if (this.userCount() + this.starting >= MAX_TERMS)
      return {
        error: `最多同时开 ${MAX_TERMS} 个终端，先关掉一个`,
        errCode: "term_limit",
        errParams: { p1: MAX_TERMS },
      };
    const cols = clamp(opts.cols ?? 100, 20, 400);
    const rows = clamp(opts.rows ?? 30, 5, 200);
    const cwd = resolveCwd(opts.cwd);
    const picked = pickShell(opts.shell);
    if (!picked) return { error: "这台电脑上没找到可用的 shell", errCode: "term_no_shell" };
    const { file, args, label } = picked;
    const env = shellEnv();

    let proc: pty.IPty;
    try {
      proc = pty.spawn(file, args, { name: "xterm-256color", cols, rows, cwd, env });
    } catch (err) {
      return {
        error: `启动终端失败：${(err as Error).message}`,
        errCode: "term_spawn_failed",
        errParams: { p1: (err as Error).message },
      };
    }
    const { id, onData, onExit } = this.register(proc, label, cwd, false);
    proc.onData(onData);
    proc.onExit(({ exitCode }) => onExit(exitCode));
    return { id, shell: label, cwd, cols, rows };
  }

  /** An AI tab: run one command, keep the tab (and its output) after it exits. */
  private openCommand(
    opts: TermOpenSpec & { command: string },
  ): OpenedTerm | { error: string; errCode?: string; errParams?: Record<string, string | number> } {
    const owner = String(opts.owner ?? "");
    if (!this.makeRoomForAi(owner))
      return {
        error: `这个会话已有 ${MAX_AI_TERMS} 个命令在跑，先等一个结束或 term_kill 掉`,
        errCode: "term_ai_limit",
        errParams: { p1: MAX_AI_TERMS },
      };
    const cols = clamp(opts.cols ?? 120, 20, 400);
    const rows = clamp(opts.rows ?? 30, 5, 200);
    const cwd = resolveCwd(opts.cwd);
    const picked = commandShell(opts.command);
    if (!picked) return { error: "这台电脑上没找到可用的 shell", errCode: "term_no_shell" };
    let proc: pty.IPty;
    try {
      proc = pty.spawn(picked.file, picked.args, { name: "xterm-256color", cols, rows, cwd, env: shellEnv() });
    } catch (err) {
      return {
        error: `启动终端失败：${(err as Error).message}`,
        errCode: "term_spawn_failed",
        errParams: { p1: (err as Error).message },
      };
    }
    const ai = { owner, command: opts.command, startedAt: Date.now(), endedAt: null, exitCode: null, pid: proc.pid };
    const { id, onData, onExit } = this.register(proc, picked.label, cwd, false, ai);
    proc.onData(onData);
    proc.onExit(({ exitCode }) => onExit(exitCode));
    return { id, cols, rows, ...metaOf(this.terms.get(id)!) };
  }

  /**
   * An administrator tab inside the page (not a desktop window): UAC once, then the elevated host
   * relays the shell over a pipe. Resolves after the user answered UAC and the shell started.
   */
  async openAdmin(
    opts: TermOpenSpec,
    elevate: typeof spawnElevated = spawnElevated,
  ): Promise<OpenedTerm | { error: string; errCode?: string; errParams?: Record<string, string | number> }> {
    if (typeof opts.command === "string" && opts.command.trim())
      return this.openAdminCommand({ ...opts, command: opts.command });
    if (process.platform !== "win32" && elevate === spawnElevated)
      return { error: "管理员终端只支持 Windows", errCode: "term_admin_unsupported" };
    if (this.userCount() + this.starting >= MAX_TERMS)
      return {
        error: `最多同时开 ${MAX_TERMS} 个终端，先关掉一个`,
        errCode: "term_limit",
        errParams: { p1: MAX_TERMS },
      };
    const cols = clamp(opts.cols ?? 100, 20, 400);
    const rows = clamp(opts.rows ?? 30, 5, 200);
    const cwd = resolveCwd(opts.cwd);
    const picked = pickShell(opts.shell);
    if (!picked) return { error: "这台电脑上没找到可用的 shell", errCode: "term_no_shell" };
    // Output can arrive between "the host is ready" and "the tab is registered": hold it until then.
    let sink: { onData: (d: string) => void; onExit: (code: number) => void } | null = null;
    const early: string[] = [];
    let earlyExit: number | null = null;
    this.starting += 1;
    let res: TermProc | { error: string };
    try {
      res = await elevate(
        { file: picked.file, args: picked.args, cwd, cols, rows, env: shellEnv() },
        {
          onData: (d) => {
            if (sink) sink.onData(d);
            else early.push(d);
          },
          onExit: (code) => {
            if (sink) sink.onExit(code);
            else earlyExit = code;
          },
        },
      );
    } finally {
      this.starting -= 1;
    }
    if ("error" in res) return { error: res.error, errCode: "term_admin_failed", errParams: { p1: res.error } };
    const reg = this.register(res, picked.label, cwd, true);
    sink = reg;
    for (const d of early) reg.onData(d);
    // 先让调用方广播 term.opened，再报退出：否则 term.exit 发给一个页面还不认识的 id 被丢掉，
    // 随后的 term.opened 会画出一个已经死了、却不显示「已退出」的幽灵标签。
    const exitedEarly = earlyExit;
    if (exitedEarly !== null) setImmediate(() => reg.onExit(exitedEarly));
    return { id: reg.id, shell: picked.label, cwd, cols, rows, admin: true };
  }

  /** Admin tabs waiting on UAC: they count against `MAX_TERMS` before they exist. */
  private starting = 0;

  /**
   * An admin AI tab (#816): runs on the session's elevated broker. No live broker and no `grant` →
   * `term_admin_needs_grant` (the tool asks the user first); with `grant` → UAC once, then reuse.
   */
  private async openAdminCommand(
    opts: TermOpenSpec & { command: string },
  ): Promise<OpenedTerm | { error: string; errCode?: string; errParams?: Record<string, string | number> }> {
    if (process.platform !== "win32" && !this.customBroker)
      return { error: "本平台暂不支持管理员命令（只有 Windows 有 UAC 中转）", errCode: "term_admin_unsupported" };
    const owner = String(opts.owner ?? "");
    let broker = this.brokers.get(owner);
    if (!broker?.live) {
      if (!opts.grant) return { error: "这个会话还没有管理员授权，先问用户", errCode: "term_admin_needs_grant" };
      if (!broker) {
        const fresh = this.makeBroker(() => {
          if (this.brokers.get(owner) === fresh) this.brokers.delete(owner);
        });
        broker = fresh;
        this.brokers.set(owner, fresh);
      }
      const started = await broker.start();
      if ("error" in started)
        return { error: started.error, errCode: "term_admin_failed", errParams: { p1: started.error } };
    }
    if (!this.makeRoomForAi(owner))
      return {
        error: `这个会话已有 ${MAX_AI_TERMS} 个命令在跑，先等一个结束或 term_kill 掉`,
        errCode: "term_ai_limit",
        errParams: { p1: MAX_AI_TERMS },
      };
    const cols = clamp(opts.cols ?? 120, 20, 400);
    const rows = clamp(opts.rows ?? 30, 5, 200);
    const cwd = resolveCwd(opts.cwd);
    const picked = commandShell(opts.command);
    if (!picked) return { error: "这台电脑上没找到可用的 shell", errCode: "term_no_shell" };
    let sink: { onData: (d: string) => void; onExit: (code: number) => void } | null = null;
    const early: string[] = [];
    let earlyExit: number | null = null;
    const res = await broker.runTask(
      { file: picked.file, args: picked.args, cwd, cols, rows, env: shellEnv() },
      {
        onData: (d) => {
          if (sink) sink.onData(d);
          else early.push(d);
        },
        onExit: (code) => {
          if (sink) sink.onExit(code);
          else earlyExit = code;
        },
      },
    );
    if ("error" in res) return { error: res.error, errCode: "term_admin_failed", errParams: { p1: res.error } };
    // No pid: the elevated host kills the process tree itself (an un-elevated taskkill cannot).
    const ai = { owner, command: opts.command, startedAt: Date.now(), endedAt: null, exitCode: null };
    const reg = this.register(res, picked.label, cwd, true, ai);
    sink = reg;
    for (const d of early) reg.onData(d);
    const exitedEarly = earlyExit;
    if (exitedEarly !== null) setImmediate(() => reg.onExit(exitedEarly));
    return { id: reg.id, cols, rows, ...metaOf(this.terms.get(reg.id)!) };
  }

  private register(
    proc: TermProc,
    shell: string,
    cwd: string,
    admin: boolean,
    ai?: Term["ai"],
  ): { id: string; onData: (d: string) => void; onExit: (code: number) => void } {
    this.seq += 1;
    const id = `t${this.seq.toString(36)}-${Date.now().toString(36)}`;
    const term: Term = { proc, shell, cwd, admin, buf: "", ...(ai ? { ai } : {}) };
    this.terms.set(id, term);
    if (term.ai) term.ai.log = new TermLog(id);
    return {
      id,
      onData: (data) => {
        term.buf = (term.buf + data).slice(-KEEP_BYTES);
        term.ai?.log?.append(data);
        this.hooks.onData(id, data);
      },
      onExit: (code) => {
        if (this.terms.get(id) !== term) return;
        if (term.ai) {
          // AI tabs stay: the model reads the exit code and the output after the fact (#815).
          if (term.ai.endedAt != null) return;
          term.ai.endedAt = Date.now();
          term.ai.exitCode = code;
          void term.ai.log?.finish();
        } else this.terms.delete(id);
        this.hooks.onExit(id, code);
      },
    };
  }

  /** Output so far, so a reloaded page can show what happened while it was away. */
  history(id: string): string | null {
    return this.terms.get(id)?.buf ?? null;
  }

  /** What to print in the panel header when a page re-attaches to a shell it did not open. */
  describe(id: string): TermMeta | null {
    const term = this.terms.get(id);
    return term ? metaOf(term) : null;
  }

  write(id: string, data: string): boolean {
    const term = this.terms.get(id);
    if (!term || term.ai?.endedAt != null) return false;
    term.proc.write(data);
    return true;
  }

  resize(id: string, cols: number, rows: number): void {
    const term = this.terms.get(id);
    if (!term) return;
    try {
      term.proc.resize(clamp(cols, 20, 400), clamp(rows, 5, 200));
    } catch {
      /* the shell may already be gone; nothing to fix */
    }
  }

  close(id: string): boolean {
    const term = this.terms.get(id);
    if (!term) return false;
    this.terms.delete(id);
    if (term.ai?.endedAt != null) return true;
    void term.ai?.log?.finish();
    killTree(term.ai?.pid);
    try {
      term.proc.kill();
    } catch {
      /* already dead */
    }
    return true;
  }

  /** Stop an AI tab's command but keep the tab (exit code and output stay readable). */
  kill(id: string): boolean {
    const term = this.terms.get(id);
    if (!term?.ai || term.ai.endedAt != null) return false;
    // ConPTY 的 kill 只靠 node-pty 枚举控制台进程；shell 刚起来时那一步会失败（AttachConsole failed），
    // 子进程（比如 shell 里起的 node）就把 pty 撑着不退。Windows 上先按进程树收一遍。
    killTree(term.ai.pid);
    try {
      term.proc.kill();
    } catch {
      /* already dead */
    }
    return true;
  }

  closeAll(): void {
    for (const id of [...this.terms.keys()]) this.close(id);
  }
}

/** How long the user gets to answer the UAC prompt before the attempt is dropped. */
const ELEVATE_WAIT_MS = 120_000;

type ElevatedSpec = {
  file: string;
  args: string[];
  cwd: string;
  cols: number;
  rows: number;
  env: Record<string, string>;
};

/** A line-JSON pipe to an elevated host that already proved it holds the token. */
interface HostLink {
  sock: net.Socket;
  send(msg: Record<string, unknown>): void;
  /** Replaced by the caller once the handshake is done. */
  onMessage: (msg: HostMsg) => void;
}

type HostMsg = { t?: string; tid?: string; token?: string; d?: string; code?: number; message?: string; pid?: number };

/**
 * Listen on a random pipe, launch the elevated host through `launch` (UAC), and resolve with the one
 * connection that says hello with the right token.
 *
 * - the pipe name and the token are random per attempt; a connection with any other first line is
 *   dropped, and the server stops listening once the right host is accepted;
 * - the launcher is Windows PowerShell's `Start-Process -Verb RunAs -WindowStyle Hidden`: no console
 *   window, only the UAC prompt. It exits non-zero when UAC is cancelled, which ends the wait at once.
 */
function acceptElevatedHost(
  launch: (pipe: string, token: string) => Promise<number>,
): Promise<HostLink | { error: string }> {
  const pipe =
    process.platform === "win32"
      ? `\\\\.\\pipe\\pi-web-term-${randomBytes(12).toString("hex")}`
      : path.join(os.tmpdir(), `pi-web-term-${randomBytes(12).toString("hex")}.sock`);
  const token = randomBytes(16).toString("hex");
  return new Promise((resolve) => {
    let settled = false;
    const server = net.createServer();
    const finish = (value: HostLink | { error: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      server.close();
      resolve(value);
    };
    const timer = setTimeout(() => finish({ error: "等 UAC 确认超时（2 分钟），没有开成管理员终端" }), ELEVATE_WAIT_MS);
    server.on("error", (err) => finish({ error: `开不了管道：${err.message}` }));
    server.on("connection", (sock) => {
      if (settled) {
        sock.destroy();
        return;
      }
      sock.setEncoding("utf8");
      let hello = false;
      let pending = "";
      const link: HostLink = {
        sock,
        send: (msg) => {
          if (!sock.destroyed) sock.write(`${JSON.stringify(msg)}\n`);
        },
        onMessage: () => {},
      };
      const onLine = (line: string) => {
        let msg: HostMsg;
        try {
          msg = JSON.parse(line);
        } catch {
          return;
        }
        if (hello) {
          link.onMessage(msg);
          return;
        }
        if (msg.t !== "hello" || msg.token !== token || settled) {
          sock.destroy();
          return;
        }
        hello = true;
        finish(link);
      };
      sock.on("data", (chunk: string) => {
        pending += chunk;
        let nl = pending.indexOf("\n");
        while (nl >= 0) {
          onLine(pending.slice(0, nl));
          pending = pending.slice(nl + 1);
          nl = pending.indexOf("\n");
        }
      });
      sock.on("error", () => sock.destroy());
    });
    server.listen(pipe, () => {
      launch(pipe, token).then(
        (code) => {
          // 1223 = ERROR_CANCELLED: the user said no to UAC.
          if (code !== 0)
            finish({ error: code === 1223 ? "UAC 里点了取消，没有开管理员终端" : `提权启动失败（exit ${code}）` });
        },
        (err: Error) => finish({ error: `提权启动失败：${err.message}` }),
      );
    });
  });
}

/**
 * Start `spec` as administrator and relay it over a one-off named pipe (D489: the 「管理员」 tab).
 * The host kills its shell when the pipe closes, so a closed tab or a dead bridge leaves no orphan.
 *
 * `launch` is the seam tests replace (they start the host un-elevated, no UAC).
 */
export async function spawnElevated(
  spec: ElevatedSpec,
  hooks: { onData: (data: string) => void; onExit: (code: number) => void },
  launch: (pipe: string, token: string) => Promise<number> = launchElevatedHost,
): Promise<TermProc | { error: string }> {
  const link = await acceptElevatedHost(launch);
  if ("error" in link) return link;
  return new Promise((resolve) => {
    let stage: "spawn" | "live" = "spawn";
    let exited = false;
    const exit = (code: number) => {
      if (exited) return;
      exited = true;
      hooks.onExit(code);
    };
    const proc: TermProc = {
      write: (d) => link.send({ t: "input", d }),
      resize: (cols, rows) => link.send({ t: "resize", cols, rows }),
      kill: () => {
        link.send({ t: "kill" });
        link.sock.end();
      },
    };
    link.onMessage = (msg) => {
      if (stage === "spawn") {
        if (msg.t === "ready") {
          stage = "live";
          resolve(proc);
        } else if (msg.t === "error") {
          resolve({ error: `启动终端失败：${msg.message ?? "?"}` });
          link.sock.destroy();
        }
      } else if (msg.t === "data") hooks.onData(String(msg.d ?? ""));
      else if (msg.t === "exit") exit(Number(msg.code ?? 0));
    };
    link.sock.on("close", () => {
      if (stage === "spawn") resolve({ error: "管理员进程连上又断开了" });
      else exit(-1);
    });
    link.send({ t: "spawn", ...spec });
  });
}

/** An admin grant goes stale after this long with nothing running (spec #812 §C). */
export const ADMIN_IDLE_MS = 30 * 60_000;

type TaskHooks = { onData: (d: string) => void; onExit: (code: number) => void };

/**
 * One elevated host per session that may start many elevated commands (D496): UAC once, then every
 * `term_run({admin:true})` of that session reuses the same pipe (each command has its own `tid`).
 *
 * It closes — and the host with it, killing whatever still runs — when nothing has run for
 * `idleMs`, when the session closes (`close()`), or when the host dies. After that the session must
 * be granted again.
 */
export class ElevatedBroker {
  private link: HostLink | null = null;
  private starting: Promise<{ ok: true } | { error: string }> | null = null;
  private readonly tasks = new Map<
    string,
    { hooks: TaskHooks; ready?: (r: { ok: true } | { error: string }) => void }
  >();
  private seq = 0;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  private readonly launch: (pipe: string, token: string) => Promise<number>;
  private readonly idleMs: number;
  private readonly onClosed: () => void;

  constructor(
    launch: (pipe: string, token: string) => Promise<number> = launchElevatedHost,
    idleMs = ADMIN_IDLE_MS,
    onClosed: () => void = () => {},
  ) {
    this.launch = launch;
    this.idleMs = idleMs;
    this.onClosed = onClosed;
  }

  get live(): boolean {
    return !this.closed && this.link !== null && !this.link.sock.destroyed;
  }

  /** UAC + handshake. Concurrent callers share the same attempt. */
  start(): Promise<{ ok: true } | { error: string }> {
    if (this.live) return Promise.resolve({ ok: true });
    if (this.closed) return Promise.resolve({ error: "授权已作废" });
    this.starting ??= acceptElevatedHost(this.launch).then((link) => {
      this.starting = null;
      if ("error" in link) {
        this.close();
        return link;
      }
      if (this.closed) {
        link.sock.destroy();
        return { error: "授权已作废" };
      }
      this.link = link;
      link.onMessage = (msg) => this.onMessage(msg);
      link.sock.on("close", () => this.close());
      this.touch();
      return { ok: true as const };
    });
    return this.starting;
  }

  /** Start one elevated process on the live pipe. */
  runTask(spec: ElevatedSpec, hooks: TaskHooks): Promise<TermProc | { error: string }> {
    const link = this.link;
    if (!this.live || !link) return Promise.resolve({ error: "授权已作废，需要重新授权" });
    this.seq += 1;
    const tid = String(this.seq);
    return new Promise((resolve) => {
      this.tasks.set(tid, {
        hooks,
        ready: (r) => {
          if ("error" in r) {
            this.tasks.delete(tid);
            resolve({ error: `启动终端失败：${r.error}` });
            return;
          }
          resolve({
            write: (d) => link.send({ t: "input", tid, d }),
            resize: (cols, rows) => link.send({ t: "resize", tid, cols, rows }),
            kill: () => link.send({ t: "kill", tid }),
          });
        },
      });
      this.touch();
      link.send({ t: "spawn", tid, keep: true, ...spec });
    });
  }

  /** Revoke: the host exits and takes every elevated process with it. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    const link = this.link;
    this.link = null;
    link?.sock.end();
    link?.sock.destroy();
    for (const [tid, task] of this.tasks) {
      this.tasks.delete(tid);
      if (task.ready) task.ready({ error: "管理员中转断开了" });
      else task.hooks.onExit(-1);
    }
    this.onClosed();
  }

  private onMessage(msg: HostMsg): void {
    const tid = String(msg.tid ?? "");
    const task = this.tasks.get(tid);
    if (!task) return;
    if (msg.t === "ready" && task.ready) {
      const ready = task.ready;
      task.ready = undefined;
      ready({ ok: true });
    } else if (msg.t === "error" && task.ready) {
      task.ready({ error: String(msg.message ?? "?") });
    } else if (msg.t === "data") task.hooks.onData(String(msg.d ?? ""));
    else if (msg.t === "exit") {
      this.tasks.delete(tid);
      this.touch();
      task.hooks.onExit(Number(msg.code ?? 0));
    }
  }

  /** Something happened: the idle clock starts over. While commands run the grant never lapses. */
  private touch(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (this.tasks.size > 0) this.touch();
      else this.close();
    }, this.idleMs);
    this.idleTimer.unref?.();
  }
}

/** Path of the elevated host next to this module (`.js` from dist, `.ts` under strip-types). */
export function elevatedHostScript(): string {
  const self = fileURLToPath(import.meta.url);
  return path.join(path.dirname(self), `term-elevated-host${path.extname(self)}`);
}

/** The PowerShell the launcher runs. `runAs: false` is the same line without UAC, for tests. */
export function elevateLaunchScript(pipe: string, token: string, runAs = true): string {
  const quote = (value: string): string => `'${value.replace(/'/g, "''")}'`;
  // Start-Process joins -ArgumentList with plain spaces, so each argument carries its own "…".
  const argList = [elevatedHostScript(), pipe, token].map((a) => quote(`"${a}"`)).join(",");
  return [
    "try {",
    `  Start-Process -FilePath ${quote(process.execPath)} -ArgumentList ${argList}${runAs ? " -Verb RunAs" : ""} -WindowStyle Hidden -ErrorAction Stop`,
    "  exit 0",
    "} catch {",
    "  if ($_.Exception.NativeErrorCode -eq 1223 -or $_.Exception.HResult -eq -2147023673) { exit 1223 }",
    "  exit 1",
    "}",
  ].join("\n");
}

/** Run the UAC launcher and resolve with its exit code (0 = the elevated host was started). */
export function launchElevatedHost(pipe: string, token: string, runAs = true): Promise<number> {
  const encoded = Buffer.from(elevateLaunchScript(pipe, token, runAs), "utf16le").toString("base64");
  return new Promise((resolve, reject) => {
    const child = spawn(
      "C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe",
      ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
      {
        stdio: "ignore",
        windowsHide: true,
      },
    );
    child.on("error", reject);
    child.on("exit", (code) => resolve(code ?? 1));
  });
}

/**
 * Q-008: an elevated shell cannot stream into the browser (Windows will not hand a non-elevated
 * parent the console of an elevated child), so “run as administrator” opens a real window on the
 * desktop and the caller is told so instead of getting a terminal that never prints anything.
 *
 * The command is handed over as -EncodedCommand (base64 UTF-16LE): no nested quoting, no path with
 * a space or a quote can turn into two arguments.
 */
export function openConsole(options: { cwd?: string; file?: string; admin?: boolean }): {
  ok: boolean;
  message: string;
} {
  if (process.platform !== "win32") return { ok: false, message: "提权只支持 Windows" };
  const cwd = resolveCwd(options.cwd);
  // The -NoLogo / -File / -NoExit arguments below are PowerShell's: only a PowerShell will do here.
  const shell = availableShells().find((s) => s.id === "pwsh" || s.id === "powershell");
  if (!shell) return { ok: false, message: "这台电脑上没找到 PowerShell" };
  const quote = (value: string): string => `'${value.replace(/'/g, "''")}'`;
  // A script runs and the window closes with it; a bare terminal stays open to be typed into.
  const args = ["-NoLogo"];
  if (options.file) args.push("-File", options.file);
  else args.push("-NoExit");
  const argList = args.map(quote).join(",");
  const verb = options.admin ? " -Verb RunAs" : "";
  const script = `Start-Process -FilePath ${quote(shell.file)} -ArgumentList ${argList} -WorkingDirectory ${quote(cwd)}${verb}`;
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  try {
    // No `detached`: a detached child gets DETACHED_PROCESS (no console), and Start-Process needs a
    // desktop session to open a window — it silently did nothing. The launcher exits right away and
    // the window it started is its own process, so nothing here needs to survive the bridge.
    spawn(
      "C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe",
      ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
      {
        stdio: "ignore",
        windowsHide: true,
      },
    ).unref();
  } catch (err) {
    return { ok: false, message: `打不开窗口：${(err as Error).message}` };
  }
  const where = options.admin ? "管理员" : "";
  const what = options.file ? `${where} PowerShell 窗口（跑这个脚本）` : `${where} PowerShell 窗口`;
  // Q-023: this notice used to say "提权" even when -Verb RunAs was never added, so a plain shell
  // was reported as an elevated one. Say only what actually happened.
  const why = options.admin
    ? "提权进程的控制台不归网页管，输入输出都在那个窗口里；UAC 里点了取消，窗口就不会出现。"
    : "它开在自己的窗口里，输入输出都不回网页。";
  return { ok: true, message: `已在这台电脑上打开${what}，工作目录 ${cwd}。${why}` };
}

/**
 * D69: hand a file to the desktop's own file manager. The web viewer can only render text, markdown,
 * html and images; for everything else (xlsm, pdf, docx, a 400 MB video) the useful move is "open the
 * folder on that machine, with the file already selected" and let the user double-click it in Excel or
 * whatever owns the extension.
 *
 * The command is `explorer /select,` on Windows (folder + selection), `open -R` on macOS (Finder
 * reveal), and `xdg-open <dir>` on Linux, which has no portable "reveal" verb.
 */
/**
 * Command to reveal a file in the desktop file manager: `explorer /select,<file>` on Windows,
 * `open -R <file>` on macOS (Finder reveal), and `xdg-open <parent>` on Linux.
 */
export function revealCommand(
  file: string,
  platform: NodeJS.Platform = process.platform,
): { cmd: string; args: string[] } {
  if (platform === "win32") return { cmd: "explorer.exe", args: [`/select,${file}`] };
  if (platform === "darwin") return { cmd: "open", args: ["-R", file] };
  return { cmd: "xdg-open", args: [path.dirname(file)] };
}

/**
 * Open a directory or the folder holding `file` in the desktop file manager. Fire-and-forget:
 * `explorer.exe` exits with code 1 even on success, so the only honest report is "the command was started".
 */
export function revealInFileManager(file: string): { ok: boolean; message: string } {
  const abs = path.resolve(file.trim().replace(/^["'`]+|["'`]+$/g, ""));
  let st: fs.Stats;
  try {
    st = fs.statSync(abs);
  } catch {
    return { ok: false, message: `文件不存在：${abs}` };
  }
  const isDir = st.isDirectory();
  // 目录直接用系统文件管理器打开本身（explorer <dir> / open <dir> / xdg-open <dir>），文件则定位选中。
  const { cmd, args } = isDir ? openCommand(abs) : revealCommand(abs);
  try {
    // Not detached: on Windows a DETACHED_PROCESS has no desktop association, and Start-Process-style
    // launchers silently do nothing. explorer hands the window to its own process and exits at once.
    // spawn-visible-ok: 弹出的文件管理器窗口就是这次操作的结果，藏起来等于没打开。
    spawn(cmd, args, { stdio: "ignore", windowsHide: false }).unref();
  } catch (err) {
    return { ok: false, message: `打不开文件管理器：${(err as Error).message}` };
  }
  return { ok: true, message: `已在这台电脑的文件管理器里打开 ${isDir ? abs : path.dirname(abs)}` };
}

/**
 * D166「出口」: the command that hands a file to whatever this desktop opens it with. Unlike
 * `revealCommand` this launches the owning app (Excel for a workbook), so the file itself is the
 * argument — no `/select,` verb.
 */
export function openCommand(
  file: string,
  platform: NodeJS.Platform = process.platform,
): { cmd: string; args: string[] } {
  if (platform === "win32") return { cmd: "explorer.exe", args: [file] };
  if (platform === "darwin") return { cmd: "open", args: [file] };
  return { cmd: "xdg-open", args: [file] };
}

/**
 * Hand `file` to the desktop's own program for it. The bridge never parses or rewrites the file — it
 * only launches the shell association, which is exactly the escape hatch for formats we refuse.
 */
export function openWithApp(file: string): { ok: boolean; message: string } {
  const abs = path.resolve(file.trim());
  try {
    if (!fs.statSync(abs).isFile()) return { ok: false, message: `不是文件：${abs}` };
  } catch {
    return { ok: false, message: `文件不存在：${abs}` };
  }
  const { cmd, args } = openCommand(abs);
  try {
    // spawn-visible-ok: 用本机程序打开文件，让程序自己的窗口出现是功能本身。
    spawn(cmd, args, { stdio: "ignore", windowsHide: false }).unref();
  } catch (err) {
    return { ok: false, message: `打不开文件：${(err as Error).message}` };
  }
  return { ok: true, message: `已交给这台电脑打开 ${abs} 的程序` };
}
