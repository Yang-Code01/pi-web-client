import { randomBytes } from "node:crypto";
import { BilliardsTable } from "./table.ts";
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
 */

interface Seat extends BilliardsSeatView {
  key: string;
}

const newKey = (): string => randomBytes(8).toString("hex");

export class BilliardsMatch {
  readonly tableId: string;
  readonly token: string;
  private readonly table = new BilliardsTable();
  private readonly seats: Seat[] = [];
  private turn = 0;
  private result: BilliardsMatchResult | null = null;
  /** 上一帧物理时间：`tick` 按两次查询之间的差推进（球的状态不落盘、也不靠定时器）。 */
  private lastAt: number;

  constructor(opts: { tableId: string; token: string; host: string; hostName: string; now: number }) {
    this.tableId = opts.tableId;
    this.token = opts.token;
    this.lastAt = opts.now;
    this.seats.push({
      seat: 0,
      nodeId: opts.host,
      nickname: opts.hostName || opts.host.slice(0, 8),
      host: true,
      left: false,
      key: newKey(),
    });
  }

  get ended(): boolean {
    return this.result !== null;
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
      if (key !== undefined && key !== existing.key) throw new BilliardsError("这张桌不认这个座位", 403);
      if (existing.left) throw new BilliardsError("这一局已经结束了", 409);
      return { seat: existing.seat, key: existing.key };
    }
    if (this.result) throw new BilliardsError("这一局已经结束了", 409);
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

  /** 按查询时间推进物理；一杆停稳就换手（只有一个人时始终是自己的杆）。 */
  tick(now: number): void {
    const elapsed = (now - this.lastAt) / 1000;
    this.lastAt = now;
    if (this.result || elapsed <= 0) return;
    if (this.table.snapshot().phase !== "rolling") return;
    const after = this.table.advance(elapsed);
    if (after.phase === "aim") this.passTurn();
  }

  act(nodeId: string, action: BilliardsAction, rev: number): BilliardsState {
    const seat = this.seatOf(nodeId);
    if (!seat) throw new BilliardsError("这张桌不认这个座位", 403);
    const view = this.viewFor(nodeId);
    if (this.result) throw new BilliardsError("这一局已经结束了", 409, view);
    if (view.snapshot.phase === "rolling") throw new BilliardsError("球还在滚，等停稳", 409, view);
    // 旧截图上点的按钮：409 带上最新一杆，页面直接跟上，不按旧状态再打一杆。
    if (rev !== view.rev) throw new BilliardsError("状态落后了，先刷新一下", 409, view);

    if (action.kind === "aim") {
      this.table.aim(action.aim ?? {});
    } else if (action.kind === "shoot") {
      if (seat.seat !== this.turn) throw new BilliardsError("还没轮到你出杆", 409, view);
      if (action.aim) this.table.aim(action.aim);
      if (!this.table.shoot()) throw new BilliardsError("现在不能出杆", 400, view);
    } else if (action.kind === "reset") {
      if (!seat.host) throw new BilliardsError("只有房主能重摆", 403);
      this.table.reset();
    } else {
      throw new BilliardsError("不认识的动作", 400, view);
    }
    return this.viewFor(nodeId);
  }

  /** 客人主动离开：座位留着（页面还画得出是谁），这一局判房主胜。 */
  leave(nodeId: string): BilliardsState {
    const seat = this.seatOf(nodeId);
    if (!seat) throw new BilliardsError("这张桌不认这个座位", 403);
    if (seat.host) throw new BilliardsError("房主离开就是关桌", 400);
    seat.left = true;
    this.result ??= { winner: 0, reason: "left" };
    this.turn = 0;
    return this.viewFor(nodeId);
  }

  viewFor(nodeId: string): BilliardsState {
    const seat = this.seatOf(nodeId);
    if (!seat) throw new BilliardsError("这张桌不认这个座位", 403);
    const snapshot = this.table.snapshot();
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
      turn: this.turn,
      result: this.result ? { ...this.result } : null,
    };
  }

  private passTurn(): void {
    if (this.seats.length < 2) return;
    this.turn = this.turn === 0 ? 1 : 0;
  }
}
