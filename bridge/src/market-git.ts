/**
 * 局域网市场 · git 技能分发的协议形状（issue #1027 / D609，设计稿 docs/lan-market-git-skills.md）。
 *
 * PR①（协议与存储）只放两样东西：git 条目的元数据形状 `MarketGitRef` 与它的门禁 `normalizeGitRef`。
 * market-lan.ts 已超体积预算，新形状一律住这里；安装 / 发布 / 枚举链路（PR②③④）也各自成模块。
 *
 * peer 侧不能 import bridge（依赖方向白名单），peer/src/market.ts 自己维一份同形状的
 * MarketGitRef——两处改一处必须改两处。
 */

/** git 载体元数据：仓库 URL + 当时的 commit（安装账本记它，清单里的 git 条目也带它）。 */
export interface MarketGitRef {
  url: string;
  commit: string;
}

/**
 * git 字段的门禁（账本 / 清单共用）：url 非空字符串、commit 是 4~64 位十六进制。
 * 畸形就丢字段保行——手改 / 半截的 market-installed.json 不该拖垮整本账。
 */
function safeGitUrl(raw: unknown): string {
  const url = typeof raw === "string" ? raw.trim().slice(0, 2000) : "";
  if (!url || url.startsWith("-") || /\s/.test(url)) return "";
  if (/^(https?|ssh|git):\/\//i.test(url)) {
    if (!/^(https?|ssh|git):\/\/[^/\s]+/i.test(url)) return "";
    try {
      const u = new URL(url);
      return u.hostname ? url : "";
    } catch {
      return "";
    }
  }
  return /^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:[^\s]+$/.test(url) ? url : "";
}

/**
 * `git:<org>` 发布者的规范键：Gitea 组织名不分大小写，但各节点配置可能写成 `CAS3` / `cas3`，
 * 于是同一仓库会产出 `git:CAS3` 与 `git:cas3` 两条记录与两份墓碑。合并、清理、查账一律按
 * 这个规范键比较，否则删仓墓碑压不住另一个节点的旧记录（市场里一直显示、点了装不上）。
 */
export function gitPublisherKey(publisher: string): string {
  return /^git:/i.test(publisher) ? publisher.toLowerCase() : publisher;
}

/** 本机枚举组织对应的规范 publisher（小写的 `git:<org>`，长度上限同协议 200）。 */
export function canonicalGitPublisher(org: string): string {
  return `git:${org.trim().toLowerCase()}`.slice(0, 200);
}

export function normalizeGitRef(v: unknown): MarketGitRef | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const o = v as { url?: unknown; commit?: unknown };
  const url = safeGitUrl(o.url);
  const commit = typeof o.commit === "string" ? o.commit.trim().toLowerCase() : "";
  if (!url || !/^[0-9a-f]{4,64}$/.test(commit)) return undefined;
  return { url, commit };
}
