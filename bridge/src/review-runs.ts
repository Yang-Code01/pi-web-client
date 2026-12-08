/**
 * 评审记录落到盘上之前 / 读回来之后的两个小换算：评到哪个 ref、老记录缺的 `worktree` 补空串，
 * 外加「上一次同一范围的完成记录」这一条查询。
 *
 * 单独一个文件只为体积（`review.ts` 压着预算），逻辑本身没几行。
 */
import type { ReviewRun } from "./frames.ts";
import { sameScope } from "./review-scope.ts";

/** 这次评到哪个 ref：单提交是那个 sha，本地检出是选的分支，其余都评 HEAD。 */
export function targetRef(o: { mode: ReviewRun["mode"]; commit?: string; target?: string }): string {
  const ref = o.mode === "commit" ? o.commit : o.mode === "worktree" ? o.target : "";
  return ref?.trim() ? ref : "HEAD";
}

/** 盘上的旧记录没有 `worktree`（那时还没这个模式）：读出来补空串，类型才不骗人。 */
export function withWorktree(run: ReviewRun): ReviewRun {
  const v = (run as { worktree?: unknown }).worktree;
  return { ...run, worktree: typeof v === "string" ? v : "" };
}

/** 上一次**同一个范围**里完成的评审：三态只跟它比。 */
export function prevDoneRun(
  runs: readonly ReviewRun[],
  scope: Pick<ReviewRun, "mode" | "from" | "to" | "mergeBase" | "pr" | "worktree">,
): ReviewRun | null {
  for (let i = runs.length - 1; i >= 0; i -= 1) {
    const run = runs[i];
    if (run.status !== "done") continue;
    if (sameScope(run, scope)) return run;
  }
  return null;
}
