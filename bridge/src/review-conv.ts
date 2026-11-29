/**
 * 「这个仓库的约定」（D462 的「仓库约定」补记）：检查命令 / 推送远端 / 合并方式 / 新建检出的布局。
 *
 * **一份规则、两个调用方**：桥拿 `normalizeConventions()` 决定真正拼进提示词与 git 命令的值，
 * 面板拿 `convProblems()` 决定哪一格标红、能不能点「开始」。两边的判定必须逐字一致 ——
 * 分成两份实现时（先是那样），加一种合并方式或改一次远端名的规则，漏改一边就会出现
 * 「面板说没问题、桥静默退回默认」：远端回到 origin、检出建到默认位置，用户看到什么就不算什么。
 * 所以这一层**不碰 fs / net / DOM**，页面直接引这一份（与 `review-verdicts.ts` 同一个路数）。
 */

export type MergeMethod = "merge" | "squash" | "rebase";

/** 合并方式的全部候选：两端的按钮与校验都从这里取，加一种只改这里 + `mergeMethodLabel()`。 */
export const MERGE_METHODS: readonly MergeMethod[] = ["merge", "squash", "rebase"];

/**
 * 约定每一项都能**留空 = 用默认那句**（`typecheck / 相关单测`、`origin`、merge commit、
 * `../<repo>-wt/<branch>`），所以不填跟以前一字不差；拼进提示词与 git 命令的判定在
 * `normalizeConventions()`。
 */
export interface AutoConventions {
  /** 改完跑什么检查；空 = 默认那句「与改动相关的检查（typecheck / 相关单测）」。 */
  check: string;
  /** 推到哪个远端；空 = `origin`。 */
  remote: string;
  /** 合并方式（`gh pr merge --<method>`）；认不出 = `merge`。 */
  mergeMethod: MergeMethod;
  /**
   * 新建检出的布局模板；空 = `../<repo>-wt/<branch>`。认 `{parent}`（主检出的上一级）、
   * `{repo}`（主仓目录名）、`{branch}` 三个占位符；不含 `{branch}` 或落在主检出**里面**的都退回默认。
   */
  worktree: string;
}

/** 约定每一格的长度上限：这几句会被拼进提示词，别让人把整段话塞进去。 */
export const CONV_MAX_LEN = 200;

/** 留空的约定（= 一切照旧）。 */
export const EMPTY_CONV: AutoConventions = { check: "", remote: "", mergeMethod: "merge", worktree: "" };

/**
 * 远端名里不许出现的字符：空格与引号、以及会在 shell / 参数里起作用的符号（`;` `&` `|` `$`
 * `` ` `` `>` `<` `(` `)` `\`）。`@`、`+`、`.`、`-`、`_`、`/`、中文都放行 —— 那些在 git 里本来
 * 就合法，把它们判成非法只会让人对着「不能带空格」的错误提示发懵。
 */
const REMOTE_BAD = /[\s"'`;&|<>()$\\]/;

/** 这个远端名能不能用（空串 = 没填，算能用，走 `origin`）。 */
export function remoteNameOk(v: unknown): boolean {
  const t = String(v ?? "").trim();
  return !t || !REMOTE_BAD.test(t);
}

/** 合并方式的口径：认不出就是 `merge`。 */
export function asMergeMethod(v: unknown): MergeMethod {
  return MERGE_METHODS.includes(v as MergeMethod) ? (v as MergeMethod) : "merge";
}

/**
 * 相对布局模板会不会落在主检出**里面**（`{branch}`、`a/{branch}`、`a/../{branch}` 这种）。
 *
 * 落在里面就是 bug：`git worktree add <主检出>/xxx` 能成功，但那份检出的全部文件在主检出的
 * `git status` 里是未跟踪文件 —— 后续 diff / 构建 / 清理会把它当成本仓库的内容，也与
 * 「绝不碰主检出」那条约定相反。
 *
 * 按段走（`a/../..` 这种也认得）：中途要过根（`..` 让深度变负）就是跑到外面去了；绝对路径与
 * `{parent}` 开头的一律算外面。只看模板本身，最后那一下精确判定由 `worktrees.ts` 在解析之后做。
 */
export function layoutInsideRepo(tpl: unknown): boolean {
  const t = String(tpl ?? "").trim();
  if (!t || t.includes("{parent}") || t.startsWith("/") || /^[A-Za-z]:[\\/]/.test(t)) return false;
  let depth = 0;
  for (const seg of t.split(/[\\/]+/)) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      depth -= 1;
      if (depth < 0) return false;
      continue;
    }
    depth += 1;
  }
  return depth >= 0;
}

/** 布局模板能不能用：要含 `{branch}`，且不能落在主检出里面。 */
export function layoutOk(v: unknown): boolean {
  const t = String(v ?? "").trim();
  if (!t) return true;
  return t.includes("{branch}") && !layoutInsideRepo(t);
}

/**
 * 「填了但不能用」的字段：空串 = 这一格没问题（没填也算没问题）。
 *
 * 面板拿它标红并挡住「开始」，桥拿 `normalizeConventions()` 兜底清洗 —— **两边用的是同一份规则**。
 */
export interface ConvProblems {
  /** `chars` = 远端名带禁用字符。 */
  remote: "" | "chars";
  /** `no-branch` = 模板里没有 `{branch}`；`inside` = 会建在主检出里面。 */
  worktree: "" | "no-branch" | "inside";
}

export function convProblems(raw: unknown): ConvProblems {
  const r = (raw ?? {}) as Record<string, unknown>;
  const remote = String(r.remote ?? "").trim();
  const worktree = String(r.worktree ?? "").trim();
  let worktreeProblem: ConvProblems["worktree"] = "";
  if (worktree && !worktree.includes("{branch}")) worktreeProblem = "no-branch";
  else if (worktree && layoutInsideRepo(worktree)) worktreeProblem = "inside";
  return { remote: remote && !remoteNameOk(remote) ? "chars" : "", worktree: worktreeProblem };
}

/**
 * 面板 / 盘上来的那半截约定 → 能直接拼进提示词与 git 命令的值。
 * 认不出的（老状态没有 `conv`、手改过的 json、`mergeMethod: "ff"`）一律退回默认，不抛；
 * 「填了但认不出」在面板上由 `convProblems()` 当场标出来，不是静默换掉的。
 */
export function normalizeConventions(raw: unknown): AutoConventions {
  const r = (raw ?? {}) as Record<string, unknown>;
  const text = (v: unknown): string => String(v ?? "").trim().slice(0, CONV_MAX_LEN);
  const remote = text(r.remote);
  const worktree = text(r.worktree);
  return {
    check: text(r.check),
    remote: remoteNameOk(remote) ? remote : "",
    mergeMethod: asMergeMethod(r.mergeMethod),
    worktree: layoutOk(worktree) ? worktree : "",
  };
}

/** 合并方式在面板上的叫法：自动合并那句与分段按钮共用这一份，免得同一项两种叫法。 */
export function mergeMethodLabel(m: MergeMethod): string {
  return m === "merge" ? "merge commit" : m;
}

/** push / `ls-remote` 用的远端名（约定留空就是 `origin`）。 */
export function convRemote(conv: AutoConventions | undefined): string {
  return conv?.remote || "origin";
}

/** `gh pr merge` 的那个参数（`--merge` / `--squash` / `--rebase`）。 */
export function convMergeFlag(conv: AutoConventions | undefined): string {
  return `--${conv?.mergeMethod || "merge"}`;
}
