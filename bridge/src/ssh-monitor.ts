/**
 * 三台 AI 服务器的监视采集（原 `ai-study/gpu_monitor_20261201_v2/monitor.py` 的桥端实现）。
 *
 * 每台一条持久 ssh：`agent.py` 经 stdin 喂给远端 python3，远端每 5 秒回一行 NDJSON；
 * 这里聚合成 snapshot 给页面（经 WS 推 `ssh.monitor` 帧）。worker 断线标 down 并自动重连。
 */
import { spawn } from "node:child_process";
import { expandTilde } from "./paths.ts";
import { resolveExecutable } from "./ssh-exec.ts";
import { SSH_AGENT_SOURCE } from "./ssh-agent-src.ts";
import { listSshServers } from "./ssh-store.ts";

export interface MonitorTarget {
  id: string;
  name: string;
  host: string;
  user: string;
  port: number;
  logPath: string;
  modelUrl: string;
  modelKind: string;
  keyPath: string;
}

export interface WorkerHandle {
  onLine(cb: (line: string) => void): void;
  onExit(cb: (msg: string) => void): void;
  kill(): void;
}

export type WorkerSpawner = (target: MonitorTarget) => WorkerHandle;

export interface HistPoint {
  t: number;
  gpu: number[];
  vram: number[];
  cpu: number | null;
  mem: number | null;
  dec: number | null;
  pre: number | null;
  run: number | null;
  wait: number | null;
}

export interface MonitorServerState {
  id: string;
  label: string;
  host: string;
  user: string;
  status: string;
  err: string;
  last: number;
  gpus: unknown[];
  procs: unknown[];
  load: unknown;
  gpu_err: string;
  log_err: string;
  log_mtime: number;
  hist: HistPoint[];
  logs: [number, string][];
  sys: Record<string, unknown> | null;
  sys_static: Record<string, unknown> | null;
  model: Record<string, unknown> | null;
}

export interface MonitorSnapshot {
  now: number;
  interval: number;
  servers: MonitorServerState[];
}

export interface SshMonitorOpts {
  targets?: MonitorTarget[];
  spawner?: WorkerSpawner;
  intervalMs?: number;
  retryMs?: number;
  onEvent?: (snap: MonitorSnapshot) => void;
}

const HIST_CAP = 180;
const LOG_CAP = 1500;

export function defaultMonitorTargets(): MonitorTarget[] {
  return listSshServers()
    .filter((s) => s.monitor)
    .map((s) => ({
      id: s.id,
      name: s.name,
      host: s.host,
      user: s.user,
      port: s.port,
      logPath: s.logPath ?? "",
      modelUrl: s.modelUrl ?? "",
      modelKind: s.modelKind ?? "ninfer",
      keyPath: s.keyPath,
    }));
}

