/**
 * 局域网市场 · 发布弹窗左侧来源列表的筛选纯逻辑（不 import DOM / i18n，能单测）。
 *
 * 六个互斥单选芯片：全部 / 当前项目 / 其他项目 / 全局 / git 发布 / 收藏。
 * - 「git 发布」：候选是技能、且技能名或 id 与 git 仓库目录里枚举到的仓名对上（忽略大小写）。
 * - 「收藏」：候选的 key（`kind:path`，由桥下发的来源绝对路径拼出）在桥接端收藏名单里。
 */
export type PublishScopeFilter = "all" | "project" | "other" | "user" | "git" | "favorite";

export interface PublishSourceLike {
  kind: "skill" | "extension" | "mcp";
  label: string;
  value: string;
  item: {
    id: string;
    name: string;
    description: string;
    path: string;
    scope: string;
    origin?: string;
    project?: string;
    projectPath?: string;
  };
}

export interface PublishFilterInput {
  scope: PublishScopeFilter;
  query: string;
  favorites: ReadonlySet<string>;
  /** 小写仓名集合。 */
  gitRepos: ReadonlySet<string>;
}

/** 从市场清单（`market.list` 回包条目）里挑出 git 仓库目录的仓名集合：publisher 形如 `git:<org>` 且 type 必须是技能。 */
export function gitRepoNamesFromItems(
  items: readonly { type?: unknown; publisher?: unknown; id?: unknown }[],
): Set<string> {
  const out = new Set<string>();
  for (const it of items) {
    if (it?.type !== "skill") continue;
    if (typeof it.publisher !== "string" || !it.publisher.startsWith("git:")) continue;
    const name = typeof it.id === "string" ? it.id.trim().toLowerCase() : "";
    if (name) out.add(name);
  }
  return out;
}

/** 这个候选在不在 git 仓库目录里：只有技能算，名字或 id 对上仓名即可。 */
export function isGitPublishedSource(entry: PublishSourceLike, gitRepos: ReadonlySet<string>): boolean {
  if (entry.kind !== "skill") return false;
  return [entry.item.name, entry.item.id].some((raw) => {
    const name = raw.trim().toLowerCase();
    return Boolean(name) && gitRepos.has(name);
  });
}

export function matchesSourceQuery(entry: PublishSourceLike, query: string): boolean {
  if (!query) return true;
  const s = entry.item;
  const haystack = [
    s.name,
    s.id,
    s.description,
    s.origin ?? "",
    s.path,
    s.project ?? "",
    s.projectPath ?? "",
    entry.label,
  ];
  return haystack.some((field) => field.toLowerCase().includes(query));
}

function scopeBucketOf(scope: string): "project" | "other" | "user" {
  if (scope === "project") return "project";
  if (scope === "other") return "other";
  return "user";
}

function inScope(entry: PublishSourceLike, input: PublishFilterInput): boolean {
  switch (input.scope) {
    case "all":
      return true;
    case "project":
    case "other":
    case "user":
      return scopeBucketOf(entry.item.scope) === input.scope;
    case "git":
      return isGitPublishedSource(entry, input.gitRepos);
    case "favorite":
      return input.favorites.has(entry.value);
  }
}

export function filterPublishSources<T extends PublishSourceLike>(
  entries: readonly T[],
  input: PublishFilterInput,
): T[] {
  const q = input.query.trim().toLowerCase();
  return entries.filter((e) => inScope(e, input) && matchesSourceQuery(e, q));
}

export function countPublishSources(
  entries: readonly PublishSourceLike[],
  favorites: ReadonlySet<string>,
  gitRepos: ReadonlySet<string>,
): Record<PublishScopeFilter, number> {
  const counts: Record<PublishScopeFilter, number> = {
    all: entries.length,
    project: 0,
    other: 0,
    user: 0,
    git: 0,
    favorite: 0,
  };
  for (const e of entries) {
    counts[scopeBucketOf(e.item.scope)] += 1;
    if (isGitPublishedSource(e, gitRepos)) counts.git += 1;
    if (favorites.has(e.value)) counts.favorite += 1;
  }
  return counts;
}
