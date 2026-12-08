import type { BilliardsBallView, BilliardsFrame } from "./billiards-types.ts";

/**
 * 滚球时的实时画面（#943）：桥用 `/peer-ws` 推 60Hz 的瞬态帧，这里把最近两帧插值成球位交给画布。
 *
 * 帧只决定「现在画到哪儿」——出杆、摆球、结算、胜负还是 `state` 说了算（面板 300ms 轮询照旧在跑）。
 * 所以丢帧没有后果：断线、切后台、这一杆停稳就断开，回来重新订阅；重连后第一条帧就是当前画面。
 */

/** 晚一点播放：留出抖动缓冲，丢一帧也能接着插值。 */
const PLAY_DELAY_MS = 100;
/** 两帧隔太久（页面刚回来、房主卡了一下）就摆在最早那帧，不做慢动作。 */
const MAX_SPAN_MS = 250;
const RETRY_MS = 1500;

export interface BilliardsLiveHost {
  /** 把球位换成实时的那一份；`null` 表示退回快照。 */
  setBalls(balls: BilliardsBallView[] | null): void;
  /** 桥上帧端点的地址；测试里可以换。 */
  wsUrl?(): string;
}

interface Sample {
  frame: BilliardsFrame;
  /** 收到的时刻（`performance.now()`）。 */
  at: number;
}

export class BilliardsLive {
  private readonly host: BilliardsLiveHost;
  private ws: WebSocket | null = null;
  private tableId: string | null = null;
  /** 这一桌已经从流里看到的最大 `rev`：更旧的帧（换杆 / 重摆之前）直接丢。 */
  private rev = -1;
  private samples: Sample[] = [];
  private raf: number | null = null;
  private retry: number | null = null;
  /** 当前「应该连着吗」：滚球且页面可见。 */
  private want = false;
  constructor(host: BilliardsLiveHost) {
    this.host = host;
    document.addEventListener("visibilitychange", () => {
      // 切后台就别占着房主的帧泵：回来时按下一帧重画，不追中间那几秒。
      if (document.hidden) this.halt();
      else if (this.want) this.connect();
    });
  }

  /** 面板每次拿到快照都调一次：球在滚才连流，换桌 / 停稳 / 离开页面都断开。 */
  watch(tableId: string, rolling: boolean): void {
    if (this.tableId !== tableId) {
      this.stop();
      this.tableId = tableId;
    }
    if (!rolling || document.hidden) {
      this.halt();
      return;
    }
    this.want = true;
    this.connect();
  }

  stop(): void {
    this.want = false;
    this.halt();
    this.tableId = null;
  }

  private halt(): void {
    this.want = false;
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.close();
      this.ws = null;
    }
    if (this.retry !== null) window.clearTimeout(this.retry);
    this.retry = null;
    this.cancelRaf();
    this.samples = [];
    this.rev = -1;
    this.host.setBalls(null);
  }

  private connect(): void {
    if (this.ws || !this.want || !this.tableId) return;
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.host.wsUrl?.() ?? defaultWsUrl());
    } catch {
      this.scheduleRetry();
      return;
    }
    this.ws = ws;
    ws.onmessage = (event: MessageEvent) => this.onMessage(event.data);
    ws.onerror = () => ws.close();
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      // 断流时把插值样本清掉并退回快照，别让旧球位冻在画上等下一次轮询。
      this.samples = [];
      this.cancelRaf();
      this.host.setBalls(null);
      if (this.want) this.scheduleRetry();
    };
  }

  private scheduleRetry(): void {
    if (this.retry !== null || !this.want) return;
    this.retry = window.setTimeout(() => {
      this.retry = null;
      this.connect();
    }, RETRY_MS);
  }

  private onMessage(data: unknown): void {
    if (typeof data !== "string") return;
    let msg: { type?: unknown; frame?: unknown };
    try {
      msg = JSON.parse(data) as { type?: unknown; frame?: unknown };
    } catch {
      return;
    }
    if (msg?.type !== "gameFrame") return;
    const frame = msg.frame as BilliardsFrame | undefined;
    if (!frame) return;
    if (frame.tableId !== this.tableId || !Array.isArray(frame.balls)) return;
    if (!Number.isInteger(frame.rev)) return;
    // 旧帧（上一杆 / 上一局）不认：`rev` 是房主出的状态版本，页面只往新的走。
    if (frame.rev < this.rev) return;
    if (frame.rev > this.rev) {
      this.rev = frame.rev;
      this.samples = [];
    }
    if (frame.phase !== "rolling") {
      // 停稳了：把最后一帧的球位留在画上，停止插值；桌面快照随后接手。
      this.want = false;
      this.ws?.close();
      this.ws = null;
      this.cancelRaf();
      this.samples = [];
      this.host.setBalls(frame.balls);
      return;
    }
    this.samples.push({ frame, at: performance.now() });
    if (this.samples.length > 2) this.samples.shift();
    this.raf ??= requestAnimationFrame(this.tick);
  }

  private readonly tick = (): void => {
    this.raf = null;
    const a = this.samples[0];
    if (!a) return;
    const b = this.samples[1] ?? a;
    // 用房主帧时间算跨度，用本地到达时间算播放进度：两者各管一半，别把帧上的 t 变成死字段。
    const span = Math.min(MAX_SPAN_MS, Math.max(1, b.frame.t - a.frame.t));
    const playAt = performance.now() - PLAY_DELAY_MS;
    const k = Math.max(0, Math.min(1, (playAt - a.at) / span));
    this.host.setBalls(blendBalls(a.frame.balls, b.frame.balls, k));
    this.raf = requestAnimationFrame(this.tick);
  };

  private cancelRaf(): void {
    if (this.raf !== null) cancelAnimationFrame(this.raf);
    this.raf = null;
  }
}

/** 两帧之间按号码对齐插值：球数变了（重摆）就直接用后一帧。 */
function blendBalls(a: BilliardsBallView[], b: BilliardsBallView[], k: number): BilliardsBallView[] {
  if (k >= 1 || a.length !== b.length) return b;
  const from = new Map(a.map((ball) => [ball.number, ball]));
  return b.map((ball) => {
    const prev = from.get(ball.number);
    if (!prev) return ball;
    return {
      number: ball.number,
      x: prev.x + (ball.x - prev.x) * k,
      y: prev.y + (ball.y - prev.y) * k,
      z: prev.z + (ball.z - prev.z) * k,
      potted: (k >= 0.5 ? ball : prev).potted,
    };
  });
}

function defaultWsUrl(): string {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${location.host}/peer-ws`;
}
