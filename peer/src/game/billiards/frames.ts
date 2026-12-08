import type { BilliardsBallView, BilliardsPhase, BilliardsSnapshot } from "./table.ts";

/**
 * 滚球阶段的瞬态帧（#943）：某张桌在某个 `rev` 上的球位投影。
 *
 * 帧只为了把球画顺：**它不是权威状态**，丢帧、乱序、重放都不影响判决 —— 出杆、摆球、结算仍旧走
 * `state` / `act` + `rev`（SPEC §6.3、§7）。所以帧不落盘、不进消息历史，桌一关就停，
 * 客户端拿帧也改不了任何一个球的位置。
 */
export interface BilliardsFrame {
  tableId: string;
  /** 出杆那一刻的状态版本：客户端据此丢掉换杆 / 重摆之前的旧帧。 */
  rev: number;
  /** 第几杆；同一杆里不变，换杆才换。 */
  shot: number;
  /** 房主时钟（ms），客户端用它算两帧之间的插值位置。 */
  t: number;
  phase: BilliardsPhase;
  balls: BilliardsBallView[];
}

/** 房主广播的帧率；低配回退到 30Hz（SPEC §11）。 */
export const FRAME_HZ = 60;
export const FRAME_HZ_LOW = 30;
/** 一帧的 JSON 上限；超了就这一帧不发（SPEC §7「帧大小上限」）。 */
export const MAX_FRAME_BYTES = 4096;

const PHASES: readonly BilliardsPhase[] = ["aim", "placing", "rolling", "over"];
const round10 = (mm: number): number => Math.round(mm * 10) / 10;

/** 快照 → 帧。坐标圆到 0.1mm：够画了，整毫米会让 60Hz 的球看起来一顿一顿的。 */
export function billiardsFrame(tableId: string, snap: BilliardsSnapshot, t: number): BilliardsFrame {
  return {
    tableId,
    rev: snap.rev,
    shot: snap.shot,
    t,
    phase: snap.phase,
    balls: snap.balls.map((ball) => ({
      number: ball.number,
      x: round10(ball.x),
      y: round10(ball.y),
      z: round10(ball.z),
      potted: ball.potted,
    })),
  };
}

/** 一帧一行 NDJSON；超过 `MAX_FRAME_BYTES` 返回空串（这一帧不发，别把上限当建议）。 */
export function encodeFrame(frame: BilliardsFrame): string {
  const line = `${JSON.stringify(frame)}\n`;
  return Buffer.byteLength(line) > MAX_FRAME_BYTES ? "" : line;
}

/** 读一行回来；空行与坏行都返回 `null`（保活空行、被截断的尾行都不算错）。 */
export function decodeFrame(line: string): BilliardsFrame | null {
  if (!line.trim()) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return null;
  }
  return isFrame(raw) ? raw : null;
}

function isFrame(raw: unknown): raw is BilliardsFrame {
  if (!raw || typeof raw !== "object") return false;
  const frame = raw as Partial<BilliardsFrame>;
  if (typeof frame.tableId !== "string" || !frame.tableId) return false;
  if (!Number.isInteger(frame.rev) || !Number.isInteger(frame.shot) || !Number.isFinite(frame.t)) return false;
  const phase = frame.phase;
  if (!phase || !PHASES.includes(phase)) return false;
  if (!Array.isArray(frame.balls)) return false;
  return frame.balls.every((ball) => {
    const view = ball as Partial<BilliardsBallView>;
    return (
      Number.isFinite(view.number) &&
      Number.isFinite(view.x) &&
      Number.isFinite(view.y) &&
      Number.isFinite(view.z) &&
      typeof view.potted === "boolean"
    );
  });
}

/** 帧泵推得动的源头：房主那张桌（`BilliardsMatch`）刚好符合。 */
export interface BilliardsFrameSource {
  readonly tableId: string;
  tick(now: number): void;
  snapshot(): BilliardsSnapshot;
}

/** 页面 / 桥订阅的东西：订阅、退订，关桌时 `stop()`。 */
export interface BilliardsFrameFeed {
  subscribe(sink: (frame: BilliardsFrame) => void): () => void;
  stop(): void;
}

export interface BilliardsFramesOptions {
  /** 测试注入的时钟；不传就用 `Date.now`。 */
  now?: () => number;
  /** 60 或 30；别的值夹到这两档。 */
  hz?: number;
}

/**
 * 房主这台的帧泵：**有订阅者才跑**（页面关掉、面板切走就停），滚球时按 `hz` 推进物理并把球位推出去。
 * 停稳那一刻也发一帧：客户端据此把球摆回权威位置，之后交给 300ms 的 `state` 轮询。
 */
export class BilliardsFrames implements BilliardsFrameFeed {
  private readonly source: BilliardsFrameSource;
  private readonly now: () => number;
  private readonly sinks = new Set<(frame: BilliardsFrame) => void>();
  private hz: number;
  private timer: ReturnType<typeof setInterval> | null = null;
  private wasRolling = false;

