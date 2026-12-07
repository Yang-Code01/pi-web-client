import { randomBytes, randomInt } from "node:crypto";
import type { BilliardsAim, BilliardsSnapshot } from "./table.ts";
import { BilliardsTable } from "./table.ts";

/**
 * 本机练习台的会话壳（#940）：桌号 / 令牌 / 座位 / rev 这些「房间」性质的东西在这里，
 * 物理与杆数在 `BilliardsTable`。开、查、打、走、关都走本地回环 HTTP，
 * 页面不直接碰这个类；#942 再把联机邀请接进来。
 */

export type BilliardsAction =
  | { kind: "aim"; aim: Partial<BilliardsAim> }
  | { kind: "shoot"; aim?: Partial<BilliardsAim> }
  | { kind: "place"; x: number; y: number }
  | { kind: "call"; pocket: number | null }
  | { kind: "next" }
  | { kind: "reset" };

/** 不能出杆时给用户看的那句话（页面按快照的 `blocked` 自己出文案，这里是回退）。 */
const BLOCK_TEXT: Record<string, string> = {
  "place-cue": "先把白球摆到台面上",
  rolling: "球还在滚",
  over: "本局已经结束",
  "call-pocket": "先点一个袋口指袋",
};

export interface BilliardsState {
  tableId: string;
  token: string;
  seat: number;
  role: "host" | "guest";
  rev: number;
  snapshot: BilliardsSnapshot;
}

export interface BilliardsDeps {
  nodeId: string;
  nickname: () => string;
  log?: (msg: string) => void;
  /** 测试注入时钟；不传就用 `Date.now`。 */
  now?: () => number;
}

export class BilliardsError extends Error {
  readonly status: number;
  readonly state?: BilliardsState;

  constructor(message: string, status = 400, state?: BilliardsState) {
    super(message);
    this.name = "BilliardsError";
    this.status = status;
    this.state = state;
  }
}

interface Session {
  tableId: string;
  token: string;
  table: BilliardsTable;
  seat: number;
  lastAt: number;
}

/** 邀请卡 / LAN join 的形状：与斗地主同名字段，将来的联机口令直接复用。 */
export interface BilliardsInvite {
  tableId?: unknown;
  token?: unknown;
  host?: unknown;
}

const asText = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
const asNumber = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : Number.NaN);

export class BilliardsService {
  private session: Session | null = null;
  private readonly deps: BilliardsDeps;

  constructor(deps: BilliardsDeps) {
    this.deps = deps;
  }

  open(): BilliardsState {
    if (this.session) return this.view();
    const tableId = String(randomInt(1000, 10000));
    const token = randomBytes(8).toString("hex");
    this.session = { tableId, token, table: new BilliardsTable(), seat: 0, lastAt: this.now() };
    this.deps.log?.(`中八开台 ${tableId}`);
    return this.view();
  }

  state(): BilliardsState {
    const session = this.require();
    this.tick(session);
    return this.view();
  }

  act(action: BilliardsAction, rev: number): BilliardsState {
    const session = this.require();
    this.tick(session);
    const current = session.table.snapshot();
    if (rev !== current.rev) throw new BilliardsError("状态落后了，先刷新一下", 409, this.view());
    this.apply(action);
    session.lastAt = this.now();
    return this.view();
  }

  private apply(action: BilliardsAction): void {
    const table = this.require().table;
    if (action.kind === "aim") {
      table.aim(action.aim ?? {});
    } else if (action.kind === "shoot") {
      if (action.aim) table.aim(action.aim);
      const block = table.shotBlocker();
      if (block) throw new BilliardsError(BLOCK_TEXT[block] ?? "现在不能出杆", 400, this.view());
      if (!table.shoot()) throw new BilliardsError("现在不能出杆", 400, this.view());
    } else if (action.kind === "place") {
      if (!table.place(asNumber(action.x), asNumber(action.y))) {
        throw new BilliardsError("这个位置摆不了白球", 400, this.view());
      }
    } else if (action.kind === "call") {
      if (!table.call(action.pocket)) throw new BilliardsError("指不了这个袋口", 400, this.view());
    } else if (action.kind === "next") {
      if (!table.next()) throw new BilliardsError("本局还没结束", 400, this.view());
    } else if (action.kind === "reset") {
      table.reset();
    } else {
      throw new BilliardsError("不认识的动作", 400, this.view());
    }
  }

  join(invite: BilliardsInvite): BilliardsState {
    const session = this.require();
    const tableId = asText(invite.tableId);
    const token = asText(invite.token);
    const host = asText(invite.host);
    if (tableId !== session.tableId || token !== session.token) throw new BilliardsError("这张桌不在了", 404);
    if (host && host !== this.deps.nodeId) throw new BilliardsError("这张桌不是本机的", 403);
    return this.view();
  }

  leave(): { ok: true } {
    this.session = null;
    return { ok: true };
  }

  close(): { ok: true } {
    return this.leave();
  }

  private require(): Session {
    if (!this.session) throw new BilliardsError("还没开台", 404);
    return this.session;
  }

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  private tick(session: Session): void {
    const now = this.now();
    const seconds = (now - session.lastAt) / 1000;
    if (seconds > 0) {
      session.table.advance(seconds);
      session.lastAt = now;
    }
  }

  private view(): BilliardsState {
    const session = this.require();
    const snapshot = session.table.snapshot();
    return {
      tableId: session.tableId,
      token: session.token,
      seat: session.seat,
      role: "host",
      rev: snapshot.rev,
      snapshot,
    };
  }
}
