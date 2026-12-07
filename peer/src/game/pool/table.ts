/**
 * 中八牌桌的权威状态机（#949 §6.2）：动作进、快照出。
 *
 * 不碰网络 / 文件 / 时钟 —— 时间只从 `tick(now)` 与各方法传入的 `now` 进来，测试可以直接把 `now` 往后拨。
 * 物理只通过 `physics.ts` 的公共接口用（`rackBalls` / `isLegalCueSpot` / `simulateShot`），不复制物理逻辑。
 *
 * 本票（#949）只打通通路：不做规则判定 —— 谁出杆都继续打，进了球也不结算（那是 #950）。
 */

import { randomBytes } from "node:crypto";
import { CUE_ID, isLegalCueSpot, rackBalls, simulateShot, type PoolBall } from "./physics.ts";
import {
  OFFLINE_MS,
  SEATS,
  SHOT_MS,
  TABLE_ID_RE,
  TOKEN_RE,
  type PoolAction,
  type PoolPhase,
  type PoolSeat,
  type PoolSnapshot,
  type SeatState,
  type SeatView,
  type ShotRecord,
} from "./pool-types.ts";

export type { PoolAction, PoolPhase, PoolSeat, PoolSnapshot, SeatState, SeatView, ShotRecord } from "./pool-types.ts";
export { OFFLINE_MS, SEATS, SHOT_MS, TABLE_ID_RE, TOKEN_RE } from "./pool-types.ts";

/** 出错带 HTTP 状态码；409 把最新快照带回来，调用方映射成「刷新后重放」。 */
export class PoolTableError extends Error {
  readonly status: number;
  readonly snapshot: PoolSnapshot | null;

  constructor(message: string, status = 400, snapshot: PoolSnapshot | null = null) {
    super(message);
    this.name = "PoolTableError";
    this.status = status;
    this.snapshot = snapshot;
  }
}

export interface PoolTableOptions {
  tableId: string;
  token: string;
  host: string;
  hostNickname: string;
  /** 摆球种子：房主开桌时生成，随快照下发，两端各自算出同一个摆法。 */
  rackSeed: number;
}

export class PoolTable {
  readonly tableId: string;
  readonly token: string;
  readonly host: string;
  readonly rackSeed: number;

  private readonly seats: (SeatState | null)[] = [null, null];
  private phase: PoolPhase = "waiting";
  private rev = 1;
  private turn: PoolSeat = 0;
  private balls: PoolBall[] = rackBalls(0);
  private shot: ShotRecord | null = null;
  private shotSeq = 0;
  private deadline: number | null = null;
  private pausedFor: string | null = null;
  /** 已经生效过的动作（`rev:seat`）：同一个请求重发时直接回当前快照，不 409、不重复算物理。 */
  private readonly applied = new Set<string>();

  constructor(opts: PoolTableOptions) {
    if (!TABLE_ID_RE.test(opts.tableId)) throw new Error("桌号是 4 位数字");
    if (!TOKEN_RE.test(opts.token)) throw new Error("桌令牌是 16 位十六进制");
    this.tableId = opts.tableId;
    this.token = opts.token;
    this.host = opts.host;
    this.rackSeed = opts.rackSeed;
    this.balls = rackBalls(opts.rackSeed);
  }

  snapshot(now = 0): PoolSnapshot {
    return {
      tableId: this.tableId,
      host: this.host,
      rev: this.rev,
      phase: this.phase,
      seats: SEATS.map((s) => this.seatView(s, now)),
      turn: this.turn,
      balls: this.balls.map((b) => ({ ...b })),
      rackSeed: this.rackSeed,
      shot: this.shot ? { ...this.shot, balls0: this.shot.balls0.map((b) => ({ ...b })) } : null,
      deadline: this.deadline,
      pausedFor: this.pausedFor,
      now,
    };
  }

  private seatView(seat: PoolSeat, now: number): SeatView {
    const info = this.seats[seat];
    return {
      seat,
      nodeId: info?.nodeId ?? "",
      nickname: info?.nickname ?? "",
      online: this.isOnline(seat, now),
      isHost: info?.nodeId === this.host,
    };
  }