function emptyState(t: MonitorTarget): MonitorServerState {
  return {
    id: t.id,
    label: t.name || t.host,
    host: t.host,
    user: t.user,
    status: "init",
    err: "",
    last: 0,
    gpus: [],
    procs: [],
    load: null,
    gpu_err: "",
    log_err: "",
    log_mtime: 0,
    hist: [],
    logs: [],
    sys: null,
    sys_static: null,
    model: null,
  };
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function histPoint(rec: Record<string, unknown>, nowSec: number): HistPoint {
  const sy = (rec.sys ?? {}) as Record<string, unknown>;
  const md = (rec.model ?? {}) as Record<string, unknown>;
  const gpus = Array.isArray(rec.gpus) ? (rec.gpus as Record<string, unknown>[]) : [];
  const memT = num(sy.memT);
  const memA = num(sy.memA);
  const mem = memT && memA != null ? Math.round((1 - memA / memT) * 1000) / 10 : null;
  return {
    t: Math.floor(nowSec),
    gpu: gpus.map((g) => num(g.util) ?? 0),
    vram: gpus.map((g) => {
      const t = num(g.memT);
      const u = num(g.memU);
      return t && u != null ? Math.round((u / t) * 1000) / 10 : 0;
    }),
    cpu: num(sy.cpu),
    mem,
    dec: num(md.decode_tps),
    pre: num(md.prefill_tps),
    run: num(md.running),
    wait: num(md.waiting),
  };
}

function appendLogs(st: MonitorServerState, rec: Record<string, unknown>, nowSec: number): void {
  if (typeof rec.log !== "string" || !rec.log) return;
  const t = num(rec.t) ?? Math.floor(nowSec);
  for (const raw of rec.log.split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (!line) continue;
    st.logs.push([t, line]);
  }
  if (st.logs.length > LOG_CAP) st.logs.splice(0, st.logs.length - LOG_CAP);
}

function ingestRecord(st: MonitorServerState, rec: Record<string, unknown>, nowSec: number): void {
  st.status = "up";
  st.err = "";
  st.last = nowSec;
  if (Array.isArray(rec.gpus)) st.gpus = rec.gpus;
  if (Array.isArray(rec.procs)) st.procs = rec.procs;
  if (rec.load !== undefined) st.load = rec.load;
  st.gpu_err = typeof rec.gpu_err === "string" ? rec.gpu_err : "";
  st.log_err = typeof rec.log_err === "string" ? rec.log_err : "";
  st.log_mtime = num(rec.log_mtime) ?? st.log_mtime;
  if (rec.sys && typeof rec.sys === "object") st.sys = rec.sys as Record<string, unknown>;
  if (rec.sys_static && typeof rec.sys_static === "object") st.sys_static = rec.sys_static as Record<string, unknown>;
  if (rec.model && typeof rec.model === "object") st.model = rec.model as Record<string, unknown>;
  st.hist.push(histPoint(rec, nowSec));
  if (st.hist.length > HIST_CAP) st.hist.splice(0, st.hist.length - HIST_CAP);
  appendLogs(st, rec, nowSec);
}

function cloneState(st: MonitorServerState): MonitorServerState {
  return { ...st, hist: [...st.hist], logs: [...st.logs] };
}

function remotePython(t: MonitorTarget, intervalSec: number): string {
  const log = t.logPath.replaceAll("'", "'\\''");
  let cmd = `python3 - --ip ${t.host} --log '${log}' --interval ${intervalSec}`;
  if (t.modelUrl) cmd += ` --model-url '${t.modelUrl}' --model-kind ${t.modelKind}`;
  return cmd;
}

function defaultWorkerSpawner(intervalSec: number): WorkerSpawner {
  return (target) => {
    const args = [
      "-o",
      "BatchMode=yes",
      "-o",
      "ConnectTimeout=8",
      "-o",
      "ServerAliveInterval=15",
      "-o",
      "ServerAliveCountMax=4",
      "-o",
      "StrictHostKeyChecking=no",
      "-o",
      `UserKnownHostsFile=/dev/null`,
      "-i",
      expandTilde(target.keyPath),
      "-o",
      "IdentitiesOnly=yes",
      `${target.user}@${target.host}`,
      remotePython(target, intervalSec),
    ];
    const child = spawn(resolveExecutable("ssh"), args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    let lineCb: ((line: string) => void) | null = null;
    let exitCb: ((msg: string) => void) | null = null;
    let buf = "";
    let errTail = "";
    child.stdout?.on("data", (d: Buffer) => {
      buf += d.toString("utf8");
      let at = buf.indexOf("\n");
      while (at >= 0) {
        lineCb?.(buf.slice(0, at));
        buf = buf.slice(at + 1);
        at = buf.indexOf("\n");
      }
    });
    child.stderr?.on("data", (d: Buffer) => {
      errTail = `${errTail}${d.toString("utf8")}`.trim().slice(-400);
    });
    child.on("error", (e) => exitCb?.(e.message));
    child.on("close", () => {
      const last = errTail.split(/\r?\n/).filter(Boolean).pop() ?? "连接结束";
      exitCb?.(last);
    });
    try {
      child.stdin?.end(SSH_AGENT_SOURCE);
    } catch {
      /* stdin 已关 */
    }
    return {
      onLine: (cb) => {
        lineCb = cb;
      },
      onExit: (cb) => {
        exitCb = cb;
      },
      kill: () => {
        try {
          child.kill();
        } catch {
          /* 已经退出 */
        }
      },
    };
  };
}

export class SshMonitor {
  private readonly targets: MonitorTarget[];
  private readonly states = new Map<string, MonitorServerState>();
  private readonly workers = new Map<string, WorkerHandle>();
  private readonly retryTimers = new Map<string, NodeJS.Timeout>();
  private readonly spawner: WorkerSpawner;
  private readonly intervalSec: number;
  private readonly retryMs: number;
  private readonly onEvent?: (snap: MonitorSnapshot) => void;
  private started = false;

  constructor(opts: SshMonitorOpts = {}) {
    this.targets = opts.targets ?? defaultMonitorTargets();
    for (const t of this.targets) this.states.set(t.id, emptyState(t));
    this.intervalSec = (opts.intervalMs ?? 5000) / 1000;
    this.retryMs = opts.retryMs ?? 5000;
    this.spawner = opts.spawner ?? defaultWorkerSpawner(this.intervalSec);
    this.onEvent = opts.onEvent;
  }

  get running(): boolean {
    return this.started;
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    for (const t of this.targets) this.connect(t);
    this.emit();
  }

  stop(): void {
    this.started = false;
    for (const timer of this.retryTimers.values()) clearTimeout(timer);
    this.retryTimers.clear();
    for (const w of this.workers.values()) {
      try {
        w.kill();
      } catch {
        /* 已经退出 */
      }
    }
    this.workers.clear();
  }

  snapshot(): MonitorSnapshot {
    return {
      now: Date.now() / 1000,
      interval: this.intervalSec,
      servers: this.targets.map((t) => cloneState(this.states.get(t.id)!)),
    };
  }

  private connect(t: MonitorTarget): void {
    if (!this.started) return;
    const st = this.states.get(t.id)!;
    st.status = "connecting";
    st.err = "";
    let worker: WorkerHandle;
    try {
      worker = this.spawner(t);
    } catch (err) {
      this.markDown(t, (err as Error)?.message ?? String(err));
      return;
    }
    this.workers.set(t.id, worker);
    worker.onLine((line) => this.onLine(t, line));
    worker.onExit((msg) => this.onExit(t, msg));
  }

  private onLine(t: MonitorTarget, line: string): void {
    const s = line.trim();
    if (!s) return;
    let rec: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(s);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
      rec = parsed as Record<string, unknown>;
    } catch {
      return;
    }
    const st = this.states.get(t.id);
    if (!st || !this.started) return;
    ingestRecord(st, rec, Date.now() / 1000);
    this.emit();
  }

  private onExit(t: MonitorTarget, msg: string): void {
    this.workers.delete(t.id);
    if (!this.started) return;
    this.markDown(t, msg.trim() ? msg : "连接结束");
  }

  private markDown(t: MonitorTarget, err: string): void {
    const st = this.states.get(t.id);
    if (st) {
      st.status = "down";
      st.err = err;
    }
    this.emit();
    this.scheduleRetry(t);
  }

  private scheduleRetry(t: MonitorTarget): void {
    if (!this.started) return;
    const prev = this.retryTimers.get(t.id);
    if (prev) clearTimeout(prev);
    const timer = setTimeout(() => {
      this.retryTimers.delete(t.id);
      if (this.started) this.connect(t);
    }, this.retryMs);
    timer.unref?.();
    this.retryTimers.set(t.id, timer);
  }

  private emit(): void {
    this.onEvent?.(this.snapshot());
  }
}
