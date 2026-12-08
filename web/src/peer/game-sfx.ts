/**
 * 牌桌音效：全部用 WebAudio 现场合成，不带任何音频文件。
 *
 * 声音只是「手感」的一部分，不承载信息 —— 所以**默认关**（D514 之后：合成音与 TTS 报牌都可能在
 * 开会/共享屏幕时突然响起），要听就点顶栏 🔊 打开；`peer.gameSfx` 存在 localStorage 里，跟主题一样是本地偏好。
 * AudioContext 要等第一次用户手势才建得起来，构造函数里不建。
 */

import { readFlag, writeFlag } from "./flags.ts";

const STORE = "peer.gameSfx";
// 旧的写法存的是 "on"/"off"（D514 那次），`flags.ts` 存的是 "1"/"0"：先把旧值搬过去，
// 否则升级一次「默认静音」就把已经打开的声音又关回去。
function legacyMigrate(): void {
  try {
    const raw = window.localStorage.getItem(STORE);
    if (raw === "on" || raw === "off") {
      writeFlag(STORE, raw === "on");
    }
  } catch {
    /* 隐身模式：没有 localStorage 就没什么可搬的 */
  }
}

interface Tone {
  freq: number;
  dur: number;
  type?: OscillatorType;
  gain?: number;
  at?: number;
  slide?: number;
  /** 左右声像：-1 全左、1 全右。座位上的人出牌时按他的方位摆，跟欢乐斗地主一样。 */
  pan?: number;
}

export class Sfx {
  private ctx: AudioContext | null = null;
  private on: boolean;
  private lastSay = 0;

  constructor() {
    legacyMigrate();
    // 默认静音（D514）：只有明确打开过才出声。
    this.on = readFlag(STORE);
  }

  get enabled(): boolean {
    return this.on;
  }

  /** 开关；返回新的状态。 */
  toggle(): boolean {
    this.on = !this.on;
    writeFlag(STORE, this.on);
    if (this.on) this.click();
    return this.on;
  }

  /** 同页另一块面板（斗地主 / 中八）可能刚改过开关：切回去之前先重读 localStorage。 */
  reload(): void {
    this.on = readFlag(STORE);
  }

  private audio(): AudioContext | null {
    if (!this.on) return null;
    if (!this.ctx) {
      // SAFETY: Safari 只有 `webkitAudioContext`，它不在 `Window` 的类型里；两个分支都是同一个构造器。
      const Ctor =
        window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      try {
        this.ctx = new Ctor();
      } catch {
        return null;
      }
    }
    // 恢复失败（浏览器策略）也不影响播放：拿不到就静默，别抛给调用点。
    if (this.ctx.state === "suspended")
      void this.ctx.resume().catch(() => {
        /* 浏览器不让恢复时静默 */
      });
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
    const pan = t.pan ? this.panner(t.pan) : null;
    osc.connect(amp);
    if (pan) amp.connect(pan).connect(ctx.destination);
    else amp.connect(ctx.destination);
    osc.start(at);
    osc.stop(at + t.dur + 0.02);
  }

