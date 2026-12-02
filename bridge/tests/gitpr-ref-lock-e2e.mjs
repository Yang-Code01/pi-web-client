/**
 * 取 PR 提交时本地 ref 被别人抢了锁（自动评审第 2 轮实测倒过）：
 *
 *   取不到 PR #18091 的提交：直连：error: cannot lock ref 'refs/pi-web/pr-18091':
 *   is at 6d7439d… but expected 30bb20c…
 *
 * 同一仓库（含它的 worktree —— refs 共用）里有两个 `git fetch` 同时写 `refs/pi-web/pr-N`。
 * 这不是网络问题：本进程里要排队，别的进程抢了锁要等一下重取，而不是整次评审失败。
 *
 *   node --experimental-strip-types bridge/tests/gitpr-ref-lock-e2e.mjs
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fetchPullRequestRef, isRefLockRace } from "../src/gitpr.ts";

const git = (args, cwd) =>
  execFileSync("git", cwd ? ["-C", cwd, ...args] : args, { encoding: "utf8", windowsHide: true }).trim();
const NO_ROUTES = { proxies: () => [], discover: async () => [] };

const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pi-gitpr-lock-"));
const bare = path.join(workRoot, "origin.git");
const seed = path.join(workRoot, "seed");
git(["init", "-q", "--bare", bare]);
git(["clone", "-q", bare, seed]);
const commit = (msg) => {
  fs.writeFileSync(path.join(seed, "a.txt"), `${msg}\n`);
  git(["add", "-A"], seed);
  git(["-c", "user.email=a@b", "-c", "user.name=a", "commit", "-qm", msg], seed);
  return git(["rev-parse", "HEAD"], seed);
};
const first = commit("one");
git(["push", "-q", bare, "HEAD:refs/heads/main", "HEAD:refs/pull/7/head"], seed);

const repo = path.join(workRoot, "repo");
git(["clone", "-q", bare, repo]);
const wt = path.join(workRoot, "repo-wt");
git(["worktree", "add", "-q", "--detach", wt, "origin/main"], repo);

let failures = 0;
const check = async (name, fn) => {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (err) {
    failures += 1;
    console.error(`FAIL ${name}\n     ${err?.stack ?? err}`);
  }
};

try {
  await check("isRefLockRace 只认本 ref 的抢锁", async () => {
    const ref = "refs/pi-web/pr-18091";
    assert.ok(isRefLockRace(`直连：error: cannot lock ref '${ref}': is at 6d74 but expected 30bb`, ref));
    assert.ok(!isRefLockRace("直连：error: RPC failed; curl 56", ref));
    assert.ok(!isRefLockRace("error: cannot lock ref 'refs/pi-web/pr-1': is at a but expected b", ref));
  });

  await check("本 ref 的 .lock 被别的进程占着：等一下重取成功，而不是直接失败", async () => {
    const lock = path.join(repo, ".git", "refs", "pi-web", "pr-7.lock");
    fs.mkdirSync(path.dirname(lock), { recursive: true });
    fs.writeFileSync(lock, "");
    const timer = setTimeout(() => fs.rmSync(lock, { force: true }), 800);
    const logs = [];
    try {
      const ref = await fetchPullRequestRef(repo, 7, (l) => logs.push(l), NO_ROUTES);
      assert.equal(ref, "refs/pi-web/pr-7");
    } finally {
      clearTimeout(timer);
      fs.rmSync(lock, { force: true });
    }
    assert.equal(git(["rev-parse", "refs/pi-web/pr-7"], repo), first);
    assert.ok(
      logs.some((l) => l.includes("正被另一个 git 进程写")),
      `应当留下重取日志：\n${logs.join("\n")}`,
    );
    assert.ok(!logs.some((l) => l.startsWith("代理")), "抢锁不是网络问题，不该去换代理");
  });

  await check("同一仓库两个 worktree 同时取同一 PR（新提交）：两边都成功、ref 落在新提交上", async () => {
    const second = commit("two");
    git(["push", "-q", "--force", bare, "HEAD:refs/pull/7/head"], seed);
    const runs = [];
    for (let i = 0; i < 4; i += 1) runs.push(fetchPullRequestRef(i % 2 ? wt : repo, 7, undefined, NO_ROUTES));
    const refs = await Promise.all(runs);
    assert.deepEqual(refs, Array(4).fill("refs/pi-web/pr-7"));
    assert.equal(git(["rev-parse", "refs/pi-web/pr-7"], wt), second);
  });
} finally {
  fs.rmSync(workRoot, { recursive: true, force: true });
}

if (failures > 0) {
  console.error(`\n${failures} 项失败`);
  process.exit(1);
}
console.log("\n全部通过");
