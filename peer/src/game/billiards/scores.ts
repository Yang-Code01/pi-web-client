import { readJson, statePath, writeJson } from "../../config.ts";
import type { BilliardsResultReason } from "../card.ts";

/**
 * 自己的中八战绩（#946，D548）：按 nodeId 落在每台机器自己身上，和斗地主的 `ScoreStore` 同一套规矩
 * （D510）—— 房主结算后只把「我自己这一份」写下来，别人的胜负不在这里。
 *
 * 一局只算一次：`host:tableId:roundId` 进 seen，成绩条重投 / 重放都不再加一场。
 * 练习台（单人）根本不结算；人机桌照算（SPEC §3.1）。
 */
export interface BilliardsScoreRecord {
  /** 房主那台：桌号 4 位会撞，去重键必须带上它。 */
  host: string;
  tableId: string;
  roundId: string;
  at: number;
  /** 我自己坐的座位。 */
  seat: number;
  /** 赢家的座位。 */
  winner: number;
  /** 两个座位的名字，下标就是座位号（成绩列表里的「对手」靠它）。 */
  seatNames: [string, string];
  /** 整场比分，下标就是座位号。 */
  score: [number, number];
  reason: BilliardsResultReason;
  /** 人机桌：对手是电脑。 */
  ai?: boolean;
}

export interface BilliardsScoreBook {
  nodeId: string;
  wins: number;
  losses: number;
  /** 最近 20 场，新的在前（页面只画最近 10 场）。 */
  recent: BilliardsScoreRecord[];
  updatedAt: number;
}

export const BILLIARDS_RECENT_MAX = 20;
/** 去重窗口：同一条 gameResult 被 outbox 重投 / 用户重放时不能记两次。 */
const SEEN_MAX = 100;
/** 写盘重试次数：首次 + 2 次重试（EPERM 是毫秒级的，不需要 sleep）。 */
const WRITE_TRIES = 3;

interface Stored extends BilliardsScoreBook {
  seen?: string[];
}

const isSeat = (n: unknown): n is number => n === 0 || n === 1;
const isNames = (v: unknown): v is [string, string] =>
  Array.isArray(v) && v.length === 2 && typeof v[0] === "string" && typeof v[1] === "string";
const isScore = (v: unknown): v is [number, number] =>
  Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === "number" && Number.isInteger(n));

function isRecord(raw: unknown): raw is BilliardsScoreRecord {
  if (!raw || typeof raw !== "object") return false;
  const rec = raw as Partial<BilliardsScoreRecord>;
  return (
    typeof rec.host === "string" &&
    typeof rec.tableId === "string" &&
    typeof rec.roundId === "string" &&
    typeof rec.at === "number" &&
    isSeat(rec.seat) &&
    isSeat(rec.winner) &&
    isNames(rec.seatNames) &&
    isScore(rec.score) &&
    typeof rec.reason === "string"
  );
}

export class BilliardsScoreStore {
  private book: Stored | null = null;
  private readonly nodeId: string;
  private readonly log: (msg: string) => void;
  private readonly file: string;

  constructor(
    nodeId: string,
    log: (msg: string) => void = () => {
      /* 默认不记日志 */
    },
    file: string = statePath("game", "billiards-scores.json"),
  ) {
    this.nodeId = nodeId;
    this.log = log;
    this.file = file;
  }

  private load(): Stored {
    if (this.book) return this.book;
    const raw = readJson<Partial<Stored>>(this.file, {});
    this.book = {
      nodeId: typeof raw.nodeId === "string" && raw.nodeId ? raw.nodeId : this.nodeId,
      wins: Number(raw.wins) || 0,
      losses: Number(raw.losses) || 0,
      recent: Array.isArray(raw.recent) ? raw.recent.filter(isRecord).slice(0, BILLIARDS_RECENT_MAX) : [],
      updatedAt: Number(raw.updatedAt) || 0,
      seen: Array.isArray(raw.seen) ? raw.seen.filter((s): s is string => typeof s === "string") : [],
    };
    return this.book;
  }

  read(): BilliardsScoreBook {
    const book = this.load();
    return {
      nodeId: book.nodeId,
      wins: book.wins,
      losses: book.losses,
      recent: book.recent.map((r) => ({ ...r, seatNames: [...r.seatNames], score: [...r.score] })),
      updatedAt: book.updatedAt,
    };
  }

  /** 记一场。同一个 `host:tableId:roundId` 只算一次（返回 `false` 表示重复，没写盘）。 */
  record(rec: BilliardsScoreRecord): boolean {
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
    const win = rec.winner === rec.seat;
    book.nodeId = this.nodeId;
    if (win) book.wins += 1;
    else book.losses += 1;
    book.recent = [rec, ...book.recent].slice(0, BILLIARDS_RECENT_MAX);
    book.updatedAt = Date.now();
    book.seen = [...seen, key].slice(-SEEN_MAX);
    // 先落盘、再占键：写盘失败时内存里也不许留下这一场（否则下次启动读到的是「没打过」）。
    let lastErr: Error | null = null;
    for (let attempt = 0; attempt < WRITE_TRIES; attempt++) {
      try {
        writeJson(this.file, book);
        return true;
      } catch (err) {
        lastErr = err as Error;
      }
    }
    book.nodeId = before.nodeId;
    book.wins = before.wins;
    book.losses = before.losses;
    book.recent = before.recent;
    book.updatedAt = before.updatedAt;
    book.seen = beforeSeen;
    this.log(`中八战绩落盘失败：${lastErr?.message ?? "未知原因"}`);
    return false;
  }
}