  /**
   * 建一条声像链（**不接线**，由调用方决定怎么接）：没有 StereoPanner 就回 null，走直连。
   * 别在这里连上：前一次实现里它自己接了一次、调用方又接一次，带声像的音全是双份增益（+6dB）。
   */
  private panner(pan: number): StereoPannerNode | null {
    const ctx = this.ctx;
    if (!ctx || typeof ctx.createStereoPanner !== "function") return null;
    const p = ctx.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, pan));
    return p;
  }

  /** 噪声（发牌、炸弹、出牌的那点「摩擦」）。 */
  private noise(o: {
    dur: number;
    gain?: number;
    at?: number;
    from?: number;
    to?: number;
    q?: number;
    pan?: number;
  }): void {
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
    const pan = o.pan ? this.panner(o.pan) : null;
    src.connect(filter).connect(amp);
    if (pan) amp.connect(pan).connect(ctx.destination);
    else amp.connect(ctx.destination);
    src.start(at);
    src.stop(at + o.dur + 0.02);
  }

  click(): void {
    this.tone({ freq: 640, dur: 0.05, type: "square", gain: 0.05 });
  }

  /** 发牌：一叠牌「唰」地摊开，每张一点点偏差，听起来才像真的发。 */
  deal(count = 17): void {
    for (let i = 0; i < Math.min(count, 12); i++) {
      this.noise({
        dur: 0.05,
        gain: 0.045,
        at: i * 0.035 + Math.random() * 0.008,
        from: 2400 + Math.random() * 400,
        to: 1200,
        q: 1.4,
      });
    }
    this.tone({ freq: 260, dur: 0.07, type: "triangle", gain: 0.05, at: 0.01 });
  }

  /** 出牌：一叠牌拍在桌上，seat 决定从哪边传来。 */
  play(count = 1, pan = 0): void {
    this.noise({ dur: 0.09, gain: 0.06, from: 1800, to: 600, pan });
    this.tone({ freq: 420 + count * 8, dur: 0.09, type: "square", gain: 0.05, at: 0.02, pan });
  }

  pass(pan = 0): void {
    this.tone({ freq: 220, dur: 0.12, type: "sine", gain: 0.07, slide: 150, pan });
  }

  /** 炸弹：低频下坠 + 碎屑；王炸再叠一层升调与长尾。 */
  bomb(rocket = false): void {
    this.noise({ dur: rocket ? 0.7 : 0.5, gain: rocket ? 0.26 : 0.2, from: 900, to: 80, q: 0.6 });
    this.tone({ freq: 150, dur: rocket ? 0.6 : 0.45, type: "sawtooth", gain: 0.14, slide: 40 });
    if (rocket) {
      this.tone({ freq: 180, dur: 0.5, type: "square", gain: 0.08, slide: 1400, at: 0 });
      this.noise({ dur: 0.35, gain: 0.1, from: 5200, to: 2400, q: 2.2, at: 0.1 });
      [1568, 2093].forEach((f, i) => this.tone({ freq: f, dur: 0.3, type: "sine", gain: 0.06, at: 0.18 + i * 0.06 }));
    }
  }

  /** 春天/反春：一段上行的铜管感短句。 */
  spring(): void {
    [392, 523, 659, 784, 1046].forEach((f, i) =>
      this.tone({ freq: f, dur: 0.2, type: "sawtooth", gain: 0.07, at: i * 0.08 }),
    );
    this.tone({ freq: 1568, dur: 0.5, type: "triangle", gain: 0.05, at: 0.42 });
  }

  /** 倒计时最后几秒：越到最后一声越尖。 */
  tick(sec: number): void {
    let f = 820;
    if (sec <= 3) f = 980;
    if (sec <= 1) f = 1180;
    this.tone({ freq: f, dur: 0.05, type: "square", gain: 0.035 });
  }

  /** 结算落分：硬币落袋的两声。 */
  coin(): void {
    this.noise({ dur: 0.06, gain: 0.05, from: 3600, to: 2200, q: 2 });
    [1318, 1760].forEach((f, i) =>
      this.tone({ freq: f, dur: 0.16, type: "triangle", gain: 0.06, at: 0.04 + i * 0.09 }),
    );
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

  /** 扔道具掠过空气的一声。 */
  whoosh(pan = 0): void {
    this.noise({ dur: 0.34, gain: 0.07, from: 700, to: 2600, q: 1.1, pan });
  }

  /** 落点：番茄/鸡蛋是「啪」的一声湿响，咖啡是泼出来的水声，花只是几点清脆。 */
  splat(kind: string, pan = 0): void {
    if (kind === "rose") {
      [1568, 2093, 2637].forEach((f, i) =>
        this.tone({ freq: f, dur: 0.14, type: "sine", gain: 0.05, at: i * 0.06, pan }),
      );
      return;
    }
    if (kind === "coffee") {
      this.noise({ dur: 0.22, gain: 0.09, from: 1400, to: 480, q: 0.8, pan });
      this.tone({ freq: 320, dur: 0.16, type: "sine", gain: 0.05, slide: 180, pan });
      return;
    }
    this.noise({ dur: 0.14, gain: 0.12, from: 1900, to: 300, q: 0.5, pan });
    this.tone({ freq: 180, dur: 0.12, type: "sawtooth", gain: 0.06, slide: 90, pan });
  }

  chat(pan = 0): void {
    this.tone({ freq: 700, dur: 0.07, type: "sine", gain: 0.06, slide: 900, pan });
  }

  /**
   * 报牌的人声。欢乐斗地主里「叫地主 / 抢地主 / 炸弹」都是真人语音，
   * 那些音频在加密的 TuanjieHLDDZ bundle 里拿不出来（见 D514），这里退回系统 TTS：
   * 有 zh-CN 嗓音就用，没有就静默跳过 —— 不为了念台词把牌局拖住。
   */
  speak(text: string): void {
    if (!this.on || !text) return;
    const synth = window.speechSynthesis;
    if (!synth) return;
    const now = Date.now();
    if (now - this.lastSay < 700) return;
    this.lastSay = now;
    try {
      synth.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = "zh-CN";
      u.rate = 1.15;
      u.pitch = 1.05;
      u.volume = 0.85;
      synth.speak(u);
    } catch {
      /* 没语音包就算了 */
    }
  }

  win(): void {
    [523, 659, 784, 1046].forEach((f, i) => this.tone({ freq: f, dur: 0.22, gain: 0.1, at: i * 0.11 }));
  }

  lose(): void {
    [392, 349, 294].forEach((f, i) => this.tone({ freq: f, dur: 0.26, type: "sine", gain: 0.08, at: i * 0.12 }));
  }

  /** 中八出杆（#947）：皮头擦一下 + 一声闷响，力度越大越沉。 */
  billiardsCue(power = 0.5): void {
    const p = Math.max(0.05, Math.min(1, power));
    this.noise({ dur: 0.06, gain: 0.05 + p * 0.05, from: 1400 + p * 600, to: 500, q: 1.2 });
    this.tone({ freq: 190 - p * 70, dur: 0.1, type: "triangle", gain: 0.05 + p * 0.06, at: 0.005 });
  }

  /** 中八落袋：每颗球一下「咚」，多颗错开，最多叠四声。 */
  billiardsPocket(count = 1): void {
    const n = Math.max(1, Math.min(4, count));
    for (let i = 0; i < n; i += 1) {
      this.noise({ dur: 0.05, gain: 0.05, at: i * 0.1, from: 900, to: 300, q: 1.1 });
      this.tone({ freq: 240, dur: 0.12, type: "sine", gain: 0.06, slide: 120, at: i * 0.1 + 0.01 });
    }
  }

  /** 中八犯规：两下调门，跟进球分开。 */
  billiardsFoul(): void {
    this.tone({ freq: 330, dur: 0.12, type: "sine", gain: 0.06, slide: 250 });
    this.tone({ freq: 220, dur: 0.16, type: "sine", gain: 0.05, slide: 170, at: 0.12 });
  }
}
