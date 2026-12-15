/**
 * 中八（中式八球）一局状态机：规则、回合、自由球、黑八、练习台与超时/认输。
 * 纯 TS，无 I/O；联机服务只负责座位/口令/轮询，裁决都走这里。
 */
import {
  PHYSICS,
  rackBalls,
  simulateShot,
  validateShotParams,
  type BallState,
  type ShotOutcome,
  type ShotParams,
} from "./physics.ts";

export type BilliardsGroup = "solid" | "stripe";
export type BilliardsPhase = "aiming" | "shooting" | "ended";
export type BilliardsFoul = "noHit" | "wrongHit" | "cuePotted" | null;
export type BilliardsWinReason = "black8" | "resign" | "timeout" | null;
export type BilliardsSeat = 0 | 1;

export const isSolidBall = (num: number): boolean => num >= 1 && num <= 7;
export const isStripeBall = (num: number): boolean => num >= 9 && num <= 15;
export const ballGroup = (num: number): BilliardsGroup | null =>
  isSolidBall(num) ? "solid" : isStripeBall(num) ? "stripe" : null;

export interface BilliardsPlayer {
  nodeId: string;
  nickname: string;
}

export interface BilliardsLastShot {
  shooter: BilliardsSeat;
  potted: number[];
  foul: BilliardsFoul;
}

export interface BilliardsSnapshot {
  mode: "match" | "practice";
  players: BilliardsPlayer[];
  turn: BilliardsSeat;
  phase: BilliardsPhase;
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
}

export interface BilliardsTableConfig {
  mode: "match" | "practice";
  players: [BilliardsPlayer, BilliardsPlayer];
  first?: BilliardsSeat;
  clock?: () => number;
}

export interface BilliardsStrikeResult {
  snapshot: BilliardsSnapshot;
  trajectory: ShotOutcome["trajectory"];
  events: ShotOutcome["events"];
}

export const SHOT_TIMEOUT_MS = 120_000;

const cloneBall = (b: BallState): BallState => ({ ...b });
const inGroup = (num: number, group: BilliardsGroup): boolean => ballGroup(num) === group;

function zeroBall(b: BallState): void {
  b.vx = 0;
  b.vy = 0;
  b.vz = 0;
  b.wx = 0;
  b.wy = 0;
  b.wz = 0;
  b.swerve = 0;
}

function validSpot(balls: BallState[], x: number, z: number, ignore: Set<number>): boolean {
  if (!Number.isFinite(x) || !Number.isFinite(z)) return false;
  if (Math.abs(x) > PHYSICS.X_MAX + 1e-9 || Math.abs(z) > PHYSICS.Z_MAX + 1e-9) return false;
  for (const p of [
    [PHYSICS.HALF_L, PHYSICS.HALF_W],
    [PHYSICS.HALF_L, -PHYSICS.HALF_W],
    [-PHYSICS.HALF_L, PHYSICS.HALF_W],
    [-PHYSICS.HALF_L, -PHYSICS.HALF_W],
    [0, PHYSICS.HALF_W],
    [0, -PHYSICS.HALF_W],
  ] as const) {
    if (Math.hypot(x - p[0], z - p[1]) < PHYSICS.POCKET_R) return false;
  }
  for (const b of balls) {
    if (b.pocketed || ignore.has(b.num)) continue;
    if (Math.hypot(x - b.x, z - b.z) < 2 * PHYSICS.R - 1e-9) return false;
  }
  return true;
}

