/**
 * 一张联机中八桌的「桌子外壳」：座位 / 准备 / 轮询暂停 / 快捷短语 / 重放轨迹。
 * 裁决本身全部交给共享域 `BilliardsTable`；这里只做状态同步与超时外壳。
 */
import { randomBytes } from "node:crypto";
import {
  SHOT_TIMEOUT_MS,
  BilliardsTable,
  type BilliardsGroup,
  type BilliardsLastShot,
  type BilliardsPhase,
  type BilliardsPlayer,
  type BilliardsSeat,
  type BilliardsSnapshot,
  type BilliardsWinReason,
} from "./table.ts";
import type { BallState, ShotOutcome, ShotParams } from "./physics.ts";

export const OFFLINE_MS = 2_500;
export const GRACE_MS = 60_000;

export class BilliardsError extends Error {
  status: number;
  snapshot?: unknown;

  constructor(message: string, status = 400, snapshot?: unknown) {
    super(message);
    this.name = "BilliardsError";
    this.status = status;
    this.snapshot = snapshot;
  }
}

export type BilliardsAction =
  | { kind: "ready"; on?: boolean }
  | { kind: "shot"; params: ShotParams }
  | { kind: "placeCue"; x: number; z: number }
  | { kind: "resign" }
  | { kind: "emote"; text: string };

export interface BilliardsSeatView {
  seat: BilliardsSeat;
  nodeId: string | null;
  nickname: string;
  ready: boolean;
  online: boolean;
  remaining: number;
  group: BilliardsGroup | null;
}

export interface BilliardsEmote {
  seat: BilliardsSeat;
  text: string;
  at: number;
}

export interface BilliardsReplay {
  roundId: string;
  rev: number;
  shooter: BilliardsSeat;
  trajectory: ShotOutcome["trajectory"];
  events: ShotOutcome["events"];
}

export interface BilliardsWireState {
  tableId: string;
  host: string;
  mode: "match";
  players: BilliardsPlayer[];
  turn: BilliardsSeat;
  phase: "room" | BilliardsPhase;
  balls: BallState[];
  potted: number[];
  groups: [BilliardsGroup | null, BilliardsGroup | null];
  ballInHand: boolean;
  deadlineAt: number | null;
  rev: number;
  roundId: string;
  first: BilliardsSeat;
  score: [number, number];
  winner: BilliardsSeat | null;
  winReason: BilliardsWinReason;
  lastShot: BilliardsLastShot | null;
  seats: [BilliardsSeatView, BilliardsSeatView];
  paused: boolean;
  graceDeadlineAt: number | null;
  emotes: BilliardsEmote[];
  lastReplay: BilliardsReplay | null;
}

export interface BilliardsSettleInfo {
  roundId: string;
  winnerSeat: BilliardsSeat;
  reason: BilliardsWinReason;
  score: [number, number];
  players: BilliardsPlayer[];
}

export interface BilliardsRoomConfig {
  tableId: string;
  token: string;
  host: string;
  hostName: string;
  now?: () => number;
}

const isSolid = (n: number): boolean => n >= 1 && n <= 7;
const isStripe = (n: number): boolean => n >= 9 && n <= 15;

const isFreeKind = (kind: string): boolean => kind === "ready" || kind === "emote";

function isBilliardsAction(raw: unknown): raw is BilliardsAction {
  return typeof raw === "object" && raw !== null && typeof (raw as { kind?: unknown }).kind === "string";
}

function blocksWhenPaused(kind: string): boolean {
  return kind === "shot" || kind === "placeCue" || kind === "resign";
}

export class BilliardsRoom {
  readonly tableId: string;
  readonly token: string;
  readonly host: string;
  closed = false;
  /** 房主离开 / 进程重启留下的墓碑。 */
  closedAt = 0;

