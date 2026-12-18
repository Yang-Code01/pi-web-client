/**
 * 随手问的「当前那条」记录（#1068）：旧壳不认识它的身份时，新脑靠这份记录与临时目录里的会话文件
 * 把同一条随手问认回来。记录住在随手问的临时目录里 —— 整组停桥时随目录一起清掉，换脑不丢。
 */
import fs from "node:fs";
import path from "node:path";
import { scratchRoot, scratchSessionsDir } from "./paths.ts";
import { readMeta } from "./sessionfile.ts";

export interface ScratchRecord {
  id: string;
  paused: boolean;
}

function recordFile(): string {
  return path.join(scratchRoot(), "current.json");
}

/** 读不到 / 坏文件 → null（当作没有记录，不会让它拦着新开一条）。 */
export function readScratchRecord(): ScratchRecord | null {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(recordFile(), "utf8"));
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as { id?: unknown; paused?: unknown };
  if (typeof rec.id !== "string" || !rec.id) return null;
  return { id: rec.id, paused: rec.paused === true };
}

/**
 * 脑启动时随手问临时目录怎么处置（#1068）。
 * - 无壳单进程启动：桥重启 = 清空 → wipe。
 * - 有壳：等壳的快照（liveIds = null）→ defer；拿到后看记录里那条还在不在壳里活着。
 *   还在（换脑接回）或记录说它暂停着（没有 pi 但属于这段对话）→ keep；否则（残留 / 坏记录）→ wipe。
 */
export type BootScratchPlan = "wipe" | "keep" | "defer";

export function planBootScratch(
  hosted: boolean,
  liveIds: string[] | null,
  record: ScratchRecord | null,
): BootScratchPlan {
  if (!hosted) return "wipe";
  if (liveIds === null) return "defer";
  if (!record) return "wipe";
  if (record.paused) return "keep";
  return liveIds.includes(record.id) ? "keep" : "wipe";
}

type ResetScratch = (opts?: { log?: (line: string) => void }) => void;

/** 脑启动：无壳就即清；有壳等壳的快照（`snapshotScratch`）再定。 */
export function bootScratch(hosted: boolean, reset: ResetScratch, log: (line: string) => void): void {
  if (planBootScratch(hosted, null, null) !== "wipe") return;
  reset({ log });
}

/** 壳的快照到了：号里那条随手问还在壳里活着（换脑）就留临时目录，否则是残留、清掉。 */
export function snapshotScratch(liveIds: string[], reset: ResetScratch, log: (line: string) => void): void {
  if (planBootScratch(true, liveIds, readScratchRecord()) !== "wipe") return;
  reset({ log });
}

export function writeScratchRecord(rec: ScratchRecord): void {
  try {
    fs.mkdirSync(scratchRoot(), { recursive: true });
    fs.writeFileSync(recordFile(), `${JSON.stringify(rec)}\n`);
  } catch {
    /* 写不下只影响旧壳兜底：内存里的 id 照旧 */
  }
}

/** 在随手问的临时会话目录里按 id 找它写下的会话文件（文件名或文件头认）。 */
export function findScratchSessionFile(id: string): string | null {
  if (!id) return null;
  let names: string[];
  try {
    names = fs.readdirSync(scratchSessionsDir()).filter((n) => n.endsWith(".jsonl"));
  } catch {
    return null;
  }
  for (const name of names) {
    const file = path.join(scratchSessionsDir(), name);
    if (name.includes(id)) return file;
    if (readMeta(file)?.id === id) return file;
  }
  return null;
}
