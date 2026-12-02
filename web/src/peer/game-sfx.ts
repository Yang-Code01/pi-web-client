/**
 * 牌桌音效：全部用 WebAudio 现场合成，不带任何音频文件。
 *
 * 声音只是「手感」的一部分，不承载信息 —— 所以默认开，但一定要能一键关掉
 * （`peer.gameSfx` 存在 localStorage 里，跟主题一样是本地偏好）。
 * AudioContext 要等第一次用户手势才建得起来，构造函数里不建。
 */

const STORE = "peer.gameSfx";

type Tone = {
  freq: number;
  dur: number;
  type?: OscillatorType;
  gain?: number;
  at?: number;
  slide?: number;
};

export class Sfx {
  private ctx: AudioContext | null = null;
  private on: boolean;

  constructor() {
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(STORE);
    } catch {
      saved = null;
    }
    this.on = saved !== "off";
  }

  get enabled(): boolean {
    return this.on;
  }

  /** 开关；返回新的状态。 */
  toggle(): boolean {
    this.on = !this.on;
    try {
      localStorage.setItem(STORE, this.on ? "on" : "off");
    } catch {
      /* 存不了就算了，本次会话照样生效 */
    }
    if (this.on) this.click();
    return this.on;
  }

  private audio(): AudioContext | null {
    if (!this.on) return null;
    if (!this.ctx) {
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      try {
        this.ctx = new Ctor();
      } catch {
        return null;
      }
    }
    if (this.ctx.state === "suspended") void this.ctx.resume().catch(() => {});
    return this.ctx;
  }

  private tone(t: Tone): void {
    const ctx = this.audio();
    if (!ctx) return;
    const at = ctx.currentTime + (t.at ?? 0);
    const osc = ctx.createOscillator();
    const amp = ctx.createGain();
    osc.type = t.type ?? "triangle";
    osc.frequency.setValueAtTime(t.freq, at);
    if (t.slide) osc.frequency.exponentialRampToValueAtTime(Math.max(30, t.slide), at + t.dur);
    const peak = t.gain ?? 0.12;
    amp.gain.setValueAtTime(0.0001, at);
    amp.gain.exponentialRampToValueAtTime(peak, at + 0.012);
    amp.gain.exponentialRampToValueAtTime(0.0001, at + t.dur);
    osc.connect(amp).connect(ctx.destination);
    osc.start(at);
    osc.stop(at + t.dur + 0.02);
  }

  /** 噪声（发牌、炸弹、出牌的那点「摩擦」）。 */
  private noise(o: { dur: number; gain?: number; at?: number; from?: number; to?: number; q?: number }): void {
    const ctx = this.audio();
    if (!ctx) return;
    const at = ctx.currentTime + (o.at ?? 0);
    const len = Math.max(1, Math.floor(ctx.sampleRate * o.dur));
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const filter = ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.Q.value = o.q ?? 0.9;
    filter.frequency.setValueAtTime(o.from ?? 1200, at);
    filter.frequency.exponentialRampToValueAtTime(Math.max(80, o.to ?? 700), at + o.dur);
    const amp = ctx.createGain();
    amp.gain.setValueAtTime(o.gain ?? 0.09, at);
    amp.gain.exponentialRampToValueAtTime(0.0001, at + o.dur);
    src.connect(filter).connect(amp).connect(ctx.destination);
    src.start(at);
    src.stop(at + o.dur + 0.02);
  }

  click(): void {
    this.tone({ freq: 640, dur: 0.05, type: "square", gain: 0.05 });
  }

  /** 发牌：一叠牌「唰」地摊开。 */
  deal(count = 17): void {
    for (let i = 0; i < Math.min(count, 12); i++) {
      this.noise({ dur: 0.05, gain: 0.045, at: i * 0.035, from: 2400, to: 1200, q: 1.4 });
    }
  }

  play(count = 1): void {
    this.noise({ dur: 0.09, gain: 0.06, from: 1800, to: 600 });
    this.tone({ freq: 420 + count * 8, dur: 0.09, type: "square", gain: 0.05, at: 0.02 });
  }

  pass(): void {
    this.tone({ freq: 220, dur: 0.12, type: "sine", gain: 0.07, slide: 150 });
  }

  bomb(): void {
    this.noise({ dur: 0.5, gain: 0.2, from: 900, to: 90, q: 0.6 });
    this.tone({ freq: 150, dur: 0.45, type: "sawtooth", gain: 0.14, slide: 45 });
  }

  call(yes: boolean): void {
    if (yes) {
      this.tone({ freq: 523, dur: 0.1, gain: 0.09 });
      this.tone({ freq: 784, dur: 0.14, gain: 0.09, at: 0.1 });
    } else {
      this.tone({ freq: 330, dur: 0.14, type: "sine", gain: 0.06, slide: 260 });
    }
  }

  double(yes: boolean): void {
    if (yes) {
      [523, 659, 880].forEach((f, i) => this.tone({ freq: f, dur: 0.1, gain: 0.08, at: i * 0.07 }));
    } else {
      this.tone({ freq: 300, dur: 0.1, type: "sine", gain: 0.05 });
    }
  }

  reveal(): void {
    [1046, 1318].forEach((f, i) => this.tone({ freq: f, dur: 0.18, type: "sine", gain: 0.07, at: i * 0.08 }));
  }

  landlord(): void {
    [392, 523, 659, 784].forEach((f, i) => this.tone({ freq: f, dur: 0.16, gain: 0.09, at: i * 0.09 }));
  }

  /** 轮到自己：一声轻叮，不抢戏。 */
  turn(): void {
    this.tone({ freq: 880, dur: 0.16, type: "sine", gain: 0.07 });
    this.tone({ freq: 1320, dur: 0.2, type: "sine", gain: 0.04, at: 0.06 });
  }

  chat(): void {
    this.tone({ freq: 700, dur: 0.07, type: "sine", gain: 0.06, slide: 900 });
  }

  win(): void {
    [523, 659, 784, 1046].forEach((f, i) => this.tone({ freq: f, dur: 0.22, gain: 0.1, at: i * 0.11 }));
  }

  lose(): void {
    [392, 349, 294].forEach((f, i) => this.tone({ freq: f, dur: 0.26, type: "sine", gain: 0.08, at: i * 0.12 }));
  }
}
