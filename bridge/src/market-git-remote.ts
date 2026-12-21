/**
 * 局域网市场 · git 技能分发的 git CLI 封装（clone / fetch / 检出 / push / 本地缓存）。
 *
 * 令牌不进 URL、不进命令行参数：通过 GIT_CONFIG_COUNT 环境变量给这一次 git 加
 * `http.extraHeader=Authorization: Basic …`，错误文案再过 gitremote.ts 的 redactGitError。
 * 本机缓存是裸仓 `<state>/market-git/cache/<hash>.git`：全部载体不可达时还能重装旧 commit。
 */
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { redactGitError } from "./gitremote.ts";
import { giteaCurrentUser } from "./market-git-api.ts";
import { gitPublisherKey } from "./market-git.ts";
import type { MarketGitCarrier } from "./market-git-config.ts";
import { statePath } from "./paths.ts";

export interface GitAuth {
  token?: string;
  username?: string;
}

export interface GitRunResult {
  code: number;
  stdout: string;
  stderr: string;
}

const exec = promisify(execFile);

function authEnv(auth?: GitAuth): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GCM_INTERACTIVE: "never",
  };
  if (auth?.token) {
    const user = auth.username ?? "oauth2";
    const basic = Buffer.from(`${user}:${auth.token}`, "utf8").toString("base64");
    env.GIT_CONFIG_COUNT = "1";
    env.GIT_CONFIG_KEY_0 = "http.extraHeader";
    env.GIT_CONFIG_VALUE_0 = `Authorization: Basic ${basic}`;
  }
  return env;
}

export async function runGit(
  args: string[],
  opts: { cwd?: string; auth?: GitAuth; timeoutMs?: number } = {},
): Promise<GitRunResult> {
  try {
    const { stdout, stderr } = await exec("git", args, {
      cwd: opts.cwd,
      env: authEnv(opts.auth),
      timeout: opts.timeoutMs ?? 60_000,
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
      encoding: "utf8",
    });
    return { code: 0, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") };
  } catch (err) {
    const e = err as { code?: number; stdout?: unknown; stderr?: unknown; message?: unknown };
    const textOf = (v: unknown): string => (typeof v === "string" ? v : v instanceof Buffer ? v.toString("utf8") : "");
    return {
      code: typeof e.code === "number" && e.code > 0 ? e.code : 1,
      stdout: textOf(e.stdout),
      stderr: textOf(e.stderr) || textOf(e.message),
    };
  }
}

export interface GitRunBufferResult {
  code: number;
  stdout: Buffer;
  stderr: string;
}

/** 二进制安全的 git 调用（读取 blob 原字节时避免 UTF-8 解码损坏非文本文件）。 */
export async function runGitBuffer(
  args: string[],
  opts: { cwd?: string; auth?: GitAuth; timeoutMs?: number } = {},
): Promise<GitRunBufferResult> {
  try {
    const { stdout, stderr } = await exec("git", args, {
      cwd: opts.cwd,
      env: authEnv(opts.auth),
      timeout: opts.timeoutMs ?? 60_000,
      maxBuffer: 32 * 1024 * 1024,
      windowsHide: true,
      encoding: "buffer",
    });
    return {
      code: 0,
      stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout ?? ""),
      stderr: Buffer.isBuffer(stderr) ? stderr.toString("utf8") : String(stderr ?? ""),
    };
  } catch (err) {
    const e = err as { code?: number; stdout?: unknown; stderr?: unknown; message?: unknown };
    let stderr = "";
    if (Buffer.isBuffer(e.stderr)) stderr = e.stderr.toString("utf8");
    else if (typeof e.stderr === "string") stderr = e.stderr;
    else if (typeof e.message === "string") stderr = e.message;
    return {
      code: typeof e.code === "number" && e.code > 0 ? e.code : 1,
      stdout: Buffer.isBuffer(e.stdout) ? e.stdout : Buffer.alloc(0),
      stderr,
    };
  }
}

export function gitFailure(res: GitRunResult, fallback: string): string {
  const line = redactGitError(res.stderr) || redactGitError(res.stdout);
  return line || fallback;
}

/** token → Gitea 用户名 → Basic 头；用户名拿不到时退到 oauth2（权限错误留给 git / API 直说）。 */
export async function gitAuthFor(
  carrier: MarketGitCarrier,
  token: string,
  users?: Map<string, string>,
): Promise<GitAuth> {
  let username = users?.get(carrier.id) ?? "";
  if (!username) {
    try {
      username = (await giteaCurrentUser(carrier, token)).login;
    } catch {
      username = "oauth2";
    }
    if (username && users) users.set(carrier.id, username);
  }
  return { token, username: username || "oauth2" };
}

