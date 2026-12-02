// 台球房间：一张桌的权威状态机（跑在开桌那台机器的 peer 进程里）。
//
// 规则（v1，用户当场定的三条里的第 2 条）：
//   · 杆数制：每人固定 N 杆（默认 8），严格轮流击球；
//   · 进一球 +1 分，白球入袋 −1 分；
//   · 杆数用完，比分高者胜。
// 物理在 engine.ts 里，这里只管「谁在打、进没进、下一杆轮到谁」。

import { BilliardTable, type Ball, type Exit, type Geometry, type Phase } from "./engine.ts";

export const DEFAULT_SHOTS = 8;
export const DEFAULT_BALLS = 15;
/** 房主多久没被请求算掉线，交给对手（沿用内网通的 45s 观感） */
export const OFFLINE_MS = 45_000;
/** 出杆后一次性把整杆算完（物理是确定的，没必要真等 5 秒），按 1/60 步进 */
export const SIM_STEP = 1 / 60;
/** 每帧抽一个位置样本：3 步一帧 = 20fps，客户端按同样节奏播放 */
export const FRAME_STRIDE = 3;
export const FRAME_MS = Math.round((FRAME_STRIDE * 1000) / 60);
/** 一杆最多算 12 秒（原版开球也就 4–5 秒） */
export const MAX_SIM_STEPS = 60 * 12;

/** 一杆的轨迹：每个球在每个采样点上是 [x, y, angle, sunk?1:0] */
export interface ShotTrack {
  seq: number;
  by: Seat;
  frameMs: number;
  frames: number[][];
  /** 采样截止时是否已经停稳（false = 撞上 12 秒上限，客户端播完直接看快照） */
  done: boolean;
}

export type Seat = "host" | "guest";
export type RoomPhase = "waiting" | "playing" | "finished";

export interface SeatInfo {
  nodeId: string;
  nickname: string;
  lastSeen: number;
}

export interface BilliardSnapshot {
  tableId: string;
  host: string;
  hostName: string;
  guest: string | null;
  guestName: string | null;
  /** 请求者坐在哪一边（不在桌上就是 null） */
  seat: Seat | null;
  turn: Seat;
  phase: RoomPhase;
  practice: boolean;
  rev: number;
  shotsPerPlayer: number;
  scores: Record<Seat, number>;
  used: Record<Seat, number>;
  result: { win: Seat | "draw" } | null;
  tablePhase: Phase;
  geometry: Geometry;
  balls: Ball[];
  white: Ball;
  exits: Exit[];
  aim: { x: number; y: number };
  /** 新的那一杆的轨迹（只在 since 比它旧时下发，避免每次轮询都重传 30KB） */
  shot: ShotTrack | null;
  /** 本机时间，客户端用它估时钟偏移 */
  now: number;
}

export class RoomError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export class BilliardRoom {
  readonly table: BilliardTable;
  readonly created = Date.now();
  readonly tableId: string;
  readonly token: string;
  readonly host: SeatInfo;
  readonly practice: boolean;
  readonly shotsPerPlayer: number;
  guest: SeatInfo | null = null;
  turn: Seat = "host";
  phase: RoomPhase = "waiting";
  scores: Record<Seat, number> = { host: 0, guest: 0 };
  used: Record<Seat, number> = { host: 0, guest: 0 };
  result: { win: Seat | "draw" } | null = null;
  rev = 1;
  /** 本杆开始时累计进球数，用来算这一杆进了几个 */
  private pocketedAtShot = 0;
  private whiteSunkAtShot = false;
  /** 出杆序号：客户端拿它判断「这一杆我播过没有」 */
  shotSeq = 0;
  private lastShot: ShotTrack | null = null;

  constructor(
    tableId: string,
    token: string,
    host: SeatInfo,
    practice: boolean,
    shotsPerPlayer = DEFAULT_SHOTS,
    ballCount = DEFAULT_BALLS,
  ) {
    this.tableId = tableId;
    this.token = token;
    this.host = host;
    this.practice = practice;
    this.shotsPerPlayer = shotsPerPlayer;
    this.table = new BilliardTable(ballCount, 600);
    this.phase = practice ? "playing" : "waiting";
    this.host.lastSeen = Date.now();
  }

