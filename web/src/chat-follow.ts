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

/**
 * 用户 2026-12-10「切换会话的时候，内容会上下抖动」：切过去贴底之后，用户气泡里的缩略图
 * （`loading="lazy"`、没有预留尺寸）几百毫秒后才从 0 撑到 125–200px，跟着折叠判定再长一截。
 * 那时补页的逐帧窗口（上面的 `FollowSettler`）早就关了，`root` 的 ResizeObserver 只看视口不看内容，
 * 于是最后一条消息被往下推一截，过一两帧（或者干脆不）才被贴回去：「下 → 上」。
 *
 * 所以图片 `load`（捕获阶段，`load` 不冒泡）时**同步**贴底：读 `scrollHeight` 会把带上图片尺寸的布局
 * 当场做完，贴完才绘制，用户看不到中间那一帧。气泡里的折叠 / 长消息卡判定在 ResizeObserver 里翻了
 * 状态时也调一次 `now()`。只在跟流时动手（`active()`），往上翻的人不受影响。
 *
 * 不做「正文任何节点长高都贴底」：点开「N 个操作」、展开折叠这类**人点出来的**长高不许把视口拽到底
 * （D251，`probes/ops-expand-scroll.mjs`）。
 */
export class ContentStick {
  private readonly root: HTMLElement;
  private readonly active: () => boolean;

  /**
   * `onViewport`：root 自己（视口）变高变矮 —— 下面的输入框长高、窗口拉伸。那一路仍由 ChatView 自己处理
   * （跟流就排一帧贴底，不跟流重算「回到底部」那颗钮），这里只是收在一处。
   */
  constructor(root: HTMLElement, active: () => boolean, onViewport: () => void) {
    this.root = root;
    this.active = active;
    new ResizeObserver(onViewport).observe(root);
    root.addEventListener("load", (ev) => ev.target instanceof HTMLImageElement && this.now(), true);
  }

  /** 跟流时立刻贴底（读 `scrollHeight` 会把布局同步做完，所以贴的是刚长出来的那一截）。 */
  now(): void {
    if (!this.active()) return;
    const max = this.root.scrollHeight - this.root.clientHeight;
    if (max - this.root.scrollTop > 0.5) this.root.scrollTop = this.root.scrollHeight;
  }
}
