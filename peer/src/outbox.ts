import fs from "node:fs";
import { quarantineStateFile, readJsonChecked, statePath } from "./config.ts";
import type { Entry } from "./history.ts";

/** 一条待投递的消息。落盘是为了「bridge 重启后还能补」——进程是会被父进程重启的。 */
export interface Queued {
  id: string;
  peerId: string;
  addr: string;
  port: number;
  /** 信封类型：`text` 要收据，好友/快捷/撤回这些控制消息不要。 */
  kind:
    | "text"
    | "mixed"
    | "note"
    | "friend-request"
    | "friend-accept"
    | "friend-quick"
    | "recall"
    | "edit"
    | "react"
    | "pin"
    | "group"
    | "read";
  /**
   * 群消息才有：这条属于哪个会话（群 id）、原消息 id 是什么。一条群消息会拆成每个成员
   * 一条（`id` = `<原 id>@<成员>`），各按各的人补投；页面和回执只认 `msgId`。
   */
  thread?: string;
  msgId?: string;
  /** text / mixed 时是整条 Entry，其余是控制消息体。 */
  payload: unknown;
  at: number;
  tries: number;
  nextAt: number;
  /** 上一次没送到的原因（原样留着，页面拿来解释「为什么还在这条上打转」）。 */
  lastError?: string;
}

/** 对端明确说「以后也别试了」就扔；只有超时 / 配额 / IP 漂移这类才值得重试（决定 21/22）。 */
export type Verdict = { ok: true } | { ok: false; retryable: boolean; error: string };

const EXPIRE_MS = Number(process.env.PI_PEER_EXPIRE_MS) || 7 * 24 * 3600_000;
const FLUSH_MS = 5000;
/** 每个收件人的队列上限（#882 / D521）：一个会话 500 条，满了拒收新的而不是默默丢掉。 */
export const MAX_PER_PEER = Number(process.env.PI_PEER_MAX_PER_PEER) || 500;

/** 过期文案里的那个窗口：跟着 `EXPIRE_MS` 走，测试压窗口时文案不会说谎。 */
function expireLabel(): string {
  if (EXPIRE_MS >= 24 * 3600_000) return `${Math.round(EXPIRE_MS / 86400_000)} 天`;
  if (EXPIRE_MS >= 3600_000) return `${Math.round(EXPIRE_MS / 3600_000)} 小时`;
  return `${Math.max(1, Math.round(EXPIRE_MS / 1000))} 秒`;
}

function fullMessage(): string {
  return `给对方待发送的消息太多了（上限 ${MAX_PER_PEER} 条）：等他上线，或者先取消几条`;
}

export class Outbox {
  private items: Queued[] = [];
  private timer: NodeJS.Timeout | null = null;
  private flushing = false;
  /** flush 跑着的时候又有人要 flush（新消息 / 立即重试）：跑完这轮立刻再来一轮，不等 5 秒定时器。 */
  private again = false;
  /** 旧文件读不出来且没能留档时，拒绝落盘 —— 不能拿空队列覆盖它。 */
  private blocked = false;

  constructor(
    private readonly opts: {
      log: (msg: string) => void;
      deliver: (item: Queued) => Promise<Verdict>;
      settled: (item: Queued, verdict: Verdict) => void;
      /**
       * 投递前按 nodeId 现查对端地址。入队时记下的 `addr`/`port` 只是当时的快照：
       * 对端离线期间换了 IP（DHCP / Wi-Fi 与网线切换）或换了端口，不现查就会对着旧地址
       * 重试整整 24 小时。查不到（已经从在线表里掉出去）就沿用快照。
       */
      locate?: (peerId: string) => { addr: string; port: number } | null;
    },
  ) {
    this.load();
  }

  private file(): string {
    return statePath("outbox.json");
  }

  private load(): void {
    const res = readJsonChecked<Array<Queued & { entry?: Entry }>>(this.file(), []);
    if (!res.ok) {
      // 截断 / 独占 / 权限不足：不知道盘上有什么，绝不能拿空队列回写。先留档再空跑。
      const bak = quarantineStateFile(this.file());
      this.blocked = !bak;
      this.items = [];
      this.opts.log(`outbox 读失败（${res.error ?? "?"}）${bak ? `，已备份到 ${bak}` : "，备份失败，暂停落盘"}`);
      return;
    }
    const raw = res.value;
    if (!Array.isArray(raw)) {
      const bak = quarantineStateFile(this.file());
      this.blocked = !bak;
      this.items = [];
      this.opts.log(`outbox 内容不是数组${bak ? `，已备份到 ${bak}` : "，备份失败，暂停落盘"}`);
      return;
    }
    this.items = raw
      .filter((item) => item && item.id && (item.payload || item.entry))
      .map((item) => (item.payload ? item : { ...item, kind: "text" as const, payload: item.entry }));
  }

