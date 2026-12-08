/**
 * 中八牌桌的权威状态机（#949 §6.2）：动作进、快照出。
 *
 * 不碰网络 / 文件 / 时钟 —— 时间只从 `tick(now)` 与各方法传入的 `now` 进来，测试可以直接把 `now` 往后拨。
 * 物理只通过 `physics.ts` 的公共接口用（`rackBalls` / `isLegal*Spot` / `simulateShot` / `footSpot` / `spotNear`），
 * 规则只通过 `rules.ts` 的 `judgeShot` 用 —— 牌桌自己不做判定，只把判定落到快照上。
 */

import { randomBytes } from "node:crypto";
import {
  CUE_ID,
  PHYS,
  footSpot,
  isLegalCueSpot,
  isLegalFreeSpot,
  rackBalls,
  simulateShot,
  spotNear,
  type PoolBall,
  type ShotInput,
} from "./physics.ts";
import { EIGHT_ID, judgeShot, remainingOf, type JudgeResult } from "./rules.ts";
import {
  OFFLINE_MS,
  PHRASES,
  SEATS,
  SHOT_MS,
  TABLE_ID_RE,
  TOKEN_RE,
  type PoolAction,
  type PoolGroup,
  type PoolPhase,
  type PoolPhrase,
  type PoolSeat,
  type PoolSnapshot,
  type RoundResult,
  type SeatState,
  type SeatView,
  type SaidPhrase,
  type ShotRecord,
  type ShotVerdict,
} from "./pool-types.ts";

export type {
  PoolAction,
  PoolFoul,
  PoolGroup,
  PoolPhase,
  PoolRoundReason,
  PoolSeat,
  PoolShotReason,
  PoolSnapshot,
  RoundResult,
  SeatState,
  SeatView,
  ShotRecord,
  ShotVerdict,
} from "./pool-types.ts";
export { OFFLINE_MS, PHRASES, SEATS, SHOT_MS, TABLE_ID_RE, TOKEN_RE } from "./pool-types.ts";

/** 自由球超时时母球落在哪：开球线中点。 */
const HEAD_SPOT = { x: PHYS.HEAD_X / 2, y: PHYS.TABLE_H / 2 };

/**
 * 把跳出台面的目标球放回置球点（脚点）。
 *
 * 纯函数：不改传入的球位。母球不在放回之列（它由自由球规则处理）。
 * 置球点被占时逐颗用 `spotNear` 找最近的合法位置（先放回去的球也算占位）。
 */
export function respotBalls(balls: readonly PoolBall[], ids: readonly number[]): PoolBall[] {
  const out = balls.map((b) => ({ ...b }));
  for (const id of ids) {
    if (id === CUE_ID) continue;
    const b = out.find((x) => x.id === id);
    if (!b?.pocketed) continue;
    const spot = spotNear(out, footSpot());
    b.x = spot.x;
    b.y = spot.y;
    b.z = 0;
    b.vx = 0;
    b.vy = 0;
    b.vz = 0;
    b.wx = 0;
    b.wy = 0;
    b.spin = 0;
    b.pocketed = false;
  }
  return out;
}

/** 出杆参数校验：全数字、方向非零、力度 0–100、击球点 ±1。返回可以直接喂给物理引擎的输入。 */
function checkShot(action: Extract<PoolAction, { kind: "shoot" }>): ShotInput {
  const { dirX, dirY, power, tipX, tipY } = action;
  if (![dirX, dirY, power, tipX, tipY].every((v) => Number.isFinite(v))) throw new PoolTableError("出杆参数不是数字");
  if (dirX === 0 && dirY === 0) throw new PoolTableError("出杆方向不能是零向量");
  if (power < 0 || power > 100) throw new PoolTableError("力度要在 0 到 100 之间");
  if (tipX < -1 || tipX > 1 || tipY < -1 || tipY > 1) throw new PoolTableError("击球点要在 -1 到 1 之间");
  return { dirX, dirY, power, tipX, tipY };
}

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
  /** 直接给定开局的球位（测试摆残局用）；不给就按 `rackSeed` 摆。 */
  balls?: readonly PoolBall[];
  /** 开局时是不是「还没开球」：第一杆就是开球。 */
  breakPending?: boolean;
  /** 开局时的花色；不给就是都还没定。 */
  groups?: readonly [PoolGroup | null, PoolGroup | null];
  /** 开局轮到谁；不给就是房主（0 号位）。 */
  turn?: PoolSeat;
}

