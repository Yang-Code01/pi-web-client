// 台球服务：房间注册表 + 三跳链路（页面 → 桥 → 本机 peer → 房主 peer）。
//
// 端点的取舍（与斗地主并存，互不影响）：
//   · 本机面 `/billiard/*`：**只对回环开放**，供本机桥转发；
//   · 局域网面 `/peer/billiard/*`：邀请来的对手直接打这台机器；
//   · 不用 `/peer/game/*`，也不改 `messages.ts` 的消息协议（邀请是正文里的固定文案，见 card.ts）。
// 权威状态只活在**开桌那台机器**的进程里；客人这边只做转发与缓存。

import { randomBytes, randomInt } from "node:crypto";
import { BilliardRoom, RoomError, type BilliardSnapshot, type Seat } from "./room.ts";
import { buildInvite } from "./card.ts";

export interface BilliardPeerRef {
  nodeId: string;
  nickname: string;
  addr: string;
  port: number;
}

export interface BilliardDeps {
  nodeId: string;
  nickname: string;
  /** 发一条文字消息（内网通的普通消息，邀请卡就是它的正文） */
  send: (to: string, text: string) => { ok: boolean };
  /** 当前在线对端（含 addr/port），用来把 nodeId 解成可以直连的地址 */
  peers: () => BilliardPeerRef[];
  /** 局域网请求超时（默认 4s，与斗地主的出站超时一致） */
  timeoutMs?: number;
}

export interface BilliardOpenResult {
  snapshot: BilliardSnapshot;
}

const TABLE_ID_RE = /^\d{4}$/;
const TOKEN_RE = /^[0-9a-f]{16}$/;
const DEFAULT_TIMEOUT = 4000;

export class BilliardService {
  /** 我自己开的那张桌（本机是权威端） */
  private mine: BilliardRoom | null = null;
  /** 我作为客人加入的那张桌 */
  private joined: { host: string; tableId: string; token: string } | null = null;
  private timer: NodeJS.Timeout | null = null;

  private readonly deps: BilliardDeps;

  constructor(deps: BilliardDeps) {
    this.deps = deps;
  }

