/**
 * 中八 3D 前端共享类型：邀请卡、联机快照、战绩视图。
 * 形状与 `peer/src/billiards/*` 对应，只描述页面用到的字段。
 */
import { tr } from "../i18n/index.ts";
import type { BallState, PhysicsEvent, ShotParams, BallTrack } from "../../../peer/src/billiards/physics.ts";
import type {
  BilliardsGroup,
  BilliardsPhase,
  BilliardsSeat,
  BilliardsWinReason,
} from "../../../peer/src/billiards/table.ts";

export interface BilliardsInvite {
  kind: "billiards";
  tableId: string;
  token: string;
  host: string;
  hostName?: string;
}

export interface BilliardsResultPayload {
  kind: "billiards";
  host: string;
  tableId: string;
  roundId: string;
  winnerSeat: BilliardsSeat;
  winnerName?: string;
  loserName?: string;
  reason?: BilliardsWinReason | "disconnect" | null;
  score?: [number, number];
  at?: number;
}

export interface BilliardsSeatView {
  seat: BilliardsSeat;
  nodeId: string | null;
  nickname: string;
  ready: boolean;
  online: boolean;
  remaining: number;
  group: BilliardsGroup | null;
}

export interface BilliardsEmote {
  seat: BilliardsSeat;
  text: string;
  at: number;
}

export interface BilliardsReplay {
  roundId: string;
  rev: number;
  shooter: BilliardsSeat;
  trajectory: BallTrack[];
  events: PhysicsEvent[];
}

export interface BilliardsWireState {
  tableId: string;
  host: string;
  mode: "match" | "practice";
  players: { nodeId: string; nickname: string }[];
  turn: BilliardsSeat;
  phase: "room" | BilliardsPhase;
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
  lastShot: { shooter: BilliardsSeat; potted: number[]; foul: string | null } | null;
  seats: [BilliardsSeatView, BilliardsSeatView];
  paused: boolean;
  graceDeadlineAt: number | null;
  emotes: BilliardsEmote[];
  lastReplay: BilliardsReplay | null;
  now?: number;
}

export interface BilliardsScoreRecord {
  id: string;
  mode: "ai" | "online";
  won: boolean;
  opponent?: string;
  difficulty?: number;
  reason?: string;
  at: number;
}

export interface BilliardsScoresView {
  nodeId: string;
  me?: string;
  wins: number;
  losses: number;
  recent: BilliardsScoreRecord[];
  aiRecent: ("win" | "loss")[];
  aiDifficulty: number;
  updatedAt: number;
}

export type BilliardsAct =
  | { kind: "ready"; on?: boolean }
  | { kind: "shot"; params: ShotParams }
  | { kind: "placeCue"; x: number; z: number }
  | { kind: "resign" }
  | { kind: "emote"; text: string };

export const isBilliardsInvite = (raw: unknown): raw is BilliardsInvite => {
  if (!raw || typeof raw !== "object") return false;
  return (raw as { kind?: unknown }).kind === "billiards";
};

export function difficultyLabel(n: number): string {
  const v = Math.max(0, Math.min(2, Math.round(Number.isFinite(n) ? n : 1)));
  if (v === 0) return tr("初级");
  if (v === 2) return tr("高级");
  return tr("中级");
}

export function emoteTexts(): string[] {
  return [tr("打得好！"), tr("差一点"), tr("看我的"), tr("承让了")];
}