export class PoolTable {
  readonly tableId: string;
  readonly token: string;
  readonly host: string;
  readonly rackSeed: number;

  private readonly seats: (SeatState | null)[] = [null, null];
  private phase: PoolPhase = "waiting";
  private rev = 1;
  private turn: PoolSeat;
  private balls: PoolBall[];
  private shot: ShotRecord | null = null;
  private shotSeq = 0;
  private deadline: number | null = null;
  private pausedFor: string | null = null;
  /** 这一局谁开球（第一局房主；之后逐局轮换，#952）。 */
  private breaker: PoolSeat = 0;
  private round = 0;
  private rematch: PoolSeat | null = null;
  private said: SaidPhrase | null = null;
  /** 暂停是从什么时候开始的（#952：暂停满 `OFFLINE_MS` 判掉线那方负）；不在暂停时为 null。 */
  private pausedAt: number | null = null;
  private breakPending: boolean;
  private groups: [PoolGroup | null, PoolGroup | null];
  private freeBall = false;
  private readonly score: [number, number] = [0, 0];
  private result: RoundResult | null = null;
  private potted: number[] = [];
  private last: ShotVerdict | null = null;
  /** 已经生效过的动作（`rev:seat`）：同一个请求重发时直接回当前快照，不 409、不重复算物理。 */
  private readonly applied = new Set<string>();

  constructor(opts: PoolTableOptions) {
    if (!TABLE_ID_RE.test(opts.tableId)) throw new Error("桌号是 4 位数字");
    if (!TOKEN_RE.test(opts.token)) throw new Error("桌令牌是 16 位十六进制");
    this.tableId = opts.tableId;
    this.token = opts.token;
    this.host = opts.host;
    this.rackSeed = opts.rackSeed;
    this.balls = opts.balls ? opts.balls.map((b) => ({ ...b })) : rackBalls(opts.rackSeed);
    this.breakPending = opts.breakPending ?? true;
    this.groups = opts.groups ? [opts.groups[0], opts.groups[1]] : [null, null];
    this.turn = opts.turn ?? 0;
    this.breaker = this.turn;
  }

  /**
   * 快照。`since` = 这个人已经看过第几杆：不低于最近一杆的序号就不带 `shot`，
   * 免得同一次滚动被反复播放（#951「同一杆的记录只下发一次」）。不传等于什么都没看过。
   */
  snapshot(now = 0, since?: number): PoolSnapshot {
    const shot = this.shot && (since === undefined || since < this.shot.seq) ? this.shot : null;
    return {
      tableId: this.tableId,
      host: this.host,
      rev: this.rev,
      phase: this.phase,
      seats: SEATS.map((s) => this.seatView(s, now)),
      turn: this.turn,
      balls: this.balls.map((b) => ({ ...b })),
      rackSeed: this.rackSeed,
      shot: shot ? { ...shot, balls0: shot.balls0.map((b) => ({ ...b })) } : null,
      deadline: this.deadline,
      pausedFor: this.pausedFor,
      groupsOpen: this.groups[0] === null && this.groups[1] === null,
      groups: [this.groups[0], this.groups[1]],
      freeBall: this.freeBall,
      score: [this.score[0], this.score[1]],
      result: this.result ? { ...this.result } : null,
      breaker: this.breaker,
      potted: [...this.potted],
      last: this.last ? { ...this.last, potted: [...this.last.potted], off: [...this.last.off] } : null,
      round: this.round,
      rematch: this.rematch,
      said: this.said ? { ...this.said } : null,
      now,
    };
  }

  private seatView(seat: PoolSeat, now: number): SeatView {
    const info = this.seats[seat];
    const group = this.groups[seat];
    return {
      seat,
      nodeId: info?.nodeId ?? "",
      nickname: info?.nickname ?? "",
      online: this.isOnline(seat, now),
      isHost: info?.nodeId === this.host,
      group,
      remaining: group === null ? 7 : remainingOf(this.balls, group),
      ready: info?.ready ?? false,
    };
  }

  // ---------------------------------------------------------------- 座位

  seatOf(nodeId: string): PoolSeat | null {
    for (const seat of SEATS) if (this.seats[seat]?.nodeId === nodeId) return seat;
    return null;
  }

