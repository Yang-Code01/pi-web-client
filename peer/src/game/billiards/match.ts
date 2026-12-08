import { randomBytes } from "node:crypto";
import { AI_THINK_MS, playBilliardsAiTurn } from "./ai.ts";
import type { BilliardsEndReason } from "./rules.ts";
import { BilliardsTable, type BilliardsSnapshot } from "./table.ts";
import {
  BilliardsError,
  type BilliardsAction,
  type BilliardsMatchResult,
  type BilliardsSeatView,
  type BilliardsState,
} from "./types.ts";

/**
 * 一张中八桌：座位、先后手、比分结果，以及那台 `BilliardsTable` 的物理。
 *
 * 房主进程里只有这一份状态，客人看到的是它在自己座位上的视图 —— 双方永远是同一张桌、
 * 同一个 rev。座位口令只发给坐上去的那个人，别人拿着 nodeId 也打不了他的杆（SPEC §7）。
 *
 * 先后手归 `BilliardsTable`（`snapshot.turn`）管：开球、犯规、进球续杆、抢 2 都在那边
 * 按规则落状态；这里只做「轮到谁」的鉴权和房主专属动作，不再自己维护一份 turn。
 */

interface Seat extends BilliardsSeatView {
  key: string;
}

const newKey = (): string => randomBytes(8).toString("hex");
const newRoundId = (): string => randomBytes(6).toString("hex");
/** 人机桌上电脑那一座的 nodeId：不是真的客户端，任何入口都不认它。 */
export const BILLIARDS_AI_NODE = "ai";
export const BILLIARDS_AI_SEAT = 1;

/** 一整场（抢 2）的结算：房主拿它落本机成绩、给客人投递成绩条（D510）。 */
export interface BilliardsSettlement {
  /** 成绩去重键的一段：同一场只发一次，重投 / 重放不再记第二次。 */
  readonly roundId: string;
  readonly winner: number;
  readonly reason: BilliardsEndReason | "left" | "abandon";
  /** 抢 2 的局分，下标就是座位号。 */
  readonly score: [number, number];
  readonly seats: { seat: number; nodeId: string; nickname: string }[];
  readonly ai: boolean;
}

interface Outcome {
  winner: number;
  reason: BilliardsEndReason | "left" | "abandon";
}

export class BilliardsMatch {
  readonly tableId: string;
  readonly token: string;
  /** 人机练习桌：1 号座由 `ai.ts` 接管，人类只坐 0 号。 */
  readonly ai: boolean;
  private readonly table = new BilliardsTable();
  private readonly seats: Seat[] = [];
  private result: BilliardsMatchResult | null = null;
  /** 上一帧物理时间：`tick` 按两次查询之间的差推进（球的状态不落盘、也不靠定时器）。 */
  private lastAt: number;
  /** 电脑「想」完的时刻；null = 还没轮到它或者刚停稳。 */
  private aiAt: number | null = null;
  /** 这一场是否已经交出去结算过；开下一场 / 重摆时重置（D510 幂等）。 */
  private settled = false;

  constructor(opts: { tableId: string; token: string; host: string; hostName: string; now: number; ai?: boolean }) {
    this.tableId = opts.tableId;
    this.token = opts.token;
    this.ai = opts.ai === true;
    this.lastAt = opts.now;
    this.seats.push({
      seat: 0,
      nodeId: opts.host,
      nickname: opts.hostName || opts.host.slice(0, 8),
      host: true,
      left: false,
      key: newKey(),
    });
    if (this.ai) {
      this.seats.push({
        seat: BILLIARDS_AI_SEAT,
        nodeId: BILLIARDS_AI_NODE,
        nickname: "电脑",
        host: false,
        left: false,
        key: newKey(),
      });
    }
  }

  get ended(): boolean {
    return this.result !== null || this.table.snapshot().matchOver;
  }

