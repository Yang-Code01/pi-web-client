/**
 * D556：补页插块时「跟流的人要一直贴在底部」的那点耐心。
 *
 * 插进来的块常带代码块 / 字体，高度在插入后几十毫秒才落定（一块 24 条实测还能再长 160–200px），
 * 而且晚到可能晚于下一次插入 —— 贴一次、贴三次都留空当，下一块再贴就是一次回弹（用户看到的抖动）。
 * 所以开一个逐帧窗口：每插一块把窗口往后推，窗口内每帧贴回底部；人一上滚（`active()` 变假）立刻停。
 */
export class FollowSettler {
  private raf = 0;
  private until = 0;

  private readonly t: { jump: () => void; active: () => boolean };

  constructor(t: { jump: () => void; active: () => boolean }) {
    this.t = t;
  }

  /** 每插入一块调用一次：开（或续）一个 `ms` 的逐帧窗口。 */
  kick(ms = 260): void {
    this.until = performance.now() + ms;
    if (!this.raf) this.raf = requestAnimationFrame(this.tick);
  }

  stop(): void {
    this.until = 0;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  private readonly tick = (): void => {
    this.raf = 0;
    if (performance.now() > this.until || !this.t.active()) return;
    this.t.jump();
    this.raf = requestAnimationFrame(this.tick);
  };
}
