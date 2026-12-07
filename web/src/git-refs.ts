/** `GET /api/git/refs` 的回包：分支名册 + 本机检出。 */
export interface GitRefs {
  repo: string;
  head: string;
  defaultBase: string;
  /** 本仓库在盘的检出（主检出在前，其余是 worktree）：评审的「本地检出」模式从这里选。 */
  checkouts: { path: string; branch: string }[];
  groups: {
    name: string;
    refs: { name: string; at: number; current: boolean; upstream?: string; ahead?: number; behind?: number }[];
  }[];
}
