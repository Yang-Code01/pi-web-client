/** 中八页面侧的线协议（#940 练习台 / #942 好友对局）：与 `peer/src/game/billiards/service.ts` 的 state 同形。 */
export interface BilliardsAim {
  angle: number;
  power: number;
  spinX: number;
  spinY: number;
  elevation: number;
}

export interface BilliardsBallView {
  number: number;
  x: number;
  y: number;
  z: number;
  potted: boolean;
}

export interface BilliardsShotResult {
  potted: number[];
  cuePotted: boolean;
  message: string;
}

export interface BilliardsSnapshot {
  rev: number;
  phase: "aim" | "rolling";
  shot: number;
  aim: BilliardsAim;
  balls: BilliardsBallView[];
  result: BilliardsShotResult | null;
  remaining: number;
}

export interface BilliardsSeatView {
  seat: number;
  nodeId: string;
  nickname: string;
  /** 房主是 0 号座。 */
  host: boolean;
  /** 客人主动离开：座位还画得出来，但这一局已经判负。 */
  left: boolean;
}

export interface BilliardsMatchResult {
  /** 赢家的座位号（0 是房主）。 */
  winner: number;
  reason: "left";
}

export interface BilliardsState {
  tableId: string;
  token: string;
  seat: number;
  role: "host" | "guest";
  rev: number;
  snapshot: BilliardsSnapshot;
  seats: BilliardsSeatView[];
  /** 该谁出杆；球还在滚时已经转给下一个人，页面据此画「等对方」/「该你了」。 */
  turn: number;
  /** 这一局的结局；还没分出胜负时是 null。 */
  result: BilliardsMatchResult | null;
}
