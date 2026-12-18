/**
 * 随手问的生命周期（#86 / #1068）：当前是哪一条、清空、暂停 / 恢复。
 *
 * 从 `sessions.ts` 拆出来（#1068）—— 那份文件有行数棘轮；这里只认调用方给的几个出口，
 * 不碰会话注册表本身。当前随手问的 id 还写一份到临时目录里的记录里：旧壳的快照不带身份时，
 * 新脑靠它把同一条随手问接回来。
 */
import { readScratchRecord, writeScratchRecord } from "./scratch-store.ts";

/** 随手问会话对这份逻辑透露的最小形状；`Session` 结构上满足它。 */
export interface ScratchSession {
  readonly live: boolean;
  readonly state: { id: string; scratch?: boolean; paused?: boolean };
  scratchClear(): Promise<void>;
  pauseScratch(): Promise<void>;
  setScratchPaused(paused: boolean): void;
}

export interface ScratchHost<S extends ScratchSession> {
  get(id: string): S | undefined;
  openLive(id: string): Promise<unknown>;
  create(): Promise<S>;
  /** 旧壳 / 暂停着没被接管的随手问：按盘上线索把对象建回来（不拉起 pi）。 */
  restore(id: string): S | null;
}

export class ScratchOps<S extends ScratchSession> {
  private id: string | null = null;
  /** Two tabs may toggle together; serialize lifecycle changes so close and resume cannot cross. */
  private transition: Promise<void> = Promise.resolve();

  private readonly host: ScratchHost<S>;

  constructor(host: ScratchHost<S>) {
    this.host = host;
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.transition;
    let release!: () => void;
    this.transition = new Promise<void>((resolve) => (release = resolve));
    return previous.then(operation).finally(release);
  }

  /** 换脑接管了一条随手问：认回它，并让记录指向它（旧壳下它就是换脑前发的那条）。 */
  noteAdopted(id: string, paused = false): void {
    if (this.id && this.id !== id) return;
    this.id = id;
    writeScratchRecord({ id, paused });
  }

  /**
   * 随手问 (#86): a session that is on no list, has its own longer idle rule and is never reaped by
   * the watermark. Opened lazily — the first click pays the cold start, nothing after it does — and
   * woken the ordinary way (resume) when it has slept.
   */
  async scratchSession(): Promise<S> {
    if (this.id) {
      const existing = this.host.get(this.id);
      if (existing) {
        if (!existing.live && !existing.state.paused) await this.host.openLive(this.id);
        return existing;
      }
      this.id = null;
    }
    // #1068：旧壳的快照不带身份，换脑后内存里没有当前 id —— 从临时目录里的记录认回来。
    const rec = readScratchRecord();
    if (rec) {
      let restored = this.host.get(rec.id);
      if (!restored && rec.paused) restored = this.host.restore(rec.id) ?? undefined;
      if (restored?.state.scratch) {
        this.id = restored.state.id;
        if (!rec.paused && !restored.live) await this.host.openLive(this.id);
        return restored;
      }
    }
    const session = await this.host.create();
    this.id = session.state.id;
    writeScratchRecord({ id: this.id, paused: false });
    return session;
  }

  /** 「清空」: a fresh session inside the same pi process (#86), or an empty paused one (#367). */
  async clearScratch(): Promise<S> {
    const session = await this.scratchSession();
    await session.scratchClear();
    return session;
  }

  async pauseScratch(): Promise<S> {
    return this.serialize(async () => {
      const session = this.require();
      await session.pauseScratch();
      writeScratchRecord({ id: session.state.id, paused: true });
      return session;
    });
  }

  async resumeScratch(): Promise<S> {
    return this.serialize(async () => {
      const session = this.require();
      if (!session.state.paused) throw new Error("随手问没有暂停");
      session.setScratchPaused(false);
      try {
        await this.host.openLive(session.state.id);
      } catch (err) {
        session.setScratchPaused(true);
        throw err;
      }
      writeScratchRecord({ id: session.state.id, paused: false });
      return session;
    });
  }

  isPaused(id: string): boolean {
    const session = this.host.get(id);
    return Boolean(session?.state.scratch && session.state.paused);
  }

  private require(): S {
    const session = this.id ? this.host.get(this.id) : undefined;
    if (!session) throw new Error("随手问还没有打开");
    return session;
  }
}
