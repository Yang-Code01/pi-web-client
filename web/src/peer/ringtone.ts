let ctx: AudioContext | null = null;
let timer = 0;

/** 两音铃声：来电横幅与内网通来电卡共用；不依赖音频文件。 */
export function ringStart(): void {
  try {
    if (!ctx || ctx.state === "closed") ctx = new AudioContext();
  } catch {
    return;
  }
  // 来电可能发生在定时器里（没有用户手势），resume 会被 autoplay 策略拒绝；
  // 下一次来电继续尝试，不能因为 ctx 已存在就永远不再 resume。
  void ctx.resume().catch(() => undefined);
  if (timer) return;
  const audio = ctx;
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
  beep();
  timer = window.setInterval(beep, 1300);
}

export function ringStop(): void {
  window.clearInterval(timer);
  timer = 0;
  void ctx?.close().catch(() => undefined);
  ctx = null;
}