function safeSpot(
  balls: BallState[],
  ignore: Set<number>,
  preferred?: { x: number; z: number },
): { x: number; z: number } {
  if (preferred && validSpot(balls, preferred.x, preferred.z, ignore)) return preferred;
  const candidates: { x: number; z: number }[] = [
    { x: -PHYSICS.L / 4, z: 0 },
    { x: 0, z: 0 },
    { x: -PHYSICS.L / 4, z: 0.12 },
    { x: -PHYSICS.L / 4, z: -0.12 },
  ];
  for (const c of candidates) if (validSpot(balls, c.x, c.z, ignore)) return c;
  for (let x = -PHYSICS.X_MAX; x <= PHYSICS.X_MAX; x += 0.08) {
    for (let z = -PHYSICS.Z_MAX; z <= PHYSICS.Z_MAX; z += 0.08) {
      if (validSpot(balls, x, z, ignore)) return { x, z };
    }
  }
  return { x: -PHYSICS.L / 4, z: 0 };
}

export class BilliardsTable {
  readonly mode: "match" | "practice";
  readonly players: [BilliardsPlayer, BilliardsPlayer];
  private clock: () => number;
  private roundSeq = 0;
  private roundSeed: number | string = "seed";
  private turn: BilliardsSeat = 0;
  private phase: BilliardsPhase = "aiming";
  private balls: BallState[] = [];
  private potted: number[] = [];
  private groups: [BilliardsGroup | null, BilliardsGroup | null] = [null, null];
  private ballInHand = false;
  private deadlineAt: number | null = null;
  private rev = 0;
  private roundId = "";
  private first: BilliardsSeat = 0;
  private score: [number, number] = [0, 0];
  private winner: BilliardsSeat | null = null;
  private winReason: BilliardsWinReason = null;
  private lastShot: BilliardsLastShot | null = null;
  private breakShot = true;

  constructor(cfg: BilliardsTableConfig) {
    this.mode = cfg.mode;
    this.players = [
      { nodeId: cfg.players[0].nodeId, nickname: cfg.players[0].nickname },
      { nodeId: cfg.players[1].nodeId, nickname: cfg.players[1].nickname },
    ];
    this.first = cfg.first ?? 0;
    this.turn = this.first;
    this.clock = cfg.clock ?? (() => Date.now());
  }

  get phaseName(): BilliardsPhase {
    return this.phase;
  }

  get shotDeadlineAt(): number | null {
    return this.deadlineAt;
  }

  get currentTurn(): BilliardsSeat {
    return this.turn;
  }

  get currentRoundId(): string {
    return this.roundId;
  }

  snapshot(): BilliardsSnapshot {
    return {
      mode: this.mode,
      players: this.players.map((p) => ({ ...p })),
      turn: this.turn,
      phase: this.phase,
      balls: this.balls.map(cloneBall),
      potted: [...this.potted],
      groups: [this.groups[0], this.groups[1]],
      ballInHand: this.ballInHand,
      deadlineAt: this.deadlineAt,
      rev: this.rev,
      roundId: this.roundId,
      first: this.first,
      score: [this.score[0], this.score[1]],
      winner: this.winner,
      winReason: this.winReason,
      lastShot: this.lastShot ? { ...this.lastShot, potted: [...this.lastShot.potted] } : null,
    };
  }

  startRound(seed: number | string, opts: { first?: BilliardsSeat; roundId?: string } = {}): BilliardsSnapshot {
    if (opts.first === 0 || opts.first === 1) this.first = opts.first;
    this.roundId = opts.roundId ?? `r${++this.roundSeq}`;
    this.roundSeed = seed;
    this.turn = this.first;
    this.phase = "aiming";
    this.balls = rackBalls(seed);
    this.potted = [];
    this.groups = [null, null];
    this.ballInHand = false;
    this.winner = null;
    this.winReason = null;
    this.lastShot = null;
    this.breakShot = true;
    this.deadlineAt = this.clock() + SHOT_TIMEOUT_MS;
    this.rev++;
    return this.snapshot();
  }

  /** 联机端收齐双方确认后开下一局：先手轮换。 */
  nextRound(seed: number | string, roundId?: string): BilliardsSnapshot {
    const nextFirst: BilliardsSeat = this.first === 0 ? 1 : 0;
    return this.startRound(seed, { first: nextFirst, roundId });
  }

