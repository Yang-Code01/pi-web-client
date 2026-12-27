import type { WsPeer } from "./ws.ts";
import type { Bullet, ClassInfo, GunState, MoveState } from "./simmod.ts";
import type { BotBrain } from "./bot.ts";

export interface Tk27Lane {
  ws: WsPeer;
  rx: Parameters<import("./simmod.ts").SimApi["proto"]["encodeSnap"]>[1];
  player: Tk27Player | null;
  key: string | null;
  cull: NodeJS.Timeout | null;
}

export interface CmdItem {
  seq: number;
  b: number;
  yaw: number;
  pitch: number;
}

export interface Tk27Player {
  id: number;
  key: string;
  name: string;
  clsId: string;
  clsObj: ClassInfo;
  nextClsId: string | null;
  team: number;
  look: string;
  s: MoveState;
  g: GunState;
  simGait: number;
  hp: number;
  alive: boolean;
  life: number;
  score: number;
  kills: number;
  deaths: number;
  assists: number;
  yaw: number;
  pitch: number;
  lastCmdSeq: number;
  queue: CmdItem[];
  lastB: number;
  useWas: boolean;
  lastHurtAt: number;
  shieldUntil: number;
  respawnAt: number;
  events: Record<string, unknown>[];
  lanes: Set<Tk27Lane>;
  offlineAt: number;
  /** MiniCod 人机：不走 WS，由房间 tick 直接驱动 botBrain。 */
  isBot?: boolean;
  botBrain?: BotBrain | null;
}

export interface FlyingBullet {
  b: Bullet;
  met: Set<number>;
  owner: Tk27Player;
  wi: number;
  gunId: string;
  shotN: number;
  dir: number[];
  bornTick: number;
}

export interface Tk27RoomOpts {
  id: string;
  title: string;
  map: string;
  modeId: string;
  ownerName: string;
  ownerNodeId: string;
  limit?: number;
  time?: number;
  /** MiniCod 人机数量（0–12），人机房不进跨机大厅发现列表。 */
  bots?: number;
}

export const TK27_MAPS = ["switchyard", "piazza"] as const;
export const TK27_MODES = ["ffa", "tdm", "climb"] as const;
export type Tk27MapId = (typeof TK27_MAPS)[number];
export type Tk27ModeId = (typeof TK27_MODES)[number];

export function isTk27Map(v: string): v is Tk27MapId {
  return (TK27_MAPS as readonly string[]).includes(v);
}

export function isTk27Mode(v: string): v is Tk27ModeId {
  return (TK27_MODES as readonly string[]).includes(v);
}
