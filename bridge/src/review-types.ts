/** 评审范围模式：面板磁贴、桥的入参校验、落盘的 pick 都认这一份。 */
export type ReviewMode = "workspace" | "range" | "commit" | "pr" | "worktree";

/** `ReviewState.pick`：面板上「评什么」的选择（不是某一次评审的输入，是这一格现在的值）。 */
export interface ReviewPick {
  mode: ReviewMode;
  /** `pr` 模式的 PR 号（0 = 没选）。 */
  pr: number;
  /** `range` 的对照分支。 */
  base: string;
  /** `range` 的目标分支。 */
  target: string;
  /** `commit` 模式的提交号。 */
  commit: string;
  /** `worktree` 模式的本地检出（绝对路径，空 = 没选）。 */
  worktree: string;
}
