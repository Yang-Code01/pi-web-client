/**
 * AI 标签的两条数量规则（D499 / #848）。从 `terminal.ts` 摘出来的：那份文件贴着 800 行的行数棘轮，
 * 而这两条规则只是「数数」，跟 pty、UAC、缓冲区没有关系，单独一层更好读也更好测。
 *
 * 两条规则各管一头，别把它们混成一个数：
 *
 * - **同时在跑**（`MAX_AI_RUNNING`）：超过就拒绝。旧的 6 条是「模型为并发排队」，该删；但完全没有
 *   上限意味着模型的死循环能一直起 pty 子进程、把内存与句柄耗尽。20 条远超任何正当的 fan-out，
 *   真撞上就是 runaway，报错比继续起强。
 * - **已退出留着看历史**（`MAX_AI_KEPT`）：只保留最新 20 个，再多的从最旧的移除（进程早就退了，
 *   这里只是忘掉这张标签）。
 */

/** 每个会话同时能跑的 AI 命令数。 */
export const MAX_AI_RUNNING = 20;

/** 每个会话已退出的 AI 标签保留多少个（新的进来，最旧的忘掉）。 */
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

/** 同时在跑的 AI 命令到顶了就返回该给调用方的拒绝；没到顶返回 null。 */
export function aiRunningRefusal(tabs: Iterable<[string, AiQuotaTab]>, owner: string): AiRefusal | null {
  let running = 0;
  for (const [, tab] of tabs) if (tab.ai?.owner === owner && tab.ai.endedAt == null) running += 1;
  if (running < MAX_AI_RUNNING) return null;
  return {
    error: `这个会话已经有 ${MAX_AI_RUNNING} 条 AI 命令在跑，先等一条结束或 term_kill 掉`,
    errCode: "term_ai_limit",
    errParams: { p1: MAX_AI_RUNNING },
  };
}

/** 该忘掉哪些已退出的 AI 标签（从最旧的开始），让剩下的不超过 `MAX_AI_KEPT`。 */
export function aiTabsToDrop(tabs: Iterable<[string, AiQuotaTab]>, owner: string): string[] {
  const done = [...tabs]
    .filter(([, tab]) => tab.ai?.owner === owner && tab.ai.endedAt != null)
    .sort((a, b) => (a[1].ai!.endedAt ?? 0) - (b[1].ai!.endedAt ?? 0));
  const over = done.length - MAX_AI_KEPT;
  return over > 0 ? done.slice(0, over).map(([id]) => id) : [];
}
