/**
 * GitHub 通道（#661）：面板与链接卡共用的形状与纯函数。
 *
 * 这里只有类型和纯函数：`web/tests/github-unit.mjs` 要绕开 chat.ts / CSS 直接跑它们，桥那边
 * 的字段名也只在这份里钉一次（`bridge/src/github.ts` 的 `PullRow` 与它逐字对应）。
 */

import { tr } from "./i18n/index.ts";
import { luminance } from "./theme.ts";

export interface GhAccountView {
  login: string;
  /** `gh` = 借 gh 的登录态；`pat` = 本工程里存的一枚细粒度令牌。 */
  kind: "gh" | "pat";
  active: boolean;
}

export interface GhSessionAccount {
  login: string;
  kind: "gh" | "pat";
  /** 这个账号是怎么选出来的（界面上说人话用）。 */
  source: "session" | "workspace" | "project" | "global" | "active" | "pat-only" | "none";
}

export interface GhAccountDetail {
  login: string;
  kind: "gh" | "pat";
  name: string;
  avatarUrl: string;
  htmlUrl: string;
  scopes: string[];
  scopesKind: "classic" | "fine-grained" | "none";
  rateLimit: { remaining: number; limit: number; resetAt: number } | null;
  fetchedAt: number;
  cached: boolean;
}

export function ghSourceLabel(source?: string): string {
  if (source === "session") return tr("会话临时");
  if (source === "workspace") return tr("工作区默认");
  if (source === "project") return tr("项目配置");
  if (source === "global") return tr("全局默认");
  if (source === "active") return tr("gh active");
  if (source === "pat-only") return tr("PAT");
  return tr("未登录");
}

export interface GithubStateView {
  ok: boolean;
  /** 这台机器有没有真 gh。没有时写操作走壳的内置实现（需要 PAT）。 */
  gh: boolean;
  ghState: "no-gh" | "logged-out" | "ok";
  ghError: string;
  ghVersion?: string;
  ghPath?: string | null;
  gitAlign?: boolean;
  accounts: GhAccountView[];
  /** 存过 PAT 的登录名（与 accounts 去重后仍单独给一份，界面据此打标）。 */
  pats: string[];
  workspaceRoot?: string | null;
  workspaceAccount?: string | null;
  globalAccount?: string | null;
  session: GhSessionAccount | null;
  repo: string | null;
  readonly: boolean;
}

export interface PullRow {
  number: number;
  title: string;
  draft: boolean;
  author: string;
  head: string;
  /** head 所在仓库的 `owner/name`（fork 的 PR 靠它区分同名本地分支）。 */
  headRepo: string;
  base: string;
  updatedAt: string;
  url: string;
  additions: number;
  deletions: number;
  changedFiles: number;
}

export interface PullFile {
  path: string;
  status: string;
  additions: number;
  deletions: number;
  patch: string;
  /** GitHub 的单文件 diff 锚点（`diff-<sha256(路径)>`），点一行文件直接落到它。 */
  anchor?: string;
}

export interface PullCheck {
  name: string;
  /** success / failure / pending，其余（neutral、skipped…）原样小写。不是 success 就算没过。 */
  state: string;
}

export interface PullComment {
  /** 会话评论（issue）还是行内回复 / 评审意见正文（review）。 */
  kind: "issue" | "review";
  author: string;
  body: string;
  at: string;
  /** 行内评论才有：挂在哪个文件哪一行。 */
  path?: string;
  line?: number | null;
}

export interface PullDetailView {
  ok: boolean;
  pull: PullRow;
  body: string;
  /** GitHub 的原值：open / closed。已合并的 PR 在这里也是 closed —— 判「已合并」看 `merged`。 */
  state: string;
  merged: boolean;
  mergedAt: string | null;
  mergeable: boolean | null;
  files: PullFile[];
  /** 真去 GitHub 问来的：check-runs + commit status，按 head 提交。空数组 = 这个 PR 没有检查。 */
  checks: PullCheck[];
  /** 这份 checks 没读全（翻页中途出错、或检查多到翻页上限）：条数不是全貌，页面要说出来。 */
  checksTruncated?: boolean;
  /** 真去 GitHub 问来的：会话评论 + 行内 review 评论 + 评审意见正文，按时间排。 */
  comments: PullComment[];
  /** 这条评论流没读全（同上）。 */
  commentsTruncated?: boolean;
}