  applyOutcome(seat: BilliardsSeat, outcome: ShotOutcome): BilliardsSnapshot {
    if (seat !== 0 && seat !== 1) throw new Error("座位不合法");
    if (this.phase === "ended") throw new Error("对局已结束");
    const shooter: BilliardsSeat = seat;
    const opponent: BilliardsSeat = shooter === 0 ? 1 : 0;
    const preBalls = this.balls.map(cloneBall);
    const wasBreak = this.breakShot;
    const pots = Array.isArray(outcome.pots) ? outcome.pots.slice() : [];
    this.writeOutcomeBalls(outcome);
    const cue = this.balls.find((b) => b.num === 0);
    const cuePocketed = Boolean(outcome.cuePotted || cue?.pocketed);
    const cueOffTable = Boolean(outcome.cueOffTable);
    this.rev++;
    this.lastShot = { shooter, potted: pots.filter((n) => n !== 0), foul: null };

    // 练习台：不判犯规、不定花色、不进终局、不计分；黑八进袋也继续练。
    if (this.mode === "practice") return this.finishPractice(pots, cuePocketed, cueOffTable);

    // 开球进黑八：重摆重开（同一局、同一 roundId、同一先手）
    if (wasBreak && pots.includes(8)) return this.respawnBreakBlack8(shooter);

    this.recordPots(pots);
    this.assignGroups(shooter, opponent, pots);
    const ownGroup = this.groups[shooter];
    const ownClearedBefore = this.groupClearedIn(preBalls, ownGroup);
    const ownClearedAfter = this.groupClearedIn(this.balls, ownGroup);
    const foul = this.judgeFoul(outcome, wasBreak, ownGroup, ownClearedBefore, cuePocketed, cueOffTable);
    this.lastShot.foul = foul;

    // 黑八落袋：开球之外按四条判胜负
    if (pots.includes(8)) return this.finishBlack8(shooter, opponent, foul, ownClearedAfter);

    // 开球没进黑八：这一杆之后就不再是开球杆
    this.breakShot = false;
    if (wasBreak) return this.finishBreak(shooter, opponent, ownGroup, pots, cuePocketed, cueOffTable);
    if (foul) return this.finishFoul(opponent, cuePocketed, cueOffTable);
    return this.finishNormal(shooter, opponent, ownGroup, pots);
  }

  private writeOutcomeBalls(outcome: ShotOutcome): void {
    this.balls = outcome.finalBalls.map(cloneBall);
    for (const b of this.balls) {
      if (b.pocketed) zeroBall(b);
      else b.y = Math.max(PHYSICS.R, Math.min(b.y, PHYSICS.R + 0.02));
    }
  }

  /** 练习台没有胜负/犯规/花色：黑八落袋也继续练，白球落袋自动复位。 */
  private finishPractice(pots: number[], cuePocketed: boolean, cueOffTable: boolean): BilliardsSnapshot {
    this.recordPots(pots);
    if (cuePocketed || cueOffTable) this.respawnCue();
    this.breakShot = false;
    this.groups = [null, null];
    this.winner = null;
    this.winReason = null;
    this.ballInHand = false;
    this.phase = "aiming";
    this.turn = 0;
    this.deadlineAt = this.clock() + SHOT_TIMEOUT_MS;
    this.rev++;
    return this.snapshot();
  }

  private respawnBreakBlack8(shooter: BilliardsSeat): BilliardsSnapshot {
    this.balls = rackBalls(this.roundSeed);
    this.potted = [];
    this.groups = [null, null];
    this.ballInHand = false;
    this.winner = null;
    this.winReason = null;
    this.breakShot = true;
    this.turn = this.first;
    this.phase = "aiming";
    this.lastShot = { shooter, potted: [], foul: null };
    this.deadlineAt = this.clock() + SHOT_TIMEOUT_MS;
    this.rev++;
    return this.snapshot();
  }

  private recordPots(pots: number[]): void {
    for (const num of pots) {
      if (num !== 0 && !this.potted.includes(num)) this.potted.push(num);
    }
  }