  /** peer 启动时调一次：目前只用来清掉掉线的对手（物理在出杆时就算完了） */
  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.pulse(), 1000);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private pulse(): void {
    this.mine?.sweepOffline(Date.now());
  }

  // ── 本机面 ────────────────────────────────────────────────────────────

  open(practice: boolean): BilliardSnapshot {
    // 一个人同时只坐一张桌：开新桌先把远桌的座位退掉，否则对方会一直等一个已经走了的人。
    this.leaveRemote();
    const tableId = this.freshTableId();
    const token = randomBytes(8).toString("hex");
    const room = new BilliardRoom(
      tableId,
      token,
      { nodeId: this.deps.nodeId, nickname: this.deps.nickname, lastSeen: Date.now() },
      practice,
    );
    this.mine = room;
    return room.snapshot("host");
  }

  /** 邀请：给每个人发一条带桌号/加入码的普通消息 */
  invite(targets: string[]): { sent: number; tableId: string } {
    const room = this.mine;
    if (!room) throw new RoomError("先开一张桌再邀请", 409);
    if (room.phase === "finished") throw new RoomError("这局已经打完了，重开一张再邀请", 409);
    const text = buildInvite(room.tableId, room.token, this.deps.nickname);
    let sent = 0;
    const failed: string[] = [];
    for (const to of targets) {
      try {
        if (this.deps.send(to, text).ok) sent += 1;
        else failed.push(to);
      } catch {
        failed.push(to);
      }
    }
    if (!sent) throw new RoomError("一张都没发出去（对方可能不在线）", 400);
    void failed;
    return { sent, tableId: room.tableId };
  }

  /** 加入：自己是房主就走本地，否则问房主要一份快照 */
  async join(input: { host: string; tableId: string; token: string }): Promise<BilliardSnapshot> {
    const tableId = String(input.tableId ?? "");
    const token = String(input.token ?? "");
    if (!TABLE_ID_RE.test(tableId)) throw new RoomError("桌号不对（4 位数字）", 400);
    if (!TOKEN_RE.test(token)) throw new RoomError("加入码不对", 400);
    const host = String(input.host ?? "");
    if (!host) throw new RoomError("不知道房主是谁", 400);
    if (host === this.deps.nodeId) {
      const room = this.requireRoom(tableId, token);
      room.join(this.deps.nodeId, this.deps.nickname);
      return room.snapshot(room.seatOf(this.deps.nodeId));
    }
    const snap = await this.remote<BilliardSnapshot>(host, "/peer/billiard/join", {
      method: "POST",
      body: { tableId, token, nodeId: this.deps.nodeId, nickname: this.deps.nickname },
    });
    // 坐上别人的桌就当自己那张桌散了：`state()` 只认一张桌，留着本机的桌会让页面永远看到旧的。
    this.mine = null;
    this.joined = { host, tableId, token };
    return { ...snap, seat: snap.seat ?? "guest" };
  }

  async state(since = 0): Promise<BilliardSnapshot | null> {
    if (this.mine) {
      const seat: Seat | null = this.mine.seatOf(this.deps.nodeId);
      return this.mine.snapshot(seat, since);
    }
    if (!this.joined) return null;
    const { host, tableId, token } = this.joined;
    try {
      return await this.remote<BilliardSnapshot>(
        host,
        `/peer/billiard/state?tableId=${tableId}&token=${token}&nodeId=${encodeURIComponent(this.deps.nodeId)}&since=${since}`,
        { method: "GET" },
      );
    } catch (err) {
      // 房主那张桌没了（404/410）：把本地引用清掉，页面据此收起弹层
      const status = (err as { status?: number }).status;
      if (status === 404 || status === 410) this.joined = null;
      throw err;
    }
  }

  async shoot(power: number, aimX: number, aimY: number, rev?: number): Promise<BilliardSnapshot> {
    if (this.mine) {
      const room = this.mine;
      if (rev !== undefined && rev !== room.rev) throw new RoomError("状态已经变了，重来一次", 409);
      room.shoot(this.deps.nodeId, power, aimX, aimY);
      return room.snapshot(room.seatOf(this.deps.nodeId));
    }
    const j = this.joined;
    if (!j) throw new RoomError("你不在任何桌里", 409);
    return this.remote<BilliardSnapshot>(j.host, "/peer/billiard/shot", {
      method: "POST",
      body: { tableId: j.tableId, token: j.token, nodeId: this.deps.nodeId, power, aimX, aimY, rev },
    });
  }

  leave(): void {
    if (this.mine) this.mine.leave(this.deps.nodeId);
    this.leaveRemote();
  }

  /** 退掉远桌的座位（本机开的桌不动）。对方离线时这只是尽力而为，失败不影响本地状态。 */
  private leaveRemote(): void {
    const j = this.joined;
    if (!j) return;
    this.joined = null;
    void this.remote(j.host, "/peer/billiard/leave", {
      method: "POST",
      body: { tableId: j.tableId, token: j.token, nodeId: this.deps.nodeId },
    }).catch(() => undefined);
  }

  close(): void {
    this.mine = null;
  }

  restart(): BilliardSnapshot {
    const room = this.mine;
    if (!room) throw new RoomError("没有在打的桌", 409);
    room.restart();
    return room.snapshot(room.seatOf(this.deps.nodeId));
  }

  // ── 局域网面（由 http.ts 调） ─────────────────────────────────────────

  lanJoin(body: Record<string, unknown>): BilliardSnapshot {
    const room = this.requireRoom(String(body.tableId ?? ""), String(body.token ?? ""));
    const nodeId = String(body.nodeId ?? "");
    if (!nodeId) throw new RoomError("缺少 nodeId", 400);
    const nickname = String(body.nickname ?? "对手").slice(0, 40);
    room.join(nodeId, nickname);
    return room.snapshot(room.seatOf(nodeId));
  }

  lanState(query: URLSearchParams): BilliardSnapshot {
    const room = this.requireRoom(query.get("tableId") ?? "", query.get("token") ?? "");
    const nodeId = query.get("nodeId") ?? "";
    const seat = nodeId ? room.seatOf(nodeId) : null;
    if (seat) room.lastSeen(seat);
    return room.snapshot(seat, Number(query.get("since")) || 0);
  }

  lanShot(body: Record<string, unknown>): BilliardSnapshot {
    const room = this.requireRoom(String(body.tableId ?? ""), String(body.token ?? ""));
    const nodeId = String(body.nodeId ?? "");
    if (body.rev !== undefined && Number(body.rev) !== room.rev) {
      throw new RoomError("状态已经变了，重来一次", 409);
    }
    room.shoot(nodeId, Number(body.power) || 0, Number(body.aimX) || 0, Number(body.aimY) || 0);
    return room.snapshot(room.seatOf(nodeId));
  }

  lanLeave(body: Record<string, unknown>): { ok: boolean } {
    const room = this.requireRoom(String(body.tableId ?? ""), String(body.token ?? ""));
    room.leave(String(body.nodeId ?? ""));
    return { ok: true };
  }

  private requireRoom(tableId: string, token: string): BilliardRoom {
    const room = this.mine;
    if (!room || room.tableId !== tableId) throw new RoomError("没有这张桌", 404);
    if (room.token !== token) throw new RoomError("桌令牌不对", 403);
    return room;
  }

  private freshTableId(): string {
    for (let i = 0; i < 50; i++) {
      const id = String(randomInt(1000, 10000));
      if (!this.mine || this.mine.tableId !== id) return id;
    }
    return String(randomInt(1000, 10000));
  }

  /** 把 nodeId 解成可以直连的地址，然后发一跳（错误码原样带回页面） */
  private async remote<T>(
    host: string,
    path: string,
    init: { method: "GET" | "POST"; body?: unknown },
  ): Promise<T> {
    const peer = this.deps.peers().find((p) => p.nodeId === host);
    if (!peer) throw new RoomError("找不到房主（他可能离线了）", 502);
    const url = `http://${hostAddr(peer.addr)}:${peer.port}${path}`;
    let res: Response;
    try {
      res = await fetch(url, {
        method: init.method,
        headers: init.body === undefined ? undefined : { "content-type": "application/json" },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        signal: AbortSignal.timeout(this.deps.timeoutMs ?? DEFAULT_TIMEOUT),
      });
    } catch (err) {
      throw new RoomError(`连不上房主：${(err as Error).message}`, 502);
    }
    const text = await res.text();
    let data: any = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { error: text.slice(0, 200) || `HTTP ${res.status}` };
    }
    if (!res.ok) throw new RoomError(data?.error ?? `房主回了 HTTP ${res.status}`, res.status === 409 ? 409 : 502);
    return data as T;
  }
}

/** IPv6 要加方括号，否则 `http://fe80::1:7788` 会被解析成别的东西 */
export function hostAddr(addr: string): string {
  return addr.includes(":") ? `[${addr}]` : addr;
}
