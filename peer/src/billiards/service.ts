/**
 * 中八服务层：开桌 / 邀请 / 座位口令 / 轮询 / 成绩，和斗地主（D510）走同一套内网通外壳。
 * 权威对局状态只在房主进程内存里；页面只连本机 peer 的回环接口，本机 peer 再出站找房主。
 */
import { randomBytes, randomInt } from "node:crypto";
import { readJson, statePath, writeJson } from "../config.ts";
import type { Messages } from "../messages.ts";
import {
  billiardsInviteText,
  billiardsResultText,
  normalizeBilliardsInvite,
  normalizeBilliardsResult,
  type BilliardsInvite,
  type BilliardsResultPayload,
} from "./card.ts";
import { BilliardsError, BilliardsRoom, type BilliardsAction, type BilliardsWireState } from "./room.ts";
import { BilliardsScoreStore, type BilliardsScoreBook } from "./scores.ts";

export interface BilliardsDeps {
  nodeId: string;
  nickname: () => string;
  discovery: { byId(id: string): { addr: string; port: number } | null };
  messages: Messages;
  log: (msg: string) => void;
  now?: () => number;
}

export interface CurrentBilliards {
  tableId: string;
  token: string;
  host: string;
  role: "host" | "guest";
  key?: string;
}

export interface BilliardsScoresView extends BilliardsScoreBook {
  me: string;
}

export interface BilliardsAct {
  kind: string;
  [key: string]: unknown;
}

const TICK_MS = 500;
const CLOSED_TTL_MS = 30_000;
const TABLE_ID_RE = /^\d{4}$/;
const TOKEN_RE = /^[0-9a-f]{16}$/;

const asRecord = (v: unknown): Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const asText = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const isFreeKind = (kind: string): boolean => kind === "ready" || kind === "emote";

export class BilliardsService {
  private room: BilliardsRoom | null = null;
  private current: CurrentBilliards | null = null;
  private closedAt = 0;
  private timer: NodeJS.Timeout | null = null;
  private readonly scores: BilliardsScoreStore;
  private readonly file = statePath("billiards", "current.json");
  private readonly deps: BilliardsDeps;
  private readonly now: () => number;

  constructor(deps: BilliardsDeps) {
    this.deps = deps;
    this.now = deps.now ?? (() => Date.now());
    this.scores = new BilliardsScoreStore(deps.nodeId, deps.log, statePath("billiards", "scores.json"));
  }