  /** 坐上这一桌：返回这一座自己的口令（之后每个动作都要带上）。 */
  join(nodeId: string, nickname: string, now = 0): string {
    if (this.phase === "closed") throw new PoolTableError("这张桌已经散了", 410, this.snapshot(now));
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
      ready: false,
    };
    this.rev++;
    // 坐满两座 → 双方都要重新点一次「准备」才开打；不管之前打到哪一步（客人后到也要重来）。
    if (this.seats.every((s) => s !== null)) {
      this.phase = "ready";
      this.deadline = null;
      this.pausedFor = null;
      for (const s of this.seats) if (s) s.ready = false;
    }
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
    this.pausedAt = null;
    this.deadline = now + SHOT_MS;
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
    const { seat, info } = this.identify(nodeId, opts.key);
    info.lastSeen = now;
    const rev = Number(opts.rev);
    const finite = Number.isFinite(rev);
    const appliedKey = `${finite ? rev : "-"}:${seat}`;
    if (finite && this.applied.has(appliedKey)) return this.snapshot(now);
    if (finite && rev !== this.rev) throw new PoolTableError("状态落后了，已经刷新", 409, this.snapshot(now));

    if (action.kind === "leave") {
      this.leave(seat);
    } else if (action.kind === "ready") {
      // 准备本身就是「还没开打」时的动作，不走「必须已开打」那道门。
      this.ready(seat, now);
    } else if (action.kind === "forfeit") {
      this.forfeit(seat);
    } else if (action.kind === "rematch") {
      this.askRematch(seat, now);
    } else if (action.kind === "say") {
      this.say(seat, action.text, now);
    } else {
      // 离开 / 准备 / 认输 / 再战 / 短语都不受暂停与打完限制（否则掉线的人一走，桌就永远卡在 paused），
      // 出杆与摆位要过这几道门。
      this.guardPhase(now);
      this.apply(seat, action, now);
    }
    this.rev++;
    if (finite) this.applied.add(appliedKey);
    return this.snapshot(now);
  }

  /** 只校「坐没坐上」与「口令对不对」（都是 403）；牌局状态的门在 `guardPhase`。 */
  private identify(nodeId: string, key: string | undefined): { seat: PoolSeat; info: SeatState } {
    const seat = this.seatOf(nodeId);
    const info = seat === null ? null : this.seats[seat];
    if (seat === null || !info) throw new PoolTableError("你还没有坐上这一桌", 403);
    if (!key || key !== info.key) throw new PoolTableError("口令不对", 403);
    return { seat, info };
  }

  /** 牌局状态的门：桌散了 / 暂停中 / 打完了 / 还没都点准备（都是 409，带最新快照）。 */
  private guardPhase(now: number): void {
    if (this.phase === "closed") throw new PoolTableError("这张桌已经散了", 409, this.snapshot(now));
    if (this.phase === "paused") throw new PoolTableError("牌局暂停中，等人回来", 409, this.snapshot(now));
    if (this.phase === "over") throw new PoolTableError("这一局已经打完了", 409, this.snapshot(now));
    if (this.phase === "ready") throw new PoolTableError("双方都点了准备才能开打", 409, this.snapshot(now));
  }

  private apply(seat: PoolSeat, action: PoolAction, now: number): void {
    switch (action.kind) {
      case "place":
        this.place(seat, action.x, action.y);
        break;
      case "shoot":
        this.shoot(seat, action, now);
        break;
      default:
        throw new PoolTableError("不认识的动作");
    }
  }

  /** 点「准备」：两座都点了才开打。重复点不改状态。 */
  private ready(seat: PoolSeat, now: number): void {
    if (this.phase !== "ready") throw new PoolTableError("现在不用准备", 409, this.snapshot(now));
    this.seats[seat]!.ready = true;
    if (SEATS.every((s) => this.seats[s]?.ready === true)) {
      this.phase = "aiming";
      this.deadline = now + SHOT_MS;
    }
  }

  /** 认输（#952）：判本局负。只有打起来之后才有「这一局」可输。 */
  private forfeit(seat: PoolSeat): void {
    if (this.phase !== "aiming" && this.phase !== "paused") {
      throw new PoolTableError("现在没有进行中的一局", 409, this.snapshot());
    }
    this.finish(this.other(seat), "forfeit");
  }

  /** 「再来一局」（#952）：一方发起要等对方也点一次才开；同一方重复点不会自己开。 */
  private askRematch(seat: PoolSeat, now: number): void {
    if (this.phase !== "over") throw new PoolTableError("这一局还没打完", 409, this.snapshot(now));
    if (this.rematch === seat) return;
    if (this.rematch === null) {
      this.rematch = seat;
      return;
    }
    // 对方已经发起过：两座都点过 → 开新一局，先手逐局轮换。
    this.round += 1;
    this.breaker = this.other(this.breaker);
    this.balls = rackBalls(this.rackSeed + this.round);
    this.breakPending = true;
    this.groups = [null, null];
    this.potted = [];
    this.shot = null;
    this.last = null;
    this.result = null;
    this.rematch = null;
    this.freeBall = false;
    this.turn = this.breaker;
    this.phase = "aiming";
    this.deadline = now + SHOT_MS;
  }

  /** 局内短语（#952）：只认白名单里的那几句。 */
  private say(seat: PoolSeat, text: string, now: number): void {
    const phrase = (PHRASES as readonly string[]).find((p) => p === text);
    if (phrase === undefined) throw new PoolTableError("只能发快捷短语");
    this.said = { seat, text: phrase as PoolPhrase, at: now };
  }

  /** 这一局结束：记分、记结果，之后只剩「再来一局」可做。 */
  private finish(winner: PoolSeat, reason: RoundResult["reason"]): void {
    this.score[winner] += 1;
    this.result = { winner, reason };
    this.phase = "over";
    this.deadline = null;
    this.pausedFor = null;
    this.pausedAt = null;
    this.freeBall = false;
  }

  /**
   * 离开：房主走 = 桌散（不结算、不记分）；
   * 客人打到一半走 = 判负（#952）；还没开打就走 = 只是空出座位。
   */
  private leave(seat: PoolSeat): void {
    const info = this.seats[seat]!;
    if (info.nodeId === this.host) {
      this.phase = "closed";
    } else if (this.phase === "aiming" || this.phase === "paused") {
      this.finish(this.other(seat), "forfeit");
      return;
    } else {
      this.seats[seat] = null;
      this.phase = "waiting";
    }
    this.deadline = null;
    this.pausedFor = null;
    this.pausedAt = null;
  }

  /** 摆白球：只有轮到自己、且在开球或自由球时才行；位置合不合法交给物理引擎判。 */
  private place(seat: PoolSeat, x: number, y: number): void {
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new PoolTableError("摆位坐标不是数字");
    if (seat !== this.turn) throw new PoolTableError("还没轮到你", 409, this.snapshot());
    const wide = this.freeBall;
    if (!wide && !this.breakPending) throw new PoolTableError("现在不能摆白球", 400);
    const legal = wide ? isLegalFreeSpot(this.balls, x, y) : isLegalCueSpot(this.balls, x, y);
    if (!legal) throw new PoolTableError("母球不能放在这里", 400);
    const cue = this.balls.find((b) => b.id === CUE_ID);
    if (!cue) throw new PoolTableError("台面上没有母球");
    this.setCue(cue, x, y);
    this.freeBall = false;
  }

  private setCue(cue: PoolBall, x: number, y: number): void {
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

  /** 出杆：参数校验 → 用 `simulateShot` 一次算到底 → `judgeShot` 判定 → 把结果落到快照上。 */
  private shoot(seat: PoolSeat, action: Extract<PoolAction, { kind: "shoot" }>, now: number): void {
    if (seat !== this.turn) throw new PoolTableError("还没轮到你", 409, this.snapshot(now));
    const shot = checkShot(action);

    const balls0 = this.balls.map((b) => ({ ...b }));
    let out;
    try {
      out = simulateShot(this.balls, shot);
    } catch (err) {
      throw new PoolTableError((err as Error).message);
    }

    const isBreak = this.breakPending;
    const verdict = judgeShot({
      seat,
      isBreak,
      groupsOpen: this.groups[0] === null && this.groups[1] === null,
      groups: this.groups,
      ballsBefore: balls0,
      events: out.events,
    });

    this.shotSeq++;
    this.shot = { seq: this.shotSeq, by: seat, balls0, ...shot };
    this.last = { seq: this.shotSeq, by: seat, ...verdict };
    this.breakPending = false;
    this.freeBall = false;

    // 落袋的球记进「本局进袋球」；母球落袋不算进袋球，出台的母球也不算。
    for (const id of verdict.potted) if (id !== CUE_ID) this.potted.push(id);
    // 黑八不进袋球列表：它是胜负本身（开球进黑八会重摆，列表也一起清空）。
    this.potted = this.potted.filter((id) => id !== EIGHT_ID);

    this.settle(seat, out.balls, verdict, now);
  }

  /** 判定出来之后把状态落到快照上：重摆 / 结算 / 换手。 */
  private settle(seat: PoolSeat, after: readonly PoolBall[], verdict: JudgeResult, now: number): void {
    if (verdict.next === "rerack") {
      this.balls = rackBalls(this.rackSeed);
      this.groups = [null, null];
      this.potted = [];
      this.breakPending = true;
      this.deadline = now + SHOT_MS;
      return;
    }

    // 跳出台面的目标球放回置球点；母球落袋 / 出台则摆回台面等对手摆自由球。
    this.balls = respotBalls(after, verdict.off);
    // 母球落袋 / 出台：摆回开球点附近。那里若被球占着要挪开，否则两颗球重叠，下一杆物理会炸。
    const cue = this.balls.find((b) => b.id === CUE_ID);
    if (cue?.pocketed) {
      const spot = spotNear(this.balls, HEAD_SPOT);
      this.setCue(cue, spot.x, spot.y);
    }

    if (verdict.group !== null && this.groups[seat] === null) {
      this.groups[seat] = verdict.group;
      this.groups[this.other(seat)] = verdict.group === "solid" ? "stripe" : "solid";
    }

    if (verdict.next === "over") {
      this.finish(verdict.winner!, verdict.reason!);
      return;
    }

    this.freeBall = verdict.freeBall;
    // 换手也走 nextTurn：只坐了一座的桌（本机练习）不能把回合交给没人坐的座位。
    this.turn = verdict.next === "same" ? seat : this.nextTurn(seat);
    this.deadline = now + SHOT_MS;
  }

  private other(seat: PoolSeat): PoolSeat {
    return seat === 0 ? 1 : 0;
  }

  // ---------------------------------------------------------------- 时间推进

  /**
   * 推进时间（唯一的时间来源）：先看座位离线，再看出杆窗口。
   * 出杆窗口到点：有自由球就把母球自动摆到开球线中点，否则换手（等同「一颗没进」）。
   * 任一座离线 → 暂停并清空截止时刻；暂停满 `OFFLINE_MS` 还没回来 → 掉线那方判负（#952）。
   */
  tick(now: number): void {
    const offline = this.offlineSeat(now);
    if (offline) {
      if (this.phase === "paused") {
        // 暂停已经满 OFFLINE_MS：掉线那方判负（#952）。
        if (this.pausedAt !== null && now - this.pausedAt > OFFLINE_MS) {
          this.finish(this.other(this.seatOf(offline.nodeId) ?? 0), "offline");
          this.rev++;
        }
        return;
      }
      this.phase = "paused";
      this.pausedFor = offline.nodeId;
      this.pausedAt = now;
      this.deadline = null;
      this.rev++;
      return;
    }
    if (this.deadline === null || now < this.deadline) return;
    const deadline = this.deadline;
    if (this.freeBall) {
      const cue = this.balls.find((b) => b.id === CUE_ID);
      if (cue) {
        const spot = spotNear(this.balls, HEAD_SPOT);
        this.setCue(cue, spot.x, spot.y);
      }
      this.freeBall = false;
      this.deadline = deadline + SHOT_MS;
    } else {
      this.turn = this.nextTurn(this.turn);
      this.deadline = deadline + SHOT_MS;
    }
    this.rev++;
  }

  /**
   * 出杆后轮到谁：两座都有人才换手。
   * 只坐了一座的桌（本机练习，#949）换到空座上就谁也打不了了 —— 那座没有人，口令也没人知道。
   */
  private nextTurn(from: PoolSeat): PoolSeat {
    if (!this.seats.every((s) => s !== null)) return from;
    return this.other(from);
  }

  /** 当前离线的那一座；优先报轮到出杆的那座（它不回来就谁也打不了）。暂停期间也要报 —— 判负要看它。 */
  private offlineSeat(now: number): SeatState | null {
    if (this.phase !== "aiming" && this.phase !== "paused") return null;
    const order: PoolSeat[] = [this.turn, this.other(this.turn)];
    for (const seat of order) {
      const info = this.seats[seat];
      if (info && now - info.lastSeen > OFFLINE_MS) return info;
    }
    return null;
  }
}
