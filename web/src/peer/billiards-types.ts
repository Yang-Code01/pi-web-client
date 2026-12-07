/** 中八页面侧的线协议（#940）：与 `peer/src/game/billiards/service.ts` 的 state 同形。 */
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

export interface BilliardsState {
  tableId: string;
  token: string;
  seat: number;
  role: "host" | "guest";
  rev: number;
  snapshot: BilliardsSnapshot;
}