  private now: () => number;
  private names: [string, string] = ["", ""];
  private nodeIds: [string, string | null] = ["", null];
  private keys: [string, string | null] = ["", null];
  private ready: [boolean, boolean] = [false, false];
  private online: [boolean, boolean] = [true, false];
  private lastSeen: [number, number] = [0, 0];
  private guestLeft = false;
  private table: BilliardsTable | null = null;
  private started = false;
  private roundSeq = 0;
  private wireRev = 1;
  private paused = false;
  private graceDeadlineAt: number | null = null;
  private pauseRemaining: number | null = null;
  private deadlineOverride: number | null = null;
  private emotes: BilliardsEmote[] = [];
  private lastReplay: BilliardsReplay | null = null;
  private applied = new Set<string>();
  private settled = new Set<string>();

  constructor(cfg: BilliardsRoomConfig) {
    this.tableId = cfg.tableId;
    this.token = cfg.token;
    this.host = cfg.host;
    this.names[0] = cfg.hostName;
    this.nodeIds[0] = cfg.host;
    this.now = cfg.now ?? (() => Date.now());
  }

  hostName(): string {
    return this.names[0];
  }

  nodeOf(seat: BilliardsSeat): string | null {
    return this.nodeIds[seat];
  }

  keyOf(seat: BilliardsSeat): string | null {
    return this.keys[seat];
  }

  /** 给客人发邀请、或判分时用到的昵称。 */
  nameOf(seat: BilliardsSeat): string {
    return this.names[seat];
  }

  seatOf(nodeId: string): BilliardsSeat {
    if (nodeId === this.nodeIds[0]) return 0;
    if (this.nodeIds[1] && nodeId === this.nodeIds[1]) return 1;
    throw new BilliardsError("你不是这张桌上的玩家", 403);
  }

  /** 客人进桌：同一个人回来就复用座位与口令；别的 nodeId 占着就 409。 */
  joinGuest(nodeId: string, nickname: string, now: number): string {
    if (this.closed) throw new BilliardsError("这张桌已经散了", 410);
    if (nodeId === this.nodeIds[0]) return "";
    if (this.nodeIds[1] === nodeId && this.keys[1]) {
      this.names[1] = nickname || this.names[1];
      this.guestLeft = false;
      this.touch(1, now);
      return this.keys[1];
    }
    if (this.nodeIds[1] && !this.guestLeft) throw new BilliardsError("这张桌已经满座了", 409);
    this.nodeIds[1] = nodeId;
    this.names[1] = nickname || "客人";
    this.keys[1] = randomBytes(8).toString("hex");
    this.lastSeen[1] = now;
    this.online[1] = true;
    this.guestLeft = false;
    this.resetTable();
    this.ready = [false, false];
    this.emotes = [];
    this.wireRev++;
    return this.keys[1];
  }

  private resetTable(): void {
    this.table = null;
    this.started = false;
    this.roundSeq = 0;
    this.paused = false;
    this.graceDeadlineAt = null;
    this.pauseRemaining = null;
    this.deadlineOverride = null;
    this.lastReplay = null;
    this.applied.clear();
    this.settled.clear();
  }

  /** 每次轮询 / 动作都算一次心跳；掉线恢复时把暂停的计时恢复。 */
  touch(seat: BilliardsSeat, now: number): void {
    if (this.closed) return;
    this.lastSeen[seat] = now;
    if (seat === 0) return;
    if (this.nodeIds[1] && !this.online[1]) {
      this.online[1] = true;
      this.wireRev++;
    }
    if (this.paused && this.graceDeadlineAt !== null && now < this.graceDeadlineAt) this.resume(now);
  }

  private pause(now: number): void {
    this.paused = true;
    const dl = this.deadlineOverride ?? this.table?.shotDeadlineAt ?? null;
    this.pauseRemaining = dl !== null ? Math.max(0, dl - now) : SHOT_TIMEOUT_MS;
    this.deadlineOverride = null;
    this.graceDeadlineAt = now + GRACE_MS;
    this.wireRev++;
  }

  private resume(now: number): void {
    this.paused = false;
    this.graceDeadlineAt = null;
    this.deadlineOverride = now + (this.pauseRemaining ?? SHOT_TIMEOUT_MS);
    this.pauseRemaining = null;
    this.wireRev++;
  }