  private assignGroups(shooter: BilliardsSeat, opponent: BilliardsSeat, pots: number[]): void {
    if (this.groups[0] !== null || this.groups[1] !== null) return;
    const firstColor = pots.find((n) => ballGroup(n) !== null);
    if (firstColor === undefined) return;
    const g = ballGroup(firstColor)!;
    this.groups[shooter] = g;
    this.groups[opponent] = g === "solid" ? "stripe" : "solid";
  }

  private groupClearedIn(balls: BallState[], ownGroup: BilliardsGroup | null): boolean {
    if (ownGroup === null) return false;
    return !balls.some((b) => !b.pocketed && inGroup(b.num, ownGroup));
  }

  private judgeFoul(
    outcome: ShotOutcome,
    wasBreak: boolean,
    ownGroup: BilliardsGroup | null,
    ownClearedBefore: boolean,
    cuePocketed: boolean,
    cueOffTable: boolean,
  ): BilliardsFoul {
    if (wasBreak) return null;
    if (cuePocketed || cueOffTable) return "cuePotted";
    if (outcome.firstHit === null || outcome.firstHit === undefined) return "noHit";
    if (!this.isLegalFirstHit(outcome.firstHit, ownGroup, ownClearedBefore)) return "wrongHit";
    return null;
  }

  private resumeAiming(turn: BilliardsSeat, ballInHand: boolean): BilliardsSnapshot {
    this.turn = turn;
    this.ballInHand = ballInHand;
    this.phase = "aiming";
    this.deadlineAt = this.clock() + SHOT_TIMEOUT_MS;
    this.rev++;
    return this.snapshot();
  }

  private finishBlack8(
    shooter: BilliardsSeat,
    opponent: BilliardsSeat,
    foul: BilliardsFoul,
    ownClearedAfter: boolean,
  ): BilliardsSnapshot {
    const legalWin = !foul && ownClearedAfter;
    const winner: BilliardsSeat = legalWin ? shooter : opponent;
    this.winner = winner;
    this.winReason = "black8";
    this.phase = "ended";
    this.ballInHand = false;
    this.breakShot = false;
    this.score[winner]++;
    this.turn = shooter;
    this.deadlineAt = null;
    this.rev++;
    return this.snapshot();
  }

  private finishBreak(
    shooter: BilliardsSeat,
    opponent: BilliardsSeat,
    ownGroup: BilliardsGroup | null,
    pots: number[],
    cuePocketed: boolean,
    cueOffTable: boolean,
  ): BilliardsSnapshot {
    if (cuePocketed || cueOffTable) this.respawnCue();
    const ownPotted = pots.some((n) => ownGroup !== null && inGroup(n, ownGroup));
    return this.resumeAiming(ownPotted ? shooter : opponent, false);
  }

  private finishFoul(opponent: BilliardsSeat, cuePocketed: boolean, cueOffTable: boolean): BilliardsSnapshot {
    if (cuePocketed || cueOffTable) this.respawnCue();
    return this.resumeAiming(opponent, true);
  }

  private finishNormal(
    shooter: BilliardsSeat,
    opponent: BilliardsSeat,
    ownGroup: BilliardsGroup | null,
    pots: number[],
  ): BilliardsSnapshot {
    const ownPotted = ownGroup !== null && pots.some((n) => n !== 8 && inGroup(n, ownGroup));
    return this.resumeAiming(ownPotted ? shooter : opponent, false);
  }

  private isLegalFirstHit(firstHit: number, ownGroup: BilliardsGroup | null, ownClearedBefore: boolean): boolean {
    if (ownGroup === null) return firstHit >= 1 && firstHit <= 15 && firstHit !== 8;
    if (ownClearedBefore) return firstHit === 8;
    return inGroup(firstHit, ownGroup);
  }

