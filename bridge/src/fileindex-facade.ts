import {
  FileIndex as TsFileIndex,
  autoScanOnBoot,
  defaultRoots,
  escapeLike,
  normalizeSort,
  volumeOf,
  type FileRow,
  type IndexState,
  type IndexStatus,
  type QueryOptions,
  type QueryResult,
  type SortDir,
  type SortKey,
  type VolumeInfo,
} from "./fileindex.ts";
import { RustSidecar, clampWorkers, resolveSidecarBinary, v2DbPath, type SidecarResponse } from "./fileindex-rust.ts";

export { autoScanOnBoot, defaultRoots, escapeLike, normalizeSort, volumeOf };
export type { FileRow, IndexState, IndexStatus, QueryOptions, QueryResult, SortDir, SortKey, VolumeInfo };

interface RestoreState {
  enabled: Set<string> | null;
  state: IndexState;
}

function cloneStatus(status: IndexStatus): IndexStatus {
  return {
    ...status,
    volumes: status.volumes.map((volume) => ({ ...volume })),
    dirBackfill: status.dirBackfill ? { ...status.dirBackfill } : null,
  };
}

function emptyResult(): QueryResult {
  return { rows: [], ms: 0, truncated: false };
}

function enabledSet(status: IndexStatus): Set<string> {
  return new Set(status.volumes.filter((volume) => volume.enabled).map((volume) => volume.id));
}

function withFallbackReason(status: IndexStatus, reason: string): IndexStatus {
  const note = `Rust 索引不可用，已回退 TS：${reason}`;
  return {
    ...status,
    message: status.message ? `${status.message}；${note}` : note,
  };
}

function initialStatus(roots: string[]): IndexStatus {
  const ids = new Set(roots.map(volumeOf));
  return {
    state: "off",
    indexed: 0,
    scanned: 0,
    currentPath: "",
    volumes: [...ids].map((id) => ({ id, count: 0, enabled: true })),
    dbBytes: 0,
    lastScanAt: 0,
    message: "",
    dirBackfill: null,
  };
}

/**
 * 文件索引的统一入口（#1072）：
 * - 默认优先调用 Rust sidecar（v2 库，独立进程）；
 * - sidecar 缺二进制 / 校验失败 / 启动失败时自动回退旧 TS 实现，原 `filesearch.db` 继续可用；
 * - 运行时首次崩溃自动重启一次，再崩或重启失败就整体回退 TS 并推送 status.message。
 */
export class FileIndex {
  private readonly dbFile: string;
  private readonly roots: string[];
  private readonly log: (line: string) => void;
  private mode: "none" | "ts" | "rust" = "none";
  private ts: TsFileIndex | null = null;
  private sidecar: RustSidecar | null = null;
  private statusValue: IndexStatus;
  private readonly listeners = new Set<(status: IndexStatus) => void>();
  private enabledIds: Set<string> | null = null;
  private fallbackReason: string | null = null;
  private restartUsed = false;
  private recovery: Promise<void> | null = null;
  private opened = false;
  private closed = false;

  constructor(opts: { dbFile: string; roots?: string[]; log?: (line: string) => void }) {
    this.dbFile = opts.dbFile;
    this.roots = opts.roots ?? defaultRoots();
    this.log =
      opts.log ??
      (() => {
        // 默认静默
      });
    this.statusValue = initialStatus(this.roots);
  }