  /** 500ms 心跳：掉线暂停、60 秒宽限判负、出杆超时换手。 */
  tick(now: number): void {
    if (this.closed) return;
    const guest = this.nodeIds[1];
    if (!guest) return;
    const onlineNow = now - this.lastSeen[1] <= OFFLINE_MS;
    if (this.online[1] !== onlineNow) {
      this.online[1] = onlineNow;
      this.wireRev++;
    }
    if (!this.started || this.table?.phaseName !== "aiming") return;
    if (this.paused) {
      if (this.graceDeadlineAt !== null && now >= this.graceDeadlineAt) {
        this.table.forfeit(1, "timeout");
        this.paused = false;
        this.graceDeadlineAt = null;
        this.pauseRemaining = null;
        this.deadlineOverride = null;
        this.wireRev++;
      }
      return;
    }
    if (!onlineNow) {
      this.pause(now);
      return;
    }
    const dl = this.deadlineOverride ?? this.table.shotDeadlineAt;
    if (dl !== null && now >= dl) {
      this.table.timeout(this.table.currentTurn);
      this.deadlineOverride = null;
      this.wireRev++;
    }
  }

  apply(
    nodeId: string,
    act: BilliardsAction,
    opts: { rev?: number; roundId?: string },
    now: number,
  ): BilliardsWireState {
    if (this.closed) throw new BilliardsError("这张桌已经散了", 410);
    if (!isBilliardsAction(act)) throw new BilliardsError("不认识的动作", 400);
    const seat = this.seatOf(nodeId);
    const gate = this.gateApply(seat, act, opts, now);
    if (gate.replay) return this.snapshot(now);
    this.dispatch(seat, act, now);
    this.wireRev++;
    if (act.kind === "shot" && this.lastReplay) this.lastReplay.rev = this.wireRev;
    this.remember(gate.key);
    return this.snapshot(now);
  }

  private gateKey(
    seat: BilliardsSeat,
    act: BilliardsAction,
    opts: { rev?: number; roundId?: string },
  ): { free: boolean; finite: boolean; rev: number; roundId: string; key: string; tableRound: string } {
    const free = isFreeKind(act.kind);
    const rev = Number(opts.rev);
    const finite = Number.isFinite(rev);
    const tableRound = this.table?.currentRoundId ?? "";
    const roundId = typeof opts.roundId === "string" && opts.roundId ? opts.roundId : tableRound;
    const key = finite ? `${roundId}:${rev}:${seat}:${act.kind}` : "";
    return { free, finite, rev, roundId, key, tableRound };
  }

  private gateApply(
    seat: BilliardsSeat,
    act: BilliardsAction,
    opts: { rev?: number; roundId?: string },
    now: number,
  ): { key: string; replay: boolean } {
    const { free, finite, rev, roundId, key, tableRound } = this.gateKey(seat, act, opts);
    if (key && this.applied.has(key)) return { key, replay: true };
    if (!free && !finite) throw new BilliardsError("缺少 rev", 400);
    if (!free && roundId !== tableRound) throw new BilliardsError("这一局已经结束了", 409, this.snapshot(now));
    if (finite && rev !== this.wireRev) throw new BilliardsError("状态落后了，已经刷新", 409, this.snapshot(now));
    if (this.paused && blocksWhenPaused(act.kind)) {
      throw new BilliardsError("对手掉线了，等待重连", 409, this.snapshot(now));
    }
    return { key, replay: false };
  }

  private remember(key: string): void {
    if (!key) return;
    this.applied.add(key);
    if (this.applied.size > 500) this.applied.delete(this.applied.values().next().value!);
  }

  private dispatch(seat: BilliardsSeat, act: BilliardsAction, now: number): void {
    switch (act.kind) {
      case "ready":
        this.readyAct(seat, act.on !== false);
        return;
      case "shot":
        this.shotAct(seat, act.params, now);
        return;
      case "placeCue":
        this.placeCueAct(seat, act.x, act.z, now);
        return;
      case "resign":
        this.resignAct(seat, now);
        return;
      case "emote":
        this.emoteAct(seat, act.text, now);
        return;
      default:
        throw new BilliardsError("不认识的动作", 400);
    }
  }

