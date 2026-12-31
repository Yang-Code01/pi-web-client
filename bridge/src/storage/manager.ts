/**
 * 平常那个脑里的「存储位置」管家（D658）：起子进程复制 / 删除 / 统计，记进度，给页面一份快照。
 *
 * 它从不自己切换目录 —— 切换要在「没有任何东西开着状态目录」时做，那是下一个脑开机时的事（`mover.ts`）。
 */
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { stateDir } from "../paths.ts";
import {
  deadLinks,
  groupOf,
  livesIn,
  planJobs,
  readRecord,
  storageRoots,
  strayDirs,
  updateRecord,
  type MoveJob,
  type StorageRecord,
} from "./layout.ts";
import {
  assertNoLeftover,
  checkTarget,
  freeBytes,
  prepareTarget,
  resolveTarget,
  retireTarget,
  StorageError,
  surelyGone,
  targetAlive,
} from "./prepare.ts";
import {
  STORAGE_GROUPS,
  type StorageCheck,
  type StorageFailure,
  type StoragePhase,
  type StorageProgress,
  type StorageSnapshot,
  type StorageUsage,
} from "./protocol.ts";
import { isInside, placementOf, samePath, type TreeSize } from "./tree.ts";
import type { Order, Report } from "./worker.ts";

/** 占用统计多久算旧：十几万个文件走一遍要好几秒，别每次打开设置都跑。 */
const USAGE_TTL_MS = 10 * 60_000;
const OLD_KEY = "old:";

export interface StorageBusy {
  running: number;
  e2e: number;
}

export interface StorageDeps {
  log: (line: string) => void;
  busy: () => StorageBusy;
  /** 切换后有没有人把脑再拉起来（有壳才有）。 */
  respawn: () => boolean;
  /** 正在热部署吗：那时会同时有两个脑，不能切。 */
  deploying: () => boolean;
}

function busyError(): StorageError {
  return new StorageError("storage_busy", "上一步还没做完");
}

export class StorageManager {
  private readonly deps: StorageDeps;
  private child: { cmd: Order["cmd"]; proc: ChildProcess } | null = null;
  private progress: StorageProgress | null = null;
  private failure: StorageFailure | null = null;
  private sizes = new Map<string, TreeSize>();
  private sizedAt = 0;

  constructor(deps: StorageDeps) {
    this.deps = deps;
  }

  // -------------------------------------------------------------- 快照

  private phase(record: StorageRecord): StoragePhase {
    if (this.child?.cmd === "remove") return "purging";
    if (record.move?.phase === "switching") return "switching";
    if (this.child?.cmd === "copy") return "copying";
    if (record.move) return record.move.phase === "copied" ? "copied" : "interrupted";
    return "idle";
  }

  private usage(): StorageUsage | null {
    if (!this.sizedAt) return null;
    const groups = STORAGE_GROUPS.map((group) => ({ group, bytes: 0, files: 0 }));
    const sum: StorageUsage = { at: this.sizedAt, bytes: 0, files: 0, groups };
    for (const root of storageRoots()) {
      for (const dir of root.dirs) {
        const size = this.sizes.get(`${root.id}/${dir}`);
        const row = groups.find((one) => one.group === groupOf(root.id, dir));
        if (!size || !row) continue;
        row.bytes += size.bytes;
        row.files += size.files;
        sum.bytes += size.bytes;
        sum.files += size.files;
      }
    }
    sum.groups = groups.filter((row) => row.bytes > 0).sort((a, b) => b.bytes - a.bytes);
    return sum;
  }

  snapshot(): StorageSnapshot {
    const record = readRecord();
    if (!this.child && Date.now() - this.sizedAt > USAGE_TTL_MS) this.measure(record);
    const old = record.old.length
      ? {
          bytes: this.sizedAt
            ? record.old.reduce((sum, dir) => sum + (this.sizes.get(OLD_KEY + dir)?.bytes ?? 0), 0)
            : null,
          paths: record.old,
        }
      : null;
    return {
      now: Date.now(),
      phase: this.phase(record),
      home: stateDir(),
      base: record.base,
      ...(record.move ? { target: record.move.target } : {}),
      progress: this.child?.cmd === "measure" ? null : this.progress,
      failure: this.failure,
      usage: this.usage(),
      measuring: this.child?.cmd === "measure",
      free: freeBytes(record.base ?? stateDir()),
      old,
      stray: strayDirs(record.base),
      last: record.last,
      busy: this.deps.busy(),
      respawn: this.deps.respawn(),
      aclOk: record.move ? record.move.aclOk : record.aclOk,
    };
  }

  // -------------------------------------------------------------- 子进程