  start(): void {
    this.current = this.restore();
    if (this.current?.role === "host") {
      // 桌子只在内存里：进程重启后房主那桌已经没了，别让页面以为还坐着。
      this.current = null;
      this.save();
    }
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private restore(): CurrentBilliards | null {
    const raw = readJson<Partial<CurrentBilliards>>(this.file, {});
    if (typeof raw.tableId !== "string" || !TABLE_ID_RE.test(raw.tableId)) return null;
    if (typeof raw.token !== "string" || !TOKEN_RE.test(raw.token)) return null;
    if (typeof raw.host !== "string" || !raw.host) return null;
    if (raw.role !== "host" && raw.role !== "guest") return null;
    const key = typeof raw.key === "string" && raw.key ? raw.key : undefined;
    if (raw.role === "guest" && !key) return null;
    return { tableId: raw.tableId, token: raw.token, host: raw.host, role: raw.role, ...(key ? { key } : {}) };
  }

  private save(): void {
    try {
      if (this.current) writeJson(this.file, this.current);
      else writeJson(this.file, {});
    } catch (err) {
      this.deps.log(`中八位置落盘失败：${(err as Error).message}`);
    }
  }

  private forget(): void {
    this.current = null;
    this.save();
  }

  private requireCurrent(): CurrentBilliards {
    if (!this.current) throw new BilliardsError("当前不在任何桌上", 404);
    return this.current;
  }

  // ---------------------------------------------------------------- 房主侧

  open(): CurrentBilliards {
    if (this.room && !this.room.closed) throw new BilliardsError("已经开了一张桌，先把那张关掉", 409);
    if (this.current?.role === "guest") throw new BilliardsError("你正坐在别人的桌上，先离开那张", 409);
    const tableId = String(randomInt(1000, 10000));
    const token = randomBytes(8).toString("hex");
    this.room = new BilliardsRoom({
      tableId,
      token,
      host: this.deps.nodeId,
      hostName: this.deps.nickname(),
      now: this.now,
    });
    this.closedAt = 0;
    this.current = { tableId, token, host: this.deps.nodeId, role: "host" };
    this.save();
    this.deps.log(`开了中八桌 ${tableId}`);
    return this.current;
  }

  invite(targets: string[]): { ok: true; sent: number; failed: string[] } {
    if (!this.room || this.room.closed || this.current?.role !== "host")
      throw new BilliardsError("先开一张桌再邀请", 409);
    const invite: BilliardsInvite = {
      kind: "billiards",
      tableId: this.current.tableId,
      token: this.current.token,
      host: this.deps.nodeId,
      hostName: this.deps.nickname(),
    };
    const text = billiardsInviteText(this.deps.nickname());
    let sent = 0;
    const failed: string[] = [];
    for (const to of targets) {
      try {
        this.deps.messages.send(to, text, undefined, undefined, { game: invite });
        sent++;
      } catch (err) {
        failed.push(`${to.slice(0, 8)}：${(err as Error).message}`);
      }
    }
    if (!sent && failed.length) throw new BilliardsError(`一张都没发出去（${failed.join("；")}）`, 400);
    if (failed.length) this.deps.log(`中八邀请没送到：${failed.join("；")}`);
    return { ok: true, sent, failed };
  }

  close(): { ok: true } {
    if (!this.room || this.room.closed || this.current?.role !== "host") throw new BilliardsError("你没有开桌", 409);
    this.room.closeByHost();
    this.closedAt = this.now();
    this.current = null;
    this.save();
    return { ok: true };
  }

  private flushSettle(): void {
    const room = this.room;
    if (!room) return;
    const due = room.settleDue();
    if (!due) return;
    const at = this.now();
    const hostWon = due.winnerSeat === 0;
    this.scores.record({
      id: `online:${room.tableId}:${due.roundId}`,
      mode: "online",
      won: hostWon,
      opponent: room.nameOf(1),
      reason: due.reason ?? undefined,
      at,
    });
    const guestId = room.nodeOf(1);
    if (!guestId) return;
    const payload: BilliardsResultPayload = {
      kind: "billiards",
      host: this.deps.nodeId,
      tableId: room.tableId,
      roundId: due.roundId,
      winnerSeat: due.winnerSeat,
      winnerName: room.nameOf(due.winnerSeat),
      loserName: room.nameOf(due.winnerSeat === 0 ? 1 : 0),
      reason: due.reason,
      score: due.score,
      at,
    };
    try {
      this.deps.messages.send(guestId, billiardsResultText(payload, 1), undefined, undefined, {
        gameResult: payload,
      });
    } catch (err) {
      this.deps.log(`中八成绩没送到：${(err as Error).message}`);
    }
  }

  // ---------------------------------------------------------------- 客人 / 页面

  async join(input: unknown): Promise<{ state: BilliardsWireState }> {
    let invite: BilliardsInvite;
    try {
      invite = normalizeBilliardsInvite(input);
    } catch {
      throw new BilliardsError("邀请卡格式不对", 400);
    }
    this.assertCanJoin(invite);
    if (this.current?.role === "guest" && this.current.tableId !== invite.tableId) await this.leave();
    return invite.host === this.deps.nodeId ? this.joinOwn(invite) : this.joinRemote(invite);
  }

  private assertCanJoin(invite: BilliardsInvite): void {
    const mine = this.current;
    if (!this.room || this.room.closed || mine?.role !== "host") return;
    if (mine.tableId !== invite.tableId) throw new BilliardsError("你已经开了一张桌，先关掉它", 409);
  }

  private joinOwn(invite: BilliardsInvite): { state: BilliardsWireState } {
    if (!this.room || this.room.closed || this.room.tableId !== invite.tableId || this.room.token !== invite.token) {
      throw new BilliardsError("这张桌已经散了", 410);
    }
    this.room.touch(0, this.now());
    this.current = { tableId: invite.tableId, token: invite.token, host: invite.host, role: "host" };
    this.save();
    return { state: this.room.snapshot(this.now()) };
  }

  private async joinRemote(invite: BilliardsInvite): Promise<{ state: BilliardsWireState }> {
    const joined = await this.remote<BilliardsWireState>(
      { ...invite, role: "guest" },
      "join",
      {
        tableId: invite.tableId,
        token: invite.token,
        nodeId: this.deps.nodeId,
        nickname: this.deps.nickname(),
        key: this.current?.tableId === invite.tableId ? this.current.key : undefined,
      },
      this.now(),
    );
    if (!joined.key) throw new BilliardsError("房主没回座位口令", 502);
    this.current = { tableId: invite.tableId, token: invite.token, host: invite.host, role: "guest", key: joined.key };
    this.save();
    return { state: joined.state };
  }

  async state(): Promise<{ state: BilliardsWireState }> {
    const current = this.requireCurrent();
    if (current.role === "host") {
      if (!this.room || this.room.closed) throw new BilliardsError("这张桌已经散了", 410);
      this.room.touch(0, this.now());
      return { state: this.room.snapshot(this.now()) };
    }
    try {
      const { state } = await this.remote<BilliardsWireState>(
        current,
        "state",
        {
          nodeId: this.deps.nodeId,
          key: current.key,
        },
        this.now(),
      );
      return { state };
    } catch (err) {
      if (err instanceof BilliardsError && (err.status === 404 || err.status === 410)) {
        this.forget();
        throw new BilliardsError("桌主已离开", 410);
      }
      throw err;
    }
  }

  async act(act: BilliardsAct, rev: number, roundId: string): Promise<{ state: BilliardsWireState }> {
    const current = this.requireCurrent();
    if (!act || typeof act !== "object" || typeof act.kind !== "string") throw new BilliardsError("act 格式不对", 400);
    if (current.role === "host") {
      if (!this.room || this.room.closed) throw new BilliardsError("这张桌已经散了", 410);
      const state = this.room.apply(this.deps.nodeId, act as unknown as BilliardsAction, { rev, roundId }, this.now());
      this.flushSettle();
      return { state };
    }
    const { state } = await this.remote<BilliardsWireState>(
      current,
      "act",
      {
        nodeId: this.deps.nodeId,
        key: current.key,
        act,
        rev,
        roundId,
      },
      this.now(),
    );
    return { state };
  }

  async leave(): Promise<{ ok: true }> {
    const current = this.current;
    if (!current) return { ok: true };
    if (current.role === "host") {
      if (this.room && !this.room.closed) {
        this.room.closeByHost();
        this.closedAt = this.now();
      }
    } else {
      await this.remote<unknown>(
        current,
        "act",
        {
          nodeId: this.deps.nodeId,
          key: current.key,
          act: { kind: "leave" },
        },
        this.now(),
      ).catch(() => null);
    }
    this.forget();
    return { ok: true };
  }

  // ---------------------------------------------------------------- 成绩

  scoresView(): BilliardsScoresView {
    return { ...this.scores.read(), me: this.deps.nodeId };
  }

  recordLocalResult(raw: unknown): BilliardsScoresView {
    const body = asRecord(raw);
    const mode = asText(body.mode);
    if (mode === "practice") return this.scoresView();
    if (mode !== "ai") throw new BilliardsError("模式不对", 400);
    if (typeof body.won !== "boolean") throw new BilliardsError("缺少胜负", 400);
    const roundId = asText(body.roundId).slice(0, 80);
    if (!roundId) throw new BilliardsError("缺少局号", 400);
    const diff = body.difficulty === 0 || body.difficulty === 1 || body.difficulty === 2 ? body.difficulty : undefined;
    const at = Number.isFinite(Number(body.at)) ? Number(body.at) : this.now();
    this.scores.record({
      id: `local:ai:${roundId}`,
      mode: "ai",
      won: body.won,
      ...(diff !== undefined ? { difficulty: diff } : {}),
      ...(typeof body.reason === "string" ? { reason: body.reason.slice(0, 40) } : {}),
      at,
    });
    return this.scoresView();
  }

  /** 别人投过来的中八成绩：只认房主本人发来的，且我确实坐在那张桌上。 */
  recordResult(raw: unknown, from: string): boolean {
    let payload: BilliardsResultPayload;
    try {
      payload = normalizeBilliardsResult(raw);
    } catch {
      this.deps.log("收到的中八成绩格式不对，已忽略");
      return false;
    }
    if (from !== payload.host) {
      this.deps.log(`中八成绩来路不对（${from.slice(0, 8)} 冒充 ${payload.host.slice(0, 8)}），已忽略`);
      return false;
    }
    const current = this.current;
    if (current?.role !== "guest" || current.host !== payload.host || current.tableId !== payload.tableId) {
      this.deps.log("中八成绩与我当前坐的桌对不上，已忽略");
      return false;
    }
    const won = payload.winnerSeat === 1;
    return this.scores.record({
      id: `remote:${payload.host}:${payload.tableId}:${payload.roundId}`,
      mode: "online",
      won,
      opponent: (won ? payload.loserName : payload.winnerName) ?? "",
      reason: payload.reason ?? undefined,
      at: payload.at ?? this.now(),
    });
  }

  // ---------------------------------------------------------------- 局域网（房主侧）

  private requireRoom(tableId: unknown, token: unknown): BilliardsRoom {
    const room = this.room;
    if (!room) throw new BilliardsError("没有这张桌", 404);
    if (room.closed) {
      if (asText(tableId) === room.tableId) throw new BilliardsError("这张桌已经散了", 410);
      throw new BilliardsError("没有这张桌", 404);
    }
    if (asText(tableId) !== room.tableId) throw new BilliardsError("没有这张桌", 404);
    if (asText(token) !== room.token) throw new BilliardsError("桌令牌不对", 403);
    return room;
  }

  private requireSeatKey(room: BilliardsRoom, nodeId: string, key: unknown): void {
    const seat = room.seatOf(nodeId);
    const expected = room.keyOf(seat);
    if (!expected || asText(key) !== expected) throw new BilliardsError("这张桌不认这个座位", 403);
  }

  lanJoin(raw: unknown): { state: BilliardsWireState; key: string } {
    const body = asRecord(raw);
    const room = this.requireRoom(body.tableId, body.token);
    const nodeId = asText(body.nodeId);
    const nickname = asText(body.nickname).slice(0, 40);
    try {
      normalizeBilliardsInvite({ kind: "billiards", tableId: room.tableId, token: room.token, host: nodeId });
    } catch {
      throw new BilliardsError("缺少 nodeId", 400);
    }
    if (nodeId === room.host) throw new BilliardsError("不能占房主的座位", 400);
    const key = room.joinGuest(nodeId, nickname || nodeId.slice(0, 8), this.now());
    return { state: room.snapshot(this.now()), key };
  }

  lanState(query: {
    tableId?: string | null;
    token?: string | null;
    nodeId?: string | null;
    key?: string | null;
  }): BilliardsWireState {
    const room = this.requireRoom(query.tableId, query.token);
    const nodeId = asText(query.nodeId);
    if (!nodeId) throw new BilliardsError("缺少 nodeId", 400);
    this.requireSeatKey(room, nodeId, query.key);
    const seat = room.seatOf(nodeId);
    room.touch(seat, this.now());
    return room.snapshot(this.now());
  }

  lanAct(raw: unknown): BilliardsWireState {
    const body = asRecord(raw);
    const room = this.requireRoom(body.tableId, body.token);
    const nodeId = asText(body.nodeId);
    if (!nodeId) throw new BilliardsError("缺少 nodeId", 400);
    this.requireSeatKey(room, nodeId, body.key);
    const seat = room.seatOf(nodeId);
    const act = body.act;
    if (!act || typeof act !== "object" || typeof (act as BilliardsAct).kind !== "string") {
      throw new BilliardsError("act 格式不对", 400);
    }
    const kind = (act as BilliardsAct).kind;
    if (kind === "leave") {
      if (seat === 0) {
        room.closeByHost();
        this.closedAt = this.now();
        if (this.current?.role === "host") this.forget();
      } else {
        room.leaveGuest();
        this.flushSettle();
      }
      return room.snapshot(this.now());
    }
    if (body.rev !== undefined && !Number.isInteger(Number(body.rev))) throw new BilliardsError("rev 不是整数", 400);
    if (body.rev === undefined && !isFreeKind(kind)) throw new BilliardsError("缺少 rev", 400);
    const rev = body.rev === undefined ? undefined : Number(body.rev);
    const state = room.apply(
      nodeId,
      act as unknown as BilliardsAction,
      { rev, roundId: asText(body.roundId) },
      this.now(),
    );
    this.flushSettle();
    return state;
  }

  // ---------------------------------------------------------------- 出站

  private async remote<T>(
    current: CurrentBilliards,
    path: "join" | "state" | "act",
    body: Record<string, unknown>,
    now: number,
  ): Promise<{ state: T; key?: string }> {
    const peer = this.deps.discovery.byId(current.host);
    if (!peer) throw new BilliardsError("房主不在网上（可能刚重启），稍后再试", 503);
    const base = `http://${peer.addr}:${peer.port}`;
    const url =
      path === "state"
        ? `${base}/peer/billiards/state?tableId=${encodeURIComponent(current.tableId)}&token=${encodeURIComponent(current.token)}&nodeId=${encodeURIComponent(asText(body.nodeId))}&key=${encodeURIComponent(asText(body.key))}`
        : `${base}/peer/billiards/${path}`;
    void now;
    const res = await fetch(url, {
      method: path === "state" ? "GET" : "POST",
      headers: { "content-type": "application/json" },
      body: path === "state" ? undefined : JSON.stringify({ tableId: current.tableId, token: current.token, ...body }),
      signal: AbortSignal.timeout(4000),
    }).catch((err: Error) => {
      throw new BilliardsError(`连不上房主：${err.message}`, 502);
    });
    const data = (await res.json().catch(() => ({}))) as { state?: T; key?: string; error?: string };
    if (!res.ok) throw new BilliardsError(data?.error ?? `房主回 ${res.status}`, res.status, data?.state);
    if (!data?.state) throw new BilliardsError("房主没回状态", 502);
    return { state: data.state, ...(typeof data.key === "string" ? { key: data.key } : {}) };
  }

  // ---------------------------------------------------------------- 时钟

  private tick(): void {
    const room = this.room;
    if (!room) return;
    try {
      room.tick(this.now());
    } catch (err) {
      this.deps.log(`中八牌桌定时器出错：${(err as Error).message}`);
    }
    this.flushSettle();
    if (room.closed) {
      if (!this.closedAt) this.closedAt = this.now();
      if (this.now() - this.closedAt >= CLOSED_TTL_MS) {
        this.room = null;
        this.closedAt = 0;
        if (this.current?.role === "host") this.forget();
      }
    }
  }
}