  get shotsHostLeft(): number {
    return Math.max(0, this.shotsPerPlayer - this.used.host);
  }

  seatOf(nodeId: string): Seat | null {
    if (this.host.nodeId === nodeId) return "host";
    if (this.guest?.nodeId === nodeId) return "guest";
    return null;
  }

  /** 记一次心跳（只动时间戳：座位归属于谁由 join/leave 决定） */
  lastSeen(seat: Seat): void {
    const who = seat === "host" ? this.host : this.guest;
    if (who) who.lastSeen = Date.now();
  }

  join(nodeId: string, nickname: string): void {
    if (this.practice) throw new RoomError("这是单人练习桌，不能加入", 409);
    if (this.phase === "finished") throw new RoomError("这局已经打完了，让房主再开一张桌", 410);
    if (this.host.nodeId === nodeId) {
      this.lastSeen("host");
      return;
    }
    if (this.guest && this.guest.nodeId !== nodeId) throw new RoomError("这张桌已经有人了", 409);
    if (!this.guest) {
      this.guest = { nodeId, nickname, lastSeen: Date.now() };
      this.phase = "playing";
      this.rev += 1;
    } else {
      this.lastSeen("guest");
      if (nickname && this.guest.nickname !== nickname) this.guest.nickname = nickname;
    }
  }

  leave(nodeId: string): void {
    if (this.host.nodeId === nodeId) {
      // 房主走了整桌就散了，由 service 决定删不删
      this.phase = "finished";
      this.result = { win: "guest" };
      this.rev += 1;
      return;
    }
    if (this.guest?.nodeId === nodeId) {
      this.guest = null;
      this.phase = "waiting";
      this.rev += 1;
      if (this.used.host > 0 || this.used.guest > 0) {
        // 打到一半对手走了：判房主赢，但不锁桌（房主还能再请人上来重开一局）
        this.result = { win: "host" };
        this.phase = "finished";
      }
    }
  }

  /** 只有轮到的人、在 ready 时才能出杆 */
  shoot(nodeId: string, power: number, aimX: number, aimY: number): void {
    const seat = this.seatOf(nodeId);
    if (!seat) throw new RoomError("你没坐在桌上", 403);
    if (this.phase !== "playing") throw new RoomError("这局还没开始", 409);
    if (this.table.phase !== "ready") throw new RoomError("球还没停稳", 409);
    if (!this.practice && seat !== this.turn) throw new RoomError("还没轮到你", 409);
    const len = Math.hypot(aimX, aimY);
    if (!Number.isFinite(len) || len < 0.5) throw new RoomError("瞄准方向不合法", 400);
    const p = Math.max(0, Math.min(1, Number(power) || 0));
    this.table.setAim(aimX / len, aimY / len);
    if (!this.table.shoot(p)) throw new RoomError("现在不能出杆", 409);
    this.used[seat] += 1;
    this.pocketedAtShot = this.table.pocketed;
    this.whiteSunkAtShot = this.table.white.sunk;
    this.shotSeq += 1;
    this.lastShot = this.simulate(seat);
    this.rev += 1;
    this.finishShot();
  }

  /**
   * 一次性把这一杆算到底，沿途按 FRAME_STRIDE 抽帧。
   * 物理是确定的（同引擎、同参数、同一套运算顺序），所以两边看到的是同一条轨迹；
   * 客户端只要按 frameMs 播这些帧，就不会因为轮询间隔变成幻灯片。
   */
  private simulate(by: Seat): ShotTrack {
    const table = this.table;
    const frames: number[][] = [this.grabFrame()];
    let steps = 0;
    while (steps < MAX_SIM_STEPS) {
      table.update(SIM_STEP);
      steps += 1;
      if (steps % FRAME_STRIDE === 0) frames.push(this.grabFrame());
      if (table.phase === "ready" || table.phase === "ball_in_hand") break;
    }
    // 最后补一帧：停在半路时也能让客户端落在真实位置上
    const last = frames[frames.length - 1];
    const tail = this.grabFrame();
    if (!last || last.some((v, i) => v !== tail[i])) frames.push(tail);
    return { seq: this.shotSeq, by, frameMs: FRAME_MS, frames, done: table.phase === "ready" || table.phase === "ball_in_hand" };
  }

