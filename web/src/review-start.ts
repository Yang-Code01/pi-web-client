/**
 * 评审「开跑」这一下的纯数据：先查缺什么，再把 `review.run` 帧拼出来。
 *
 * 拆出来只为体积（`review-panel.ts` 压着预算）：这里没有宿主、没有 DOM，
 * 判断与帧长什么样都能单独测，面板只负责弹提示、记模型、发帧。
 */
import { tr } from "./i18n/index.ts";

export interface StartProblem {
  text: string;
  dwell: number;
}

/** 开跑前缺东西时返回要说的话；齐全返回 null。 */
export function startProblem(mode: string, commit: string, pr: string, worktree: string): StartProblem | null {
  if (mode === "commit" && !commit.trim()) return { text: tr("先填一个提交号"), dwell: 4000 };
  // `#636` 是 PR 号的手感：commitish() 会拒掉它，与其让 ocr 报一句看不懂的，
  // 不如当场说清该切哪个模式。
  if (mode === "commit" && /^#\s*\d+$/.test(commit.trim())) {
    return { text: tr("提交号别带 #：要评 PR 请切到「GitHub PR」"), dwell: 5000 };
  }
  if (mode === "pr" && !pr.trim()) return { text: tr("先选一个 PR（或填个号）"), dwell: 4000 };
  // 本机一份检出都没有时，桥会把 `worktree_missing` 原样退回来：先在页面上说人话。
  if (mode === "worktree" && !worktree.trim()) return { text: tr("先选一份本地检出"), dwell: 4000 };
  return null;
}

export interface StartInput {
  dir: string;
  sessionId?: string | null;
  mode: string;
  base: string;
  target: string;
  commit: string;
  worktree: string;
  expectRepo: string;
  pr: string;
  model: string;
  modelInfo: { id: string; provider: string } | null;
  lang: string;
}

/** 面板字段 → `review.run` 帧；桥那边按 mode 再核一遍。 */
export function startFrame(i: StartInput): Record<string, unknown> {
  return {
    type: "review.run",
    dir: i.dir,
    sessionId: i.sessionId,
    mode: i.mode,
    base: i.base,
    target: i.target,
    commit: i.commit.trim(),
    // worktree 模式评的是本地检出：桥上拿它再核一遍是不是这个仓库的。
    worktree: i.mode === "worktree" ? i.worktree : "",
    // #666：从链接卡点过来的那一次，带上「这张卡属于哪个仓库」；桥上拿它拒掉别仓的号。
    expectRepo: i.mode === "pr" ? i.expectRepo : "",
    pr: Number(i.pr) || 0,
    // 没单独挑模型就把会话当前那个说明白：评审子进程用它跑，记录卡上也记的是它。
    // provider 单独发（不再拼 ``provider/id`` 让桥去切：目录里的 id 本身可能带 `/`）。
    model: i.modelInfo ? i.modelInfo.id : i.model,
    provider: i.modelInfo?.provider ?? "",
    lang: i.lang,
  };
}
