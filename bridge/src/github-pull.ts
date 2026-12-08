/** 面板要用的一行 PR。字段直接落成页面认识的名字，别让前端再猜一次 GitHub 的形状。 */
export interface PullRow {
  number: number;
  title: string;
  draft: boolean;
  author: string;
  head: string;
  /** head 所在仓库的 `owner/name`：fork 的 PR 与同名本地分支要能区分开。 */
  headRepo: string;
  base: string;
  updatedAt: string;
  url: string;
  additions: number;
  deletions: number;
  changedFiles: number;
}

/** REST 回包只保证是 JSON：这里就地给它一个窄形状，逐层取值时不再碰 any。 */
interface RawPull {
  number?: unknown;
  title?: unknown;
  draft?: unknown;
  user?: { login?: unknown } | null;
  head?: { ref?: unknown; repo?: { full_name?: unknown } | null } | null;
  base?: { ref?: unknown } | null;
  updated_at?: unknown;
  html_url?: unknown;
  additions?: unknown;
  deletions?: unknown;
  changed_files?: unknown;
}

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

export function pullRowOf(raw: unknown): PullRow {
  const r = (raw ?? {}) as RawPull;
  const head = r.head;
  return {
    number: num(r.number),
    title: str(r.title),
    draft: r.draft === true,
    author: str(r.user?.login),
    head: str(head?.ref),
    headRepo: str(head?.repo?.full_name),
    base: str(r.base?.ref),
    updatedAt: str(r.updated_at),
    url: str(r.html_url),
    additions: num(r.additions),
    deletions: num(r.deletions),
    changedFiles: num(r.changed_files),
  };
}