/** ancestor 是否是 descendant 的祖先；对象不全时返回 undefined（调用方再决定保守策略）。 */
export async function gitIsAncestor(
  cacheDir: string,
  ancestor: string,
  descendant: string,
): Promise<boolean | undefined> {
  if (!(await cacheHasCommit(cacheDir, ancestor)) || !(await cacheHasCommit(cacheDir, descendant))) return undefined;
  const res = await runGit(["-C", cacheDir, "merge-base", "--is-ancestor", ancestor, descendant]);
  if (res.code === 0) return true;
  if (res.code === 1) return false;
  return undefined;
}

export function cacheDirFor(publisher: string, id: string): string {
  const hash = (p: string): string => crypto.createHash("sha1").update(`${p}\u0000${id}`).digest("hex").slice(0, 20);
  const canon = hash(gitPublisherKey(publisher));
  const legacy = hash(publisher);
  const dir = statePath("market-git", "cache", `${canon}.git`);
  const old = statePath("market-git", "cache", `${legacy}.git`);
  // git:<org> 发布者过去按配置原样大小写（git:CAS3 / git:cas3）各建一份缓存；规范成小写后把旧目录迁过来。
  if (dir !== old && !fs.existsSync(dir) && fs.existsSync(old)) {
    try {
      fs.renameSync(old, dir);
    } catch {
      return old;
    }
  }
  return dir;
}

export async function cacheHasCommit(cacheDir: string, commit: string): Promise<boolean> {
  if (!commit || !fs.existsSync(path.join(cacheDir, "HEAD"))) return false;
  const res = await runGit(["-C", cacheDir, "cat-file", "-e", `${commit}^{commit}`]);
  return res.code === 0;
}

/** 把远端（主载体或任一 mirror）的同仓 refs 拉进裸仓，再核对目标 commit 在不在。 */
export async function fetchIntoCache(
  cacheDir: string,
  url: string,
  commit: string,
  auth?: GitAuth,
): Promise<{ ok: boolean; error?: string }> {
  fs.mkdirSync(path.dirname(cacheDir), { recursive: true });
  if (!fs.existsSync(path.join(cacheDir, "HEAD"))) {
    const init = await runGit(["init", "--bare", "-q", cacheDir]);
    if (init.code !== 0) return { ok: false, error: gitFailure(init, "初始化本地 git 缓存失败") };
  }
  const res = await runGit(
    ["-C", cacheDir, "fetch", "--quiet", "--force", url, "+refs/heads/*:refs/heads/*", "+refs/tags/*:refs/tags/*"],
    {
      auth,
      timeoutMs: 90_000,
    },
  );
  if (res.code !== 0) return { ok: false, error: gitFailure(res, `拉取 ${url} 失败`) };
  if (commit && !(await cacheHasCommit(cacheDir, commit))) {
    return { ok: false, error: `远端 ${url} 里没有 commit ${commit.slice(0, 12)}` };
  }
  return { ok: true };
}

function copyFilter(src: string, root: string): boolean {
  const rel = path.relative(root, src).split(path.sep).join("/");
  if (!rel) return true;
  if (rel === ".git" || rel === ".market-meta.json" || rel === "node_modules") return false;
  if (rel.includes("/.git/") || rel.startsWith(".git/")) return false;
  if (rel.includes("/node_modules/") || rel.startsWith("node_modules/")) return false;
  try {
    if (fs.lstatSync(src).isSymbolicLink()) return false;
  } catch {
    return false;
  }
  return true;
}

/** 把裸仓里某个 commit 的树写到目标目录（整目录替换；先落暂存再换，失败不碰旧目录）。 */
export async function materializeCommit(
  cacheDir: string,
  commit: string,
  targetDir: string,
): Promise<{ ok: boolean; error?: string }> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-market-git-"));
  let staged = "";
  try {
    const clone = await runGit(["clone", "--quiet", "--no-checkout", cacheDir, tmp]);
    if (clone.code !== 0) return { ok: false, error: gitFailure(clone, "从本地缓存建工作树失败") };
    const checkout = await runGit(["-C", tmp, "checkout", "--quiet", "--detach", commit]);
    if (checkout.code !== 0)
      return { ok: false, error: gitFailure(checkout, `检出 commit ${commit.slice(0, 12)} 失败`) };
    fs.rmSync(path.join(tmp, ".git"), { recursive: true, force: true });
    fs.mkdirSync(path.dirname(targetDir), { recursive: true });
    staged = `${targetDir}.new-${process.pid}-${Date.now()}`;
    const backup = `${targetDir}.old-${process.pid}-${Date.now()}`;
    fs.rmSync(staged, { recursive: true, force: true });
    fs.rmSync(backup, { recursive: true, force: true });
    fs.cpSync(tmp, staged, { recursive: true, filter: (src) => copyFilter(src, tmp) });
    let movedOld = false;
    try {
      if (fs.existsSync(targetDir)) {
        fs.renameSync(targetDir, backup);
        movedOld = true;
      }
      fs.renameSync(staged, targetDir);
    } catch (err) {
      if (movedOld) {
        try {
          fs.renameSync(backup, targetDir);
        } catch {
          /* 旧目录回滚失败时也保留 backup，不丢用户文件 */
        }
      }
      fs.rmSync(staged, { recursive: true, force: true });
      return { ok: false, error: `替换技能目录失败：${String((err as Error)?.message ?? err)}` };
    }
    if (movedOld) {
      try {
        fs.rmSync(backup, { recursive: true, force: true });
      } catch {
        /* 旧目录备份删不掉不影响新目录生效 */
      }
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String((err as Error)?.message ?? err) };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
    if (staged) fs.rmSync(staged, { recursive: true, force: true });
  }
}

