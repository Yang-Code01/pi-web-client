import { readJson, statePath, writeJson } from "../../config.ts";
import type { PoolRoundReason } from "./pool-types.ts";

/**
 * 自己的中八战绩（#952）：按 nodeId 落在每台机器自己身上，与斗地主的 `ScoreStore`
 * 是两本独立的账（`pool-scores.json` 对 `scores.json`），互不读写。
 * 房主每局结算后把结果按人投递过来，本机只记「我自己」这一份，别人的胜负不在这里。
 */
export interface PoolScoreRecord {
  /** 房主那台：桌号只有 4 位会撞，去重键必须带上它（所以必填，不是可选）。 */
  host: string;
  tableId: string;
  /** 第几局（从 0 起），同一桌可以打好几局。 */
  roundId: string;
  /** 对手的 nodeId。 */
  opponent: string;
  /** 对手当时的昵称（战绩页要显示名字，光有 nodeId 认不出人）。 */
  opponentName: string;
  won: boolean;
  reason: PoolRoundReason;
  at: number;
}

export interface PoolScoreBook {
  nodeId: string;
  wins: number;
  losses: number;
  /** 最近 20 局，新的在前。 */
  recent: PoolScoreRecord[];
  updatedAt: number;
}

export const POOL_RECENT_MAX = 20;
/** 去重窗口：同一条 poolResult 被 outbox 重投 / 用户重放时不能记两次。 */
const SEEN_MAX = 100;
/** 写盘重试次数：首次 + 2 次重试（Windows 上 EPERM 是毫秒级的，不需要 sleep）。 */
const WRITE_TRIES = 3;

interface Stored extends PoolScoreBook {
  seen?: string[];
}

const REASONS: readonly string[] = ["black8", "foul8", "early8", "scratch8", "forfeit", "offline"];

function isRecord(v: unknown): v is PoolScoreRecord {
  if (typeof v !== "object" || v === null) return false;
  const r = v as Record<string, unknown>;
  return (
    typeof r.host === "string" &&
    typeof r.tableId === "string" &&
    typeof r.roundId === "string" &&
    typeof r.opponent === "string" &&
    typeof r.opponentName === "string" &&
    typeof r.won === "boolean" &&
    typeof r.reason === "string" &&
    REASONS.includes(r.reason) &&
    typeof r.at === "number"
  );
}

export class PoolScores {
  private book: Stored | null = null;
  private readonly nodeId: string;
  private readonly log: (msg: string) => void;
  private readonly file: string;

  constructor(
    nodeId: string,
    log: (msg: string) => void = () => {
      /* 默认不记日志 */
    },
    file: string = statePath("pool", "pool-scores.json"),
  ) {
    this.nodeId = nodeId;
    this.log = log;
    this.file = file;
  }

  private load(): Stored {
    if (this.book) return this.book;
    const raw = readJson<Partial<Stored>>(this.file, {});
    const recent = Array.isArray(raw.recent) ? raw.recent.filter(isRecord) : [];
    this.book = {
      nodeId: typeof raw.nodeId === "string" && raw.nodeId ? raw.nodeId : this.nodeId,
      wins: Number(raw.wins) || 0,
      losses: Number(raw.losses) || 0,
      recent: recent.slice(0, POOL_RECENT_MAX),
      updatedAt: Number(raw.updatedAt) || 0,
      seen: Array.isArray(raw.seen) ? raw.seen.filter((s): s is string => typeof s === "string") : [],
    };
    return this.book;
  }

  read(): PoolScoreBook {
    const book = this.load();
    return {
      nodeId: book.nodeId,
      wins: book.wins,
      losses: book.losses,
      recent: book.recent.map((r) => ({ ...r })),
      updatedAt: book.updatedAt,
    };
  }

  /** 记一局。同一个 `host:tableId:roundId` 只算一次（返回 `false` 表示重复，没写盘）。 */
  record(rec: PoolScoreRecord): boolean {
    const book = this.load();
    const key = `${rec.host}:${rec.tableId}:${rec.roundId}`;
    const seen = (book.seen ??= []);
    if (seen.includes(key)) return false;
    // nodeId 有可能换过（重装 / 换配置）：以当前进程的为准。
    const before = {
      nodeId: book.nodeId,
      wins: book.wins,
      losses: book.losses,
      recent: book.recent,
      updatedAt: book.updatedAt,
    };
    const beforeSeen = book.seen;
    book.nodeId = this.nodeId;
    if (rec.won) book.wins += 1;
    else book.losses += 1;
    book.recent = [rec, ...book.recent].slice(0, POOL_RECENT_MAX);
    book.updatedAt = Date.now();
    book.seen = [...seen, key].slice(-SEEN_MAX);
    // 先落盘、再占键：写盘失败时内存里的账也不许留下（否则这条键已占用，重投会被当重复），
    // 而且下次启动会从磁盘读到「没有这一局」，这一局就永久丢了。
    for (let attempt = 0; attempt < WRITE_TRIES; attempt++) {
      try {
        writeJson(this.file, book);
        return true;
      } catch {
        /* 换一次再试；三次都失败才回滚 */
      }
    }
    book.nodeId = before.nodeId;
    book.wins = before.wins;
    book.losses = before.losses;
    book.recent = before.recent;
    book.updatedAt = before.updatedAt;
    book.seen = beforeSeen;
    this.log("中八战绩落盘失败");
    return false;
  }
}