  private save(): void {
    if (this.blocked) return;
    try {
      fs.writeFileSync(this.file(), JSON.stringify(this.items));
    } catch (err) {
      this.opts.log(`outbox 落盘失败：${(err as Error).message}`);
    }
  }

  start(): void {
    this.timer = setInterval(() => void this.flush(), FLUSH_MS);
    void this.flush();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** 按 id 去重：重发（P2）拿的是同一条消息的同一个 id，重复入队只会投两遍。 */
  add(item: Queued): void {
    if (this.items.some((other) => other.id === item.id)) return;
    if (this.count(item.peerId) >= MAX_PER_PEER) throw new Error(fullMessage());
    // 同一个人前面还有在退避的：新消息要排在它们后面（保序），所以顺手让队头现在就试，
    // 否则新消息得陪着等最多 60 秒。
    for (const other of this.items) if (other.peerId === item.peerId) other.nextAt = 0;
    this.items.push(item);
    this.save();
    void this.flush();
  }

  /**
   * 这个收件人还能不能再排一条：1:1 发送前先问一句。
   *
   * 为什要在发送前问：`Messages.send()` 是「先落历史、再入队」，等入队时才抛的话，
   * 历史里会留一条既不是 sending 也不是 failed 的气泡 —— 看着像发出去了。
   */
  assertRoom(peerId: string): void {
    if (this.count(peerId) >= MAX_PER_PEER) throw new Error(fullMessage());
  }

  private count(peerId: string): number {
    let n = 0;
    for (const other of this.items) if (other.peerId === peerId) n += 1;
    return n;
  }

  has(id: string): boolean {
    return this.items.some((item) => item.id === id);
  }

  /**
   * 取消一条还在排队里的消息（撤回 / 取消发送）：按 id 或群消息的 `msgId` 命中，
   * 返回受影响的收件人。已经投出去的不在队列里，所以这里不会误伤（#882 / D521）。
   */
  cancel(idOrMsgId: string): Set<string> {
    const hit = this.items.filter((it) => it.id === idOrMsgId || it.msgId === idOrMsgId);
    if (!hit.length) return new Set();
    const ids = new Set(hit.map((it) => it.id));
    this.items = this.items.filter((it) => !ids.has(it.id));
    this.save();
    return new Set(hit.map((it) => it.peerId));
  }

  /**
   * 改写一条还在排队里的消息的载荷（编辑）：顺序与退避都不动，对方只会看到最终版本。
   * 返回被改写的收件人；空集 = 它已经投出去了，得走控制消息那条路。
   */
  patch(idOrMsgId: string, payload: unknown): Set<string> {
    const hit = this.items.filter((it) => it.id === idOrMsgId || it.msgId === idOrMsgId);
    if (!hit.length) return new Set();
    for (const it of hit) it.payload = payload;
    this.save();
    return new Set(hit.map((it) => it.peerId));
  }

  /**
   * 某个会话里还没送到的消息：页面据此把气泡画成「发送中」。
   *
   * 不只是一个 id 集合 —— `tries` / `lastError` 一起交出去，否则「发送中」永远说不出
   * 自己卡在哪（真事：对端防火墙挡了 7865，气泡能显示一整天「发送中…」）。
   */
  pendingFor(threadId: string): Queued[] {
    return this.items.filter((item) => (item.thread ?? item.peerId) === threadId);
  }

  /**
   * 「立即重试」：把下一次尝试提前到现在。
   *
   * 已经在排队的那条不能再 `add()` 一次（按 id 去重，什么都不会发生 —— 用户点了会觉得
   * 按钮坏了），所以由这里直接改 `nextAt` 并踢一脚 flush。返回 false = 它已经不在队列里。
   */
  nudge(id: string): boolean {
    const hits = this.items.filter((other) => other.id === id || other.msgId === id);
    if (!hits.length) return false;
    // 同一个人的队列是串行的：只提前这一条，队头还在退避就等于没点。
    const peers = new Set(hits.map((item) => item.peerId));
    for (const other of this.items) if (peers.has(other.peerId)) other.nextAt = 0;
    this.save();
    void this.flush();
    return true;
  }

  /**
   * 混合消息的附件刚就绪（或被放弃）：只把**引用了这些附件**的混合消息所在的队列提前到现在，
   * 别让它退避到一分钟后。同一个人的队列是串行的，所以要提前的是整条队列（和 `nudge` 一样），
   * 不是只提前那一条；别的人的队列不动。
   */
  nudgeMixedFiles(fileIds: string[]): void {
    const wanted = new Set(fileIds);
    const refs = (item: Queued): boolean => {
      const parts = (item.payload as { parts?: unknown } | null)?.parts;
      return Array.isArray(parts) && parts.some((p) => p?.kind === "file" && wanted.has(p.fileId));
    };
    const peers = new Set(this.items.filter((item) => item.kind === "mixed" && refs(item)).map((item) => item.peerId));
    if (!peers.size) return;
    for (const other of this.items) if (peers.has(other.peerId)) other.nextAt = 0;
    this.save();
    void this.flush();
  }

  pending(): Queued[] {
    return [...this.items];
  }

  /**
   * 投递：**同一个人串行、不同的人并行**。
   *
   * - 同一个人的队列里，前一条没送到（可重试的失败 / 还在退避）就停在这儿，后面的不越过它：
   *   以前是「跳过它接着投下一条」，第一次联系时第 1 条吃一个 409、第 2 条却送到了，
   *   对方看到的顺序就颠倒了（接收方按到达顺序追加）。
   * - 不同的人互不等：一个连不上的人每条都要白等 4 秒超时，以前全局串行时会把发给在线的人的
   *   消息一起拖住。
   */
  async flush(): Promise<void> {
    if (this.flushing) {
      this.again = true;
      return;
    }
    this.flushing = true;
    try {
      do {
        this.again = false;
        const queues = new Map<string, Queued[]>();
        for (const item of this.items) {
          const queue = queues.get(item.peerId);
          if (queue) queue.push(item);
          else queues.set(item.peerId, [item]);
        }
        await Promise.all([...queues.values()].map((queue) => this.flushPeer(queue)));
      } while (this.again);
    } finally {
      this.flushing = false;
    }
  }

  private async flushPeer(queue: Queued[]): Promise<void> {
    for (const item of queue) {
      const now = Date.now();
      if (now - item.at > EXPIRE_MS) {
        this.settle(item, { ok: false, retryable: false, error: `超过 ${expireLabel()}没送到` });
        continue;
      }
      // 对方刚回到在线表（地址从空 / 旧地址变成新地址）：退避立刻作废，这一轮就试。
      // 没有这一步的话，对方上线时我们可能正卡在 60 秒的退避里，对方只露一面就下线了（#882）。
      const live = this.opts.locate?.(item.peerId);
      if (live && (!item.addr || live.addr !== item.addr || live.port !== item.port)) {
        this.opts.log(
          `改投 ${item.id.slice(0, 8)}：${item.addr || "（未知）"}:${item.port || "?"} → ${live.addr}:${live.port}`,
        );
        item.addr = live.addr;
        item.port = live.port;
        item.tries = 0;
        item.nextAt = 0;
        this.save();
      }
      // 队头还在退避：后面的陪它等（保序）。对方刚回来时上面已经把 nextAt 清零了。
      if (now < item.nextAt) return;
      const verdict = await this.opts.deliver(item);
      if (verdict.ok || !verdict.retryable) {
        this.settle(item, verdict);
        continue;
      }
      item.tries += 1;
      item.lastError = verdict.error;
      item.nextAt = Date.now() + Math.min(60_000, 1000 * 2 ** Math.min(item.tries, 6));
      this.opts.log(`再投 ${item.id.slice(0, 8)} → ${item.addr}:${item.port} 第 ${item.tries} 次：${verdict.error}`);
      this.save();
      return;
    }
  }

  private settle(item: Queued, verdict: Verdict): void {
    this.items = this.items.filter((other) => other.id !== item.id);
    this.save();
    this.opts.settled(item, verdict);
  }
}
