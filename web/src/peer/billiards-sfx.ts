/**
 * 中八 3D 音效：真实 CC0 台球采样 + 小房间混响 + 滚动台呢底噪 + 轻量合成低频。
 * 从样张移植，改成 Vite 资源 URL 加载（build 时打包成文件）。
 */
import cueUrl from "./billiards-assets/audio/cue.mp3";
import clackUrl from "./billiards-assets/audio/clack.mp3";
import railUrl from "./billiards-assets/audio/rail.mp3";
import dropUrl from "./billiards-assets/audio/drop.mp3";
import potUrl from "./billiards-assets/audio/pot.mp3";
import brkUrl from "./billiards-assets/audio/brk.mp3";

const FILES = { cue: cueUrl, clack: clackUrl, rail: railUrl, drop: dropUrl, pot: potUrl, brk: brkUrl };

type SampleName = keyof typeof FILES;
interface PlayOpts {
  gain?: number;
  rate?: number;
  pan?: number;
  delay?: number;
  send?: number;
}
type QueueItem =
  | { kind: "cue"; p: number; pan: number }
  | { kind: "clack"; v: number; pan: number }
  | { kind: "cushion"; v: number; pan: number }
  | { kind: "pocket"; pan: number };

const rnd = (a: number, b: number): number => a + Math.random() * (b - a);

export class BilliardsSfx {
  enabled = true;
  private ctx: AudioContext | null = null;
  private inputBus: GainNode | null = null;
  private convolver: ConvolverNode | null = null;
  private rollGain: GainNode | null = null;
  private rollFilter: BiquadFilterNode | null = null;
  private bufs: Partial<Record<SampleName, AudioBuffer>> = {};
  private queue: QueueItem[] = [];
  private loading = false;
  private lastClackAt = 0;
  private lastCushionAt = 0;
  private lastBreakAt = 0;

  ensure(): void {
    if (!this.ctx) {
      const AC =
        window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      const ctx = new AC();
      this.ctx = ctx;
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -16;
      comp.knee.value = 14;
      comp.ratio.value = 3.2;
      comp.attack.value = 0.002;
      comp.release.value = 0.18;
      comp.connect(ctx.destination);
      this.inputBus = ctx.createGain();
      this.inputBus.gain.value = 0.9;
      this.inputBus.connect(comp);
      this.convolver = this.makeRoom(ctx, comp);
      this.startRolling();
      void this.loadSamples();
    }
    if (this.ctx.state === "suspended") void this.ctx.resume().catch(() => undefined);
  }

