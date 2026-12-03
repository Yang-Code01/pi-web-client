/**
 * 文件补投队列（混合消息的附件、记录包截图、普通文件、群文件共用一份）。
 *
 * 从 `files.ts` 搬出来（D498 行数棘轮）：它是一套独立的小状态机 —— 谁还没收到、退避到什么时候、
 * 什么时候放弃 —— 与「怎么传一个文件」无关。`files.ts` 只提供四个动作（推一份、推成功了、
 * 放弃了、传输还在传），队列自己管顺序、退避、期限与上限。
 *
 * 期限（7 天）与 outbox 对齐：消息 7 天没送到就算失败，附件不该比它活得久（#882 / D521）。
 */
import fs from "node:fs";
import { statePath, writeJson } from "./config.ts";

export interface PendingFile {
  id: string;
  thread: string;
  path: string;
  name: string;
  size: number;
  sha256: string;
  /** 还没收到的收件人。 */
  peers: string[];
  /** 进补投队列的时间；超过 `PENDING_EXPIRE_MS` 就放弃。 */
  at: number;
  /** 按收件人记的失败次数与下次可试时间（退避）。 */
  tries?: Record<string, number>;
  nextAt?: Record<string, number>;
  /**
   * 普通文件（拖进对话 / 群文件）而不是混合消息的附件：推过去时对方要落卡片，
   * 发送方这张卡片也可能还没落（`needsCard`）。老记录没有这个字段 = 混合附件。
   */
  plain?: boolean;
  /** 发送方这边还没落文件卡片：推成功后补一张（#882 / D521）。 */
  needsCard?: boolean;
}

/** 补投期限，与 outbox 的 7 天对齐（`PI_PEER_EXPIRE_MS` 是测试用的同一个旋钮）。 */
export const PENDING_EXPIRE_MS = Number(process.env.PI_PEER_EXPIRE_MS) || 7 * 24 * 3600_000;
const RETRY_MAX_MS = 10 * 60_000;
/** 每个收件人待发送附件的合计上限（#882 / D521）。 */
export const MAX_PENDING_BYTES = 2 * 1024 ** 3;

export interface PendingHost {
  log(msg: string): void;
  /** 这个人现在在不在线（online 表里有没有地址）：不在线就跳过这一轮，不计退避。 */
  locate(peerId: string): { addr: string; port: number } | null;
  /** 推一份给这个收件人；抛错 = 这次没成（但还可以再试）。 */
  push(entry: PendingFile, peerId: string): Promise<void>;
  /** 推成功了：传输标 done；普通文件补发送方卡片（由 `files.ts` 做，它知道卡片长什么样）。 */
  delivered(entry: PendingFile): void;
  /** 彻底放弃（过期 / 原文件不见了）。 */
  fail(id: string, why: string): void;
  /** 有附件就绪（或被放弃）：让 outbox 重看被它挡住的消息。 */
  ready(ids: string[]): void;
  /** 这个附件还在传吗（`mixedPendingFor` 除了队列还要看传输状态）。 */
  transferSending(id: string): boolean;
}

export class PendingFiles {
  private items = new Map<string, PendingFile>();
  private flushing = false;

  constructor(private readonly host: PendingHost) {
    this.load();
  }

  private file(): string {
    return statePath("mixed-files-outbox.json");
  }

  private load(): void {
    try {
      const rows = JSON.parse(fs.readFileSync(this.file(), "utf8")) as PendingFile[];
      if (!Array.isArray(rows)) return;
      for (const row of rows) {
        if (
          row &&
          typeof row.id === "string" &&
          typeof row.thread === "string" &&
          typeof row.path === "string" &&
          Array.isArray(row.peers)
        ) {
          this.items.set(row.id, {
            ...row,
            peers: row.peers.filter((peer): peer is string => typeof peer === "string"),
            at: Number.isFinite(row.at) ? row.at : Date.now(),
          });
        }
      }
    } catch {
      /* first run */
    }
  }

  private save(): void {
    try {
      writeJson(this.file(), [...this.items.values()]);
    } catch (err) {
      this.host.log(`附件补投队列写不进去：${(err as Error).message}`);
    }
  }