  private respawnCue(): void {
    const cue = this.balls.find((b) => b.num === 0);
    if (!cue) return;
    zeroBall(cue);
    cue.pocketed = false;
    cue.y = PHYSICS.R;
    const spot = safeSpot(this.balls, new Set([0]), { x: cue.x, z: cue.z });
    cue.x = spot.x;
    cue.z = spot.z;
  }

  placeCue(seat: BilliardsSeat, x: number, z: number): BilliardsSnapshot {
    if (seat !== this.turn) throw new Error("不是你的回合");
    if (!this.ballInHand && this.mode !== "practice") throw new Error("现在不是自由球，不能摆放白球");
    if (this.phase === "ended") throw new Error("对局已结束");
    if (!validSpot(this.balls, x, z, new Set([0]))) {
      const rough = this.isRoughSpot(x, z);
      throw new Error(rough ? "摆位出界，位置不合法" : "摆位与其它球重叠或位置不合法");
    }
    const cue = this.balls.find((b) => b.num === 0);
    if (!cue) throw new Error("没有白球");
    zeroBall(cue);
    cue.pocketed = false;
    cue.x = x;
    cue.z = z;
    cue.y = PHYSICS.R;
    this.ballInHand = false;
    this.rev++;
    return this.snapshot();
  }

  private isRoughSpot(x: number, z: number): boolean {
    return !Number.isFinite(x) || !Number.isFinite(z) || Math.abs(x) > PHYSICS.X_MAX || Math.abs(z) > PHYSICS.Z_MAX;
  }

  placeBall(num: number, x: number, z: number, pocketed = false): BilliardsSnapshot {
    if (!Number.isInteger(num) || num < 0 || num > 15) throw new Error("球号不合法");
    if (this.phase === "ended" && this.mode !== "practice") throw new Error("对局已结束");
    const b = this.balls.find((ball) => ball.num === num);
    if (!b) throw new Error("球号不合法");
    this.assertPlaceable(num, x, z, pocketed);
    zeroBall(b);
    b.pocketed = pocketed;
    b.x = x;
    b.z = z;
    b.y = PHYSICS.R;
    this.updatePottedForPlace(num, pocketed);
    this.rev++;
    return this.snapshot();
  }

  private assertPlaceable(num: number, x: number, z: number, pocketed: boolean): void {
    if (pocketed) return;
    if (this.mode === "practice") {
      if (this.isRoughSpot(x, z)) throw new Error("摆位出界");
      if (!validSpot(this.balls, x, z, new Set([num]))) throw new Error("摆位重叠");
      return;
    }
    if (Math.abs(x) > PHYSICS.X_MAX || Math.abs(z) > PHYSICS.Z_MAX) throw new Error("摆位出界");
  }

  private updatePottedForPlace(num: number, pocketed: boolean): void {
    if (pocketed) {
      if (num !== 0 && !this.potted.includes(num)) this.potted.push(num);
    } else if (num !== 0) {
      this.potted = this.potted.filter((n) => n !== num);
    }
  }

  clearTable(): BilliardsSnapshot {
    if (this.mode !== "practice") throw new Error("只有练习台可以清台");
    for (const b of this.balls) {
      if (b.num === 0) {
        zeroBall(b);
        b.pocketed = false;
        b.y = PHYSICS.R;
        continue;
      }
      zeroBall(b);
      b.pocketed = true;
    }
    this.potted = this.balls.filter((b) => b.num !== 0).map((b) => b.num);
    this.groups = [null, null];
    this.winner = null;
    this.winReason = null;
    this.lastShot = null;
    this.phase = "aiming";
    this.rev++;
    return this.snapshot();
  }

  rack(): BilliardsSnapshot {
    if (this.mode !== "practice") throw new Error("只有练习台可以重摆");
    this.balls = rackBalls(this.roundSeed);
    this.potted = [];
    this.groups = [null, null];
    this.ballInHand = false;
    this.winner = null;
    this.winReason = null;
    this.lastShot = null;
    this.breakShot = true;
    this.phase = "aiming";
    this.deadlineAt = this.clock() + SHOT_TIMEOUT_MS;
    this.rev++;
    return this.snapshot();
  }

