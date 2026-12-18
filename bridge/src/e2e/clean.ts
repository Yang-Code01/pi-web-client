/**
 * e2e 执行记录与运行产物的一键清理（全库）。
 *
 * 清空三处本机状态：回归记录、批量执行记录、整个 `e2e-artifacts` 目录的内容（含孤儿 run-*
 * 与被 5 次上限挤掉的旧目录）。用例本身与用例目录里的文件（CASE.md / case.json / shots/ …）
 * 一个字都不动。
 */
import fs from "node:fs";
import path from "node:path";
import { statePath } from "../paths.ts";
import { allBatchSummaries, batchesRoot } from "./batch.ts";
import { listCases, readRuns, runsRoot } from "./store.ts";

export interface E2eCleanStats {
  groups: number;
  cases: number;
  runs: number;
  batches: number;
  artifactDirs: number;
  artifactBytes: number;
}

export function artifactsRoot(): string {
  return statePath("e2e-artifacts");
}

function entriesOf(dir: string): fs.Dirent[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

function entrySize(dir: string, ent: fs.Dirent): number {
  const full = path.join(dir, ent.name);
  if (ent.isSymbolicLink()) return 0;
  if (ent.isDirectory()) return dirSize(full);
  if (!ent.isFile()) return 0;
  try {
    return fs.lstatSync(full).size;
  } catch {
    return 0;
  }
}

function dirSize(dir: string): number {
  let total = 0;
  for (const ent of entriesOf(dir)) total += entrySize(dir, ent);
  return total;
}

/** 将清理的规模：按磁盘上的真实占用算（孤儿目录也算），不凭快照条目估算。 */
export function cleanStats(): E2eCleanStats {
  const cases = listCases();
  let runs = 0;
  for (const one of cases) {
    try {
      runs += readRuns(one.group, one.name).length;
    } catch {
      /* 读不出来的那一条不计 */
    }
  }
  const root = artifactsRoot();
  const entries = entriesOf(root);
  let artifactBytes = 0;
  for (const ent of entries) artifactBytes += entrySize(root, ent);
  return {
    groups: new Set(cases.map((one) => one.group)).size,
    cases: cases.length,
    runs,
    batches: allBatchSummaries().length,
    artifactDirs: entries.length,
    artifactBytes,
  };
}

function removeContents(dir: string): void {
  for (const ent of entriesOf(dir)) {
    try {
      fs.rmSync(path.join(dir, ent.name), { recursive: true, force: true });
    } catch {
      /* 单条删不掉不挡剩余 */
    }
  }
}

/** 清空所有执行记录与整个 e2e-artifacts 目录内容；返回清理前的统计（第二次清理自然归零）。 */
export function cleanAll(): E2eCleanStats {
  const stats = cleanStats();
  removeContents(runsRoot());
  removeContents(batchesRoot());
  removeContents(artifactsRoot());
  return stats;
}