  private readyAct(seat: BilliardsSeat, on: boolean): void {
    if (this.started && this.table && this.table.phaseName !== "ended") {
      throw new BilliardsError("这一局已经开打了", 400);
    }
    this.ready[seat] = on;
    if (!on || !this.nodeIds[1]) return;
    if (this.ready[0] && this.ready[1]) this.startNextRound();
  }

  private startNextRound(): void {
    if (!this.table) {
      const players = [
        { nodeId: this.nodeIds[0], nickname: this.names[0] },
        { nodeId: this.nodeIds[1]!, nickname: this.names[1] },
      ] as [BilliardsPlayer, BilliardsPlayer];
      this.table = new BilliardsTable({ mode: "match", players, first: 0, clock: this.now });
      this.roundSeq = 1;
      const id = `${this.tableId}-${this.roundSeq}`;
      this.table.startRound(id, { first: 0, roundId: id });
      this.started = true;
    } else if (this.table.phaseName === "ended") {
      this.roundSeq++;
      const id = `${this.tableId}-${this.roundSeq}`;
      this.table.nextRound(id, id);
    }
    this.ready = [false, false];
    this.deadlineOverride = null;
    this.lastReplay = null;
  }

  private shotAct(seat: BilliardsSeat, params: ShotParams, now: number): void {
    if (!this.table || !this.started) throw new BilliardsError("还没开局", 400);
    if (this.table.phaseName === "ended") throw new BilliardsError("对局已结束", 400);
    let result;
    try {
      result = this.table.strike(seat, params);
    } catch (err) {
      throw new BilliardsError((err as Error).message, 400, this.snapshot(now));
    }
    this.deadlineOverride = null;
    this.lastReplay = {
      roundId: this.table.currentRoundId,
      rev: 0,
      shooter: seat,
      trajectory: result.trajectory,
      events: result.events,
    };
  }

  private placeCueAct(seat: BilliardsSeat, x: number, z: number, now: number): void {
    if (!this.table || !this.started) throw new BilliardsError("还没开局", 400);
    try {
      this.table.placeCue(seat, x, z);
    } catch (err) {
      throw new BilliardsError((err as Error).message, 400, this.snapshot(now));
    }
    this.deadlineOverride = null;
  }

  private resignAct(seat: BilliardsSeat, now: number): void {
    if (!this.table || !this.started) throw new BilliardsError("还没开局", 400);
    try {
      this.table.resign(seat);
    } catch (err) {
      throw new BilliardsError((err as Error).message, 400, this.snapshot(now));
    }
    this.deadlineOverride = null;
  }

  private emoteAct(seat: BilliardsSeat, text: string, now: number): void {
    const clean = typeof text === "string" ? text.trim() : "";
    if (!clean) throw new BilliardsError("快捷短语不能为空", 400);
    if (clean.length > 40) throw new BilliardsError("快捷短语不能超过 40 个字", 400);
    this.emotes = [...this.emotes, { seat, text: clean, at: now }].slice(-10);
  }

  /** 客人主动离开：牌局进行中按认输记，座位保留为可重邀状态。 */
  leaveGuest(): void {
    if (this.nodeIds[1] === null) return;
    if (this.table && this.started && this.table.phaseName !== "ended") {
      this.table.forfeit(1, "resign");
      this.wireRev++;
    }
    this.guestLeft = true;
    this.online[1] = false;
    this.ready[1] = false;
    this.paused = false;
    this.graceDeadlineAt = null;
    this.pauseRemaining = null;
    this.deadlineOverride = null;
  }

  closeByHost(): void {
    this.closed = true;
    this.closedAt = this.now();
    this.wireRev++;
  }

