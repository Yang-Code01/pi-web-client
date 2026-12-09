let ctx: AudioContext | null = null;
let timer = 0;

/** 两音铃声：来电横幅与内网通来电卡共用；不依赖音频文件。 */
export function ringStart(): void {
  if (ctx) return;
  try {
    ctx = new AudioContext();
    void ctx.resume().catch(() => undefined);
    const beep = (): void => {
      if (!ctx) return;
      const at = ctx.currentTime;
      for (const [offset, freq] of [
        [0, 660],
        [0.22, 880],
      ] as const) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, at + offset);
        gain.gain.exponentialRampToValueAtTime(0.18, at + offset + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, at + offset + 0.24);
        osc.connect(gain).connect(ctx.destination);
        osc.start(at + offset);
        osc.stop(at + offset + 0.26);
      }
    };
    beep();
    timer = window.setInterval(beep, 1300);
  } catch {
    /* 浏览器不给声音时静默 */
  }
}

export function ringStop(): void {
  window.clearInterval(timer);
  timer = 0;
  void ctx?.close().catch(() => undefined);
  ctx = null;
}
