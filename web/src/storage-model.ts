/** 「存储位置」页的纯计算：百分比、剩余时间、报错文案。不碰 DOM，单测直接喂快照。 */
import type { StorageGroup, StorageProgress, StorageSnapshot } from "../../bridge/src/storage/protocol.ts";
import { formatBytes } from "./bytes.ts";
import { errText, tr } from "./i18n/index.ts";

/** 0–100。总量还没数出来时是 `null`（进度条走「不知道多久」的样子）。 */
export function percentOf(progress: StorageProgress | null): number | null {
  if (!progress?.totalBytes) return null;
  return Math.min(100, Math.floor((progress.bytes / progress.totalBytes) * 100));
}

/**
 * 大约还要几秒；太早说不准就回 `null`。`now` 要用快照里桥给的那个，不能用浏览器自己的时钟。
 *
 * 字节和文件数两条进度取慢的那条：几 GB 的索引库一下就过去了，拖时间的是后面那几万个小文件，
 * 只看字节会一路报「马上就好」。
 */
export function secondsLeft(progress: StorageProgress | null, now: number): number | null {
  if (!progress?.totalBytes || !progress.totalFiles) return null;
  const spent = (now - progress.startedAt) / 1000;
  const done = Math.min(progress.bytes / progress.totalBytes, progress.files / progress.totalFiles);
  if (spent < 3 || done < 0.02) return null;
  return Math.max(0, Math.round((spent / done) * (1 - done)));
}

export function leftText(seconds: number | null): string {
  if (seconds === null) return "";
  if (seconds < 60) return tr("不到 1 分钟");
  return tr("大约还要 {p1} 分钟", { p1: Math.ceil(seconds / 60) });
}

export function groupName(group: StorageGroup): string {
  switch (group) {
    case "e2e":
      return tr("回归用例与运行环境");
    case "context":
      return tr("上下文与运行日志");
    case "index":
      return tr("全盘文件索引");
    case "files":
      return tr("产物、附件与评审记录");
    case "notes":
      return tr("笔记与学习台");
    case "market":
      return tr("市场索引");
    case "peer":
      return tr("内网通收件箱与聊天记录");
  }
}

/** 路径所在的盘：Windows 是 `C:`，别的平台没有盘符，直接给路径。 */
export function diskOf(path: string): string {
  return /^[A-Za-z]:/.exec(path)?.[0].toUpperCase() ?? path;
}

interface Failure {
  code?: string;
  error?: string;
  message?: string;
  params?: Record<string, string | number>;
}

/** 桥的报错 → 人话。空间不够那条带的是原始字节数，要先换成 GB 再说。 */
export function storageError(err: unknown): string {
  const e = (err ?? {}) as Failure;
  if (e.code === "storage_no_space" && e.params) {
    return tr("空间不够：要 {p1}，那块盘只剩 {p2}（还得留 1 GB 余量）", {
      p1: formatBytes(Number(e.params.need)),
      p2: formatBytes(Number(e.params.free)),
    });
  }
  return errText(err);
}

/** 旧数据那一行的标题。盘没接上时量不出大小，就不写，别一直说「正在统计」。 */
export function oldTitle(bytes: number | null): string {
  if (bytes === null) return tr("旧数据还没删：{p1}", { p1: tr("正在统计…") });
  return bytes ? tr("旧数据还没删：{p1}", { p1: formatBytes(bytes) }) : tr("旧数据还没删");
}

/** 上次切换一个目录都没切成时，说清楚是谁挡着；没有这回事就是空串。 */
export function switchFailure(last: StorageSnapshot["last"]): string {
  if (!last || last.moved) return "";
  if (last.failure) return tr("上次没切成：{p1}", { p1: storageError(last.failure) });
  if (!last.stuck.length) return "";
  return tr("上次没切成：{p1} 正被别的程序占着。关掉占用它的程序再试。", {
    p1: last.stuck.map((one) => one.dir).join(", "),
  });
}

/** 正忙着：要接着轮询进度。 */
export function isBusy(snap: StorageSnapshot): boolean {
  return snap.measuring || snap.phase === "copying" || snap.phase === "switching" || snap.phase === "purging";
}

/**
 * 只有这些变了才整块重画；进度数字原地改。
 *
 * 轮询一秒一次以上，每次都重建节点的话，按钮的悬停和焦点会一直闪、点一半的按钮会被换掉。
 */
export function shapeOf(snap: StorageSnapshot): string {
  return JSON.stringify([
    snap.phase,
    snap.base,
    snap.target,
    snap.failure,
    snap.usage?.at,
    snap.measuring,
    snap.old,
    snap.stray,
    snap.last?.at,
    snap.busy,
    snap.aclOk,
  ]);
}
