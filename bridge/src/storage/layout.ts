/**
 * 状态目录里哪些子目录能换盘、换到了哪（D658）。
 *
 * **逻辑路径永远不变**：`<状态目录>/ctxlog` 一直是这个地址，实体搬走之后原位留一个目录链接。于是全仓库的
 * `statePath()`、历史会话里写死的附件路径、虚拟环境里的绝对路径、注册表里的自启项都不用改 ——
 * 实测这台机器上光是历史会话就有 221 份引用着它。
 *
 * **只搬大块数据**：口令、密钥、开关、锁这些小文件（合计约 1 MB）留在用户目录。一来它们本来就该待在
 * 只有本人能读的地方；二来桌面版窗口（`webview2/`）和考勤记录器（`workclock/`）常驻着占用自己那个目录，
 * 整个状态目录根本改不了名。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readJsonChecked, stateDir, stateDirIsDefault, writeJson } from "../paths.ts";
import type { StorageGroup, StorageResult } from "./protocol.ts";
import { isInside, placementOf, samePath, type TreeSize } from "./tree.ts";

type RootId = "bridge" | "peer";

/** 新位置里的标记文件：有它才是我们建的（内容见 `prepare.ts`）。 */
export const MARKER = ".pi-web-client.json";

/** 桥状态目录下会长大的子目录。新加一个顶层目录时必须归类（`storage-layout-unit` 会拦）。 */
export const BRIDGE_BULK: Readonly<Record<string, StorageGroup>> = {
  e2e: "e2e",
  "e2e-artifacts": "e2e",
  "e2e-batches": "e2e",
  "e2e-runs": "e2e",
  runtimes: "e2e",
  ctxlog: "context",
  logs: "context",
  filesearch: "index",
  artifacts: "files",
  "browser-evidence": "files",
  "bug-reports": "files",
  exports: "files",
  handoff: "files",
  review: "files",
  "slides-pdf": "files",
  translate: "files",
  trash: "files",
  uploads: "files",
  learning: "notes",
  notes: "notes",
  market: "market",
  peer: "peer",
};

/** 留在用户目录的：带密钥的、常驻进程占着的、控制用的小文件。 */
export const BRIDGE_KEEP: readonly string[] = [
  "allow",
  "attendance",
  "context",
  "ext",
  "failures",
  "github",
  "host",
  "jira",
  "launch",
  "lessons",
  "locks",
  "loopback",
  "mail",
  "market-git",
  "meal",
  "profiles",
  "rms",
  "rules",
  "scratch",
  "ssh",
  "updates",
  "webview2",
  "workclock",
  "workflow",
];

/** 内网通状态目录下的子目录全部能搬；身份、通讯录这些在顶层文件里，留在原处。 */
export const PEER_BULK: readonly string[] = [
  "avatars",
  "billiards",
  "game",
  "history",
  "inbox",
  "logs",
  "market",
  "out",
  "stickers",
  "tk27-cache",
];

export interface StorageRoot {
  id: RootId;
  /** 逻辑位置（永远不变）。 */
  home: string;
  dirs: readonly string[];
}

/**
 * 内网通的状态目录；不归这份桥管就返回 `null`。
 *
 * 换了 `PI_WEB_STATE` 却没换 `PI_PEER_STATE` 的，是测试或第二实例：`~/.pi-peer` 那时是用户真实的那份，
 * 不许碰（和 `e2e/mcp.ts` 不写真实 `mcp.json` 是同一条规矩）。
 */
export function peerHome(env: NodeJS.ProcessEnv = process.env, isDefault = stateDirIsDefault()): string | null {
  if (env.PI_PEER === "0") return null;
  if (env.PI_PEER_STATE) return path.resolve(env.PI_PEER_STATE);
  return isDefault ? path.join(os.homedir(), ".pi-peer") : null;
}

export function storageRoots(): StorageRoot[] {
  const roots: StorageRoot[] = [{ id: "bridge", home: stateDir(), dirs: Object.keys(BRIDGE_BULK) }];
  const peer = peerHome();
  if (peer && fs.existsSync(peer)) roots.push({ id: "peer", home: peer, dirs: PEER_BULK });
  return roots;
}

export function groupOf(root: RootId, dir: string): StorageGroup {
  return root === "peer" ? "peer" : BRIDGE_BULK[dir];
}

// ---------------------------------------------------------------- 盘上的记录

/** 一个目录要怎么搬。切换前整份落盘：断电之后靠它接着做，不靠重新推算（那时源目录可能已经改名了）。 */
export interface MoveJob {
  root: RootId;
  dir: string;
  /** 逻辑位置，切换后链接（或真目录）放在这。 */
  logical: string;
  /** 实体现在在哪；`null` = 还没有这个目录，只要在新位置建一个空的。 */
  from: string | null;
  /** 复制到哪。搬去别处时就是最终位置；搬回默认位置时是一个暂存目录（那时 `logical` 还被旧链接占着）。 */
  staging: string;
}