/** 新仓 / 空仓的工作树：init 并切到指定分支。 */
export async function initWorkingTree(dir: string, branch: string): Promise<{ ok: boolean; error?: string }> {
  fs.mkdirSync(dir, { recursive: true });
  const init = await runGit(["init", "-q", dir]);
  if (init.code !== 0) return { ok: false, error: gitFailure(init, "初始化发布工作树失败") };
  const sym = await runGit(["-C", dir, "symbolic-ref", "HEAD", `refs/heads/${branch}`]);
  if (sym.code !== 0) return { ok: false, error: gitFailure(sym, "设置发布分支失败") };
  return { ok: true };
}

/** 已有仓库：clone 出默认分支的工作树。 */
export async function cloneWorkingTree(
  url: string,
  dir: string,
  branch: string,
  auth?: GitAuth,
): Promise<{ ok: boolean; error?: string }> {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  const res = await runGit(["clone", "--quiet", "--branch", branch, "--single-branch", url, dir], {
    auth,
    timeoutMs: 90_000,
  });
  if (res.code !== 0) return { ok: false, error: gitFailure(res, `克隆 ${url} 失败`) };
  const remote = await runGit(["-C", dir, "remote", "set-url", "origin", url]);
  if (remote.code !== 0) return { ok: false, error: gitFailure(remote, "设置 origin 失败") };
  return { ok: true };
}

/** 清掉工作树里除 .git 以外的文件，准备用本地技能目录整体覆盖再提交。 */
export function clearWorktree(dir: string): void {
  for (const name of fs.readdirSync(dir)) {
    if (name === ".git") continue;
    fs.rmSync(path.join(dir, name), { recursive: true, force: true });
  }
}

/** 把本地技能目录（不含 .git / .market-meta.json / node_modules / 符号链接）拷进工作树。 */
export function copySkillInto(sourceDir: string, targetDir: string): void {
  fs.cpSync(sourceDir, targetDir, { recursive: true, filter: (src) => copyFilter(src, sourceDir) });
}

export async function gitHasChanges(dir: string): Promise<boolean> {
  const add = await runGit(["-C", dir, "add", "-A"]);
  if (add.code !== 0) throw new Error(gitFailure(add, "git add 失败"));
  const diff = await runGit(["-C", dir, "diff", "--cached", "--quiet"]);
  return diff.code === 1;
}

export async function gitCommit(
  dir: string,
  message: string,
  author: { name: string; email: string },
): Promise<{ ok: boolean; error?: string; empty?: boolean }> {
  try {
    if (!(await gitHasChanges(dir))) return { ok: true, empty: true };
  } catch (err) {
    return { ok: false, error: String((err as Error)?.message ?? err) };
  }
  const res = await runGit([
    "-C",
    dir,
    "-c",
    `user.name=${author.name || "pi-web-client"}`,
    "-c",
    `user.email=${author.email || "pi-web-client@localhost"}`,
    "commit",
    "--quiet",
    "-m",
    message,
  ]);
  if (res.code !== 0) return { ok: false, error: gitFailure(res, "git commit 失败") };
  return { ok: true };
}

export async function gitHead(dir: string): Promise<string> {
  const res = await runGit(["-C", dir, "rev-parse", "HEAD"]);
  return res.code === 0 ? res.stdout.trim() : "";
}

export async function gitPushBranch(
  dir: string,
  url: string,
  branch: string,
  auth?: GitAuth,
): Promise<{ ok: boolean; error?: string }> {
  const res = await runGit(["-C", dir, "push", "--quiet", url, `HEAD:refs/heads/${branch}`], {
    auth,
    timeoutMs: 120_000,
  });
  if (res.code !== 0) return { ok: false, error: gitFailure(res, `推送到 ${url} 失败`) };
  return { ok: true };
}