export interface PullsView {
  ok: boolean;
  repo: string;
  login: string | null;
  /** 一个令牌都没有：只能读公开仓库，写操作要在面板里填 PAT。 */
  anonymous: boolean;
  pulls: PullRow[];
}

/** GitHub 给标签的原色（6 位十六进制、不带 `#`），页面据此上色。 */
export interface IssueLabel {
  name: string;
  color: string;
}

/** 列表里的一行 issue。与桥的 `IssueRow` 逐字对应。 */
export interface IssueRow {
  number: number;
  title: string;
  author: string;
  labels: IssueLabel[];
  /** 评论条数（GitHub 的 `comments`，不含 timeline 事件）。 */
  comments: number;
  updatedAt: string;
  url: string;
}

export interface IssueComment {
  author: string;
  body: string;
  at: string;
}

/**
 * issue 详情。`kind` 不总是 `issue`：GitHub 把 PR 也算 issue，`/issues/12` 可能返回一只 PR。
 * 那种情况桥给 `kind: "pull"`，页面改走 PR 详情，免得画出半截空白。
 */
export interface IssueDetailView {
  ok: boolean;
  kind: "issue" | "pull";
  issue: IssueRow | null;
  body: string;
  /** open / closed。已关闭的 issue 也能看详情，页头写「已关闭」。 */
  state: string;
  /** 只列评论，不拉 timeline 事件（评论在 timeline 里会重复出现）。 */
  comments: IssueComment[];
  /** 这条评论流没读全（翻页中途出错、或翻到页数上限）。 */
  commentsTruncated?: boolean;
}

export interface IssuesView {
  ok: boolean;
  repo: string;
  login: string | null;
  anonymous: boolean;
  /** 已经滤掉带 `pull_request` 的行：GitHub 的 `/issues` 会把 PR 一起返回。 */
  issues: IssueRow[];
  /** 翻页上限内没读全（PR 把前几页占满）：空名单不能当成「没有 issue」。 */
  issuesTruncated?: boolean;
}

/** 面板列表停在哪一页签。值进 localStorage，所以是稳定 id、不翻译。 */
export type GhTab = "pulls" | "issues";

/** 面板列表页签的记忆键（全局一条，不按仓库分）。 */
export const GH_TAB_KEY = "pi.ghpTab";

/** 脏值 / 没存过一律回落 `pulls`：新用户第一眼看到的仍是 PR 列表。 */
export function tabFromStored(value: string | null): GhTab {
  return value === "issues" ? "issues" : "pulls";
}

/**
 * 链接卡的缓存键：PR 与 issue 共用一套编号，同号必须分开存，否则 PR #12 的标题会贴到 issue #12 上。
 * 仓库名不分大小写，键里统一小写。
 */
export function cardCacheKey(kind: "pull" | "issue", repo: string, number: number): string {
  return `${kind}:${(repo ?? "").toLowerCase()}#${number}`;
}

/** 卡片与列表上最多露几个标签，余下压成 `+N`。 */
export function issueLabelsShown(labels: IssueLabel[], max = 2): { shown: IssueLabel[]; more: number } {
  const all = Array.isArray(labels) ? labels.filter((l) => l && l.name) : [];
  return { shown: all.slice(0, Math.max(0, max)), more: Math.max(0, all.length - max) };
}

/**
 * 标签底色上该用什么色的字：GitHub 的标签色浅色居多，白字在 `#d4c5f9` 上读不出来。
 * 不是按亮度一刀切 —— 中亮度的 `#d876e3` 亮度 0.33，白字只有 2.5:1、黑字 5.6:1；
 * 所以直接比两个候选各自的对比度，取高的那个。颜色不认识时交给主题的 `--text`。
 */
