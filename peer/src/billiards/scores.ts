/**
 * 中八本机战绩：人机 / 联机都算，练习不算；最近 20 局 + 最近 10 局人机结果（AI 自适应升降档用）。
 * 落盘在 ~/.pi-peer/billiards/scores.json，幂等键防重复记分。
 */
import fs from "node:fs";
import path from "node:path";
import { statePath } from "../config.ts";
import { nextDifficulty, type AiDifficulty } from "./ai.ts";

export type BilliardsScoreMode = "ai" | "online";

export interface BilliardsScoreRecord {
  id: string;
  mode: BilliardsScoreMode;
  won: boolean;
  opponent?: string;
  difficulty?: AiDifficulty;
  reason?: string;
  at: number;
}

export interface BilliardsScoreBook {
  nodeId: string;
  wins: number;
  losses: number;
  recent: BilliardsScoreRecord[];
  /** 最近 10 局人机结果（旧 → 新）。 */
  aiRecent: ("win" | "loss")[];
  aiDifficulty: AiDifficulty;
  seen: string[];
  updatedAt: number;
}

const RECENT_MAX = 20;
const SEEN_MAX = 200;

const emptyBook = (nodeId: string): BilliardsScoreBook => ({
  nodeId,
  wins: 0,
  losses: 0,
  recent: [],
  aiRecent: [],
  aiDifficulty: 1,
  seen: [],
  updatedAt: 0,
});

function safeRead(file: string, nodeId: string): BilliardsScoreBook {
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<BilliardsScoreBook>;
    return {
      ...emptyBook(nodeId),
      ...raw,
      nodeId,
      recent: Array.isArray(raw.recent) ? raw.recent.slice(-RECENT_MAX) : [],
      aiRecent: Array.isArray(raw.aiRecent) ? raw.aiRecent.slice(-10) : [],
      seen: Array.isArray(raw.seen) ? raw.seen.slice(-SEEN_MAX) : [],
      aiDifficulty: raw.aiDifficulty === 0 || raw.aiDifficulty === 1 || raw.aiDifficulty === 2 ? raw.aiDifficulty : 1,
    };
  } catch {
    return emptyBook(nodeId);
  }
}

function writeAtomic(file: string, book: BilliardsScoreBook): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(book, null, 2));
  fs.renameSync(tmp, file);
}

export class BilliardsScoreStore {
  private nodeId: string;
  private log: (msg: string) => void;
  private file: string;

  constructor(
    nodeId: string,
    log: (msg: string) => void = () => undefined,
    file = statePath("billiards", "scores.json"),
  ) {
    this.nodeId = nodeId;
    this.log = log;
    this.file = file;
  }

  read(): BilliardsScoreBook {
    return safeRead(this.file, this.nodeId);
  }

  /** 幂等：同一个 id 只记一次；成功返回 true，重复返回 false。 */
  record(entry: Omit<BilliardsScoreRecord, "at"> & { at?: number }): boolean {
    const book = this.read();
    if (!entry.id || book.seen.includes(entry.id)) return false;
    const at = Number.isFinite(entry.at) ? Number(entry.at) : Date.now();
    const record: BilliardsScoreRecord = {
      ...entry,
      at,
    };
    book.wins += record.won ? 1 : 0;
    book.losses += record.won ? 0 : 1;
    book.recent = [...book.recent, record].slice(-RECENT_MAX);
    if (record.mode === "ai") {
      book.aiRecent = [...book.aiRecent, record.won ? "win" : "loss"].slice(-10) as ("win" | "loss")[];
      const played = typeof record.difficulty === "number" ? record.difficulty : book.aiDifficulty;
      book.aiDifficulty = nextDifficulty(played, book.aiRecent);
    }
    book.seen = [...book.seen, record.id].slice(-SEEN_MAX);
    book.updatedAt = at;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        writeAtomic(this.file, book);
        return true;
      } catch (err) {
        this.log(`写中八战绩失败（第 ${attempt + 1} 次）：${(err as Error).message}`);
      }
    }
    return false;
  }
}
