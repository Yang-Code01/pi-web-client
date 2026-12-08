/**
 * 「这条分支的检出在哪」—— 自动评审的修复轮要在一份**真实的检出**里做（D462 第 16 / 20 条的补记）。
 *
 * 为什么需要它：D462 一开始把 `config.cwd` 当「会话 cwd」，隐含假设「会话就开在被修的那份检出里」。
 * 而本仓库的规矩是所有改动都在 worktree 里做（`AGENTS.md`），于是 agent 把提交落在 worktree、
 * 桥却在会话 cwd（主检出）上找 commit —— 闸门、轮次记账、推送三处一起错位。
 *
 * 这里的口径只有一句话：**要改哪条分支，就在检出了那条分支的目录里改**。已有那个检出就复用
 * （同一个分支不可能有两份检出，`git worktree` 自己也不允许），没有就按 AGENTS 的约定建一个
 * `../<主仓名>-wt/<分支>` —— 绝不碰主检出。
 *
 * 只认 `git worktree list --porcelain` 的输出（纯文本、没有本地化字段），解析单独留成纯函数
 * 给单测打：`bridge/tests/worktrees-unit.mjs`。
 */
import { execFileSync } from "node:child_process";
import { DEFAULT_LAYOUT_TEMPLATE, DEFAULT_REMOTE } from "./review-conv.ts";
import fs from "node:fs";
import path from "node:path";

export interface WorktreeEntry {
  /** 检出目录的绝对路径。 */
  path: string;
  /** 检出的是哪条分支；detached（`refs/pi-web/pr-N` 那种）是空串。 */
  branch: string;
}

/** `git worktree list --porcelain` 的一段一段 → 条目。 */
export function parseWorktreeList(text: string): WorktreeEntry[] {
  const out: WorktreeEntry[] = [];
  let current: WorktreeEntry | null = null;
  for (const raw of String(text ?? "").split("\n")) {
    const line = raw.trim();
    if (!line) {
      // 空行 = 一条记录结束（porcelain 就是这么分的）。
      if (current) out.push(current);
      current = null;
      continue;
    }
    if (line.startsWith("worktree ")) {
      if (current) out.push(current);
      current = { path: line.slice("worktree ".length).trim(), branch: "" };
      continue;
    }
    if (current && line.startsWith("branch ")) {
      // `branch refs/heads/feat/x` → `feat/x`
      const ref = line.slice("branch ".length).trim();
      current.branch = ref.replace(/^refs\/heads\//, "");
    }
  }
  if (current) out.push(current);
  return out;
}

/** 路径归一：macOS 的 /var → /private/var 这种软链会让「同一个目录」比成两个。 */
function realOr(p: string): string {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
}

function git(dir: string, args: string[], timeout = 20_000): string {
  return execFileSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout,
    windowsHide: true,
  }).trim();
}

function fail(code: string, message: string): never {
  throw Object.assign(new Error(message), { code });
}

/** 这个目录所在仓库的全部检出（主检出在前）。跑不动 git 抛 `not_git`。 */
export function listCheckouts(dir: string): WorktreeEntry[] {
  let text = "";
  try {
    text = git(dir, ["worktree", "list", "--porcelain"]);
  } catch {
    fail("not_git", `这个目录不是 git 仓库，没法找检出：${dir}`);
  }
  return parseWorktreeList(text);
}

/** 已经检出了 `branch` 的那个目录；没有返回空串。 */
export function findCheckout(dir: string, branch: string): string {
  const want = String(branch ?? "").trim();
  if (!want) return "";
  const hit = listCheckouts(dir).find((w) => w.branch === want);
  return hit ? realOr(hit.path) : "";
}

/**
 * 主检出的路径：从 `--git-common-dir` 反推（worktree 的 common dir 也指回它）。
 * 认不出就退回传入的目录本身。
 */
export function mainCheckoutOf(dir: string): string {
  try {
    const common = git(dir, ["rev-parse", "--git-common-dir"]);
    const abs = path.resolve(dir, common);
    return realOr(path.basename(abs) === ".git" ? path.dirname(abs) : abs);
  } catch {
    return path.resolve(dir);
  }
}

/**
 * 默认布局：与 AGENTS 的约定一致（`../<主仓名>-wt/<分支>`）。值住在 `review-conv.ts`（与面板的
 * placeholder 同一份），这里只是转出去给测试与老调用方用。
 */
export const DEFAULT_LAYOUT = DEFAULT_LAYOUT_TEMPLATE;

