import { randomBytes, randomInt } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Messages } from "../../messages.ts";
import { asRecord, asText, inviteText, normalizeInvite, type GameInvite } from "../card.ts";
import { BilliardsFrames, BilliardsRemoteFrames, type BilliardsFrameFeed } from "./frames.ts";
import { BilliardsMatch } from "./match.ts";
import { BilliardsError, type BilliardsAction, type BilliardsState } from "./types.ts";

/**
 * 中八的服务层（#940 练习台 + #942 好友对局）：开桌、邀请、三跳通路、座位口令都在这里，
 * 物理与先后手在 `BilliardsMatch`。
 *
 * 页面只认本机 peer 的回环口；本机 peer 再出站去房主那台（与斗地主 D510 同一套通路）。
 * 权威状态只在房主进程里：客人的 state / act 都是转发，替别人打不了杆（要座位口令）。
 */

export type { BilliardsAction, BilliardsMatchResult, BilliardsSeatView, BilliardsState } from "./types.ts";
export { BilliardsError } from "./types.ts";

export interface BilliardsDeps {
  nodeId: string;
  nickname: () => string;
  /** 出站找房主用；单人练习不接网络时可以不传。 */
  discovery?: { byId(id: string): { addr: string; port: number } | null };
  /** 发邀请卡用；不传就发不出邀请。 */
  messages?: Messages;
  log?: (msg: string) => void;
  /** 测试注入时钟；不传就用 `Date.now`。 */
  now?: () => number;
  /** 客人座位口令的落盘位置；不传就只在内存（测试）。 */
  storePath?: string;
  /** 滚球时广播帧的帧率（60 / 30）；不传就用 60Hz，低配机器传 30。 */
  frameHz?: number;
}

/** 本机坐在别人的桌上时记住的东西；key 是那一座的口令。 */
interface GuestSeat {
  tableId: string;
  token: string;
  host: string;
  key: string;
}

const LAN = "/peer/game/billiards";
/** 关掉的桌留这么久：客人再来拉状态能拿到 410「桌主已离开」，而不是 404「没这桌」。 */
const CLOSED_TTL_MS = 30_000;

export class BilliardsService {
  /** 本机开的那张桌（房主视角）。 */
  private match: BilliardsMatch | null = null;
  /** 本机坐在别人桌上的那一座。 */
  private guest: GuestSeat | null = null;
  private closed: { tableId: string; at: number } | null = null;
  /** 房主这台的帧泵；开台时建，关桌时停（帧绝不落盘，SPEC §6.3）。 */
  private hostFrames: BilliardsFrames | null = null;
  /** 客人这台的帧转播；有人订阅才连房主。 */
  private guestFrames: BilliardsRemoteFrames | null = null;
  private readonly deps: BilliardsDeps;
  private readonly guestPath?: string;

  constructor(deps: BilliardsDeps) {
    this.deps = deps;
    this.guestPath = deps.storePath;
    this.guest = this.loadGuest();
  }

  /** 开一张桌：`ai: true` 开人机练习桌（1 号座是电脑，不邀请、不联网）。 */
  open(opts: { ai?: boolean } = {}): BilliardsState {
    if (this.match) return this.match.viewFor(this.deps.nodeId);
    if (this.guest) throw new BilliardsError("你正坐在别人的桌上，先离开那张", 409);
    const tableId = String(randomInt(1000, 10000));
    const token = randomBytes(8).toString("hex");
    this.match = new BilliardsMatch({
      tableId,
      token,
      host: this.deps.nodeId,
      hostName: this.deps.nickname(),
      now: this.now(),
      ai: opts.ai === true,
    });
    this.closed = null;
    this.hostFrames = new BilliardsFrames(this.match, { now: () => this.now(), hz: this.deps.frameHz });
    this.deps.log?.(`中八开台 ${tableId}`);
    return this.match.viewFor(this.deps.nodeId);
  }