  async open(): Promise<void> {
    if (this.opened || this.closed) return;
    this.opened = true;
    const flag = (process.env.PI_WEB_FILEINDEX ?? "").trim();
    const impl = (process.env.PI_WEB_FILEINDEX_IMPL ?? "").trim().toLowerCase();
    if (flag === "0" || impl === "ts") {
      await this.openTs(null, null, false);
      return;
    }
    try {
      await this.launchRust(false);
    } catch (error) {
      if (this.closed) return;
      const reason = error instanceof Error ? error.message : String(error);
      this.log(`fileindex-rust: ${reason}；回退 TS`);
      await this.openTs(reason, null, false);
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    const sidecar = this.sidecar;
    this.sidecar = null;
    if (sidecar) sidecar.close();
    const ts = this.ts;
    this.ts = null;
    if (ts) ts.close();
    this.mode = "none";
    this.listeners.clear();
  }

  onChange(fn: (status: IndexStatus) => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  status(): IndexStatus {
    return cloneStatus(this.statusValue);
  }

  start(): void {
    if (this.mode === "ts" && this.ts) {
      this.ts.start();
      return;
    }
    if (
      this.deferIfRecovering(() => {
        this.start();
      })
    )
      return;
    const sidecar = this.sidecar;
    if (this.mode !== "rust" || !sidecar) return;
    const state = this.statusValue.state;
    if (state === "scanning" || state === "paused" || state === "error") return;
    this.emitStatus({ ...this.statusValue, state: "scanning", message: "" });
    this.sendCommand(sidecar, "start");
  }

  pause(): void {
    if (this.mode === "ts" && this.ts) {
      this.ts.pause();
      return;
    }
    if (
      this.deferIfRecovering(() => {
        this.pause();
      })
    )
      return;
    const sidecar = this.sidecar;
    if (this.mode !== "rust" || !sidecar || this.statusValue.state !== "scanning") return;
    this.emitStatus({ ...this.statusValue, state: "paused" });
    this.sendCommand(sidecar, "pause");
  }

  resume(): void {
    if (this.mode === "ts" && this.ts) {
      this.ts.resume();
      return;
    }
    if (
      this.deferIfRecovering(() => {
        this.resume();
      })
    )
      return;
    const sidecar = this.sidecar;
    if (this.mode !== "rust" || !sidecar || this.statusValue.state !== "paused") return;
    this.emitStatus({ ...this.statusValue, state: "scanning" });
    this.sendCommand(sidecar, "resume");
  }

  setVolumes(ids: string[]): void {
    const known = new Set(this.roots.map(volumeOf));
    const filtered = [...new Set(ids.filter((id) => known.has(id)))];
    this.enabledIds = new Set(filtered);
    const ts = this.ts;
    if (this.mode === "ts" && ts) {
      ts.setVolumes(filtered);
      return;
    }
    if (
      this.deferIfRecovering(() => {
        this.setVolumes(ids);
      })
    )
      return;
    const sidecar = this.sidecar;
    if (this.mode !== "rust" || !sidecar) return;
    const enabled = new Set(filtered);
    this.emitStatus({
      ...this.statusValue,
      volumes: this.statusValue.volumes.map((volume) => ({ ...volume, enabled: enabled.has(volume.id) })),
    });
    this.sendCommand(sidecar, "volumes", { volumes: filtered });
  }

  async query(rawq: string, opts: QueryOptions = {}): Promise<QueryResult> {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      if (this.closed) return emptyResult();
      if (this.recovery) {
        await this.recovery;
        continue;
      }
      if (this.mode === "ts" && this.ts) return this.ts.query(rawq, opts);
      const sidecar = this.sidecar;
      if (this.mode !== "rust" || !sidecar) return emptyResult();
      try {
        return await this.queryRust(sidecar, rawq, opts);
      } catch (error) {
        if (this.closed) return emptyResult();
        if (this.recovery) continue;
        if (this.sidecar !== sidecar) continue;
        await new Promise<void>((resolve) => {
          setImmediate(resolve);
        });
        if (this.recovery) continue;
        if (this.sidecar !== sidecar) continue;
        throw error;
      }
    }
    return emptyResult();
  }

  private async launchRust(publishReady: boolean): Promise<void> {
    const binary = resolveSidecarBinary(process.env);
    const workers = clampWorkers(process.env.PI_WEB_FILEINDEX_WORKERS);
    const verbose = (process.env.PI_WEB_FILEINDEX_VERBOSE ?? "").trim() === "1";
    const sidecar = new RustSidecar({
      command: binary.command,
      dbPath: v2DbPath(this.dbFile),
      roots: this.roots,
      workers,
      verbose,
      log: this.log,
    });
    try {
      const ready = await sidecar.start();
      if (ready.status.state === "error") throw new Error(ready.status.message || "sidecar 状态为 error");
      if (this.closed) {
        sidecar.close();
        return;
      }
      this.sidecar = sidecar;
      this.mode = "rust";
      this.fallbackReason = null;
      this.enabledIds = enabledSet(ready.status);
      this.statusValue = cloneStatus(ready.status);
      sidecar.onStatus((status) => {
        this.onRustStatus(sidecar, status);
      });
      sidecar.onExit((reason) => {
        this.onRustExit(sidecar, reason);
      });
      if (publishReady) this.emitStatus(ready.status);
    } catch (error) {
      sidecar.destroy();
      throw error;
    }
  }

  private async openTs(reason: string | null, restore: RestoreState | null, publishInitial: boolean): Promise<void> {
    const ts = new TsFileIndex({ dbFile: this.dbFile, roots: this.roots, log: this.log });
    this.fallbackReason = reason;
    this.ts = ts;
    this.mode = "ts";
    ts.onChange((status) => {
      if (this.closed || this.ts !== ts) return;
      this.emitStatus(this.decorateTs(status));
    });
    await ts.open();
    if (this.closed) {
      this.ts = null;
      this.mode = "none";
      ts.close();
      return;
    }
    if (restore?.enabled) ts.setVolumes([...restore.enabled]);
    this.applyTsRestoreState(ts, restore?.state ?? null);
    if (publishInitial) this.emitStatus(this.decorateTs(ts.status()));
    else this.statusValue = this.decorateTs(ts.status());
  }

  private applyTsRestoreState(ts: TsFileIndex, state: IndexState | null): void {
    if (state === "scanning") ts.start();
    else if (state === "paused") {
      ts.start();
      ts.pause();
    }
  }

  private decorateTs(status: IndexStatus): IndexStatus {
    const copy = cloneStatus(status);
    return this.fallbackReason ? withFallbackReason(copy, this.fallbackReason) : copy;
  }

  private onRustStatus(sidecar: RustSidecar, status: IndexStatus): void {
    if (this.closed || this.sidecar !== sidecar) return;
    this.enabledIds = enabledSet(status);
    this.emitStatus(status);
  }

  private onRustExit(sidecar: RustSidecar, reason: string): void {
    if (this.closed || this.sidecar !== sidecar) return;
    this.sidecar = null;
    const previousState = this.statusValue.state;
    const firstCrash = !this.restartUsed;
    if (firstCrash) this.restartUsed = true;
    this.log(`fileindex-rust: ${reason}`);
    const task = firstCrash
      ? this.restartAfterExit(reason, previousState)
      : this.fallbackToTs(`Rust 索引再次意外退出：${reason}`, { enabled: this.enabledIds, state: previousState });
    this.recovery = task;
    void task.then(
      () => {
        if (this.recovery === task) this.recovery = null;
      },
      (error: unknown) => {
        if (this.recovery === task) this.recovery = null;
        this.log(`fileindex-rust: 恢复失败：${error instanceof Error ? error.message : String(error)}`);
      },
    );
  }

  private async restartAfterExit(reason: string, previousState: IndexState): Promise<void> {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 250);
    });
    if (this.closed) return;
    try {
      await this.launchRust(true);
    } catch (error) {
      if (this.closed) return;
      const message = error instanceof Error ? error.message : String(error);
      await this.fallbackToTs(`Rust 索引重启失败：${message}`, {
        enabled: this.enabledIds,
        state: previousState,
      });
      return;
    }
    if (!this.closed) this.log(`fileindex-rust: 已重启（${reason}）`);
  }

  private async fallbackToTs(reason: string, restore: RestoreState): Promise<void> {
    if (this.closed) return;
    this.log(`fileindex-rust: ${reason}；回退 TS`);
    await this.openTs(reason, restore, true);
  }

  private deferIfRecovering(action: () => void): boolean {
    const recovery = this.recovery;
    if (!recovery) return false;
    void recovery.then(
      () => {
        if (!this.closed) action();
      },
      () => {
        // 恢复失败已由恢复任务自己记日志
      },
    );
    return true;
  }

  private sendCommand(sidecar: RustSidecar, command: string, extra: Record<string, unknown> = {}): void {
    void sidecar.request(command, extra).then(
      (response: SidecarResponse) => {
        if (this.closed || this.sidecar !== sidecar) return;
        if (!response.status) return;
        this.enabledIds = enabledSet(response.status);
        this.emitStatus(response.status);
      },
      (error: unknown) => {
        if (this.closed || this.sidecar !== sidecar) return;
        this.log(`fileindex-rust: ${command} 失败：${error instanceof Error ? error.message : String(error)}`);
      },
    );
  }

  private async queryRust(sidecar: RustSidecar, rawq: string, opts: QueryOptions): Promise<QueryResult> {
    const { col, dir } = normalizeSort(opts.sort, opts.dir);
    const extra: Record<string, unknown> = { q: rawq, sort: col, dir };
    if (Array.isArray(opts.volumes)) extra.volumes = opts.volumes;
    if (typeof opts.offset === "number" && Number.isFinite(opts.offset)) extra.offset = opts.offset;
    if (typeof opts.limit === "number" && Number.isFinite(opts.limit)) extra.limit = opts.limit;
    const response = await sidecar.request("query", extra);
    if (!response.result) throw new Error("sidecar 查询响应缺少 result");
    return response.result;
  }

  private emitStatus(status: IndexStatus): void {
    this.statusValue = cloneStatus(status);
    const snapshot = cloneStatus(status);
    for (const listener of this.listeners) {
      try {
        listener(snapshot);
      } catch {
        // 监听器自己的问题，不影响索引
      }
    }
  }
}
