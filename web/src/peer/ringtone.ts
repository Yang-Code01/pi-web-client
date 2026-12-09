let ctx: AudioContext | null = null;
let timer = 0;
let generation = 0;

/** 两音铃声：来电横幅与内网通来电卡共用；不依赖音频文件。 */
export function ringStart(): void {
  const token = ++generation;
  let audio: AudioContext;
  try {
    if (!ctx || ctx.state === "closed") ctx = new AudioContext();
    audio = ctx;
  } catch {
    return;
  }
  window.clearInterval(timer);
  timer = 0;
  const beep = (): void => {
    const at = audio.currentTime;
    for (const [offset, freq] of [
      [0, 660],
      [0.22, 880],
    ] as const) {
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, at + offset);
      gain.gain.exponentialRampToValueAtTime(0.18, at + offset + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + offset + 0.24);
      osc.connect(gain).connect(audio.destination);
      osc.start(at + offset);
      osc.stop(at + offset + 0.26);
    }
  };
  // autoplay 策略下 ctx 可能停在 suspended、currentTime 不前进；此时排振荡器只会全部积压。
  // 只有真正 running 才起定时器；等页面下一次手势把 ctx 恢复时再开始响。
  const start = (): void => {
    if (token !== generation || timer || audio.state !== "running") return;
    beep();
    timer = window.setInterval(beep, 1300);
  };
  audio.onstatechange = () => {
    if (token !== generation) return;
    if (audio.state !== "running") {
      window.clearInterval(timer);
      timer = 0;
      return;
    }
    start();
  };
  void audio
    .resume()
    .then(start)
    .catch(() => undefined);
  start();
}

export function ringStop(): void {
  generation += 1;
  window.clearInterval(timer);
  timer = 0;
  if (ctx) ctx.onstatechange = null;
  void ctx?.close().catch(() => undefined);
  ctx = null;
}