export function labelInk(color: string): string {
  const hex = String(color ?? "").replace(/^#/, "");
  // 认不出的颜色交给主题的 `--text`（`luminance` 只吃六位十六进制，先自己把关）。
  if (!/^[0-9a-f]{6}$/i.test(hex)) return "var(--text)";
  const bg = luminance(hex);
  const ratio = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  return ratio(bg, luminance("1f2328")) >= ratio(bg, luminance("f0f3f6")) ? "#1f2328" : "#f0f3f6";
}

/**
 * 「交给 agent 读这条 issue」那句话。只带 URL 与一句指令：
 * 标题会过期、正文贴进来是旧快照且吃上下文 —— agent 自己用 `gh` 读到的才是最新。
 */
/** GitHub 地址拼法只留一份：面板外链、企业版域名要换的时候改这里。 */
export function ghRepoUrl(repo: string): string {
  return `https://github.com/${repo}`;
}
export function ghPullUrl(repo: string, number: number): string {
  return `${ghRepoUrl(repo)}/pull/${number}`;
}
export function ghIssueUrl(repo: string, number: number): string {
  return `${ghRepoUrl(repo)}/issues/${number}`;
}
export function ghListUrl(repo: string, tab: GhTab): string {
  return `${ghRepoUrl(repo)}/${tab === "issues" ? "issues" : "pulls"}`;
}

export function issuePrompt(url: string): string {
  return tr("读一下 {p1}，先看正文与评论，给我要点、影响面与打算怎么改，我确认后再动手。", { p1: url });
}

/** 面板要认的那些 GitHub 链接。与桥的 `seenLinks()` 同一条正则口径。 */
export type GhLinkKind = "pull" | "issue" | "commit";

export interface GhLink {
  kind: GhLinkKind;
  repo: string;
  /** pull / issue 的号；commit 是 sha。 */
  id: string;
  url: string;
  /**
   * 号是从正文里**猜**出来的（`PR #669` 这种只有号、没有链接的转述）：仓库靠本会话补全，
   * 号是不是 PR 也要桥确认过才留卡。见 `ghBareRefs()`。
   */
  weak?: boolean;
}

const LINK_RE = /https?:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/(pull|issues|commit)\/([\w-]+)/g;

/**
 * URL 里的路名 → 我们的 kind（`issues` 要单数化）。写成表，别写嵌套三元 —— 桥的 `seenLinks()`
 * （`bridge/src/github.ts`）是同一张表，改一边就得改另一边。
 */
const LINK_KIND: Record<string, GhLinkKind> = { pull: "pull", issues: "issue", commit: "commit" };

/**
 * 「PR #669」「PR：**#669**」「pull #669」里那个号。号后面只允许句尾标点 / 收尾加粗之类的
 * 非字母数字字符，避开 `#669abc` 这种。`i` 是为了 `pr #12` 这种小写写法。
 */
const REF_RE = /(?:\bPR\b|\bpull\b)\s*[:：]?\s*(?:\*\*|__|`)?\s*#(\d{1,7})(?![\w-])/gi;

/**
 * 从一段文本里认出 GitHub 链接（工具卡 `<pre>` 里的裸 URL、AI 正文、用户自己敲的话）。
 * 同一 URL 只算一次，顺序按第一次出现。句尾标点不进来：`id` 只认 `[\w-]`。
 */
export function ghLinksIn(text: string): GhLink[] {
  const out: GhLink[] = [];
  const seen = new Set<string>();
  for (const m of (text ?? "").matchAll(LINK_RE)) {
    const [, owner, repo, kind, id] = m;
    const url = `https://github.com/${owner}/${repo}/${kind}/${id}`;
    if (seen.has(url)) continue;
    seen.add(url);
    out.push({ kind: LINK_KIND[kind] ?? "commit", repo: `${owner}/${repo}`, id, url });
  }
  return out;
}

