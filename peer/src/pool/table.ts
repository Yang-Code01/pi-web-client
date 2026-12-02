import { FOOT_SPOT, POCKETS, TABLE } from "./geom.ts";
import { FPS, simulate, type Body, type FramePositions, type ShotEvent } from "./physics.ts";

/**
 * 一张球桌的权威状态里「球」这一半（01 号票）。座位、房间、判罚都还没有长上来，
 * 但「出杆 → 球怎么走 → 帧长什么样」这三件事在这里定死，后面的票只往上加。
 */

/** 球数固定 16 颗（白球 + 1–7 全色 + 8 号 + 9–15 花色）。 */
export const BALL_COUNT = 16;
/** 帧里的位置量化到 0.1 mm：台面 2540 mm 只用到 int16 的三分之二，不会溢出。 */
const QUANT = 0.1;
/** 离台的球在帧里写这个哨兵。 */
const GONE = -32768;

export interface Ball {
  id: number;
  x: number;
  y: number;
  onTable: boolean;
}

export interface ShotReplay {
  /** 这一杆执行**之前**的版本号：页面靠它判断「这段回放我播过没有」。 */
  rev: number;
  durMs: number;
  fps: number;
  /** 16 颗球 × 2 个 int16 × N 帧，整段 base64。 */
  frames: string;
  events: ShotEvent[];
}

export interface TableSnapshot {
  rev: number;
  balls: Ball[];
  lastShot: ShotReplay | null;
}

export interface TableAction {
  kind: "shoot";
  angle: number;
  power: number;
  spin: { fwd: number; side: number };
}

/** 标准开局：三角框顶角压在置球点，8 号球在第三排正中，两个底角一全色一花色。 */
export function standardRack(): Ball[] {
  const rows = [[1], [9, 2], [10, 8, 3], [11, 4, 12, 5], [6, 13, 14, 7, 15]];
  const gap = TABLE.R * 2 + 0.4;
  const balls: Ball[] = [{ id: 0, x: HEAD_STRING_CUE_X, y: TABLE.H / 2, onTable: true }];
  rows.forEach((row, rowIndex) => {
    row.forEach((id, k) => {
      balls.push({
        id,
        x: FOOT_SPOT.x + rowIndex * gap * 0.866,
        y: FOOT_SPOT.y + (k - rowIndex / 2) * gap,
        onTable: true,
      });
    });
  });
  return balls.sort((a, b) => a.id - b.id);
}

/** 白球开局放在开球线后方一点，别贴着线（贴线摆球是玩家的事，不是默认局面）。 */
const HEAD_STRING_CUE_X = 500;

export interface PoolTableOptions {
  /** 换一副摆球（测试与调参面板用）。缺省是标准开局。 */
  balls?: readonly Ball[];
}

export class PoolTable {
  private balls: Ball[];
  private rev = 1;
  private lastShot: ShotReplay | null = null;

  constructor(options: PoolTableOptions = {}) {
    this.balls = (options.balls ?? standardRack()).map((b) => ({ ...b }));
  }

  snapshot(): TableSnapshot {
    return {
      rev: this.rev,
      balls: this.balls.map((b) => ({ ...b })),
      lastShot: this.lastShot,
    };
  }

  /** 出一杆：算完、落定、记下这一杆的帧。 */
  apply(action: TableAction): TableSnapshot {
    const cue = this.balls.find((b) => b.id === 0);
    if (!cue?.onTable) throw new Error("白球不在台上");
    const revBefore = this.rev;
    const result = simulate(this.balls.map(toBody), action);
    this.balls = result.bodies.map(fromBody);
    this.rev += 1;
    this.lastShot = {
      rev: revBefore,
      durMs: result.durMs,
      fps: FPS,
      frames: encodeFrames(result.samples.map((s) => s.positions)),
      events: result.events,
    };
    return this.snapshot();
  }
}

function toBody(ball: Ball): Body {
  return { id: ball.id, x: ball.x, y: ball.y, vx: 0, vy: 0, wx: 0, wy: 0, wz: 0, on: ball.onTable };
}

function fromBody(body: Body): Ball {
  return { id: body.id, x: body.x, y: body.y, onTable: body.on };
}

// ---------------------------------------------------------------- 帧的编解码

/**
 * 帧是给页面播的，不是权威状态：绝对位置、0.1 mm、int16，离台写哨兵。
 * 解码器在页面那边有一份同样格式的小实现（两边不能互相 import，见 D498 的依赖方向）。
 */
export function encodeFrames(frames: readonly FramePositions[]): string {
  const view = new DataView(new ArrayBuffer(frames.length * BALL_COUNT * 4));
  let offset = 0;
  for (const frame of frames) {
    for (let id = 0; id < BALL_COUNT; id++) {
      const at = frame[id];
      view.setInt16(offset, at ? Math.round(at[0] / QUANT) : GONE, true);
      view.setInt16(offset + 2, at ? Math.round(at[1] / QUANT) : GONE, true);
      offset += 4;
    }
  }
  return toBase64(new Uint8Array(view.buffer));
}

/** 解一帧就是「球号 → 位置」，离台是 `null`。 */
export interface FramePoint {
  x: number;
  y: number;
}

export function decodeFrames(replay: ShotReplay): (FramePoint | null)[][] {
  const bytes = fromBase64(replay.frames);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const frames: (FramePoint | null)[][] = [];
  for (let offset = 0; offset + BALL_COUNT * 4 <= bytes.byteLength; offset += BALL_COUNT * 4) {
    const frame: (FramePoint | null)[] = [];
    for (let id = 0; id < BALL_COUNT; id++) {
      const x = view.getInt16(offset + id * 4, true);
      const y = view.getInt16(offset + id * 4 + 2, true);
      frame.push(x === GONE ? null : { x: x * QUANT, y: y * QUANT });
    }
    frames.push(frame);
  }
  return frames;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** 台面范围，给画图与摆位校验共用。 */
export { POCKETS, TABLE };
