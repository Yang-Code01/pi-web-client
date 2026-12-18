import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import type { IndexStatus, QueryResult } from "./fileindex.ts";

type JsonObject = Record<string, unknown>;

const PROTOCOL = 1;
const READY_TIMEOUT_MS = 5_000;
const CLOSE_GRACE_MS = 800;
const INDEX_STATES: readonly string[] = ["off", "scanning", "paused", "ready", "error"];

export interface SidecarBinary {
  command: string;
  version: string;
  source: "vendor" | "override";
}

export interface SidecarOptions {
  command: string;
  dbPath: string;
  roots: string[];
  workers?: number | null;
  verbose?: boolean;
  log?: (line: string) => void;
}

export interface SidecarReady {
  version: string;
  status: IndexStatus;
}

export interface SidecarResponse {
  status?: IndexStatus;
  result?: QueryResult;
}

interface SidecarManifest {
  schema?: unknown;
  version?: unknown;
  target?: unknown;
  file?: unknown;
  sha256?: unknown;
}

interface PendingRequest {
  resolve: (value: SidecarResponse) => void;
  reject: (error: Error) => void;
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function numberOf(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function statusFrom(value: unknown): IndexStatus | null {
  if (!isObject(value) || typeof value.state !== "string") return null;
  if (!INDEX_STATES.includes(value.state)) return null;
  const volumes = Array.isArray(value.volumes)
    ? value.volumes.filter(isObject).map((item) => ({
        id: textOf(item.id),
        count: numberOf(item.count),
        enabled: Boolean(item.enabled),
      }))
    : [];
  const backfill = isObject(value.dirBackfill)
    ? { done: numberOf(value.dirBackfill.done), total: numberOf(value.dirBackfill.total) }
    : null;
  return {
    state: value.state as IndexStatus["state"],
    indexed: numberOf(value.indexed),
    scanned: numberOf(value.scanned),
    currentPath: textOf(value.currentPath),
    volumes,
    dbBytes: numberOf(value.dbBytes),
    lastScanAt: numberOf(value.lastScanAt),
    message: textOf(value.message),
    dirBackfill: backfill,
  };
}

function resultFrom(value: unknown): QueryResult | null {
  if (!isObject(value) || !Array.isArray(value.rows)) return null;
  return value as unknown as QueryResult;
}

function readManifest(file: string): SidecarManifest | null {
  if (!fs.existsSync(file)) return null;
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    return isObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function hashFile(file: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function verifyHash(file: string, expected: string): void {
  const actual = hashFile(file);
  if (actual !== expected.toLowerCase()) {
    throw new Error(`sidecar sha256 不一致：manifest=${expected} 实际=${actual}`);
  }
}

function manifestHash(manifest: SidecarManifest): string {
  if (typeof manifest.sha256 !== "string" || !/^[0-9a-f]{64}$/i.test(manifest.sha256)) {
    throw new Error("sidecar manifest.json 的 sha256 无效");
  }
  return manifest.sha256;
}

function resolveOverride(raw: string): SidecarBinary {
  if (!path.isAbsolute(raw)) throw new Error(`PI_WEB_FILEINDEX_SIDECAR 必须是绝对路径：${raw}`);
  if (!fs.existsSync(raw) || !fs.statSync(raw).isFile()) {
    throw new Error(`找不到 sidecar 可执行文件：${raw}`);
  }
  const manifest = readManifest(path.join(path.dirname(raw), "manifest.json"));
  if (!manifest) return { command: raw, version: "unknown", source: "override" };
  verifyHash(raw, manifestHash(manifest));
  return { command: raw, version: textOf(manifest.version) || "unknown", source: "override" };
}

export function resolveSidecarBinary(env: NodeJS.ProcessEnv = process.env): SidecarBinary {
  const override = (env.PI_WEB_FILEINDEX_SIDECAR ?? "").trim();
  if (override) return resolveOverride(override);
  if (process.platform !== "win32" || process.arch !== "x64") {
    throw new Error(`没有 ${process.platform}-${process.arch} 的预编译 sidecar（当前只支持 win32-x64）`);
  }
  const root = path.resolve(import.meta.dirname, "..", "vendor", "filesearch-sidecar");
  const manifestPath = path.join(root, "manifest.json");
  if (!fs.existsSync(manifestPath)) throw new Error(`缺少 sidecar 清单：${manifestPath}`);
  const manifest = readManifest(manifestPath);
  if (!manifest) throw new Error(`sidecar manifest.json 无法解析：${manifestPath}`);
  if (manifest.schema !== 1) throw new Error(`不支持的 sidecar manifest schema：${String(manifest.schema)}`);
  if (manifest.target !== "win32-x64")
    throw new Error(`sidecar manifest target 不是 win32-x64：${String(manifest.target)}`);
  if (typeof manifest.file !== "string" || !manifest.file) throw new Error("sidecar manifest.json 缺少 file");
  const command = path.resolve(root, manifest.file);
  verifyHash(command, manifestHash(manifest));
  return { command, version: textOf(manifest.version) || "unknown", source: "vendor" };
}

export function clampWorkers(raw: string | undefined): number | null {
  const text = (raw ?? "").trim();
  if (!text) return null;
  const value = Number(text);
  if (!Number.isFinite(value)) return null;
  return Math.min(16, Math.max(1, Math.trunc(value)));
}

export function v2DbPath(dbFile: string): string {
  return /\.db$/i.test(dbFile) ? dbFile.replace(/\.db$/i, "-v2.db") : `${dbFile}-v2.db`;
}

function sidecarArgs(options: SidecarOptions): string[] {
  const args = ["--db", options.dbPath];
  for (const root of options.roots) args.push("--root", root);
  if (options.workers != null) args.push("--workers", String(options.workers));
  if (options.verbose) args.push("--verbose");
  return args;
}

export class RustSidecar {
  private readonly options: SidecarOptions;
  private readonly log: (line: string) => void;
  private child: ChildProcessWithoutNullStreams | null = null;
  private reader: readline.Interface | null = null;
  private stderrReader: readline.Interface | null = null;
  private ready = false;
  private stopping = false;
  private finished = false;
  private nextId = 1;
  private readonly pending = new Map<number, PendingRequest>();
  private readonly statusListeners = new Set<(status: IndexStatus) => void>();
  private readonly exitListeners = new Set<(reason: string) => void>();
  private closeTimer: NodeJS.Timeout | null = null;
  private startResolve: ((ready: SidecarReady) => void) | null = null;
  private startReject: ((error: Error) => void) | null = null;
  private readyTimer: NodeJS.Timeout | null = null;
  private lastStderr = "";

  constructor(options: SidecarOptions) {
    this.options = options;
    this.log =
      options.log ??
      (() => {
        // 默认静默
      });
  }

  start(): Promise<SidecarReady> {
    return new Promise((resolve, reject) => {
      this.startResolve = resolve;
      this.startReject = reject;
      this.readyTimer = setTimeout(() => {
        this.failStart(new Error("sidecar ready 超时（5000ms）"));
      }, READY_TIMEOUT_MS);
      const child = spawn(this.options.command, sidecarArgs(this.options), {
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
      this.child = child;
      this.reader = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
      this.reader.on("line", (line) => {
        this.handleLine(line);
      });
      this.stderrReader = readline.createInterface({ input: child.stderr, crlfDelay: Infinity });
      this.stderrReader.on("line", (line) => {
        this.handleStderr(line);
      });
      child.on("error", (error) => {
        this.failStart(new Error(`启动失败：${error.message}`));
      });
      child.on("exit", (code, signal) => {
        this.handleExit(code, signal);
      });
    });
  }

  request(command: string, extra: Record<string, unknown> = {}): Promise<SidecarResponse> {
    const child = this.child;
    const id = this.nextId;
    this.nextId += 1;
    if (!child || !this.ready || this.stopping) {
      return Promise.reject(new Error("sidecar 未就绪"));
    }
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      const payload = JSON.stringify({ ...extra, id, cmd: command });
      child.stdin.write(`${payload}\n`, (error) => {
        if (!error) return;
        const entry = this.pending.get(id);
        if (!entry) return;
        this.pending.delete(id);
        entry.reject(new Error(`写入 sidecar 失败：${error.message}`));
      });
    });
  }

  onStatus(listener: (status: IndexStatus) => void): () => void {
    this.statusListeners.add(listener);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  onExit(listener: (reason: string) => void): () => void {
    this.exitListeners.add(listener);
    return () => {
      this.exitListeners.delete(listener);
    };
  }

  close(): void {
    if (this.stopping) return;
    this.stopping = true;
    this.ready = false;
    this.rejectPending(new Error("sidecar 已关闭"));
    const child = this.child;
    if (!child) return;
    try {
      child.stdin.write(`${JSON.stringify({ id: this.nextId, cmd: "close" })}\n`);
      child.stdin.end();
    } catch {
      // 进程已经走了，等 exit 收尾
    }
    this.nextId += 1;
    this.closeTimer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // 进程已退出
      }
    }, CLOSE_GRACE_MS);
    this.closeTimer.unref();
  }

  destroy(): void {
    this.stopping = true;
    this.ready = false;
    this.rejectPending(new Error("sidecar 已销毁"));
    this.cleanup();
    try {
      this.child?.kill();
    } catch {
      // 进程已退出
    }
  }

  private handleStderr(line: string): void {
    const text = line.trim();
    if (!text) return;
    this.lastStderr = text;
    this.log(`fileindex-sidecar: ${text}`);
  }

  private handleLine(line: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      this.log(`fileindex-sidecar: 无法解析的输出：${line.slice(0, 200)}`);
      return;
    }
    if (!isObject(parsed)) return;
    if (typeof parsed.event === "string") {
      this.handleEvent(parsed);
      return;
    }
    if (typeof parsed.id === "number") this.handleResponse(parsed);
  }

  private handleEvent(message: JsonObject): void {
    if (message.event === "ready") {
      if (this.ready) return;
      if (message.protocol !== PROTOCOL) {
        this.failStart(new Error(`sidecar 协议版本不匹配：${String(message.protocol)}`));
        return;
      }
      const status = statusFrom(message.status);
      if (!status) {
        this.failStart(new Error("sidecar ready 事件缺少有效 status"));
        return;
      }
      this.ready = true;
      this.clearReadyTimer();
      const resolve = this.startResolve;
      this.startResolve = null;
      this.startReject = null;
      resolve?.({ version: textOf(message.version), status });
      return;
    }
    if (message.event === "status") {
      const status = statusFrom(message.status);
      if (status) this.emitStatus(status);
      return;
    }
    if (message.event === "fatal") {
      const err = isObject(message.error) ? message.error : {};
      const code = textOf(err.code) || "fatal";
      const text = textOf(err.message) || "sidecar 初始化失败";
      this.failStart(new Error(`${code}: ${text}`));
    }
  }

  private handleResponse(message: JsonObject): void {
    const id = message.id as number;
    const entry = this.pending.get(id);
    if (!entry) return;
    this.pending.delete(id);
    if (message.ok !== true) {
      const err = isObject(message.error) ? message.error : {};
      entry.reject(new Error(textOf(err.message) || "sidecar 命令失败"));
      return;
    }
    const status = message.status === undefined ? undefined : (statusFrom(message.status) ?? undefined);
    const result = message.result === undefined ? undefined : (resultFrom(message.result) ?? undefined);
    entry.resolve({ status, result });
  }

  private emitStatus(status: IndexStatus): void {
    for (const listener of this.statusListeners) {
      try {
        listener(status);
      } catch {
        // 监听器自己的问题，不影响 sidecar 收帧
      }
    }
  }

  private failStart(error: Error): void {
    if (this.finished) return;
    this.clearReadyTimer();
    const reject = this.startReject;
    this.startResolve = null;
    this.startReject = null;
    this.ready = false;
    this.finished = true;
    this.rejectPending(error);
    reject?.(error);
  }

  private handleExit(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.finished) return;
    this.finished = true;
    this.clearReadyTimer();
    this.cleanup();
    const reason = this.exitReason(code, signal);
    if (!this.ready && this.startReject) {
      const reject = this.startReject;
      this.startResolve = null;
      this.startReject = null;
      reject(new Error(reason));
    } else {
      this.rejectPending(new Error(reason));
    }
    if (!this.ready || this.stopping) return;
    for (const listener of this.exitListeners) {
      try {
        listener(reason);
      } catch {
        // 监听器抛错不能挡住后面的恢复逻辑
      }
    }
  }

  private exitReason(code: number | null, signal: NodeJS.Signals | null): string {
    const how = typeof code === "number" ? `退出码 ${code}` : signal ? `信号 ${signal}` : "退出";
    const base = `sidecar 意外退出（${how}）`;
    return this.lastStderr ? `${base}：${this.lastStderr}` : base;
  }

  private clearReadyTimer(): void {
    if (!this.readyTimer) return;
    clearTimeout(this.readyTimer);
    this.readyTimer = null;
  }

  private rejectPending(error: Error): void {
    for (const entry of this.pending.values()) entry.reject(error);
    this.pending.clear();
  }

  private cleanup(): void {
    if (this.closeTimer) {
      clearTimeout(this.closeTimer);
      this.closeTimer = null;
    }
    this.clearReadyTimer();
    try {
      this.reader?.close();
    } catch {
      // 已关闭
    }
    try {
      this.stderrReader?.close();
    } catch {
      // 已关闭
    }
    this.reader = null;
    this.stderrReader = null;
  }
}