export interface MoveState {
  /** 一串数字（开始时刻），也用来给旧数据目录起名。 */
  id: string;
  target: string | null;
  phase: "copying" | "copied" | "switching";
  jobs: MoveJob[];
  startedAt: number;
  /** 复制那一遍数出来的总量，切换时的进度条拿它当分母（再数一遍就是白白多停几秒）。 */
  total: TreeSize;
  /** 搬家模式起过几次：一直起不完就放弃，别让服务永远起不来。 */
  attempts: number;
  aclOk: boolean;
}

export interface StorageRecord {
  base: string | null;
  /** 新位置的权限收紧没有（见 `prepare.ts`）。 */
  aclOk: boolean | null;
  move: MoveState | null;
  /** 切换后留在原处的旧数据目录。只记路径，大小由统计那一步去数。 */
  old: string[];
  /** 放弃时那块盘没接上、没删成的副本在哪些位置：以后再选中它，可以直接盖掉。 */
  dropped: string[];
  last: StorageResult | null;
}

const EMPTY: StorageRecord = { base: null, aclOk: null, move: null, old: [], dropped: [], last: null };

/** 记录放在状态目录顶层：它决定去哪找数据，自己当然不能搬。 */
export function recordFile(): string {
  return path.join(stateDir(), "storage.json");
}

export function readRecord(): StorageRecord {
  const got = readJsonChecked<Partial<StorageRecord>>(recordFile(), {});
  // 读坏了不能当「没搬过」：那会在默认位置长出一套空目录，看起来像数据全丢了。
  if (!got.ok) throw new Error(`存储位置的记录读不出来（${recordFile()}）：${got.error ?? "未知错误"}`);
  return { ...EMPTY, ...got.value };
}

export function writeRecord(record: StorageRecord): void {
  writeJson(recordFile(), record);
}

export function updateRecord(patch: Partial<StorageRecord>): StorageRecord {
  const next = { ...readRecord(), ...patch };
  writeRecord(next);
  return next;
}

// ---------------------------------------------------------------- 算出要做什么

/** 新位置里，某个目录的实体放在哪。桥和内网通各占一层，两边都有 `logs` / `market`。 */
export function bulkPath(base: string, root: RootId, dir: string): string {
  return path.join(base, root, dir);
}

/** 列出搬去 `target`（`null` = 默认位置）要动的目录；已经在那儿的不列。 */
export function planJobs(target: string | null, roots: StorageRoot[] = storageRoots()): MoveJob[] {
  const jobs: MoveJob[] = [];
  for (const root of roots) {
    for (const dir of root.dirs) {
      const logical = path.join(root.home, dir);
      const now = placementOf(logical);
      const goal = target ? bulkPath(target, root.id, dir) : logical;
      if (now.kind === "link" ? samePath(now.to, goal) : now.kind === "dir" && !target) continue;
      // 搬回默认位置、又从来没有过这个目录：什么都不用做，用到时自然会建。
      if (now.kind === "none" && !target) continue;
      jobs.push({
        root: root.id,
        dir,
        logical,
        from: now.kind === "link" ? now.to : now.kind === "dir" ? logical : null,
        staging: target ? goal : path.join(root.home, ".incoming", dir),
      });
    }
  }
  return jobs;
}

/** 有没有目录的实体正放在 `base` 里（那就是活的数据，不是副本）。 */
export function livesIn(base: string, roots: StorageRoot[] = storageRoots()): boolean {
  return roots.some((root) =>
    root.dirs.some((dir) => {
      const now = placementOf(path.join(root.home, dir));
      return now.kind === "link" && isInside(now.to, base);
    }),
  );
}

/** 位置已经换了、实体却还留在上一个位置的目录（切换时被占用）。 */
export function strayDirs(base: string | null, roots: StorageRoot[] = storageRoots()): string[] {
  // 搬回默认位置之后，只认指向我们自己那个数据目录的链接：用户自己用 mklink 挪走的不是「没搬过去」。
  const ours = (from: string): boolean => fs.existsSync(path.join(path.dirname(path.dirname(from)), MARKER));
  return planJobs(base, roots)
    .filter((job) => job.from !== null && (base !== null || ours(job.from)))
    .map((job) => job.dir);
}

/** 链接还在、那一头却没了的目录：数据盘没挂上。 */
export function deadLinks(roots: StorageRoot[] = storageRoots()): { logical: string; to: string }[] {
  const dead: { logical: string; to: string }[] = [];
  for (const root of roots) {
    for (const dir of root.dirs) {
      const logical = path.join(root.home, dir);
      const now = placementOf(logical);
      if (now.kind === "link" && !now.alive) dead.push({ logical, to: now.to });
    }
  }
  return dead;
}