/**
 * 新建检出放哪。`layout` 是仓库约定里的模板（`AutoConventions.worktree`），认三个占位符：
 *   `{parent}` 主检出的上一级、`{repo}` 主仓目录名、`{branch}` 分支名
 * 相对模板以**主检出目录**为根（`../{repo}-wt/{branch}` 就是「在主检出旁边」，与 AGENTS 的约定同形），
 * 绝对路径原样用；留空 / 不含 `{branch}` 的模板退回 `DEFAULT_LAYOUT`，解析后落在主检出**里面**的
 * 直接报错（`layout_inside_repo`）。
 *
 * 以前这里只有 `../<repo>-wt/<branch>` 一份写死的布局（本仓库的 AGENTS 约定），别的项目用它
 * 就会在旁边凭空多出一个 `<repo>-wt/`：现在可以按仓库改。
 */
export function checkoutPathFor(dir: string, branch: string, layout?: string): string {
  const root = mainCheckoutOf(dir);
  const parent = path.dirname(root);
  const repo = path.basename(root);
  const want = String(branch ?? "").trim();
  const tpl = String(layout ?? "").trim();
  const use = tpl.includes("{branch}") ? tpl : DEFAULT_LAYOUT;
  const out = use.split("{parent}").join(parent).split("{repo}").join(repo).split("{branch}").join(want);
  const abs = path.resolve(root, out);
  // 落在主检出**里面**的模板（`{branch}`、`worktrees/{branch}`）：`git worktree add` 会成功，但那份
  // 检出的全部文件在主检出的 `git status` 里是未跟踪文件 —— 后面的 diff / 构建 / 清理会把它当成本仓
  // 内容。直接报错（不静默退回默认：用户以为换过位置了）。
  const rel = path.relative(root, abs);
  // `..` 要按**整段**比：`rel.startsWith("..")` 会把主检出里名叫 `..cache` 的目录也算成「在外面」。
  const outside = rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
  if (!outside) {
    fail("layout_inside_repo", `布局模板不能把检出建在主检出里面（${abs}）：模板里写个 .. 或 {parent} 换到外面去`);
  }
  return abs;
}

function hasLocalBranch(dir: string, branch: string): boolean {
  try {
    git(dir, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]);
    return true;
  } catch {
    return false;
  }
}

export interface Checkout {
  /** 那条分支的检出目录（绝对路径）。 */
  path: string;
  /** 这次是不是新建的（页面/日志要说清「我建了一份 worktree」）。 */
  created: boolean;
}

export interface CheckoutOpts {
  /** 新建检出的布局模板（`AutoConventions.worktree`）；留空 = `DEFAULT_LAYOUT`。 */
  layout?: string;
  /** 拉分支时用哪个远端；留空 = `DEFAULT_REMOTE`（与提示词里那句 push 同一个值）。 */
  remote?: string;
}

/**
 * 保证「检出了 `branch` 的目录」存在：已有就复用，没有就建一份。
 *
 * 建之前先确认分支在本地：`git worktree add` 只认本地 ref，而 PR 的 head 分支不一定在这台机器上
 * 检过（别人推的、或刚 fetch 过没建 ref 的）。拉不到就抛 `branch_missing`，别在本地凭空造一条。
 */
export function ensureCheckout(dir: string, branch: string, opts: CheckoutOpts = {}): Checkout {
  const want = String(branch ?? "").trim();
  if (!want) fail("bad_branch", "没有分支名：不知道该在哪份检出里改");
  const remote = String(opts.remote ?? "").trim() || DEFAULT_REMOTE;
  const existing = findCheckout(dir, want);
  if (existing) return { path: existing, created: false };

  if (!hasLocalBranch(dir, want)) {
    try {
      git(dir, ["fetch", remote, `refs/heads/${want}:refs/heads/${want}`], 120_000);
    } catch {
      fail("branch_missing", `本地没有分支 ${want}，也从 ${remote} 拉不下来：先 \`git fetch ${remote} ${want}\` 再试`);
    }
  }

  const target = checkoutPathFor(dir, want, opts.layout);
  if (fs.existsSync(target)) {
    fail("checkout_busy", `${target} 已经有东西了，但它检出的不是 ${want}；先把它挪走或用 \`git worktree list\` 看看`);
  }
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
  } catch {
    /* 建不出来就让 git 报那句更具体的 */
  }
  try {
    git(dir, ["worktree", "add", target, want], 120_000);
  } catch (err) {
    fail(
      "worktree_failed",
      `建不出 ${want} 的检出（${target}）：${String((err as Error)?.message ?? err).slice(0, 300)}`,
    );
  }
  return { path: realOr(target), created: true };
}

/** 名册用的一份检出（页面只要路径与分支）：不是仓库就当没有，抛错交给调用方太吵。 */
export function checkoutRows(dir: string): { path: string; branch: string }[] {
  try {
    return listCheckouts(dir).map((c) => ({ path: c.path, branch: c.branch }));
  } catch {
    return [];
  }
}
