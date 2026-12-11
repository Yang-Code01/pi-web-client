import { h } from "./dom.ts";
import { audioBlockedHint, resumeAudio } from "./call-sound.ts";
import { tr } from "../i18n/index.ts";

/**
 * 本机麦克风的输入电平（「音浪」）与外发自检。
 *
 * 为什么要有：通话里最常见的两种「对方听不见」——麦克风压根没采集到声音（选错设备 / 系统
 * 静音 / 权限只给了一次），和采集到了却没发出去（连接断了、中转没通）。这两种在原来的
 * 界面上长得一模一样：麦克风按钮是绿的，对方就是没声音。这里把它们分开显示。
 *
 * 采样只读本机麦克风轨道（`MediaStreamAudioSourceNode` 不改外发的那条轨），每 66ms 一帧；
 * `getStats()` 每 1.2 秒一次，只看承载麦克风那条 sender 的 `packetsSent` 有没有继续长。
 */

/** 低于 -55dB 当没声音；0dB 满格。人说话离麦 20cm 大约在 -30…-12dB。 */
const FLOOR_DB = -55;
const CEIL_DB = 0;
/** 四根柱子中间高、两头低，看起来才是「浪」而不是一块色条。 */
const BAR_GAIN = [0.55, 0.85, 1.1, 0.7] as const;
/** 说话时抬得快、收得慢：电平表的手感，不是随机闪烁。 */
const ATTACK = 0.55;
const RELEASE = 0.14;
const TICK_MS = 66;
const STATS_MS = 1200;
/** 开麦后多久没听到声音就提示「没收到你的声音」。 */
const SILENT_MS = 2500;

/** 通话按钮旁边那条音浪；`renderDirect` / `renderGroup` 都插一份。 */
export function micWave(): HTMLElement {
  const box = h("div", "call-mic-wave");
  box.title = tr("麦克风输入电平");
  box.dataset.level = "0";
  for (const _ of BAR_GAIN) box.append(h("i"));
  return box;
}

/** 通话按钮下面那行提示（默认不占位）。 */
export function micHint(): HTMLElement {
  const hint = h("div", "call-mic-hint");
  hint.hidden = true;
  return hint;
}

export class MicMeter {
  private ctx: AudioContext | null = null;
  private src: MediaStreamAudioSourceNode | null = null;
  private analyser: AnalyserNode | null = null;
  private buf: Float32Array<ArrayBuffer> | null = null;
  private track: MediaStreamTrack | null = null;
  private timer = 0;
  private statsTimer = 0;
  /** 平滑后的 0…1，只用来画柱子。 */
  private level = 0;
  /** 最后一次听到声音的时刻：提示「没收到你的声音」的计时起点。 */
  private heardAt = 0;
  private packets = 0;
  private packetsAt = 0;
  private stalled = false;
  private paintedLevel = -1;
  private paintedHint = "";
  /** 面板重画会换掉整个 `.call-surface`，柱子是新节点：换了就得强制重画一次。 */
  private paintedWave: HTMLElement | null = null;
  private paintedHintEl: HTMLElement | null = null;
  private readonly pc: () => RTCPeerConnection | null;
  private readonly muted: () => boolean;
  private readonly live: () => boolean;
  private readonly layer: () => HTMLElement | null;

  constructor(
    pc: () => RTCPeerConnection | null,
    muted: () => boolean,
    live: () => boolean,
    layer: () => HTMLElement | null,
  ) {
    this.pc = pc;
    this.muted = muted;
    this.live = live;
    this.layer = layer;
  }

  /** 接上本机麦克风。同一路轨道重复调用是幂等的（换 PC / 中转重连都会再调一次）。 */
  attach(track: MediaStreamTrack | null): void {
    if (!track) return this.detach();
    if (this.track === track && this.analyser) return;
    this.detach();
    this.track = track;
    try {
      const ctx = new AudioContext();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      const src = ctx.createMediaStreamSource(new MediaStream([track]));
      src.connect(analyser);
      this.ctx = ctx;
      this.src = src;
      this.analyser = analyser;
      this.buf = new Float32Array(analyser.fftSize);
      resumeAudio(ctx);
    } catch {
      // 拿不到 AudioContext（老浏览器 / 音频服务没起）：只是没有音浪，不影响通话本身。
      this.ctx = null;
      this.analyser = null;
      this.buf = null;
    }
    this.heardAt = Date.now();
    this.packets = 0;
    this.packetsAt = 0;
    this.stalled = false;
    this.start();
  }

  detach(): void {
    this.sampleStop();
    this.src?.disconnect();
    this.src = null;
    this.analyser = null;
    this.buf = null;
    this.track = null;
    this.level = 0;
    void this.ctx?.close().catch(() => undefined);
    this.ctx = null;
  }

