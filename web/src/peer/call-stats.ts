import { qualityLabel, type ShareTier } from "./share-quality.ts";

/**
 * 共享屏幕的实时码率/帧率：每秒对 sender / receiver 取一次 `getStats()`，
 * 界面只改 `[data-share-quality]` 这一小段文字。从 `CallUi` 里拆出来是为了
 * 让通话主类守住 800 行上限。
 */
export class ShareMeter {
  private stats = "";
  private timer = 0;
  private key = "";
  private at = 0;
  private bytes = 0;
  private frames = 0;
  private paint: (() => void) | null = null;

  private readonly pc: () => RTCPeerConnection | null;
  private readonly shareKey: () => string;
  private readonly tier: () => ShareTier;

  constructor(pc: () => RTCPeerConnection | null, shareKey: () => string, tier: () => ShareTier) {
    this.pc = pc;
    this.shareKey = shareKey;
    this.tier = tier;
  }

  start(paint: () => void): void {
    this.paint = paint;
    this.timer ||= window.setInterval(() => void this.sample(), 1000);
  }

  stop(): void {
    window.clearInterval(this.timer);
    this.timer = 0;
    this.stats = "";
    this.key = "";
    this.at = 0;
    this.bytes = 0;
    this.frames = 0;
  }

  text(): string {
    const key = this.shareKey();
    if (key !== this.key) {
      this.key = key;
      this.stats = "";
      this.at = 0;
      this.bytes = 0;
      this.frames = 0;
    }
    if (!key) return "";
    const base = qualityLabel(this.tier());
    return this.stats ? `${base} · ${this.stats}` : base;
  }

  private async sample(): Promise<void> {
    const key = this.shareKey();
    const pc = this.pc();
    if (!key || !pc) {
      this.stats = "";
      this.paint?.();
      return;
    }
    try {
      const report = await pc.getStats();
      if (pc !== this.pc() || key !== this.shareKey()) return;
      const want = key === "out" ? "outbound-rtp" : "inbound-rtp";
      let bytes = 0;
      let frames = 0;
      report.forEach((raw) => {
        const stat = raw as {
          type?: string;
          kind?: string;
          bytesSent?: number;
          bytesReceived?: number;
          framesEncoded?: number;
          framesDecoded?: number;
        };
        if (stat.type !== want || stat.kind !== "video") return;
        bytes += stat.bytesSent ?? stat.bytesReceived ?? 0;
        frames += stat.framesEncoded ?? stat.framesDecoded ?? 0;
      });
      const now = performance.now();
      if (this.at && bytes >= this.bytes) {
        const sec = (now - this.at) / 1000;
        const mbps = ((bytes - this.bytes) * 8) / sec / 1_000_000;
        const fps = (frames - this.frames) / sec;
        this.stats = `${mbps.toFixed(1)}Mbps · ${Math.max(0, Math.round(fps))}fps`;
      }
      this.at = now;
      this.bytes = bytes;
      this.frames = frames;
      this.paint?.();
    } catch {
      /* 关闭中的 PC 取不到 stats：等下一次或等界面收掉 */
    }
  }
}