  /** 把邀请卡发给一个人或一个群：卡片挂在普通文字消息上，旧客户端只看到那句正文。 */
  invite(targets: string[]): { ok: true; sent: number; failed: string[] } {
    const match = this.match;
    if (!match) throw new BilliardsError("先开一张桌再邀请", 409);
    if (match.ai) throw new BilliardsError("人机练习桌不用邀请", 409);
    const messages = this.deps.messages;
    if (!messages) throw new BilliardsError("这台机器还没有消息通道", 503);
    const nickname = this.deps.nickname();
    const invite: GameInvite = {
      tableId: match.tableId,
      token: match.token,
      host: this.deps.nodeId,
      hostName: nickname,
      kind: "billiards",
    };
    const text = inviteText(nickname, "billiards");
    let sent = 0;
    const failed: string[] = [];
    for (const to of targets) {
      try {
        messages.send(to, text, undefined, undefined, { game: invite });
        sent++;
      } catch (err) {
        failed.push(`${to.slice(0, 8)}：${(err as Error).message}`);
      }
    }
    if (!sent && failed.length) throw new BilliardsError(`一张都没发出去（${failed.join("；")}）`, 400);
    if (failed.length) this.deps.log?.(`中八邀请没送到：${failed.join("；")}`);
    return { ok: true, sent, failed };
  }

  async state(): Promise<BilliardsState> {
    if (this.match) {
      // 轮询也算「人还在」（D510）：先心跳再 tick，回来的这一下就不会被托管抢杆。
      const now = this.now();
      this.match.heartbeat(this.deps.nodeId, now);
      this.match.tick(now);
      return this.match.viewFor(this.deps.nodeId);
    }
    if (!this.guest) throw new BilliardsError("还没开台", 404);
    const guest = this.guest;
    try {
      const { state } = await this.remote<BilliardsState>(guest, "state", {
        nodeId: this.deps.nodeId,
        key: guest.key,
      });
      return state;
    } catch (err) {
      // 房主关桌 / 进程没了：把本机的「我还坐着」清掉，页面回大厅。
      if (err instanceof BilliardsError && (err.status === 404 || err.status === 410)) this.setGuest(null);
      throw err;
    }
  }

  async act(action: BilliardsAction, rev: number): Promise<BilliardsState> {
    if (this.match) {
      const now = this.now();
      this.match.heartbeat(this.deps.nodeId, now);
      this.match.tick(now);
      return this.match.act(this.deps.nodeId, action, rev);
    }
    if (!this.guest) throw new BilliardsError("还没开台", 404);
    const { state } = await this.remote<BilliardsState>(this.guest, "act", {
      nodeId: this.deps.nodeId,
      key: this.guest.key,
      act: action,
      rev,
    });
    return state;
  }

  /** 加入邀请卡上的那张桌：自己的桌就坐回原座，别人的桌出站去要一个客人座位。 */
  async join(input: unknown): Promise<BilliardsState> {
    const invite = normalizeInvite(input);
    if (!invite) throw new BilliardsError("邀请卡格式不对", 400);
    if (invite.kind !== "billiards") throw new BilliardsError("这张邀请不是中八", 400);
    if (this.match) {
      if (invite.tableId !== this.match.tableId) throw new BilliardsError("你已经开了一张桌，先关掉它", 409);
      if (invite.token !== this.match.token) throw new BilliardsError("桌令牌不对", 403);
      // 房主自己的桌：座位在开台时就建好了，不能再拿一张没有口令的 join 去碰它。
      return this.match.viewFor(this.deps.nodeId);
    }
    if (invite.host === this.deps.nodeId) throw new BilliardsError("桌主已离开", 410);
    // 已经坐在别的桌上：先退掉旧座，别留一张幽灵座位。
    if (this.guest && this.guest.tableId !== invite.tableId) await this.leave();
    const seat: GuestSeat = {
      tableId: invite.tableId,
      token: invite.token,
      host: invite.host,
      key: this.guest?.tableId === invite.tableId ? this.guest.key : "",
    };
    const joined = await this.remote<BilliardsState>(seat, "join", {
      ...invite,
      nodeId: this.deps.nodeId,
      nickname: this.deps.nickname(),
      key: seat.key || undefined,
    });
    if (!joined.key) throw new BilliardsError("房主没回座位口令", 502);
    this.setGuest({ ...seat, key: joined.key });
    return joined.state;
  }

  /** 离开：房主离开就是关桌（客人收到 410），客人离开由房主判负。 */
  async leave(): Promise<{ ok: true }> {
    if (this.match) {
      this.closeTable();
      return { ok: true };
    }
    const guest = this.guest;
    if (!guest) return { ok: true };
    this.setGuest(null);
    // 离开不带 rev：带 0 会被房主当成「状态落后」回 409，座位一直挂到掉线扫描。
    await this.remote<BilliardsState>(guest, "act", {
      nodeId: this.deps.nodeId,
      key: guest.key,
      act: { kind: "leave" },
    }).catch(() => null);
    return { ok: true };
  }