  private makeRoom(ctx: AudioContext, comp: AudioNode): ConvolverNode {
    const conv = ctx.createConvolver();
    const len = Math.floor(ctx.sampleRate * 0.42);
    const ir = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = ir.getChannelData(ch);
      for (let i = 0; i < len; i++) {
        const k = i / len;
        d[i] = (Math.random() * 2 - 1) * Math.pow(1 - k, 3.6) * Math.min(1, k / 0.01);
      }
    }
    conv.buffer = ir;
    const wet = ctx.createGain();
    wet.gain.value = 0.12;
    conv.connect(wet);
    wet.connect(comp);
    return conv;
  }

  private async loadSamples(): Promise<void> {
    if (this.loading || !this.ctx) return;
    this.loading = true;
    for (const key of Object.keys(FILES) as SampleName[]) {
      try {
        const res = await fetch(FILES[key]);
        const buf = await res.arrayBuffer();
        this.bufs[key] = await this.ctx.decodeAudioData(buf);
      } catch {
        // 单个素材失败静默跳过
      }
    }
  }

  private startRolling(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const len = Math.floor(ctx.sampleRate * 2.2);
    const nb = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = nb.getChannelData(0);
    let br = 0;
    for (let i = 0; i < len; i++) {
      br += (Math.random() * 2 - 1 - br) * 0.055;
      d[i] = Math.max(-1, Math.min(1, br * 3.2));
    }
    const src = ctx.createBufferSource();
    src.buffer = nb;
    src.loop = true;
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 220;
    lp.Q.value = 0.5;
    const g = ctx.createGain();
    g.gain.value = 0;
    src.connect(lp);
    lp.connect(g);
    const bus = this.inputBus;
    if (bus) g.connect(bus);
    src.start();
    this.rollGain = g;
    this.rollFilter = lp;
  }

  updateRolling(totalSpeed: number): void {
    if (!this.ctx || !this.rollGain || !this.rollFilter) return;
    const target = this.enabled ? Math.min(0.055, totalSpeed * 0.0026) : 0;
    const t = this.ctx.currentTime;
    this.rollGain.gain.setTargetAtTime(target, t, 0.1);
    this.rollFilter.frequency.setTargetAtTime(180 + Math.min(360, totalSpeed * 20), t, 0.15);
  }

  play(name: SampleName, opts: PlayOpts = {}): void {
    if (!this.enabled || !this.ctx || !this.inputBus) return;
    const buf = this.bufs[name];
    if (!buf) return;
    const ctx = this.ctx;
    const { gain = 1, rate = 1, pan = 0, delay = 0, send = 0.1 } = opts;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = Math.max(0.5, Math.min(2, rate));
    const g = ctx.createGain();
    const dur = buf.duration / src.playbackRate.value;
    const t = ctx.currentTime + delay;
    g.gain.setValueAtTime(gain, t);
    const fo = Math.min(0.012, dur * 0.3);
    g.gain.setValueAtTime(gain, t + Math.max(0, dur - fo));
    g.gain.linearRampToValueAtTime(0.0001, t + dur);
    src.connect(g);
    let tail: AudioNode = g;
    if (ctx.createStereoPanner) {
      const p = ctx.createStereoPanner();
      p.pan.value = Math.max(-1, Math.min(1, pan));
      g.connect(p);
      tail = p;
    }
    tail.connect(this.inputBus);
    if (send > 0 && this.convolver) {
      const sg = ctx.createGain();
      sg.gain.value = send;
      tail.connect(sg);
      sg.connect(this.convolver);
    }
    src.start(t);
  }

  thump(fStart: number, fEnd: number, dur: number, vol: number, delay = 0): void {
    if (!this.enabled || !this.ctx || !this.inputBus) return;
    const ctx = this.ctx;
    const t = ctx.currentTime + Math.max(0, delay);
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = "sine";
    o.frequency.setValueAtTime(fStart, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(25, fEnd), t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g);
    g.connect(this.inputBus);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  cue(p: number, pan = 0): void {
    this.queue.push({ kind: "cue", p, pan });
  }

  clack(v: number, pan = 0): void {
    if (v > 0.05) this.queue.push({ kind: "clack", v, pan });
  }

  cushion(v: number, pan = 0): void {
    if (v > 0.1) this.queue.push({ kind: "cushion", v, pan });
  }

  pocket(pan = 0): void {
    this.queue.push({ kind: "pocket", pan });
  }

  flush(): void {
    const q = this.queue;
    this.queue = [];
    if (!this.enabled || !this.ctx || !q.length) return;
    const now = this.ctx.currentTime;
    this.flushSimple(q, now);
    this.flushClacks(q, now);
    this.flushCushions(q, now);
  }

  private flushSimple(q: QueueItem[], now: number): void {
    for (const e of q) {
      if (e.kind === "cue") {
        this.play("cue", {
          gain: 0.34 + e.p * 0.5,
          rate: 0.94 + e.p * 0.12 + rnd(-0.02, 0.02),
          pan: e.pan * 0.4,
          delay: 0.001,
          send: 0.08,
        });
        this.thump(115, 52, 0.075 + e.p * 0.05, 0.1 + e.p * 0.26, 0.002);
      } else if (e.kind === "pocket") {
        this.play("drop", { gain: 0.72, rate: rnd(0.95, 1.05), pan: e.pan, delay: 0.001, send: 0.16 });
        this.play("pot", { gain: 0.28, rate: rnd(0.96, 1.04), pan: e.pan, delay: 0.035, send: 0.16 });
      }
    }
    void now;
  }

  private flushClacks(q: QueueItem[], now: number): void {
    const clacks = q.filter((e): e is Extract<QueueItem, { kind: "clack" }> => e.kind === "clack");
    clacks.sort((a, b) => b.v - a.v);
    for (const e of clacks.slice(0, 3)) {
      const v = e.v;
      const level = Math.min(1, Math.pow(v / 6.2, 0.72));
      const t = Math.max(now + 0.001, this.lastClackAt + 0.012);
      this.lastClackAt = t;
      this.play("clack", {
        gain: 0.12 + level * 0.78,
        rate: 0.9 + Math.min(0.22, v * 0.035) + rnd(-0.035, 0.035),
        pan: e.pan,
        delay: t - now,
        send: 0.12 + level * 0.06,
      });
      if (v > 1.2)
        this.thump(180 + Math.min(80, v * 12), 72, 0.065, Math.min(0.3, 0.06 + level * 0.22), t - now + 0.001);
      if (v > 3.4 && t - this.lastBreakAt > 0.25) {
        this.lastBreakAt = t;
        this.play("brk", {
          gain: Math.min(0.62, 0.2 + (v - 3.4) * 0.14),
          rate: rnd(0.96, 1.04),
          pan: e.pan,
          delay: t - now + 0.004,
          send: 0.14,
        });
      }
    }
  }

  private flushCushions(q: QueueItem[], now: number): void {
    const cushions = q.filter((e): e is Extract<QueueItem, { kind: "cushion" }> => e.kind === "cushion");
    cushions.sort((a, b) => b.v - a.v);
    for (const e of cushions.slice(0, 2)) {
      const v = e.v;
      const level = Math.min(1, Math.pow(v / 6.2, 0.75));
      const t = Math.max(now + 0.001, this.lastCushionAt + 0.016);
      this.lastCushionAt = t;
      this.play("rail", {
        gain: 0.18 + level * 0.62,
        rate: 0.92 + rnd(0, 0.16),
        pan: e.pan,
        delay: t - now,
        send: 0.08,
      });
      this.thump(105, 58, 0.055, 0.07 + level * 0.16, t - now);
    }
  }

  dispose(): void {
    this.queue = [];
    if (this.ctx) void this.ctx.close().catch(() => undefined);
    this.ctx = null;
  }
}