  has(id: string): boolean {
    return this.items.has(id);
  }

  /** 这些附件对这个收件人还没就绪：还在传，或者在补投队列里等他。 */
  for(peerId: string, fileIds: string[]): boolean {
    return fileIds.some((id) => this.host.transferSending(id) || (this.items.get(id)?.peers.includes(peerId) ?? false));
  }

  add(entry: PendingFile): void {
    this.items.set(entry.id, entry);
    this.save();
    void this.flush();
  }

  /** 这个收件人还放得下这么大的附件吗（每收件人 2 GB）。 */
  roomFor(peerId: string, size: number): boolean {
    let used = 0;
    for (const entry of this.items.values()) if (entry.peers.includes(peerId)) used += entry.size;
    return used + size <= MAX_PENDING_BYTES;
  }

  /** `/files/send` 的同步预检：放不下就当场抛，而不是变成一张红卡。 */
  assertRoom(peerId: string, size: number): void {
    if (this.roomFor(peerId, size)) return;
    throw new Error("给对方待发送的附件太多了（合计上限 2 GB）：等他上线，或者先取消几条");
  }

  /**
   * 投一轮：**每个收件人各自退避**，不在线 / 还在退避的直接跳过。
   * 全员都在退避时什么都不会发生，所以不会每 5 秒重写一遍队列。
   */
  async flush(): Promise<void> {
    if (this.flushing || !this.items.size) return;
    this.flushing = true;
    // ready：有人刚收到附件，或附件被放弃 —— 两种都要让 outbox 立刻重看被挡住的消息。
    const ready = new Set<string>();
    let changed = false;
    try {
      const now = Date.now();
      for (const entry of this.items.values()) {
        if (now - entry.at > PENDING_EXPIRE_MS || !fs.existsSync(entry.path)) {
          const why = fs.existsSync(entry.path)
            ? `超过 ${Math.round(PENDING_EXPIRE_MS / 86400_000)} 天`
            : "原文件不见了";
          this.host.log(`附件 ${entry.name} 放弃补投（${entry.peers.length} 人未收到）：${why}`);
          entry.peers = [];
          ready.add(entry.id);
          if (entry.plain) this.host.fail(entry.id, `超过 ${Math.round(PENDING_EXPIRE_MS / 86400_000)} 天没送到`);
        }
        for (const peerId of [...entry.peers]) {
          const outcome = await this.pushOne(entry, peerId, now);
          if (outcome === "sent") ready.add(entry.id);
          if (outcome !== "skipped") changed = true;
        }
        if (!entry.peers.length) {
          this.items.delete(entry.id);
          changed = true;
        }
      }
      if (changed) this.save();
    } finally {
      this.flushing = false;
      if (ready.size) this.host.ready([...ready]);
    }
  }

  /** 把一个待补投附件推给一个收件人。他不在线 / 还在退避就跳过；失败会改退避状态。 */
  private async pushOne(entry: PendingFile, peerId: string, now: number): Promise<"sent" | "failed" | "skipped"> {
    // 不在线：直接跳过这一轮（**不计退避** —— 计了就可能在对方回来后又白等 10 分钟）。
    if (!this.host.locate(peerId)) return "skipped";
    if (now < (entry.nextAt?.[peerId] ?? 0)) return "skipped";
    try {
      await this.host.push(entry, peerId);
      entry.peers = entry.peers.filter((id) => id !== peerId);
      if (entry.nextAt) delete entry.nextAt[peerId];
      this.host.delivered(entry);
      return "sent";
    } catch (err) {
      // 推不过去的人退避（5 秒起翻倍，最多 10 分钟），不然每 5 秒重推整个文件、刷一行日志。
      const tries = entry.tries ?? {};
      const nextAt = entry.nextAt ?? {};
      entry.tries = tries;
      entry.nextAt = nextAt;
      const n = (tries[peerId] ?? 0) + 1;
      tries[peerId] = n;
      nextAt[peerId] = Date.now() + Math.min(RETRY_MAX_MS, 5_000 * 2 ** Math.min(n - 1, 7));
      this.host.log(`附件 ${entry.name} 补投失败（第 ${n} 次）：${(err as Error).message}`);
      return "failed";
    }
  }
}