  /** [x, y, angle, sunk] × (球阵… + 白球) */
  private grabFrame(): number[] {
    const out: number[] = [];
    for (const b of this.table.balls) out.push(round(b.x), round(b.y), round(b.angle), b.sunk ? 1 : 0);
    const w = this.table.white;
    out.push(round(w.x), round(w.y), round(w.angle), w.sunk ? 1 : 0);
    return out;
  }

  /** 重开同一张桌（房间号/令牌不变，方便对手直接再来一局） */
  restart(): void {
    this.table.reset();
    this.scores = { host: 0, guest: 0 };
    this.used = { host: 0, guest: 0 };
    this.turn = "host";
    this.result = null;
    this.phase = this.guest || this.practice ? "playing" : "waiting";
    this.shotSeq = 0;
    this.lastShot = null;
    this.rev += 1;
  }

  /** 一杆停稳：记分 → 交棒 → 判终局（出杆时已经算完物理，这里只是记账） */
  private finishShot(): void {
    const seat = this.practice ? "host" : this.turn;
    const gained = this.table.pocketed - this.pocketedAtShot;
    let delta = gained;
    if (this.table.white.sunk && !this.whiteSunkAtShot) delta -= 1;
    this.scores[seat] += delta;
    this.rev += 1;
    if (this.practice) return;
    const other: Seat = seat === "host" ? "guest" : "host";
    this.turn = other;
    if (this.used.host >= this.shotsPerPlayer && this.used.guest >= this.shotsPerPlayer) {
      this.phase = "finished";
      const { host, guest } = this.scores;
      this.result = { win: host === guest ? "draw" : host > guest ? "host" : "guest" };
      this.rev += 1;
    }
  }

  /** 谁多久没动静（房主用它把掉线的对手请下桌） */
  sweepOffline(now: number): boolean {
    if (this.practice) return false;
    for (const seat of ["host", "guest"] as Seat[]) {
      const who = seat === "host" ? this.host : this.guest;
      if (!who) continue;
      if (now - who.lastSeen <= OFFLINE_MS) continue;
      if (seat === "host") continue; // 房主掉线不踢，桌跟着进程走
      this.guest = null;
      this.phase = this.used.host > 0 ? "finished" : "waiting";
      if (this.phase === "finished") this.result = { win: "host" };
      this.rev += 1;
      return true;
    }
    return false;
  }

  snapshot(seat: Seat | null, since = 0): BilliardSnapshot {
    return {
      tableId: this.tableId,
      host: this.host.nodeId,
      hostName: this.host.nickname,
      guest: this.guest?.nodeId ?? null,
      guestName: this.guest?.nickname ?? null,
      seat,
      turn: this.turn,
      phase: this.phase,
      practice: this.practice,
      rev: this.rev,
      shotsPerPlayer: this.shotsPerPlayer,
      scores: { ...this.scores },
      used: { ...this.used },
      result: this.result ? { ...this.result } : null,
      tablePhase: this.table.phase,
      geometry: this.table.geo,
      balls: this.table.balls,
      white: this.table.white,
      exits: this.table.exits,
      aim: this.table.aim,
      shot: this.lastShot && this.lastShot.seq > since ? this.lastShot : null,
      now: Date.now(),
    };
  }
}

/** 轨迹只送到 0.1px：16 个球 × 上百帧，多出来的精度只是流量 */
function round(v: number): number {
  return Math.round(v * 10) / 10;
}
