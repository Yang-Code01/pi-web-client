/**
 * 可暂停的轮询组（#971）。
 *
 * 内网通页面藏在父页的隐藏容器里时，父页会发 `visible: false`；这里把消息 / 线程 / 联系人 /
 * 传输的定时器一起停掉（心跳不在这个组里）。恢复时先立刻各跑一轮，再把定时器接回去 —— 用户重开面板看到的
 * 是刚拉过的数据，而不是最多 6 秒前的旧列表。
 */
interface Poll {
  period: number;
  run: () => void;
  timer: number | null;
}

export class PollGate {
  private readonly polls: Poll[] = [];
  private paused = false;

  add(period: number, run: () => void): void {
    const poll: Poll = { period, run, timer: null };
    this.polls.push(poll);
    if (!this.paused) poll.timer = this.start(poll);
  }

  pause(): void {
    if (this.paused) return;
    this.paused = true;
    for (const poll of this.polls) {
      if (poll.timer !== null) window.clearInterval(poll.timer);
      poll.timer = null;
    }
  }

  resume(): void {
    if (!this.paused) return;
    this.paused = false;
    for (const poll of this.polls) {
      try {
        poll.timer ??= this.start(poll);
        poll.run();
      } catch {
        // 一个 poll 同步抛错不能让后面的定时器永远不重建。
      }
    }
  }

  private start(poll: Poll): number {
    return window.setInterval(() => {
      // 暂停消息是异步到的：已经排进队列的那一拍也要让开，否则隐藏后还会漏一次请求。
      if (!this.paused) poll.run();
    }, poll.period);
  }

  get isPaused(): boolean {
    return this.paused;
  }
}