  constructor(source: BilliardsFrameSource, opts: BilliardsFramesOptions = {}) {
    this.source = source;
    this.now = opts.now ?? Date.now;
    this.hz = frameRate(opts.hz);
  }

  get rate(): number {
    return this.hz;
  }

  setHz(hz: number): void {
    const next = frameRate(hz);
    if (next === this.hz) return;
    this.hz = next;
    if (this.timer === null) return;
    this.clearTimer();
    this.startTimer();
  }

  subscribe(sink: (frame: BilliardsFrame) => void): () => void {
    this.sinks.add(sink);
    // 迟到的订阅者（断线重连、刚坐下、页面刚滚起来）先拿到当前这一帧，不用等下一杆。
    sink(billiardsFrame(this.source.tableId, this.source.snapshot(), this.now()));
    this.startTimer();
    return () => {
      this.sinks.delete(sink);
      if (this.sinks.size) return;
      this.clearTimer();
      this.wasRolling = false;
    };
  }

  stop(): void {
    this.sinks.clear();
    this.clearTimer();
    this.wasRolling = false;
  }

  private startTimer(): void {
    if (this.timer !== null) return;
    this.timer = setInterval(() => this.step(), 1000 / this.hz);
    this.timer.unref?.();
  }

  private clearTimer(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  private step(): void {
    const now = this.now();
    this.source.tick(now);
    const snap = this.source.snapshot();
    // 瞄准 / 自由球 / 结算阶段不发帧：那些状态由 `state` 轮询说了算。
    if (snap.phase !== "rolling") {
      if (this.wasRolling) this.emit(snap, now);
      this.wasRolling = false;
      return;
    }
    this.wasRolling = true;
    this.emit(snap, now);
  }

  private emit(snap: BilliardsSnapshot, now: number): void {
    const frame = billiardsFrame(this.source.tableId, snap, now);
    for (const sink of this.sinks) sink(frame);
  }
}

export interface BilliardsRemoteFramesOptions {
  /** 打开发往房主的帧流；`signal` 一 abort 就断。 */
  open: (signal: AbortSignal) => Promise<Response | null>;
  log?: (msg: string) => void;
  /** 断了之后多久再连，默认 1s。 */
  retryMs?: number;
}

/**
 * 客人这台的帧订阅：球在房主那台滚，本地只是一条只读的转播流。
 * 没人订阅就断开（页面切走不该继续占着房主的帧泵），断了自动重连。
 */
export class BilliardsRemoteFrames implements BilliardsFrameFeed {
  private readonly opts: BilliardsRemoteFramesOptions;
  private readonly sinks = new Set<(frame: BilliardsFrame) => void>();
  private ctrl: AbortController | null = null;

  constructor(opts: BilliardsRemoteFramesOptions) {
    this.opts = opts;
  }

  subscribe(sink: (frame: BilliardsFrame) => void): () => void {
    this.sinks.add(sink);
    this.start();
    return () => {
      this.sinks.delete(sink);
      if (!this.sinks.size) this.stop();
    };
  }

  stop(): void {
    this.ctrl?.abort();
    this.ctrl = null;
  }

  private start(): void {
    if (this.ctrl) return;
    this.ctrl = new AbortController();
    void this.loop(this.ctrl.signal);
  }

  private async loop(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      try {
        const res = await this.opts.open(signal);
        if (!res?.body) throw new Error("房主没回帧流");
        await readFrames(res.body, (frame) => this.emit(frame), signal);
      } catch (err) {
        if (signal.aborted) return;
        this.opts.log?.(`中八帧流断了：${(err as Error).message}`);
      }
      if (signal.aborted) return;
      await sleep(this.opts.retryMs ?? 1000);
    }
  }

  private emit(frame: BilliardsFrame): void {
    for (const sink of this.sinks) sink(frame);
  }
}

/** 把一条 NDJSON 帧流读成帧；空行、坏行都跳过（帧本来就是可丢的）。 */
export async function readFrames(
  body: ReadableStream<Uint8Array>,
  sink: (frame: BilliardsFrame) => void,
  signal?: AbortSignal,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let rest = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    if (signal?.aborted) {
      await reader.cancel().catch(() => undefined);
      return;
    }
    if (!value) continue;
    rest += decoder.decode(value, { stream: true });
    let breakAt = rest.indexOf("\n");
    while (breakAt >= 0) {
      const frame = decodeFrame(rest.slice(0, breakAt));
      rest = rest.slice(breakAt + 1);
      if (frame) sink(frame);
      breakAt = rest.indexOf("\n");
    }
  }
}

function frameRate(hz?: number): number {
  if (typeof hz !== "number" || !Number.isFinite(hz) || hz <= 0) return FRAME_HZ;
  return hz < (FRAME_HZ + FRAME_HZ_LOW) / 2 ? FRAME_HZ_LOW : FRAME_HZ;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms).unref?.());
}