  /** 桌子第一次变成 ended 时由 service 调一次，用来记账 / 发成绩消息。 */
  settleDue(): BilliardsSettleInfo | null {
    const snap = this.table?.snapshot();
    if (snap?.phase !== "ended" || !snap?.roundId || this.settled.has(snap.roundId)) return null;
    if (snap.winner === null) return null;
    this.settled.add(snap.roundId);
    return {
      roundId: snap.roundId,
      winnerSeat: snap.winner,
      reason: snap.winReason,
      score: [snap.score[0], snap.score[1]],
      players: snap.players.map((p) => ({ ...p })),
    };
  }

  private seatView(
    seat: BilliardsSeat,
    balls: BallState[],
    groups: [BilliardsGroup | null, BilliardsGroup | null],
  ): BilliardsSeatView {
    const group = groups[seat];
    const remaining = group
      ? balls.filter((b) => !b.pocketed && (group === "solid" ? isSolid(b.num) : isStripe(b.num))).length
      : balls.filter((b) => !b.pocketed && (isSolid(b.num) || isStripe(b.num))).length;
    return {
      seat,
      nodeId: this.nodeIds[seat],
      nickname: this.names[seat],
      ready: this.ready[seat],
      online: seat === 0 ? true : Boolean(this.nodeIds[1]) && this.online[1],
      remaining,
      group,
    };
  }

  snapshot(_now: number): BilliardsWireState {
    const snap = this.table?.snapshot();
    const balls = snap?.balls ?? [];
    const groups = this.groupsOf(snap);
    return {
      tableId: this.tableId,
      host: this.host,
      mode: "match",
      players: this.playersOf(snap),
      ...this.metaOf(snap),
      balls: balls.map((b) => ({ ...b })),
      groups,
      rev: this.wireRev,
      deadlineAt: this.deadlineOf(snap),
      seats: [this.seatView(0, balls, groups), this.seatView(1, balls, groups)],
      paused: this.paused,
      graceDeadlineAt: this.graceDeadlineAt,
      emotes: this.emotes.map((e) => ({ ...e })),
      lastReplay: this.lastReplay ? { ...this.lastReplay } : null,
    };
  }

  private groupsOf(snap?: BilliardsSnapshot): [BilliardsGroup | null, BilliardsGroup | null] {
    return snap ? [snap.groups[0], snap.groups[1]] : [null, null];
  }

  private playersOf(snap?: BilliardsSnapshot): BilliardsPlayer[] {
    if (snap) return snap.players.map((p) => ({ ...p }));
    return this.nodeIds
      .map((nodeId, seat) => (nodeId ? { nodeId, nickname: this.names[seat] } : null))
      .filter((p): p is BilliardsPlayer => p !== null);
  }

  private metaOf(
    snap?: BilliardsSnapshot,
  ): Pick<
    BilliardsWireState,
    "turn" | "phase" | "potted" | "ballInHand" | "roundId" | "first" | "score" | "winner" | "winReason" | "lastShot"
  > {
    return { ...this.boardMetaOf(snap), ...this.resultMetaOf(snap) };
  }

  private boardMetaOf(
    snap?: BilliardsSnapshot,
  ): Pick<BilliardsWireState, "turn" | "phase" | "potted" | "ballInHand" | "roundId" | "first"> {
    return {
      turn: snap?.turn ?? 0,
      phase: this.started && snap ? snap.phase : "room",
      potted: snap ? [...snap.potted] : [],
      ballInHand: snap?.ballInHand ?? false,
      roundId: snap?.roundId ?? "",
      first: snap?.first ?? 0,
    };
  }

  private resultMetaOf(
    snap?: BilliardsSnapshot,
  ): Pick<BilliardsWireState, "score" | "winner" | "winReason" | "lastShot"> {
    return {
      score: snap ? [snap.score[0], snap.score[1]] : [0, 0],
      winner: snap?.winner ?? null,
      winReason: snap?.winReason ?? null,
      lastShot: snap?.lastShot ? { ...snap.lastShot, potted: [...snap.lastShot.potted] } : null,
    };
  }

  private deadlineOf(snap?: BilliardsSnapshot): number | null {
    if (this.paused) return null;
    return this.deadlineOverride ?? snap?.deadlineAt ?? null;
  }
}