  private run(order: Order, onReport: (msg: Report) => void, onDone: () => void): void {
    const file = path.join(import.meta.dirname, `worker${path.extname(import.meta.filename)}`);
    const flags = file.endsWith(".ts") ? ["--experimental-strip-types"] : [];
    const proc = spawn(process.execPath, [...flags, file], {
      cwd: path.dirname(process.execPath), // 别把 cwd 留在状态目录里：它自己会挡住切换
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    const mine = { cmd: order.cmd, proc };
    this.child = mine;
    let ended = false;
    let stderr = "";
    /** 只认当前这一个子进程：取消之后，旧的那个迟到的消息不能动新状态。 */
    const finish = (failure: StorageFailure | null): void => {
      if (ended) return;
      ended = true;
      if (this.child !== mine) return;
      this.child = null;
      if (!failure) return onDone();
      this.deps.log(`storage: ${order.cmd} 失败：${failure.code} ${failure.error}`);
      // 统计失败不值得打扰人，但要记「刚试过」，不然页面每次轮询都会再起一个子进程。
      if (order.cmd === "measure") this.sizedAt = Date.now();
      else this.failure = failure;
    };
    proc.stderr.on("data", (chunk: Buffer) => (stderr = (stderr + chunk.toString("utf8")).slice(-2000)));
    createInterface({ input: proc.stdout }).on("line", (line) => {
      if (this.child !== mine) return;
      const msg = JSON.parse(line) as Report;
      if (msg.t === "error") finish({ code: msg.code, error: msg.message, params: msg.params });
      else if (msg.t === "done") finish(null);
      else onReport(msg);
    });
    proc.on("error", (err) => finish({ code: "storage_worker", error: err.message, params: { why: err.message } }));
    proc.on("close", (code) => {
      const why = stderr.trim() || `exit ${code ?? "?"}`;
      finish({ code: "storage_worker", error: `子进程意外退出：${why}`, params: { why } });
    });
    proc.stdin.on("error", () => undefined); // 子进程起不来时写管道会 EPIPE；原因由上面的 error / close 报
    proc.stdin.write(`${JSON.stringify(order)}\n`);
  }

  private startProgress(): void {
    this.failure = null;
    this.progress = { bytes: 0, totalBytes: 0, files: 0, totalFiles: 0, current: "", startedAt: Date.now() };
  }

  private readonly track = (msg: Report): void => {
    if (!this.progress) return;
    if (msg.t === "total") this.progress = { ...this.progress, totalBytes: msg.bytes, totalFiles: msg.files };
    else if (msg.t === "progress")
      this.progress = { ...this.progress, bytes: msg.bytes, files: msg.files, current: msg.current };
  };

  private measure(record: StorageRecord): void {
    const items = storageRoots().flatMap((root) =>
      root.dirs.map((dir) => {
        const logical = path.join(root.home, dir);
        const at = placementOf(logical);
        return { key: `${root.id}/${dir}`, from: at.kind === "link" ? at.to : logical };
      }),
    );
    for (const dir of record.old) items.push({ key: OLD_KEY + dir, from: dir });
    const sizes = new Map<string, TreeSize>();
    this.run(
      { cmd: "measure", items },
      (msg) => {
        if (msg.t === "size") sizes.set(msg.key, { bytes: msg.bytes, files: msg.files });
      },
      () => {
        this.sizes = sizes;
        this.sizedAt = Date.now();
      },
    );
  }

  /** 正在统计的话停掉它：它只是给人看的数字，不能挡住真正要做的事。 */
  private takeSeat(): void {
    if (this.child && this.child.cmd !== "measure") throw busyError();
    this.stopChild();
  }

  private stopChild(): void {
    const old = this.child;
    this.child = null;
    old?.proc.kill();
  }

  // -------------------------------------------------------------- 动作

  check(input: string): StorageCheck {
    const got = checkTarget(input, this.usage()?.bytes ?? null);
    this.guardLeftover(readRecord(), got.base);
    return got;
  }

  /** 接着上一次的复制、或者补搬没过去的目录时，那边本来就有东西；别的情况一律当成要保住的数据。 */
  private guardLeftover(record: StorageRecord, target: string | null): void {
    const mine = [record.base, record.move?.target, ...record.dropped].some(
      (one) => one && target && samePath(one, target),
    );
    if (target && !mine) assertNoLeftover(target);
  }

  /** 能不能搬过去；能就返回要动的目录。只看不写。 */
  private plan(record: StorageRecord, target: string | null): MoveJob[] {
    const pending = record.move;
    if (pending?.phase === "switching") throw busyError();
    const same = (one: string | null): boolean => (one && target ? samePath(one, target) : one === target);
    if (pending && !same(pending.target))
      throw new StorageError("storage_pending", "先放弃上一次没做完的搬家，再换目标");
    const jobs = planJobs(target);
    const real = jobs.filter((job) => job.from);
    if (!real.length) throw new StorageError("storage_same", "数据已经在这个位置了");
    if (real.some((job) => isInside(job.staging, job.from ?? "")))
      throw new StorageError("storage_inside_home", "这就在现在的位置里面，换一个别的目录", { dir: stateDir() });
    if (deadLinks().length) throw new StorageError("storage_missing", "现在的数据盘读不到，先把它接好");
    return jobs;
  }

  /** 开始（或接着）复制。`null` = 搬回默认位置。 */
  start(input: string | null): void {
    const record = readRecord();
    const target = input === null ? null : resolveTarget(input);
    const jobs = this.plan(record, target);
    this.guardLeftover(record, target);
    this.takeSeat();
    updateRecord({
      move: {
        id: record.move?.id ?? String(Date.now()),
        target,
        phase: "copying",
        jobs,
        startedAt: Date.now(),
        total: { bytes: 0, files: 0 },
        attempts: 0,
        aclOk: target === null || prepareTarget(target),
      },
      dropped: record.dropped.filter((dir) => target === null || !samePath(dir, target)),
    });
    this.deps.log(`storage: 开始复制到 ${target ?? "默认位置"}`);
    this.startProgress();
    this.run({ cmd: "copy", items: copyItems(jobs) }, this.track, () => {
      const now = readRecord();
      const total = { bytes: this.progress?.totalBytes ?? 0, files: this.progress?.totalFiles ?? 0 };
      if (now.move) updateRecord({ move: { ...now.move, phase: "copied", total } });
      this.deps.log("storage: 复制好了，等切换");
    });
  }

  /** 放弃这次搬家：停掉复制，把副本删掉。已经切过去的目录不动。 */
  cancel(): void {
    const record = readRecord();
    const move = record.move;
    if (!move || move.phase === "switching" || this.child?.cmd === "remove") throw busyError();
    this.stopChild();
    // 逻辑位置正指着的那份是活的数据（上一次切过去的），绝不能当副本删。
    const copies = move.jobs.filter((job) => {
      const now = placementOf(job.logical);
      return !(now.kind === "link" && samePath(now.to, job.staging)) && placementOf(job.staging).kind === "dir";
    });
    // 删完才销记录：删到一半失败 / 换脑时，页面上还是「停在半路」，能再点一次放弃，或者接着复制。
    updateRecord({ move: { ...move, phase: "copying" } });
    this.startProgress();
    const items = copies.map((job) => ({ key: job.dir, from: job.staging }));
    this.run({ cmd: "remove", items }, this.track, () => {
      const { target } = move;
      // 那块盘没接上：副本还在上面。记下来，等它回来再选同一个位置时，不会被当成「以前搬过去的数据」拦住。
      const kept = target !== null && !targetAlive(target) && !livesIn(target);
      updateRecord({ move: null, ...(kept ? { dropped: [...readRecord().dropped, target] } : {}) });
      if (move.target && !samePath(move.target, readRecord().base ?? "")) retireTarget(move.target);
    });
  }

  /** 记下「下一个脑开机先搬家」。真正停下来是调用方的事。 */
  requestSwitch(): void {
    const record = readRecord();
    if (record.move?.phase !== "copied" || this.child?.cmd === "remove") throw busyError();
    if (this.deps.deploying()) throw new StorageError("storage_deploying", "正在热部署，等它结束再切换");
    if (this.deps.busy().e2e) throw new StorageError("storage_e2e_busy", "有回归用例正在跑，等它跑完再切换");
    this.stopChild();
    // 重新列一遍：复制那几分钟里可能新长出了目录。
    const jobs = planJobs(record.move.target);
    updateRecord({ move: { ...record.move, jobs, phase: "switching", attempts: 0 } });
    this.deps.log("storage: 停下来切换");
  }

  purge(): void {
    const record = readRecord();
    if (!record.old.length || record.move) throw busyError();
    if (deadLinks().length) throw new StorageError("storage_missing", "新位置现在读不到，旧数据先别删");
    // 记录是个能手改的 JSON：只删我们自己起的那种名字，写坏了也不会删错别的目录。
    const olds = record.old.filter((dir) => /^\.old-\d+$/.test(path.basename(dir)));
    // 换过两次盘的话，旧数据可能在一块没接上的盘上：删得到的先删，删不到的留着记录。
    const absent = olds.filter((dir) => !fs.existsSync(dir) && !surelyGone(dir));
    if (olds.length && absent.length === olds.length)
      throw new StorageError("storage_old_missing", `旧数据所在的盘读不到，接好再删：${absent[0]}`, { dir: absent[0] });
    this.takeSeat();
    this.startProgress();
    this.run({ cmd: "remove", items: olds.map((dir) => ({ key: path.basename(dir), from: dir })) }, this.track, () => {
      const left = olds.filter((dir) => !surelyGone(dir)); // 删的途中盘被拔了，也会走到这里
      updateRecord({ old: left });
      this.sizedAt = 0;
      if (left.length) {
        const error = `旧数据所在的盘读不到，接好再删：${left[0]}`;
        this.failure = { code: "storage_old_missing", error, params: { dir: left[0] } };
      }
      // `<上一个位置>/bridge/.old-…`：那块盘上的都删完了，把空壳也收掉。
      for (const dir of olds)
        if (!samePath(path.dirname(path.dirname(dir)), readRecord().base ?? ""))
          retireTarget(path.dirname(path.dirname(dir)));
      this.deps.log("storage: 旧数据删完了");
    });
  }

  dispose(): void {
    this.stopChild();
  }
}

function copyItems(jobs: MoveJob[]): Order["items"] {
  return jobs.flatMap((job) => (job.from ? [{ key: job.dir, from: job.from, to: job.staging }] : []));
}