/**
 * 正文里「只写了号」的 PR 转述：`PR #669`、`PR：**#669**`、`pull #669`、`PR#669`。
 *
 * 号前**必须**有 PR / pull 字样 —— 本仓库的 issue 与 PR 共用一套编号，裸 `#669` 画成 PR 卡
 * 会把 issue 说成 PR（D399 记过同类错数据）。所以「已开 #669」这种写法故意不认。
 *
 * `repo` 是**本会话仓库**（卡片那边问 `githubSessionRepo()`）。还没问回来时传空串：
 * 号照样给，卡片先只有号，判据到了再补仓库。
 */
export function ghBareRefs(text: string, repo: string): GhLink[] {
  const out: GhLink[] = [];
  const seen = new Set<string>();
  for (const m of (text ?? "").matchAll(REF_RE)) {
    const id = m[1];
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      kind: "pull",
      repo,
      id,
      url: repo ? `https://github.com/${repo}/pull/${id}` : "",
      weak: true,
    });
  }
  return out;
}

/**
 * 一段文本该挂哪几张卡：先 URL（有依据），再只有号的猜测（`weak`），同号去重、按 `max` 截断。
 *
 * 去重按 `仓库 + 号`：GitHub 的 issue 与 PR 共用一套编号（`/issues/12` 也可能是只 PR），
 * 所以 `/issues/12/` 与猜测的 `PR #12` 指向同一个对象，只能画一次。
 * 不同仓库的同号 URL 各自保留（D399：跨仓的同号 PR 是两件事）。
 * **但裸号猜测不再跨仓补一张**：同一条文本里已经出现了同号的 PR URL（哪怕是别的仓，例如
 * `[PR #11572](前台仓/pull/11572)`），裸号视为在复述那个 URL；再拿会话仓库去猜会多画一张
 * 会话仓同号的另一个 PR（用户实测把 API 仓 968 天前的老 PR 当前台 PR 报了出来）。
 * 猜测卡在仓库还没问回来（`repo` 空）时排不进去重，交给卡片层在判据到达后再比一次。
 */
export function ghCardLinks(text: string, repo: string, max: number, bare = true): GhLink[] {
  const links = ghLinksIn(text);
  // 号在 issue / PR 之间是共用的，键里不带 kind：同号只有一个对象。
  const seen = new Set(links.map((l) => `${l.repo.toLowerCase()}#${l.id}`));
  const linkedPullIds = new Set(links.filter((l) => l.kind === "pull").map((l) => l.id));
  const out: GhLink[] = [...links];
  // `bare: false`：只要 URL。裸号是「拿本会话仓库去猜」，没有会话仓库的页面（内网通）猜不了、
  // 也不该猜 —— 猜错就把 issue 说成了 PR。
  if (bare) {
    for (const ref of ghBareRefs(text, repo)) {
      if (repo && seen.has(`${repo.toLowerCase()}#${ref.id}`)) continue;
      // 正文已有同号 PR URL（任意仓库）：裸号是在回指那条链接，不许再猜会话仓库的同号 PR。
      if (linkedPullIds.has(ref.id)) continue;
      out.push(ref);
    }
  }
  return out.slice(0, max);
}

/**
 * 相对时间的**数值部分**：面板与卡片都拿它，再各自 `tr()` 成一句话。
 * 这里不返回成品句子 —— 界面文案必须过 `tr()`，一个纯函数不该带回中文。
 */
export function ghAge(iso: string, now = Date.now()): { unit: "now" | "min" | "hour" | "day"; n: number } | null {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  const mins = Math.max(0, Math.round((now - t) / 60000));
  if (mins < 1) return { unit: "now", n: 0 };
  if (mins < 60) return { unit: "min", n: mins };
  const hours = Math.round(mins / 60);
  if (hours < 24) return { unit: "hour", n: hours };
  return { unit: "day", n: Math.round(hours / 24) };
}

/**
 * 相对时间那句话。放在这里而不是两个调用点各写一份：面板与链接卡用的是同一批数字，
 * 文案也该是同一条（评审时被点出来过）。
 */