  /** 测试 / 练习台摆局：直接替换全部球位（不推进回合）。 */
  setPracticeBalls(balls: BallState[]): BilliardsSnapshot {
    const nums = new Set<number>();
    const out: BallState[] = balls.map((b) => {
      const copy = cloneBall(b);
      copy.y = PHYSICS.R;
      zeroBall(copy);
      nums.add(copy.num);
      return copy;
    });
    if (!nums.has(0))
      out.push({
        num: 0,
        x: -PHYSICS.L / 4,
        y: PHYSICS.R,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        wx: 0,
        wy: 0,
        wz: 0,
        swerve: 0,
        pocketed: false,
      });
    this.balls = out;
    this.potted = out.filter((b) => b.num !== 0 && b.pocketed).map((b) => b.num);
    this.winner = null;
    this.winReason = null;
    this.lastShot = null;
    this.ballInHand = false;
    this.phase = "aiming";
    this.breakShot = false;
    this.rev++;
    return this.snapshot();
  }

  forceTurn(seat: BilliardsSeat): void {
    this.turn = seat;
    this.phase = "aiming";
    this.deadlineAt = this.clock() + SHOT_TIMEOUT_MS;
    this.rev++;
  }

  forceGroups(groups: [BilliardsGroup | null, BilliardsGroup | null]): void {
    this.groups = [groups[0], groups[1]];
    this.rev++;
  }

  forceBallInHand(seat: BilliardsSeat): void {
    this.turn = seat;
    this.ballInHand = true;
    this.phase = "aiming";
    this.rev++;
  }

  timeout(_seat: BilliardsSeat): BilliardsSnapshot {
    if (this.phase === "ended") return this.snapshot();
    const opponent: BilliardsSeat = this.turn === 0 ? 1 : 0;
    this.lastShot = { shooter: this.turn, potted: [], foul: null };
    this.turn = opponent;
    this.ballInHand = false;
    this.phase = "aiming";
    this.deadlineAt = this.clock() + SHOT_TIMEOUT_MS;
    this.rev++;
    return this.snapshot();
  }

  /** 对手认输 / 掉线超时：判 seat 负，winner 得分。 */
  forfeit(seat: BilliardsSeat, reason: "resign" | "timeout" = "timeout"): BilliardsSnapshot {
    if (seat !== 0 && seat !== 1) throw new Error("座位不合法");
    if (this.phase === "ended") return this.snapshot();
    const winner: BilliardsSeat = seat === 0 ? 1 : 0;
    this.winner = winner;
    this.winReason = reason;
    this.phase = "ended";
    this.ballInHand = false;
    this.deadlineAt = null;
    this.score[winner]++;
    this.rev++;
    return this.snapshot();
  }

  resign(seat: BilliardsSeat): BilliardsSnapshot {
    return this.forfeit(seat, "resign");
  }

  private assertCanShoot(seat: BilliardsSeat, params: ShotParams): void {
    if (this.phase === "ended") throw new Error("对局已结束");
    if (this.mode === "match" && seat !== this.turn) throw new Error("还没轮到你出杆（不是你的回合）");
    validateShotParams(params);
    if (this.ballInHand) throw new Error("自由球请先摆放白球再出杆");
  }

  strike(seat: BilliardsSeat, params: ShotParams): BilliardsStrikeResult {
    this.assertCanShoot(seat, params);
    const ballInHandSeat = seat;
    if (ballInHandSeat !== this.turn && this.mode === "match") throw new Error("还没轮到你出杆（不是你的回合）");
    const result = simulateShot(this.balls, params);
    this.applyOutcome(seat, result);
    return { snapshot: this.snapshot(), trajectory: result.trajectory, events: result.events };
  }

  submitShot(seat: BilliardsSeat, params: ShotParams): BilliardsSnapshot {
    return this.strike(seat, params).snapshot;
  }
}
