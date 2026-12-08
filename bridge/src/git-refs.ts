/** `/api/git/refs` 的回包。 */
export interface GitRefs {
  repo: string;
  head: string;
  /** 自动对照：origin/HEAD → origin/main → 第一条远程分支。 */
  defaultBase: string;
  /** 本仓库在盘的检出（主检出 + 各个 worktree），评审的「本地检出」模式直接拿它当名单。 */
  checkouts: { path: string; branch: string }[];
  groups: {
    name: string;
    refs: { name: string; at: number; current: boolean; upstream?: string; ahead?: number; behind?: number }[];
  }[];
}
