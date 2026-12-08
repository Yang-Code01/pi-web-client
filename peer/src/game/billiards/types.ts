import type { BilliardsAim, BilliardsEndReason, BilliardsSeat, BilliardsSnapshot } from "./table.ts";

/**
 * 中八的公开形状（#942）：页面、HTTP 端点、两个对局类共用这几只类型。
 * 动作只带杆参数，球位与胜负全在房主进程里算（SPEC §7）。
 */

export type BilliardsAction =
  | { kind: "aim"; aim?: Partial<BilliardsAim> }
  | { kind: "shoot"; aim?: Partial<BilliardsAim> }
  | { kind: "place"; x: number; y: number }
  | { kind: "call"; pocket: number | null }
  | { kind: "next" }
  | { kind: "reset" };

export interface BilliardsSeatView {
  seat: number;
  nodeId: string;
  nickname: string;
  /** 房主是 0 号座。 */
  host: boolean;
  /** 客人主动离开：座位留着给页面画「已离开」，但这一局已经判负。 */
  left: boolean;
  /**
   * 这一座最近 `OFFLINE_MS` 内有没有请求（`state` 轮询也算，D510）。
   * 人机桌上的电脑永远是 true：托管与「离线」只针对人。
   */
  online: boolean;
}

export interface BilliardsMatchResult {
  /** 赢家的座位号（0 是房主）。 */
  winner: number;
  /** T3 只有「对手离开」一种结局，规则票再往上加。 */
  reason: BilliardsEndReason | "left";
}

export interface BilliardsState {
  tableId: string;
  token: string;
  seat: number;
  role: "host" | "guest";
  rev: number;
  snapshot: BilliardsSnapshot;
  seats: BilliardsSeatView[];
  /** 该谁出杆。球还在滚时先转给下一个人，页面据此画「等对方」/「该你了」。 */
  turn: BilliardsSeat;
  result: BilliardsMatchResult | null;
  /** 人机练习桌：1 号座是电脑，不认邀请、也不能被客人坐下。 */
  ai: boolean;
  /**
   * 房主正在替哪一座打：那一座 `OFFLINE_MS` 没有请求、又轮到它出杆。
   * 人一回来（下一次请求）就变回 null；球钟（60 秒）先到时按球钟那一杆，不叠加托管。
   */
  hostTakeover: BilliardsSeat | null;
}

export class BilliardsError extends Error {
  readonly status: number;
  /** 409 时一起带回去的最新状态（缓存落后的页面据此跟上，不用再拉一次）。 */
  readonly state?: BilliardsState;

  constructor(message: string, status = 400, state?: BilliardsState) {
    super(message);
    this.name = "BilliardsError";
    this.status = status;
    this.state = state;
  }
}
