#!/usr/bin/env node
/**
 * 合并 PR 之前先把 CI 看一遍（D539）：**check-runs 全绿才合**，红着 / 没跑 / 还在跑就直接退出 1。
 *
 *   node tools/merge-pr.mjs             合当前分支的 PR
 *   node tools/merge-pr.mjs 916         合 #916
 *   node tools/merge-pr.mjs --dry-run   只核对检查，不合并（CI 没绿也退出 1）
 *   node tools/merge-pr.mjs --method squash
 *
 * 为什么不用 `gh pr merge`：`main` 的 ruleset 让它误判 mergeStateStatus 为 BLOCKED，而它**不会**替你
 * 核对检查（ruleset 没配 required status checks 时，红色 PR 也是 MERGEABLE）。2026-12-05 中午就是
 * 这样把两个 lint 红的 PR 合进了 main。#910 / #912 之后 main 连红 4 次。
 *
 * 核对两路：
 *   - check-runs（Actions 的 `checks` job 等）：全部 completed 且 conclusion ∈ {success, neutral, skipped}；
 *   - 老式 commit status：没有 status 时忽略，有就必须是 success。
 *
 * 用 PATH 上的 `gh`（Windows 是 `gh.exe`），不经过 pi-web-client 的 gh 壳 —— 那个壳要求「桥认识的会话」。
 * 账号经 `gh-env.mjs` 取工作区默认的那个，取不到才用 gh 的全局账号。
 */
import { spawnSync } from "node:child_process";
import { ghEnv } from "./gh-env.mjs";

const OK = new Set(["success", "neutral", "skipped"]);
const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const methodIdx = args.indexOf("--method");
const method = methodIdx >= 0 ? args[methodIdx + 1] : "merge";
const prArg = args.find((a, i) => /^\d+$/.test(a) && (methodIdx < 0 || i !== methodIdx + 1));

if (!["merge", "squash", "rebase"].includes(method)) {
  console.error(`✗ --method 只能是 merge / squash / rebase，收到 ${method}`);
  process.exit(64);
}

const env = await ghEnv();

function gh(argv, { allowFail = false } = {}) {
  const bin = process.platform === "win32" ? "gh.exe" : "gh";
  const r = spawnSync(bin, argv, { encoding: "utf8", windowsHide: true, env });
  if (r.error) throw new Error(`跑不起来 gh：${r.error.message}`);
  if (r.status !== 0 && !allowFail) {
    throw new Error(`gh ${argv.join(" ")} 失败（${r.status}）：${(r.stderr || r.stdout || "").trim()}`);
  }
  return r;
}

function repoSlug() {
  const r = spawnSync("git", ["remote", "get-url", "origin"], { encoding: "utf8", windowsHide: true });
  const url = (r.stdout || "").trim();
  const m = /github\.com[:/]+([^/]+)\/(.+?)(?:\.git)?$/.exec(url);
  if (!m) throw new Error(`认不出 origin 的仓库：${url || "（空）"}`);
  return `${m[1]}/${m[2]}`;
}

const repo = repoSlug();
let pr = prArg;
if (!pr) {
  const r = gh(["pr", "view", "--json", "number", "--jq", ".number"], { allowFail: true });
  pr = (r.stdout || "").trim();
  if (!pr) {
    console.error("✗ 当前分支没有 PR；给个号：node tools/merge-pr.mjs <PR 号>");
    process.exit(64);
  }
}

const pull = JSON.parse(gh(["api", `repos/${repo}/pulls/${pr}`]).stdout);
if (pull.merged) {
  console.log(`✓ #${pr} 已经合过了（${pull.merge_commit_sha?.slice(0, 8) ?? "?"}）`);
  process.exit(0);
}
const sha = pull.head.sha;
const base = pull.base.ref;

const runs =
  JSON.parse(gh(["api", `repos/${repo}/commits/${sha}/check-runs?per_page=100&filter=latest`]).stdout).check_runs ?? [];
const status = JSON.parse(gh(["api", `repos/${repo}/commits/${sha}/status`]).stdout);
const oldStatuses = status.statuses ?? [];

const bad = runs.filter((r) => r.status !== "completed" || !OK.has(r.conclusion));
const oldBad = oldStatuses.length > 0 && status.state !== "success";

console.log(`#${pr} → ${base}，HEAD ${sha.slice(0, 8)}，check-runs ${runs.length} 个`);
for (const r of runs) console.log(`  ${OK.has(r.conclusion) ? "✓" : "✗"} ${r.name}: ${r.conclusion ?? r.status}`);
for (const s of oldStatuses) console.log(`  ${s.state === "success" ? "✓" : "✗"} (status) ${s.context}: ${s.state}`);

if (runs.length === 0) {
  console.error("✗ 这个 HEAD 一个 check-run 都没有：CI 没跑（或还没排到）。先 push 触发，或等它跑完再来。");
  process.exit(1);
}
if (bad.length > 0 || oldBad) {
  console.error(`✗ 检查没全绿（${bad.length + (oldBad ? 1 : 0)} 项），不合并。红了就先修，别合进 main。`);
  process.exit(1);
}
if (dryRun) {
  console.log("✓ 检查全绿（--dry-run，未合并）");
  process.exit(0);
}

const merged = JSON.parse(
  gh(["api", "-X", "PUT", `repos/${repo}/pulls/${pr}/merge`, "-f", `merge_method=${method}`]).stdout,
);
if (!merged.merged) {
  console.error(`✗ 合并不被接收：${merged.message ?? JSON.stringify(merged)}`);
  process.exit(2);
}
console.log(`✓ #${pr} 已合并（${method}，${merged.sha?.slice(0, 8) ?? "?"}）`);
console.log(`  拉平本地 main：git fetch origin ${base} && git merge --ff-only origin/${base}`);
