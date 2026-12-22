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

export type ReviewSeverity = "critical" | "high" | "medium" | "low";
export type ReviewCategory =
  "bug" | "security" | "performance" | "maintainability" | "test" | "style" | "documentation" | "other";
export type ReviewMark = "accept" | "ignore" | "false-positive";
export type ReviewRunStatus = "running" | "done" | "stopped" | "failed" | "stale";

/** 没评的文件与原因（太大 / 规则排除 / 超预算 / 模型没说）。 */
export interface ReviewSkip {
  path: string;
  reason: string;
}

export interface ReviewFinding {
  /** `path + 类别 + 命中的代码片段` 的哈希：跨轮次认「还是那一条」。 */
  key: string;
  path: string;
  startLine: number;
  endLine: number;
  category: ReviewCategory;
  severity: ReviewSeverity;
  content: string;
  existingCode: string;
  suggestionCode: string;
  /** `start_line: 0` = 定位不到行。 */
  anchored: boolean;
  state: "new" | "persisting";
  mark: ReviewMark | "";
  /** 哪一组跑出来的（老记录没有这一项）。 */
  group?: number;
}
