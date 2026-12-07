/** 中八页面侧的线协议（#940 / #941）：与 `peer/src/game/billiards/table.ts` 的快照同形。 */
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

export type BilliardsGroup = "solid" | "stripe";
export type BilliardsSeat = 0 | 1;

export type BilliardsFoul =
  | "cue-potted"
  | "cue-off-table"
  | "no-contact"
  | "wrong-ball"
  | "no-cushion"
  | "object-off-table"
  | "break-first"
  | "break-cushion";

export type BilliardsEndReason =
  | "eight-break"
  | "eight-break-cue"
  | "eight-called"
  | "eight-early"
  | "eight-no-call"
  | "eight-wrong-pocket"
  | "eight-cue-same"
  | "eight-with-foul"
  | "eight-off-table";

export type BilliardsBlock = "place-cue" | "rolling" | "over" | "call-pocket";

export interface BilliardsSeatView {
  group: BilliardsGroup | null;
  remaining: number;
  onEight: boolean;
  score: number;
}

export interface BilliardsShotResult {
  potted: number[];
  cuePotted: boolean;
  foul: BilliardsFoul | null;
  next: BilliardsSeat;
}

export interface BilliardsSnapshot {
  rev: number;
  phase: "aim" | "placing" | "rolling" | "over";
  shot: number;
  aim: BilliardsAim;
  balls: BilliardsBallView[];
  result: BilliardsShotResult | null;
  remaining: number;
  turn: BilliardsSeat;
  seats: [BilliardsSeatView, BilliardsSeatView];
  rack: number;
  breakShot: boolean;
  open: boolean;
  calledPocket: number | null;
  clock: number;
  winner: BilliardsSeat | null;
  reason: BilliardsEndReason | null;
  matchOver: boolean;
  blocked: BilliardsBlock | null;
}

export interface BilliardsState {
  tableId: string;
  token: string;
  seat: number;
  role: "host" | "guest";
  rev: number;
  snapshot: BilliardsSnapshot;
}