  seatOf(nodeId: string): Seat | undefined {
    return this.seats.find((s) => s.nodeId === nodeId);
  }

  seatKey(nodeId: string): string | undefined {
    return this.seatOf(nodeId)?.key;
  }

  /** 坐上去（或拿原口令坐回原座）；座位满了 409，重连口令不对 403。 */
  join(nodeId: string, nickname: string, key?: string): { seat: number; key: string } {
    const existing = this.seatOf(nodeId);
    if (existing) {
      if (key !== existing.key) throw new BilliardsError("这张桌不认这个座位", 403);
      if (existing.left) throw new BilliardsError("这一局已经结束了", 409);
      return { seat: existing.seat, key: existing.key };
    }
    if (this.result) throw new BilliardsError("这一局已经结束了", 409);
    if (this.ai) throw new BilliardsError("这是人机练习桌，不能加入", 409);
    if (this.seats.length >= 2) throw new BilliardsError("这张桌坐满了", 409);
    const seat: Seat = {
      seat: 1,
      nodeId,
      nickname: nickname || nodeId.slice(0, 8),
      host: false,
      left: false,
      key: newKey(),
    };
    this.seats.push(seat);
    return { seat: seat.seat, key: seat.key };
  }

  /** 按查询时间推进物理；先后手由 `BilliardsTable` 在停稳时按规则换。 */
  tick(now: number): void {
    const elapsed = (now - this.lastAt) / 1000;
    this.lastAt = now;
    if (this.result || elapsed <= 0) return;
    if (this.table.snapshot().phase === "rolling") {
      this.table.advance(elapsed);
      return;
    }
    this.runAi(now);
  }

  /**
   * 电脑那一座：停稳后先「想」`AI_THINK_MS`，再走和人类一样的 aim/call/shoot 门。
   * 先摆自由球再指袋都在 `playBilliardsAiTurn` 里；它不动桌子就下一拍重来，
   * 桌子本身留在一个合法的等待状态。
   */
  private runAi(now: number): void {
    if (!this.ai) return;
    const snap = this.table.snapshot();
    if (snap.turn !== BILLIARDS_AI_SEAT || snap.phase === "over") {
      this.aiAt = null;
      return;
    }
    if (this.aiAt === null) {
      this.aiAt = now + AI_THINK_MS;
      return;
    }
    if (now < this.aiAt) return;
    this.aiAt = null;
    playBilliardsAiTurn(this.table, BILLIARDS_AI_SEAT);
  }

  /** 这台桌当前的权威快照：帧泵（`frames.ts`）从这里取球位，只读。 */
  snapshot(): BilliardsSnapshot {
    return this.table.snapshot();
  }

  act(nodeId: string, action: BilliardsAction, rev: number): BilliardsState {
    const seat = this.seatOf(nodeId);
    if (!seat) throw new BilliardsError("这张桌不认这个座位", 403);
    const view = this.viewFor(nodeId);
    if (this.result) throw new BilliardsError("这一局已经结束了", 409, view);
    if (view.snapshot.phase === "rolling") throw new BilliardsError("球还在滚，等停稳", 409, view);
    // 旧截图上点的按钮：409 带上最新一杆，页面直接跟上，不按旧状态再打一杆。
    if (rev !== view.rev) throw new BilliardsError("状态落后了，先刷新一下", 409, view);
    this.applyAction(seat, view, action);
    return this.viewFor(nodeId);
  }

  /**
   * 出杆权：联机桌严格按 `snapshot.turn`；只有房主一个人的练习桌不按 turn 拦 ——
   * 本机就一个客户端，两个座位都由它轮流打。
   */
  private requireTurn(seat: Seat, view: BilliardsState): void {
    if (this.seats.length > 1 && seat.seat !== view.snapshot.turn) {
      throw new BilliardsError("还没轮到你出杆", 409, view);
    }
  }

