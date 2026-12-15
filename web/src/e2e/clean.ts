/**
 * 一键清理所有执行记录（全库）：确认文案与确认弹窗。
 * 统计数字来自桥端按真实磁盘占用算的 `e2e.clean.stats`。
 */
import { askConfirm } from "../confirm.ts";
import { tr } from "../i18n/index.ts";
import { formatBytes } from "./running-view.ts";

export interface CleanStats {
  groups: number;
  cases: number;
  runs: number;
  batches: number;
  artifactDirs: number;
  artifactBytes: number;
}

export function cleanConfirmBody(stats: CleanStats): string {
  return [
    tr(
      "将清空所有组的回归记录与批量执行记录，并删除本机全部运行产物目录；用例、CASE.md 与用例目录里的文件不受影响，清理后不可恢复。",
    ),
    "",
    tr("回归记录与批量执行记录：{p1} 个组 · {p2} 条用例 · {p3} 条回归记录 · {p4} 条批量记录", {
      p1: stats.groups,
      p2: stats.cases,
      p3: stats.runs,
      p4: stats.batches,
    }),
    tr("运行产物目录：{p1} 个 · 预计释放 {p2}", {
      p1: stats.artifactDirs,
      p2: formatBytes(stats.artifactBytes),
    }),
  ].join("\n");
}

export async function askCleanConfirm(stats: CleanStats): Promise<boolean> {
  return askConfirm({
    title: tr("清理所有执行记录？"),
    body: cleanConfirmBody(stats),
    ok: tr("确认清理"),
    cancel: tr("取消"),
    danger: true,
  });
}