  // ---------------------------------------------------------------- 座位

  seatOf(nodeId: string): PoolSeat | null {
    for (const seat of SEATS) if (this.seats[seat]?.nodeId === nodeId) return seat;
    return null;
  }

  /** 坐上这一桌：返回这一座自己的口令（之后每个动作都要带上）。 */
  join(nodeId: string, nickname: string, now = 0): string {
    const existing = this.seatOf(nodeId);
    if (existing !== null) {
      const s = this.seats[existing]!;
      s.lastSeen = now;
      if (nickname && nickname !== s.nickname) s.nickname = nickname;
      return s.key;
    }
    const free = SEATS.find((seat) => this.seats[seat] === null);
    if (free === undefined) throw new PoolTableError("这桌坐满了", 409);
    this.seats[free] = {
      nodeId,
      nickname: nickname || nodeId.slice(0, 8),
      key: randomBytes(8).toString("hex"),
      lastSeen: now,
      joinedAt: now,
    };
    this.rev++;
    if (this.seats.every((s) => s !== null)) this.phase = "aiming";
    return this.seats[free].key;
  }

  /** 这一座的口令（join 时发给本人；房主自己那座也有一份）。 */
  seatKey(nodeId: string): string | null {
    const seat = this.seatOf(nodeId);
    return seat === null ? null : this.seats[seat]!.key;
  }

  /** 心跳：只刷存在感（轮询拿快照也算），不产生动作；全部座位都回来后自动解除暂停。 */
  heartbeat(nodeId: string, now = 0): void {
    const seat = this.seatOf(nodeId);
    if (seat === null) return;
    this.seats[seat]!.lastSeen = now;
    if (this.phase !== "paused") return;
    if (!SEATS.every((s) => this.isOnline(s, now))) return;
    this.phase = "aiming";
    this.pausedFor = null;
    this.rev++;
  }

  private isOnline(seat: PoolSeat, now: number): boolean {
    const info = this.seats[seat];
    return info !== null && now - info.lastSeen <= OFFLINE_MS;
  }

  // ---------------------------------------------------------------- 动作入口

  /**
   * 动作进、快照出。先校口令（403）与版本号（409 带最新快照），
   * 再按动作分派；同一个 rev 重复提交同一个动作幂等（不重复算物理）。
   */
  act(nodeId: string, action: PoolAction, opts: { rev?: number; key?: string } = {}, now = 0): PoolSnapshot {
    const { seat, info } = this.authenticate(nodeId, opts.key, now);
    const rev = Number(opts.rev);
    const finite = Number.isFinite(rev);
    const key = `${finite ? rev : "-"}:${seat}`;
    if (finite && this.applied.has(key)) return this.snapshot(now);
    if (finite && rev !== this.rev) throw new PoolTableError("状态落后了，已经刷新", 409, this.snapshot(now));

    this.apply(seat, action, now);
    info.lastSeen = now;
    this.rev++;
    if (finite) this.applied.add(key);
    return this.snapshot(now);
  }

  /** 动作生效前的三道门：坐没坐上（403）、口令对不对（403）、牌局是否暂停（409）。 */
  private authenticate(nodeId: string, key: string | undefined, now: number): { seat: PoolSeat; info: SeatState } {
    const seat = this.seatOf(nodeId);
    const info = seat === null ? null : this.seats[seat];
    if (seat === null || !info) throw new PoolTableError("你还没有坐上这一桌", 403);
    if (!key || key !== info.key) throw new PoolTableError("口令不对", 403);
    if (this.phase === "paused") throw new PoolTableError("牌局暂停中，等人回来", 409, this.snapshot(now));
    return { seat, info };
  }

  private apply(seat: PoolSeat, action: PoolAction, now: number): void {
    switch (action.kind) {
      case "place":
        this.place(action.x, action.y);
        break;
      case "shoot":
        this.shoot(seat, action, now);
        break;
      default:
        throw new PoolTableError("不认识的动作");
    }
  }