  close(): { ok: true } {
    if (!this.match) throw new BilliardsError("你没有开桌", 409);
    this.closeTable();
    return { ok: true };
  }

  /**
   * 滚球阶段给这台机器开的帧流：房主读自己的桌，客人转播房主的桌。
   * 没开桌 / 没坐下就 404 —— 没人可播时不该挂一条空流。
   */
  framesFeed(): BilliardsFrameFeed {
    if (this.hostFrames) return this.hostFrames;
    if (!this.guest) throw new BilliardsError("还没开台", 404);
    const guest = this.guest;
    this.guestFrames ??= new BilliardsRemoteFrames({
      open: (signal) => this.openRemoteFrames(guest, signal),
      log: this.deps.log,
    });
    return this.guestFrames;
  }

  // ---------------------------------------------------------------- 局域网面（客人 → 房主）

  lanJoin(raw: unknown): { state: BilliardsState; key: string } {
    const body = asRecord(raw);
    const match = this.requireTable(body.tableId, body.token);
    const nodeId = asText(body.nodeId);
    if (!nodeId) throw new BilliardsError("缺少 nodeId", 400);
    if (nodeId === this.deps.nodeId) throw new BilliardsError("这是房主自己的座位", 403);
    const now = this.now();
    match.heartbeat(nodeId, now);
    match.tick(now);
    const seat = match.join(nodeId, asText(body.nickname), body.key === undefined ? undefined : asText(body.key), now);
    return { state: match.viewFor(nodeId), key: seat.key };
  }

  lanState(query: {
    tableId?: string | null;
    token?: string | null;
    nodeId?: string | null;
    key?: string | null;
  }): BilliardsState {
    const match = this.requireTable(query.tableId, query.token);
    const nodeId = asText(query.nodeId);
    if (!nodeId) throw new BilliardsError("缺少 nodeId", 400);
    this.requireSeatKey(match, nodeId, query.key);
    const now = this.now();
    match.heartbeat(nodeId, now);
    match.tick(now);
    return match.viewFor(nodeId);
  }

  /** 客人要房主那台的帧流：座位口令校验与 state 完全一样，拿不到口令就看不到球。 */
  lanFrames(query: {
    tableId?: string | null;
    token?: string | null;
    nodeId?: string | null;
    key?: string | null;
  }): BilliardsFrameFeed {
    const match = this.requireTable(query.tableId, query.token);
    this.requireSeatKey(match, asText(query.nodeId), query.key);
    return this.framesFeed();
  }

  lanAct(raw: unknown): BilliardsState {
    const body = asRecord(raw);
    const match = this.requireTable(body.tableId, body.token);
    const nodeId = asText(body.nodeId);
    if (!nodeId) throw new BilliardsError("缺少 nodeId", 400);
    this.requireSeatKey(match, nodeId, body.key);
    const act = body.act;
    if (!act || typeof act !== "object" || typeof (act as BilliardsAction).kind !== "string") {
      throw new BilliardsError("act 格式不对", 400);
    }
    const now = this.now();
    match.heartbeat(nodeId, now);
    match.tick(now);
    // 离开不带 rev（离开的这一下不该因为「状态落后」被拒），和斗地主的 round-free 动作同一个道理。
    if ((act as { kind: string }).kind === "leave") return match.leave(nodeId);
    const rev = Number(body.rev);
    // 漏带 rev 的击球会被当成「不比版本」：409 与重复提交去重一起失效，入口直接 400。
    if (!Number.isInteger(rev)) throw new BilliardsError("缺少 rev", 400);
    return match.act(nodeId, act as BilliardsAction, rev);
  }

  // ---------------------------------------------------------------- 内部

  private setGuest(guest: GuestSeat | null): void {
    this.guest = guest;
    this.guestFrames?.stop();
    this.guestFrames = null;
    if (!this.guestPath) return;
    try {
      if (!guest) {
        rmSync(this.guestPath, { force: true });
        return;
      }
      mkdirSync(dirname(this.guestPath), { recursive: true });
      const tmp = `${this.guestPath}.tmp`;
      writeFileSync(tmp, JSON.stringify(guest), "utf8");
      renameSync(tmp, this.guestPath);
    } catch (err) {
      this.deps.log?.(`中八座位口令落盘失败：${(err as Error).message}`);
    }
  }

