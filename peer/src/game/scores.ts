import { readJson, statePath, writeJson } from "../config.ts";

/**
 * 自己的斗地主成绩（D490）：按 nodeId 落在每台机器自己身上。
 * 房主每局结算后把 delta 按人投递过来，本机只记「我自己」这一份，别人的总分不在这里。
 */
export interface ScoreRecord {
  /** 房主那台：桌号 4 位会撞，去重键必须带上它。 */
  host?: string;
  tableId: string;
  roundId: string;
  delta: number;
  at: number;
  landlordWin?: boolean;
  multiplier?: number;
  seat?: number;
  landlord?: boolean;
}

export interface ScoreBook {
  nodeId: string;
  total: number;
  /** 最近 20 局，新的在前。 */
  recent: ScoreRecord[];
  updatedAt: number;
}

export const RECENT_MAX = 20;
/** 去重窗口：同一条 gameResult 被 outbox 重投 / 用户重放时不能记两次。 */
const SEEN_MAX = 100;

interface Stored extends ScoreBook {
  seen?: string[];
}

export class ScoreStore {
  private book: Stored | null = null;
  private readonly nodeId: string;
  private readonly log: (msg: string) => void;
  private readonly file: string;

  constructor(
    nodeId: string,
    log: (msg: string) => void = () => {
      /* 默认不记日志 */
    },
    file: string = statePath("game", "scores.json"),
  ) {
    this.nodeId = nodeId;
    this.log = log;
    this.file = file;
  }

  private load(): Stored {
    if (this.book) return this.book;
    const raw = readJson<Partial<Stored>>(this.file, {});
    const recent = Array.isArray(raw.recent)
      ? raw.recent.filter((r): r is ScoreRecord => Boolean(r && typeof r.delta === "number"))
      : [];
    this.book = {
      nodeId: typeof raw.nodeId === "string" && raw.nodeId ? raw.nodeId : this.nodeId,
      total: Number(raw.total) || 0,
      recent: recent.slice(0, RECENT_MAX),
      updatedAt: Number(raw.updatedAt) || 0,
      seen: Array.isArray(raw.seen) ? raw.seen.filter((s): s is string => typeof s === "string") : [],
    };
    return this.book;
  }

  read(): ScoreBook {
    const book = this.load();
    return {
      nodeId: book.nodeId,
      total: book.total,
      recent: book.recent.map((r) => ({ ...r })),
      updatedAt: book.updatedAt,
    };
  }

  /** 记一局。同一个 `host:tableId:roundId` 只算一次（返回 `false` 表示重复，没写盘）。 */
  record(rec: ScoreRecord): boolean {
    const book = this.load();
    const key = `${rec.host ?? ""}:${rec.tableId}:${rec.roundId}`;
    const seen = (book.seen ??= []);
    if (seen.includes(key)) return false;
    // nodeId 有可能换过（重装 / 换配置）：以当前进程的为准。
    book.nodeId = this.nodeId;
    book.total += rec.delta;
    book.recent = [rec, ...book.recent].slice(0, RECENT_MAX);
    book.updatedAt = Date.now();
    seen.push(key);
    if (seen.length > SEEN_MAX) seen.splice(0, seen.length - SEEN_MAX);
    try {
      writeJson(this.file, book);
    } catch (err) {
      this.log(`成绩落盘失败：${(err as Error).message}`);
    }
    return true;
  }
}
