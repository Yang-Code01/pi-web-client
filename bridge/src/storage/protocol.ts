/**
 * 「存储位置」的协议：桥算、页面画，两边读同一份（D658）。
 *
 * 只有类型与常量，没有任何 node 依赖 —— 页面直接 import 这个文件（见 `eslint.config.mjs` 的 SHARED_BRIDGE）。
 */

/** 占用明细按用途归类，页面据此给名字；一个目录只属于一类。 */
export const STORAGE_GROUPS = ["e2e", "context", "index", "files", "notes", "market", "peer"] as const;
export type StorageGroup = (typeof STORAGE_GROUPS)[number];

/**
 * 搬家走到哪一步。
 *
 * - `idle`        没在搬
 * - `copying`     联机复制中，会话照常用
 * - `interrupted` 复制到一半桥重启了 / 出错了：副本留着，继续时只补差量
 * - `copied`      副本齐了，等用户挑时间切换
 * - `switching`   停机切换中（这时答话的是搬家模式的脑，不是平常那个）
 * - `purging`     正在删旧数据
 */
export type StoragePhase = "idle" | "copying" | "interrupted" | "copied" | "switching" | "purging";

export interface StorageProgress {
  /** 切换时的小步骤：等进程退出 / 补差量；复制与删除没有这一层。 */
  step?: "stopping" | "syncing";
  bytes: number;
  totalBytes: number;
  files: number;
  totalFiles: number;
  /** 正在处理的目录名（逻辑名，如 `ctxlog`）。 */
  current: string;
  startedAt: number;
}

export interface StorageUsage {
  at: number;
  bytes: number;
  files: number;
  groups: { group: StorageGroup; bytes: number; files: number }[];
}

/** 出错时给页面的一句话：`code` 用来翻译，`error` 是认不出 code 时的中文兜底。 */
export interface StorageFailure {
  code: string;
  error: string;
  params?: Record<string, string | number>;
}

/** 一次切换的结果。`stuck` 是没搬过去的目录：多半是还有程序开着里面的文件。 */
export interface StorageResult {
  at: number;
  /** 搬去了哪；`null` = 搬回默认位置。 */
  target: string | null;
  moved: number;
  stuck: { dir: string; code: string }[];
  /** 整件事没做成时的原因。 */
  failure?: StorageFailure;
}

export interface StorageSnapshot {
  /** 桥这边的现在。算用时要拿它减 `startedAt`：手机的时钟和桥不一定一致。 */
  now: number;
  phase: StoragePhase;
  /** 桥的状态目录：设置与口令永远在这，也是大块数据的默认位置。 */
  home: string;
  /** 大块数据现在的位置；`null` = 默认位置。 */
  base: string | null;
  /** 正在搬去 / 准备搬去哪；`null` = 搬回默认位置；没在搬时不给。 */
  target?: string | null;
  progress: StorageProgress | null;
  /** 复制 / 删除这一步失败的原因。 */
  failure: StorageFailure | null;
  /** 还没统计完时是 `null`（`measuring` 为真）。 */
  usage: StorageUsage | null;
  measuring: boolean;
  /** 大块数据所在那块盘的剩余空间；问不到就是 `null`。 */
  free: number | null;
  /** 切换后留在原处的旧数据，等用户点删除；`bytes` 是 `null` = 还没统计完，0 = 那块盘读不到（或里面是空的）。 */
  old: { bytes: number | null; paths: string[] } | null;
  /** 位置已经换了、却还有目录留在上一个位置（被占用没搬成）；搬回默认位置时也可能有。 */
  stray: string[];
  last: StorageResult | null;
  /** 切换会打断的东西，确认框里要说清。 */
  busy: { running: number; e2e: number };
  /** 切换后服务会不会自己起来（没有壳的老模式不会）。 */
  respawn: boolean;
  /** 新位置的权限收紧没有；`false` = 那块盘不支持权限（exFAT / FAT），同一台电脑的其他账号读得到。 */
  aclOk: boolean | null;
}

/** 选目录时的预检：会放在哪、够不够。 */
export interface StorageCheck {
  base: string;
  needBytes: number | null;
  free: number;
}
