/**
 * Rust sheet sidecar 的 Node 客户端（JSON-line over stdio）。
 *
 * 只服务「简单工作簿」的元信息与窗口取数；sidecar 不可用、超时、崩溃、
 * 遇到未支持的特性（富文本等）时，调用方一律回退到原来的 TS 引擎。
 * 关掉/替换二进制：`PI_SHEET_RUST=0`、`PI_SHEET_SIDECAR=<path>`（见 docs/ENV.md）。
 */
import fs from "node:fs";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";

export interface RustMetaSheet {
  name: string;
  rows: number;
  cols: number;
  cells: number;
  tier: "full" | "light" | "none";
  hidden?: boolean;
  merges?: { r0: number; c0: number; r1: number; c1: number }[];
  colWidths: number[];
  defaultRowH: number;
  rowH?: Record<string, number>;
  hiddenRows?: number[];
  hiddenCols?: number[];
  gridLines?: false;
  freeze?: { rows: number; cols: number } | null;
  noCache?: number;
}

export interface RustMeta {
  name: string;
  rows: number;
  cols: number;
  sheets: RustMetaSheet[];
  charts: boolean;
}

export interface RustOpen {
  simple: boolean;
  reason?: string;
  meta?: RustMeta;
  tabColors?: Record<string, string>;
  stylesXml?: string | null;
  themeXml?: string | null;
  date1904?: boolean;
  mtimeMs: number;
  size: number;
}

export interface RustRawCell {
  r: number;
  c: number;
  k: string;
  cached: boolean;
  v: string;
  f: string;
  inline: string;
  s: number;
  st?: string;
}

export interface RustRawWindow {
  rows: { r: number; cells: RustRawCell[] }[];
  bytes: number;
  partBytes: number;
}

interface Pending {
  resolve: (v: Record<string, unknown>) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

const REQUEST_TIMEOUT_MS = 30_000;
const STDERR_TAIL = 2000;

function exeName(): string {
  return process.platform === "win32" ? "sheet-sidecar.exe" : "sheet-sidecar";
}

function resolveBinary(): string | null {
  if (process.env.PI_SHEET_RUST === "0") return null;
  const override = process.env.PI_SHEET_SIDECAR?.trim();
  if (override) return fs.existsSync(override) ? override : null;
  const bridgeDir = path.resolve(import.meta.dirname, "..", "..");
  const candidates = [
    path.join(bridgeDir, "dist", exeName()),
    path.join(bridgeDir, "..", "rust", "sheet-poc", "target", "release", exeName()),
  ];
  for (const file of candidates) if (fs.existsSync(file)) return file;
  return null;
}

class SidecarClient {
  private child: ChildProcess | null = null;
  private pending = new Map<number, Pending>();
  private nextId = 1;
  private buffer = "";
  private stderrTail = "";

  private start(): ChildProcess | null {
    if (this.child) return this.child;
    const bin = resolveBinary();
    if (!bin) return null;
    let child: ChildProcess;
    try {
      child = spawn(bin, [], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    } catch {
      return null;
    }
    this.child = child;
    // 不要因为 sidecar 还活着就拖住父进程退出（脚本 / 测试跑完就退；bridge 本身常驻）。
    child.unref();
    for (const stream of [child.stdin, child.stdout, child.stderr]) {
      (stream as unknown as { unref?: () => void } | null)?.unref?.();
    }
    this.buffer = "";
    this.stderrTail = "";
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => this.onData(chunk));
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-STDERR_TAIL);
    });
    child.stdin?.on("error", (err) => this.failAll(err));
    child.on("error", (err) => {
      if (this.child === child) this.child = null;
      this.failAll(err);
    });
    child.on("exit", (code, signal) => {
      if (this.child === child) this.child = null;
      const detail = this.stderrTail.trim();
      const msg = `sheet sidecar exited (${code ?? signal ?? "?"})${detail ? `: ${detail}` : ""}`;
      this.failAll(new Error(msg));
    });
    return child;
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let idx: number;
    while ((idx = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, idx).trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (!line) continue;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(line) as Record<string, unknown>;
      } catch {
        this.failAll(new Error("sheet sidecar sent invalid JSON"));
        return;
      }
      const id = typeof msg.id === "number" ? msg.id : -1;
      const p = this.pending.get(id);
      if (!p) continue;
      this.pending.delete(id);
      clearTimeout(p.timer);
      if (msg.ok === true) p.resolve(msg);
      else {
        const err = (msg.error ?? {}) as { code?: string; message?: string };
        p.reject(Object.assign(new Error(err.message ?? "sheet sidecar error"), { code: err.code ?? "sheet_error" }));
      }
    }
  }

  private failAll(err: Error): void {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
  }

  request(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    const child = this.start();
    if (!child) return Promise.reject(new Error("sheet sidecar unavailable"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        const current = this.child;
        this.child = null;
        try {
          current?.kill();
        } catch {
          // ignore
        }
        this.failAll(new Error("sheet sidecar timeout"));
        reject(new Error("sheet sidecar timeout"));
      }, REQUEST_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      try {
        child.stdin?.write(`${JSON.stringify({ id, ...payload })}\n`);
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }
}

const client = new SidecarClient();
let exitHooked = false;

/** 停掉 sidecar（测试收尾 / 进程退出用）。下次请求会自动重新起一份。 */
export function shutdownRustSidecar(): void {
  const current = (client as unknown as { child: ChildProcess | null }).child;
  (client as unknown as { child: ChildProcess | null }).child = null;
  try {
    current?.kill();
  } catch {
    // ignore
  }
}

function hookExit(): void {
  if (exitHooked) return;
  exitHooked = true;
  process.once("exit", () => shutdownRustSidecar());
}

export async function rustOpen(abs: string, mtimeMs: number, size: number): Promise<RustOpen | null> {
  hookExit();
  try {
    const res = await client.request({ op: "open", path: abs, mtimeMs, size });
    return res as unknown as RustOpen;
  } catch {
    return null;
  }
}

export async function rustWindow(
  abs: string,
  mtimeMs: number,
  size: number,
  sheet: string,
  r0: number,
  r1: number,
  c0: number,
  c1: number,
): Promise<RustRawWindow | null> {
  hookExit();
  try {
    const res = await client.request({ op: "window", path: abs, mtimeMs, size, sheet, r0, r1, c0, c1 });
    return { rows: res.rows, bytes: res.bytes, partBytes: res.partBytes } as unknown as RustRawWindow;
  } catch {
    return null;
  }
}

/** 测试/诊断用：当前是否会尝试走 Rust 快路径。 */
export function rustSidecarAvailable(): boolean {
  return resolveBinary() !== null;
}
