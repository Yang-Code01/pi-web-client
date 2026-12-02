/**
 * AI 标签的数量规则（D499 / #848）。从 `terminal.ts` 摘出来的：那份文件贴着行数棘轮，而这两条规则
 * 只是「数数」，跟 pty、UAC、缓冲区没关系，单独一层更好读也更好测。
 *
 * 两条规则各管一头，别混成一个数：
 *
 * - **同时在跑**（`maxRunning`）：超过就拒绝。旧的 6 条是「模型为并发排队」，该删；但完全没有上限
 *   意味着模型的死循环能一直起 pty 子进程、把内存与句柄耗尽。
 * - **已退出留着看历史**（`maxKept`）：只保留最新 20 个，再多的从最旧的忘掉（进程早就退了）。
 *
 * 还有一件容易被忽略的事：起一条管理员命令要等 UAC（最长两分钟）。这段时间里标签还没注册，只数
 * 「已注册且在跑」的话，同时到达的一批调用会全部通过阀门 —— 所以 `reserve()` / `release()` 是规则
 * 的一部分，不是给测试的钩子。
 */

/** 每个会话同时能跑几条 AI 命令（含正在起、还没注册的那些）。 */
export const MAX_AI_RUNNING = 20;

/** 每个会话已退出的 AI 标签保留几个（新的进来，最旧的忘掉）。 */
export const MAX_AI_KEPT = 20;

/** 模块只认这两个字段，不依赖 `terminal.ts` 里的 `Term`。 */
export interface AiQuotaTab {
  ai?: { owner: string; endedAt: number | null };
}

export interface AiRefusal {
  error: string;
  errCode: string;
  errParams: Record<string, string | number>;
}

export class AiQuota {
  /** 已经过阀门、还没注册成标签的条数（按会话）。 */
  private readonly starting = new Map<string, number>();

  /** 占一个名额：在 `await`（等 UAC / 起进程）之前调，注册完再 `release()`。 */
  reserve(owner: string): void {
    this.starting.set(owner, (this.starting.get(owner) ?? 0) + 1);
  }

  release(owner: string): void {
    const left = (this.starting.get(owner) ?? 1) - 1;
    if (left > 0) this.starting.set(owner, left);
    else this.starting.delete(owner);
  }

  /** 到顶了就返回该给调用方的拒绝；没到顶返回 null。 */
  refusal(owner: string, tabs: Iterable<[string, AiQuotaTab]>): AiRefusal | null {
    let running = this.starting.get(owner) ?? 0;
    for (const [, tab] of tabs) if (tab.ai?.owner === owner && tab.ai.endedAt == null) running += 1;
    if (running < MAX_AI_RUNNING) return null;
    return {
      error: `这个会话已经有 ${MAX_AI_RUNNING} 条 AI 命令在跑，先等一条结束或 term_kill 掉`,
      errCode: "term_ai_limit",
      errParams: { p1: MAX_AI_RUNNING },
    };
  }

  /** 该忘掉哪些已退出的 AI 标签（从最旧的开始），让剩下的不超过 `maxKept`。 */
  dropIds(owner: string, tabs: Iterable<[string, AiQuotaTab]>): string[] {
    const done = [...tabs]
      .filter(([, tab]) => tab.ai?.owner === owner && tab.ai.endedAt != null)
      .sort((a, b) => (a[1].ai!.endedAt ?? 0) - (b[1].ai!.endedAt ?? 0));
    const over = done.length - MAX_AI_KEPT;
    return over > 0 ? done.slice(0, over).map(([id]) => id) : [];
  }

  /** 占名额跑一段（起命令用的），无论成败都把名额还回去。 */
  async within<T>(owner: string, run: () => Promise<T>): Promise<T> {
    this.reserve(owner);
    try {
      return await run();
    } finally {
      this.release(owner);
    }
  }
}
