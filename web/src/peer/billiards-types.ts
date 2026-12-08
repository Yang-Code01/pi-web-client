/** 中八页面侧的线协议（#940 / #941 / #942）：与 `peer/src/game/billiards/{table,types}.ts` 的快照 / state 同形。 */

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

/** 人机桌的电脑固定坐 1 号座（与 peer 侧 `BILLIARDS_AI_SEAT` 一致）。 */
export const BILLIARDS_AI_SEAT = 1;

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

/** 桌上某一侧的进度（不是坐在那儿的玩家）：组、剩几颗、局分。 */
export interface BilliardsSideView {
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
  seats: [BilliardsSideView, BilliardsSideView];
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

/** 滚球帧（#943）：桥从房主 peer 转播来的瞬态投影，只用来把球画顺，不是权威状态。 */
export type { BilliardsFrame } from "../../../peer/src/game/billiards/frames.ts";

/** 桌上坐着的人；房主是 0 号座。 */
export interface BilliardsSeatView {
  seat: number;
  nodeId: string;
  nickname: string;
  host: boolean;
  /** 客人主动离开：座位还画得出来，但这一局已经判负。 */
  left: boolean;
  /** 这一座最近 45 秒内有没有请求（轮询也算）；人机桌上的电脑永远是 true。 */
  online: boolean;
}

export type BilliardsAction =
  | { kind: "aim"; aim?: Partial<BilliardsAim> }
  | { kind: "shoot"; aim?: Partial<BilliardsAim> }
  | { kind: "place"; x: number; y: number }
  | { kind: "call"; pocket: number | null }
  | { kind: "next" }
  | { kind: "reset" };

export interface BilliardsMatchResult {
  /** 赢家的座位号（0 是房主）。 */
  winner: number;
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
  /** 该谁出杆；球还在滚时已经转给下一个人，页面据此画「等对方」/「该你了」。 */
  turn: number;
  /** 整场的结局；还没分出来时是 null。 */
  result: BilliardsMatchResult | null;
  /** 人机练习桌：1 号座是电脑，不邀请、也拉不进人。 */
  ai: boolean;
  /** 房主正在替哪一座打（那一座 45 秒没动静又轮到它）；没人被托管时是 null。 */
  hostTakeover: BilliardsSeat | null;
}

/** 聊天里的中八成绩（#946）：与 peer 侧 `BilliardsResultPayload` 同形，故意不带 delta。 */
export interface BilliardsResultPayload {
  kind: "billiards";
  host: string;
  tableId: string;
  roundId: string;
  /** 赢家的座位号（0 是房主）。 */
  winner: number;
  /** 收件人自己的座位。 */
  seat: number;
  /** 两个座位的名字，下标就是座位号。 */
  seatNames: [string, string];
  /** 整场比分，下标就是座位号。 */
  score: [number, number];
  reason: BilliardsEndReason | "left" | "abandon";
  at?: number;
  ai?: boolean;
}

/** 本机战绩里的一场（#946，D549）。 */
export interface BilliardsScoreRecord {
  host: string;
  tableId: string;
  roundId: string;
  at: number;
  seat: number;
  winner: number;
  seatNames: [string, string];
  score: [number, number];
  reason: BilliardsEndReason | "left" | "abandon";
  ai?: boolean;
}

export interface BilliardsScoreBook {
  nodeId: string;
  wins: number;
  losses: number;
  /** 最近 20 场，新的在前；页面只画最近 10 场。 */
  recent: BilliardsScoreRecord[];
  updatedAt: number;
  /** 这一台机器的 nodeId（`BilliardsScoreBook.nodeId` 是成绩册的主人）。 */
  me?: string;
}