  private loadGuest(): GuestSeat | null {
    if (!this.guestPath) return null;
    try {
      const raw = JSON.parse(readFileSync(this.guestPath, "utf8")) as Partial<GuestSeat>;
      if (
        typeof raw.tableId !== "string" ||
        typeof raw.token !== "string" ||
        typeof raw.host !== "string" ||
        typeof raw.key !== "string" ||
        !raw.tableId ||
        !raw.token ||
        !raw.host ||
        !raw.key
      ) {
        return null;
      }
      return { tableId: raw.tableId, token: raw.token, host: raw.host, key: raw.key };
    } catch {
      return null;
    }
  }

  private closeTable(): void {
    const match = this.match;
    this.match = null;
    this.hostFrames?.stop();
    this.hostFrames = null;
    if (match) this.closed = { tableId: match.tableId, at: this.now() };
  }

  private requireSeatKey(match: BilliardsMatch, nodeId: string, key: unknown): void {
    // nodeId 在快照里是公开的：只凭它等于能替别人看球、出杆。
    if (!key || asText(key) !== match.seatKey(nodeId)) throw new BilliardsError("这张桌不认这个座位", 403);
  }

  private requireTable(tableId: unknown, token: unknown): BilliardsMatch {
    if (this.match) {
      if (asText(tableId) !== this.match.tableId) throw new BilliardsError("没有这张桌", 404);
      if (asText(token) !== this.match.token) throw new BilliardsError("桌令牌不对", 403);
      return this.match;
    }
    if (this.closed) {
      if (this.now() - this.closed.at >= CLOSED_TTL_MS) this.closed = null;
      else if (asText(tableId) === this.closed.tableId) throw new BilliardsError("桌主已离开", 410);
    }
    throw new BilliardsError("没有这张桌", 404);
  }

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  /** 客人的帧流：出站到房主的局域网接口，同一条口令、同一条发现通路。 */
  private openRemoteFrames(guest: GuestSeat, signal: AbortSignal): Promise<Response> {
    const peer = this.deps.discovery?.byId(guest.host);
    if (!peer) throw new BilliardsError("房主不在网上（可能刚重启），稍后再试", 503);
    const url =
      `http://${peer.addr}:${peer.port}${LAN}/frames` +
      `?tableId=${encodeURIComponent(guest.tableId)}&token=${encodeURIComponent(guest.token)}` +
      `&nodeId=${encodeURIComponent(this.deps.nodeId)}&key=${encodeURIComponent(guest.key)}`;
    return fetch(url, { headers: { accept: "application/x-ndjson" }, signal });
  }

  /** 出站到房主那台 peer。`seat` 由调用方给：join 那一刻 `this.guest` 还没写进去。 */
  private async remote<T>(
    seat: GuestSeat,
    path: "join" | "state" | "act",
    body: Record<string, unknown>,
  ): Promise<{ state: T; key?: string }> {
    const peer = this.deps.discovery?.byId(seat.host);
    if (!peer) throw new BilliardsError("房主不在网上（可能刚重启），稍后再试", 503);
    const base = `http://${peer.addr}:${peer.port}${LAN}`;
    const url =
      path === "state"
        ? `${base}/state?tableId=${encodeURIComponent(seat.tableId)}&token=${encodeURIComponent(seat.token)}&nodeId=${encodeURIComponent(asText(body.nodeId))}&key=${encodeURIComponent(asText(body.key))}`
        : `${base}/${path}`;
    const res = await fetch(url, {
      method: path === "state" ? "GET" : "POST",
      headers: { "content-type": "application/json" },
      body: path === "state" ? undefined : JSON.stringify({ tableId: seat.tableId, token: seat.token, ...body }),
      signal: AbortSignal.timeout(4000),
    }).catch((err: Error) => {
      throw new BilliardsError(`连不上房主：${err.message}`, 502);
    });
    const data = (await res.json().catch(() => ({}))) as { state?: T; key?: string; error?: string };
    if (!res.ok) {
      throw new BilliardsError(
        data?.error ?? `房主回 ${res.status}`,
        res.status,
        data?.state as BilliardsState | undefined,
      );
    }
    if (!data?.state) throw new BilliardsError("房主没回状态", 502);
    return { state: data.state, ...(typeof data.key === "string" ? { key: data.key } : {}) };
  }
}
