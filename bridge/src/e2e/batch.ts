/**
 * e2e 批量执行记录账本（每组保留最近 5 条，最新在前）。
 *
 * 一次「一键全部执行（整组）」或「仅跑当前列表」= 一条批量执行记录；中途被中止也照记。
 * 账本放在用例目录之外（`<state>/e2e-batches/<组>.json`），与单条回归记录同级：
 * 用例目录要能整包发布或进 git，批量执行历史只属于这台机器。
 */
import fs from "node:fs";
import path from "node:path";
import { ensureDir, quarantineStateFile, readJson, readJsonChecked, statePath, writeJson } from "../paths.ts";
import { checkName } from "./model.ts";
import type { BundleRunState } from "./runner.ts";

/** 每组保留的批量执行记录条数（与回归记录的 RUN_KEEP 一致）。 */
export const BATCH_KEEP = 5;

export interface E2eBatchItemRecord {
  name: string;
  status: "pass" | "fail" | "blocked";
  error?: string;
  /** 这一条的完整执行快照（步骤 / 日志 / 产物）；中止未跑到的条目没有。 */
  run?: BundleRunState;
}

export interface E2eBatchRecord {
  id: string;
  group: string;
  suite: string;
  scope: "group" | "list";
  status: "done" | "aborted";
  startedAt: number;
  endedAt: number;
  items: E2eBatchItemRecord[];
}

/** 列表帧里带的轻量摘要（不带快照日志与产物全文）。 */
export interface E2eBatchSummary {
  group: string;
  id: string;
  startedAt: number;
  endedAt: number;
  scope: "group" | "list";
  suite: string;
  status: "done" | "aborted";
  total: number;
  pass: number;
  fail: number;
  blocked: number;
}

export function batchesRoot(): string {
  return statePath("e2e-batches");
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function normalizeItem(raw: unknown): E2eBatchItemRecord | null {
  const o = asRecord(raw);
  if (!o) return null;
  const name = typeof o.name === "string" ? o.name : "";
  if (!name) return null;
  const status = o.status === "pass" || o.status === "fail" || o.status === "blocked" ? o.status : "blocked";
  const item: E2eBatchItemRecord = { name, status };
  if (typeof o.error === "string" && o.error) item.error = o.error;
  // SAFETY: run 是本模块自己写入的 BundleRunState 快照；这里只防 JSON 形状被外部改坏，不逐字段校验。
  const run = asRecord(o.run);
  if (run) item.run = run as unknown as BundleRunState;
  return item;
}

function normalizeBatch(raw: unknown, fallbackGroup: string): E2eBatchRecord | null {
  const o = asRecord(raw);
  if (!o) return null;
  const startedAt = Number(o.startedAt) || 0;
  if (startedAt <= 0) return null;
  const items = Array.isArray(o.items)
    ? o.items.map(normalizeItem).filter((x): x is E2eBatchItemRecord => x !== null)
    : [];
  return {
    id: typeof o.id === "string" && o.id ? o.id : `batch-${startedAt}`,
    group: typeof o.group === "string" && o.group ? o.group : fallbackGroup,
    suite: typeof o.suite === "string" ? o.suite : "",
    scope: o.scope === "group" ? "group" : "list",
    status: o.status === "aborted" ? "aborted" : "done",
    startedAt,
    endedAt: Number(o.endedAt) || startedAt,
    items,
  };
}

/** 读某组最近 5 条批量记录（最新在前）；名字不合法或文件不在都返回空数组。 */
export function readBatches(group: string): E2eBatchRecord[] {
  if (checkName("组", group)) return [];
  const raw = readJson<{ batches?: unknown }>(path.join(batchesRoot(), `${group}.json`), {});
  const list = Array.isArray(raw?.batches) ? raw.batches : [];
  return list
    .map((one) => normalizeBatch(one, group))
    .filter((one): one is E2eBatchRecord => one !== null)
    .slice(0, BATCH_KEEP);
}

function writeBatches(group: string, batches: E2eBatchRecord[]): void {
  if (checkName("组", group)) throw new Error("组名不合法");
  const root = ensureDir(batchesRoot());
  const abs = path.resolve(root, `${group}.json`);
  const rel = path.relative(root, abs);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) throw new Error("路径越界");
  writeJson(abs, { batches: batches.slice(0, BATCH_KEEP) });
}

/** 记一条批量执行记录（最新在前，只留 BATCH_KEEP 条），返回记完的账本。 */
export function recordBatch(record: E2eBatchRecord): E2eBatchRecord[] {
  const err = checkName("组", record.group);
  if (err) throw new Error(err);
  const file = path.join(batchesRoot(), `${record.group}.json`);
  if (fs.existsSync(file) && !readJsonChecked<unknown>(file, null).ok && quarantineStateFile(file) === null) {
    throw new Error("批量账本能读坏也能留档才敢继续：现在留不了档，先别记这一笔");
  }
  const batches = [record, ...readBatches(record.group)].slice(0, BATCH_KEEP);
  writeBatches(record.group, batches);
  return batches;
}

export function batchSummary(record: E2eBatchRecord): E2eBatchSummary {
  const count = (state: E2eBatchItemRecord["status"]): number =>
    record.items.filter((one) => one.status === state).length;
  return {
    group: record.group,
    id: record.id,
    startedAt: record.startedAt,
    endedAt: record.endedAt,
    scope: record.scope,
    suite: record.suite,
    status: record.status,
    total: record.items.length,
    pass: count("pass"),
    fail: count("fail"),
    blocked: count("blocked"),
  };
}

/** 全部组的批量记录摘要（最新在前），列表帧用它决定「显示记录」是否出现。 */
export function allBatchSummaries(): E2eBatchSummary[] {
  let names: string[];
  try {
    names = fs
      .readdirSync(batchesRoot(), { withFileTypes: true })
      .filter((ent) => ent.isFile() && ent.name.endsWith(".json"))
      .map((ent) => ent.name.slice(0, -".json".length));
  } catch {
    return [];
  }
  const out: E2eBatchSummary[] = [];
  for (const group of names) {
    for (const one of readBatches(group)) out.push(batchSummary(one));
  }
  return out.sort((a, b) => b.startedAt - a.startedAt || a.group.localeCompare(b.group));
}

/** 改组名：批量记录跟着组搬走，并把记录里的组名改成新名字。 */
export function moveBatches(from: string, to: string): void {
  if (checkName("组", from) || checkName("组", to)) return;
  const src = path.join(batchesRoot(), `${from}.json`);
  if (!fs.existsSync(src)) return;
  const moved = readBatches(from).map((one) => ({ ...one, group: to }));
  dropBatches(from);
  if (moved.length) writeBatches(to, moved);
}

/** 组消失（组里最后一条用例被删）：该组批量记录一起收掉。 */
export function dropBatches(group: string): void {
  if (checkName("组", group)) return;
  try {
    fs.rmSync(path.join(batchesRoot(), `${group}.json`), { force: true });
  } catch {
    /* 没有就没有 */
  }
}