export function ghAgeText(age: { unit: "now" | "min" | "hour" | "day"; n: number }): string {
  if (age.unit === "now") return tr("刚刚");
  if (age.unit === "min") return tr("{p1} 分钟前", { p1: age.n });
  if (age.unit === "hour") return tr("{p1} 小时前", { p1: age.n });
  return tr("{p1} 天前", { p1: age.n });
}

/** 「N 条评论」：卡片、列表行与详情署名行三处用同一句话，别让单位词两边各写一半。 */
export function commentCountText(n: number): string {
  return tr("{p1} 条评论", { p1: String(n) });
}

/**
 * issue 的一行小字：`作者 · N 条评论 · 3 小时前`。
 * 卡片与面板列表共用它 —— 同一个 issue 在两处显示的格式必须一样。
 */
export function issueMetaLine(it: Pick<IssueRow, "author" | "comments" | "updatedAt">): string {
  const age = ghAge(it.updatedAt);
  return [it.author || "—", it.comments ? commentCountText(it.comments) : "", age ? ghAgeText(age) : ""]
    .filter(Boolean)
    .join(" · ");
}

/** `+128 −42`；两个都是 0 时给空串（草稿 PR 常常还没有差异）。 */ export function ghChurn(
  additions: number,
  deletions: number,
): string {
  if (!additions && !deletions) return "";
  return `+${additions} −${deletions}`;
}

/**
 * 把 `githubApi.state()` 的解析结果拆成「人选的号」与「实际用的号」（PR #700）。
 *
 * `state.session` 是**解析结果**（会话 → 工作区 → 全局 → gh active），不是「人在会话里选的那个」：
 * 拿它当选项值，跟随工作区时下拉会永远停在具体账号上，选「跟随工作区」看起来没生效。
 * 只有 `source === "session"` 才算显式选过。
 */
export function ghAccountPair(session: { login: string; source: GhSessionAccount["source"] } | null): {
  /** 下拉该选哪项：空串 = 跟随工作区。 */
  account: string;
  /** 实际按谁在查：跟随工作区时也非空，只用来把号写给人看。 */
  accountUsed: string;
} {
  const login = String(session?.login ?? "");
  return { account: session?.source === "session" ? login : "", accountUsed: login };
}

/** 评审钮被禁用的理由码（界面负责翻译成人话，纯函数不带中文）。 */
export type ReviewBlock = "" | "foreign";

export interface ReviewAffordance {
  /** 画不画这颗钮。 */
  show: boolean;
  disabled: boolean;
  /** 为什么禁用：`foreign` = 这张卡属于别的仓库。 */
  reason: ReviewBlock;
}

/**
 * 链接卡上那颗「代码评审」钮该长什么样（#666）。
 *
 * 为什么需要判：评审是**在本会话目录**里跑的 —— 桥先 `gh pr view <号>` 再 fetch
 * `refs/pull/<号>/head`，拿别的仓库的卡去评，会静默评成本仓库同号的那一只（D399 记过同类错数据）。
 *
 * 三个分支：
 * - 不是 PR 卡 → 不画（issue 没东西可评，commit 这次不做入口）。
 * - 任一边的仓库名还空着（会话刚切、状态接口还没回）→ **先画成能点**：宁可点到后由桥拒（会说明理由），
 *   也不要让人看到一屏灰钮再齐刷刷变亮。
 * - 两边都有且不等 → 画但禁用，理由给 `foreign`。大小写不算差异（GitHub 的仓库名本来就不分大小写，
 *   而两个来源一个是链接原文、一个是 `gh` 归一过的）。
 */
export function reviewAffordance(opts: { kind: GhLinkKind; cardRepo: string; sessionRepo: string }): ReviewAffordance {
  if (opts.kind !== "pull") return { show: false, disabled: false, reason: "" };
  const card = (opts.cardRepo ?? "").trim().toLowerCase();
  const session = (opts.sessionRepo ?? "").trim().toLowerCase();
  if (!card || !session || card === session) return { show: true, disabled: false, reason: "" };
  return { show: true, disabled: true, reason: "foreign" };
}
