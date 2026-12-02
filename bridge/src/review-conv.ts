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
 * 每一项「留空」时真正用的默认值：**唯一真源**。提示词（`fixPrompt()`）、建检出（`worktrees.ts`）、
 * 面板的 placeholder 与说明句都从这里取 —— 面板再抄一遍的话，改桥端默认值之后面板会指着旧的那个，
 * 用户以为默认是 A、实际跑的是 B。
 */
export const DEFAULT_CHECK = "typecheck / 相关单测";
export const DEFAULT_REMOTE = "origin";
export const DEFAULT_LAYOUT_TEMPLATE = "../{repo}-wt/{branch}";

/**
 * 远端名里不许出现的字符：空格与引号、以及会在 shell / 参数里起作用的符号（`;` `&` `|` `$`
 * `` ` `` `>` `<` `(` `)` `\`）。`@`、`+`、`.`、`-`、`_`、`/`、中文都放行 —— 那些在 git 里本来
 * 就合法，把它们判成非法只会让人对着「不能带空格」的错误提示发懵。
 */
const REMOTE_BAD = /[\s"'`;&|<>()$\\]/;

/**
 * 这个远端名能不能用（空串 = 没填，算能用，走 `origin`）。
 *
 * 除了禁用字符，**还不许以 `-` 开头**：`git push --upload-pack=…` / `git ls-remote --heads --xxx`
 * 里那个位置会被当成选项而不是远端 —— 这就是把一个手滑的输入变成「换掉远端执行什么」的口子。
 */
export function remoteNameOk(v: unknown): boolean {
  const t = String(v ?? "").trim();
  if (!t) return true;
  return !REMOTE_BAD.test(t) && !t.startsWith("-");
}

/** 合并方式的口径：认不出就是 `merge`。 */
export function asMergeMethod(v: unknown): MergeMethod {
  return MERGE_METHODS.includes(v as MergeMethod) ? (v as MergeMethod) : "merge";
}

/**
 * 相对布局模板会不会落在主检出**里面**（`{branch}`、`a/{branch}`、`{parent}/{repo}/{branch}` 这种）。
 *
 * 落在里面就是 bug：`git worktree add <主检出>/xxx` 能成功，但那份检出的全部文件在主检出的
 * `git status` 里是未跟踪文件 —— 后续 diff / 构建 / 清理会把它当成本仓库的内容，也与
 * 「绝不碰主检出」那条约定相反。
 *
 * 只看模板本身（这是面板的判据；最后那一下精确判定由 `worktrees.ts` 在解析之后做），按段模拟：
 *   `{parent}` = 上一层、`{repo}` = 这个仓库的目录名（所以 `{parent}/{repo}` 又回到主检出本身）、
 *   `{branch}` 与其他段 = 普通的下一级目录、`..` 按通常语义。
 * 结束时栈里还剩 `..` 就是跑到主检出外面去了；绝对路径一律算外面。
 * **不能只看到 `{parent}` 就放行**：`{parent}/{repo}/{branch}` 展开后正好落在主检出里，
 * 面板放过去、桥在 `git worktree add` 前抛 `layout_inside_repo`，是两个说法。 */
export function layoutInsideRepo(tpl: unknown, root?: unknown): boolean {
  const t = String(tpl ?? "").trim();
  if (!t) return false;
  // 绝对路径：拿得到评审仓库目录就比前缀（分隔符两侧都归一，Windows 盘符不分大小写）；
  // 拿不到就说不准，交给 `worktrees.ts` 在解析之后判 —— 以前这里一律返回 false，
  // 于是「绝对路径指向主检出里面」在面板上看着没问题、点开始却整条启不来。
  if (t.startsWith("/") || /^[A-Za-z]:[\\/]/.test(t)) return absInsideRepo(t, String(root ?? ""));
  const stack: string[] = [];
  for (const seg of t.split(/[\\/]+/)) {
    if (!seg || seg === ".") continue;
    // `{parent}` 与 `..` 同义，**按它在模板里的位置生效**（`x/{parent}/y/{branch}` 是往上退一层，
    // 不是「在 x 下面建个叫 .. 的目录」）：只把它当 `..` 压栈的话，这种模板会判成在外面。
    if (seg === "{parent}" || seg === "..") {
      if (stack.length && stack[stack.length - 1] !== "..") stack.pop();
      else stack.push("..");
      continue;
    }
    // `{repo}` 就是主检出自己：前面刚退到上一层的话，这一步又踩回主检出的位置。
    if (seg === "{repo}" && stack[stack.length - 1] === "..") {
      stack.pop();
      continue;
    }
    stack.push(seg);
  }
  return !stack.includes("..");
}

/**
 * 绝对路径模板落在 `root` 里面吗。
 *
 * 先把两边的 `.` / `..` 段消解掉再比前缀：`/srv/app2/../app/{branch}` 展开后正落在 `/srv/app` 里、
 * `/srv/app/../other/{branch}` 反而在外面 —— 直接比字面前缀两边都会判反，而 `worktrees.ts` 那边
 * 用的是 `path.resolve`（会消解），于是面板与桥各说一套。模板里的 `{...}` 占位符照当普通段处理。
 */
function absInsideRepo(tpl: string, root: string): boolean {
  // 消解 `.` / `..` 段（盘符单独拎出来，POSIX 的 `head` 是空串）。
  const norm = (v: string): string => {
    const slashed = v.replace(/\\/g, "/");
    const head = /^[A-Za-z]:/.exec(slashed)?.[0] ?? "";
    const out: string[] = [];
    for (const seg of slashed.slice(head.length).split("/")) {
      if (!seg || seg === ".") continue;
      if (seg === "..") {
        if (out.length && out[out.length - 1] !== "..") out.pop();
        else out.push("..");
        continue;
      }
      out.push(seg);
    }
    return `${head}/${out.join("/")}`;
  };
  const r = norm(root);
  if (!r) return false;
  const drive = /^[A-Za-z]:/.test(r);
  const t = drive ? norm(tpl).toLowerCase() : norm(tpl);
  const rr = drive ? r.toLowerCase() : r;
  return t === rr || t.startsWith(`${rr}/`);
}

/** 布局模板能不能用：要含 `{branch}`，且不能落在主检出里面。 */
export function layoutOk(v: unknown, root?: unknown): boolean {
  const t = String(v ?? "").trim();
  if (!t) return true;
  return t.includes("{branch}") && !layoutInsideRepo(t, root);
}

/**
 * 「填了但不能用」的字段：空串 = 这一格没问题（没填也算没问题）。
 *
 * 面板拿它标红并挡住「开始」，桥拿 `normalizeConventions()` 兜底清洗 —— **两边用的是同一份规则**。
 */
export interface ConvProblems {
  /** `chars` = 远端名带禁用字符；`dash` = 以 `-` 开头（会被 git 当成选项）。 */
  remote: "" | "chars" | "dash";
  /** `no-branch` = 模板里没有 `{branch}`；`inside` = 会建在主检出里面。 */
  worktree: "" | "no-branch" | "inside";
}

export function convProblems(raw: unknown, root?: unknown): ConvProblems {
  const r = (raw ?? {}) as Record<string, unknown>;
  const remote = String(r.remote ?? "").trim();
  const worktree = String(r.worktree ?? "").trim();
  let worktreeProblem: ConvProblems["worktree"] = "";
  if (worktree && !worktree.includes("{branch}")) worktreeProblem = "no-branch";
  else if (worktree && layoutInsideRepo(worktree, root)) worktreeProblem = "inside";
  let remoteProblem: ConvProblems["remote"] = "";
  if (remote && remote.startsWith("-")) remoteProblem = "dash";
  else if (remote && !remoteNameOk(remote)) remoteProblem = "chars";
  return { remote: remoteProblem, worktree: worktreeProblem };
}

/**
 * 面板 / 盘上来的那半截约定 → 能直接拼进提示词与 git 命令的值。
 * 认不出的（老状态没有 `conv`、手改过的 json、`mergeMethod: "ff"`）一律退回默认，不抛；
 * 「填了但认不出」在面板上由 `convProblems()` 当场标出来，不是静默换掉的。
 */
export function normalizeConventions(raw: unknown): AutoConventions {
  const r = (raw ?? {}) as Record<string, unknown>;
  // 一行化：`check` 会原样拼进「必读」的提示词，值里带个换行就等于多插一条给 agent 的指令
  // （手改过的状态文件 / 别的调用方都可能带进来）。`<input>` 本身敲不进换行，所以这里不算改写用户输入。
  const text = (v: unknown): string =>
    String(v ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, CONV_MAX_LEN);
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
  return conv?.remote || DEFAULT_REMOTE;
}

/** `gh pr merge` 的那个参数（`--merge` / `--squash` / `--rebase`）。 */
export function convMergeFlag(conv: AutoConventions | undefined): string {
  return `--${conv?.mergeMethod || "merge"}`;
}