  start(): void {
    if (this.timer || !this.analyser) return;
    this.timer = window.setInterval(() => this.sample(), TICK_MS);
    this.statsTimer = window.setInterval(() => void this.checkOutbound(), STATS_MS);
  }

  stop(): void {
    this.sampleStop();
    this.detach();
  }

  private sampleStop(): void {
    window.clearInterval(this.timer);
    window.clearInterval(this.statsTimer);
    this.timer = 0;
    this.statsTimer = 0;
  }

  private sample(): void {
    const analyser = this.analyser;
    const buf = this.buf;
    if (!analyser || !buf) return;
    analyser.getFloatTimeDomainData(buf);
    let sum = 0;
    for (const v of buf) sum += v * v;
    const rms = Math.sqrt(sum / buf.length);
    const db = 20 * Math.log10(Math.max(rms, 1e-7));
    const target = Math.min(1, Math.max(0, (db - FLOOR_DB) / (CEIL_DB - FLOOR_DB)));
    this.level += (target - this.level) * (target > this.level ? ATTACK : RELEASE);
    if (this.level > 0.06) this.heardAt = Date.now();
    // 采样自己画，不等面板重画：音浪要跟手，而整个通话面板每帧重画是浪费。
    this.paint(this.layer());
  }

  /** 承载麦克风那条 sender 的包数有没有继续长：没长就是「采到了但没发出去」。 */
  private async checkOutbound(): Promise<void> {
    const pc = this.pc();
    const track = this.track;
    if (!pc || !track || !this.live() || this.muted()) {
      this.packets = 0;
      this.packetsAt = 0;
      this.stalled = false;
      return;
    }
    const sender = pc.getSenders().find((s) => s.track === track);
    if (!sender) return;
    const report = await sender.getStats().catch(() => null);
    if (!report) return;
    let packets = 0;
    report.forEach((stat) => {
      const row = stat as { type?: string; kind?: string; packetsSent?: number };
      if (row.type === "outbound-rtp" && row.kind === "audio") packets += row.packetsSent ?? 0;
    });
    const now = Date.now();
    if (!this.packetsAt) {
      this.packets = packets;
      this.packetsAt = now;
      return;
    }
    if (packets > this.packets) {
      this.packets = packets;
      this.packetsAt = now;
      this.stalled = false;
      return;
    }
    // 两轮（约 2.4 秒）没有新包，而且本地确实有声音，才算「没发出去」。
    if (now - this.packetsAt > STATS_MS * 2 && this.level > 0.06) this.stalled = true;
  }

  private hintText(): string {
    if (!this.live()) return "";
    // 播放被浏览器挂起时先说这件事：它同时解释了「对方听不见」与「你听不见对方」。
    const blocked = audioBlockedHint();
    if (blocked) return blocked;
    if (this.muted()) return "";
    if (this.stalled) return tr("麦克风有声音，但没有发出去：检查网络或对方是否已断线");
    if (Date.now() - this.heardAt > SILENT_MS) return tr("没收到你的声音：检查麦克风设备或浏览器权限");
    return "";
  }

  /** 每帧只改柱子的 transform 与那行提示，不重画整个通话面板。 */
  paint(layer: HTMLElement | null): void {
    const wave = layer?.querySelector<HTMLElement>(".call-mic-wave");
    if (wave) {
      if (wave !== this.paintedWave) {
        this.paintedWave = wave;
        this.paintedLevel = -1;
      }
      const level = this.muted() ? 0 : this.level;
      const key = Math.round(level * 40);
      if (key !== this.paintedLevel) {
        this.paintedLevel = key;
        wave.dataset.level = (key / 40).toFixed(3);
        const bars = wave.querySelectorAll<HTMLElement>("i");
        bars.forEach((bar, i) => {
          const gain = BAR_GAIN[i] ?? 1;
          const scale = Math.max(0.1, Math.min(1, level * gain * 1.7));
          bar.style.transform = `scaleY(${scale.toFixed(3)})`;
        });
      }
      // 静音时柱子变灰；开麦但发不出去时变警告色。两个状态互斥，先算布尔再落类名。
      const off = this.muted();
      const warn = !off && this.stalled;
      wave.classList.toggle("off", off);
      wave.classList.toggle("warn", warn);
    }
    const hint = layer?.querySelector<HTMLElement>(".call-mic-hint");
    if (hint) {
      if (hint !== this.paintedHintEl) {
        this.paintedHintEl = hint;
        this.paintedHint = "\u0000";
      }
      const text = this.hintText();
      if (text !== this.paintedHint) {
        this.paintedHint = text;
        hint.textContent = text;
        hint.hidden = !text;
      }
    }
  }
}