  /** 摆白球：位置合不合法交给物理引擎的 `isLegalCueSpot` 判，牌桌只负责改球位。 */
  private place(x: number, y: number): void {
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new PoolTableError("摆位坐标不是数字");
    const cue = this.balls.find((b) => b.id === CUE_ID);
    if (!cue) throw new PoolTableError("台面上没有母球");
    // `isLegalCueSpot` 本来就跳过母球与落袋的球，所以落袋的母球直接校就行，不用先放回台面。
    if (!isLegalCueSpot(this.balls, x, y)) throw new PoolTableError("母球不能放在这里", 400);
    cue.pocketed = false;
    cue.x = x;
    cue.y = y;
    cue.z = 0;
    cue.vx = 0;
    cue.vy = 0;
    cue.vz = 0;
    cue.wx = 0;
    cue.wy = 0;
    cue.spin = 0;
  }

  /** 出杆：参数校验 → 用 `simulateShot` 一次算到底 → 把参数与开始球位记成 `ShotRecord`。 */
  private shoot(seat: PoolSeat, action: Extract<PoolAction, { kind: "shoot" }>, now: number): void {
    const { dirX, dirY, power, tipX, tipY } = action;
    const finite = [dirX, dirY, power, tipX, tipY].every((v) => Number.isFinite(v));
    if (!finite) throw new PoolTableError("出杆参数不是数字");
    if (dirX === 0 && dirY === 0) throw new PoolTableError("出杆方向不能是零向量");
    if (power < 0 || power > 100) throw new PoolTableError("力度要在 0 到 100 之间");
    if (tipX < -1 || tipX > 1 || tipY < -1 || tipY > 1) throw new PoolTableError("击球点要在 -1 到 1 之间");

    const balls0 = this.balls.map((b) => ({ ...b }));
    let out;
    try {
      out = simulateShot(this.balls, { dirX, dirY, power, tipX, tipY });
    } catch (err) {
      throw new PoolTableError((err as Error).message);
    }
    this.balls = out.balls;
    this.shotSeq++;
    this.shot = { seq: this.shotSeq, by: seat, balls0, dirX, dirY, power, tipX, tipY };
    // 球全停后回合推进。本票不判规则：不管进没进球都换手。
    this.turn = this.nextTurn(seat);
    this.deadline = now + SHOT_MS;
  }

  /**
   * 出杆后轮到谁：两座都有人才换手。
   * 只坐了一座的桌（本机练习，#949）换到空座上就谁也打不了了 —— 那座没有人，口令也没人知道。
   */
  private nextTurn(from: PoolSeat): PoolSeat {
    if (!this.seats.every((s) => s !== null)) return from;
    return from === 0 ? 1 : 0;
  }

  // ---------------------------------------------------------------- 时间推进

  /**
   * 推进时间（唯一的时间来源）：先看座位离线，再看出杆窗口。
   * 本票（#949）只留最小骨架：出杆窗口到点 → 清空截止时刻并换手；
   * 任一座离线 → 暂停并清空截止时刻。怎么判负、暂停多久是 #952。
   */
  tick(now: number): void {
    const offline = this.offlineSeat(now);
    if (offline) {
      if (this.phase === "paused") return;
      this.phase = "paused";
      this.pausedFor = offline.nodeId;
      this.deadline = null;
      this.rev++;
      return;
    }
    if (this.deadline !== null && now >= this.deadline) {
      this.deadline = null;
      this.turn = this.nextTurn(this.turn);
      this.rev++;
    }
  }

  /** 当前离线的那一座；优先报轮到出杆的那座（它不回来就谁也打不了）。 */
  private offlineSeat(now: number): SeatState | null {
    if (this.phase !== "aiming") return null;
    const order: PoolSeat[] = [this.turn, this.turn === 0 ? 1 : 0];
    for (const seat of order) {
      const info = this.seats[seat];
      if (info && now - info.lastSeen > OFFLINE_MS) return info;
    }
    return null;
  }
}