  private applyAction(seat: Seat, view: BilliardsState, action: BilliardsAction): void {
    switch (action.kind) {
      case "aim":
        this.requireTurn(seat, view);
        this.table.aim(action.aim ?? {});
        return;
      case "shoot":
        this.requireTurn(seat, view);
        if (action.aim) this.table.aim(action.aim);
        if (!this.table.shoot()) throw new BilliardsError("现在不能出杆", 400, view);
        return;
      case "place":
        this.requireTurn(seat, view);
        if (!this.table.place(action.x, action.y)) {
          throw new BilliardsError("这个位置摆不了白球", 400, view);
        }
        return;
      case "call":
        this.requireTurn(seat, view);
        if (!this.table.call(action.pocket)) throw new BilliardsError("指不了这个袋口", 400, view);
        return;
      case "next":
        if (!seat.host) throw new BilliardsError("只有房主能开下一局", 403, view);
        if (!this.table.next()) throw new BilliardsError("本局还没结束", 400, view);
        this.result = null;
        this.settled = false;
        return;
      case "reset":
        if (!seat.host) throw new BilliardsError("只有房主能重摆", 403, view);
        this.table.reset();
        this.result = null;
        this.settled = false;
        return;
      default:
        throw new BilliardsError("不认识的动作", 400, view);
    }
  }

  /** 客人主动离开：座位留着（页面还画得出是谁），这一局判房主胜。 */
  leave(nodeId: string): BilliardsState {
    const seat = this.seatOf(nodeId);
    if (!seat) throw new BilliardsError("这张桌不认这个座位", 403);
    if (seat.host) throw new BilliardsError("房主离开就是关桌", 400);
    seat.left = true;
    this.result ??= { winner: 0, reason: "left" };
    return this.viewFor(nodeId);
  }

  /**
   * 这一场打完了（抢 2 分出胜负或对手离开）：把结算交出去，**一场只交一次**。
   * 单人练习桌（只有 0 号座）永远不交 —— 练习不计战绩（SPEC §3.1）。
   */
  takeResult(): BilliardsSettlement | null {
    const result = this.currentResult();
    return result ? this.handOut(result) : null;
  }

  /** 房主动手关桌 / 离开：这一场判 1 号座（对手）胜，原因记 `abandon`（SPEC §3.5）。 */
  takeAbandon(): BilliardsSettlement | null {
    const result: Outcome = this.currentResult() ?? { winner: 1, reason: "abandon" };
    return this.handOut(result);
  }

  private currentResult(): BilliardsMatchResult | null {
    const snapshot = this.table.snapshot();
    return (
      this.result ??
      (snapshot.matchOver && snapshot.winner !== null && snapshot.reason
        ? { winner: snapshot.winner, reason: snapshot.reason }
        : null)
    );
  }

  private handOut(result: Outcome): BilliardsSettlement | null {
    if (this.settled || this.seats.length < 2) return null;
    this.settled = true;
    const snapshot = this.table.snapshot();
    return {
      roundId: newRoundId(),
      winner: result.winner,
      reason: result.reason,
      score: [snapshot.seats[0].score, snapshot.seats[1].score],
      seats: this.seats.map((s) => ({ seat: s.seat, nodeId: s.nodeId, nickname: s.nickname })),
      ai: this.ai,
    };
  }

  viewFor(nodeId: string): BilliardsState {
    const seat = this.seatOf(nodeId);
    if (!seat) throw new BilliardsError("这张桌不认这个座位", 403);
    const snapshot = this.table.snapshot();
    const result = this.currentResult();
    return {
      tableId: this.tableId,
      token: this.token,
      seat: seat.seat,
      role: seat.host ? "host" : "guest",
      rev: snapshot.rev,
      snapshot,
      seats: this.seats.map((s) => ({
        seat: s.seat,
        nodeId: s.nodeId,
        nickname: s.nickname,
        host: s.host,
        left: s.left,
      })),
      turn: snapshot.turn,
      result,
      ai: this.ai,
    };
  }
}
