/**
 * 评审面板「评什么」的落盘 / 恢复 / 本地检出挑选。
 *
 * 从 `review-panel.ts` 拆出来：那边压着体积预算，而这几件事都是纯数据换算，
 * 桥只收 `review.pick` 一帧、页面只需把结果写回字段。
 */
import { api } from "./api.ts";
import { askConfirm } from "./confirm.ts";
import type { ReviewMode, ReviewPick, ReviewRun } from "./frames.ts";
import { tr } from "./i18n/index.ts";

export interface PickDraft {
  mode: ReviewMode;
  pr: string;
  base: string;
  target: string;
  commit: string;
  worktree: string;
}

/** 面板字段 → 发给桥的 `review.pick`。 */
export function pickOf(s: PickDraft): ReviewPick {
  return {
    mode: s.mode,
    pr: Number(s.pr) || 0,
    base: s.base,
    target: s.target,
    commit: s.commit.trim(),
    worktree: s.worktree,
  };
}

/**
 * 盘上的 pick → 面板字段。
 *
 * 老的「单个提交」已从磁贴上拿掉：同一次离线评审现在按本地检出走，否则它永远点不开。
 */
export function pickAfterRestore(pick: ReviewPick): PickDraft {
  return {
    mode: pick.mode === "commit" ? "worktree" : pick.mode,
    pr: pick.pr ? String(pick.pr) : "",
    base: pick.base,
    target: pick.target,
    commit: pick.commit,
    worktree: pick.worktree ?? "",
  };
}

/**
 * 从本机检出里挑一份：先认「分支名刚好是它」的那份，再退回「不是主检出」的第一份。
 * 一份都没有就清空（按钮会灰、并说明先选一份）。
 */
export function autoPick(
  list: readonly { path: string; branch: string }[],
  ctx: { repo: string; pin: string; dir: string; target: string; base: string; defaultBase: string },
  prefer = "",
): PickDraft {
  const draft: PickDraft = { mode: "worktree", pr: "", base: ctx.base, target: ctx.target, commit: "", worktree: "" };
  if (!list.length) return draft;
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  const mainPath = norm(ctx.repo || ctx.pin || ctx.dir);
  const want = prefer.trim();
  const hit =
    (want ? list.find((c) => c.branch === want) : undefined) ?? list.find((c) => norm(c.path) !== mainPath) ?? list[0];
  draft.worktree = hit.path;
  if (hit.branch) draft.target = hit.branch;
  if (!draft.base || draft.base === "main") draft.base = ctx.defaultBase ?? "main";
  return draft;
}

/**
 * 某条分支在本机的检出（PR 卡把它带过来时用）。
 *
 * 页面这时已经切到评审页签，但人可能马上又切走 / 改填别的号：调用方在 await 之后要重新核对。
 */
export async function localCheckout(
  dir: string,
  branch: string,
): Promise<{
  path: string;
  branch: string;
  checkouts: { path: string; branch: string }[];
  defaultBase: string;
} | null> {
  const refs = await api.gitRefs(dir).catch(() => null);
  if (!refs) return null;
  const checkouts = refs.checkouts ?? [];
  const hit = checkouts.find((c) => c.branch === branch);
  if (!hit) return null;
  return {
    path: hit.path,
    branch: hit.branch || branch,
    checkouts,
    defaultBase: (refs.defaultBase || "main").trim() || "main",
  };
}

/**
 * 重评一条记录：把那次真正评过的东西摊回面板字段。
 *
 * PR 记录没号（老记录 / 坏数据）就别猜：沿用手上这个号等于拿**另一条** PR 去评，
 * 结果还会安静地写进列表里 —— 直接返回 null，让调用方什么都不做。
 */
export function rerunPick(run: ReviewRun): PickDraft | null {
  // 老的「单个提交」磁贴已经被本地检出取代：重评时同样走 worktree（target 就是那个 sha）。
  const mode = run.mode === "commit" ? "worktree" : run.mode;
  const draft: PickDraft = {
    mode,
    pr: "",
    base: run.from,
    target: run.to || "HEAD",
    commit: "",
    worktree: run.worktree ?? "",
  };
  if (run.mode === "pr") {
    if (run.pr <= 0) return null;
    draft.pr = String(run.pr);
  } else if (run.mode === "range" || run.mode === "worktree") {
    draft.base = run.from;
    draft.target = run.to || "HEAD";
  }
  return draft;
}

/** 面板顶部那句「评的是什么」。 */
export function scopeHint(mode: string, target: string, base: string, commit: string, worktree: string): string {
  if (mode === "range") return `${target || "HEAD"} ← ${base || "main"}`;
  if (mode === "commit") return commit || tr("一个提交");
  if (mode === "worktree") {
    const last = worktree.split(/[\\/]/).pop()?.trim() ?? "";
    return `${last || tr("本地检出")} · ${target || "HEAD"} ← ${base || "main"}`;
  }
  return tr("HEAD 之前未提交的改动");
}

/** 「head → base」那行；没有 PR 信息时说「按当前分支」。 */
export function branchHint(info: { headRefName: string; baseRefName: string } | null): string {
  if (!info) return tr("按当前分支");
  return `${info.headRefName || "?"} → ${info.baseRefName || "?"}`;
}

/** 「本地有这份检出，要不要离线评？」——点「用本地检出评」才改走 worktree 模式。 */
export function askLocalWorktree(branch: string, path: string): Promise<boolean> {
  return askConfirm({
    title: tr("本地有 {p1} 的 worktree", { p1: branch }),
    body: `${path}\n\n${tr("要在这份检出上离线评审吗？不访问 GitHub，网络断了也能评。")}`,
    ok: tr("用本地检出评"),
    cancel: tr("照旧评 PR"),
  });
}
