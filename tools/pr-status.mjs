#!/usr/bin/env node
/**
 * 一次拿齐一个 PR 的状态：合并性 + 冲突 + review 结论 + 检查计数（不要连发 6 条 gh api）。
 *
 *   node tools/pr-status.mjs           当前分支的 PR
 *   node tools/pr-status.mjs 1113      指定 PR 号
 *   node tools/pr-status.mjs 1113 --json
 *
 * 为什么要它：查一个 PR 到底卡在哪，以前会依次 `git ls-remote refs/pull/N/*`、`gh api actions/runs`、
 * 再逐条 `commits/<sha>/check-runs` / `check-suites`，烧掉 25s+ 和好几个回合；更糟的是 PR 有冲突时
 * `mergeStateStatus=DIRTY`，GitHub 根本不会跑 CI，那些检查查询全部白问。
 *
 * 做法：一条 `gh pr view --json …`（GraphQL 一次带回 statusCheckRollup）；rollup 为空且 PR 不是
 * DIRTY 时才补查一次 check-runs（双保险，防 rollup 延迟）。`mergeStateStatus=DIRTY` 或
 * `mergeable=CONFLICTING` 直接在输出里标「先解冲突，CI 不会跑」，不查检查。
 *
 * 用 PATH 上的 `gh.exe`（与 tools/merge-pr.mjs 一致，不走桥的 gh 壳）。
 */
import { spawnSync } from "node:child_process";

const OK = new Set(["success", "neutral", "skipped"]);
const args = process.argv.slice(2);
const jsonOut = args.includes("--json");
const prArg = args.find((a) => /^\d+$/.test(a));

if (args.includes("-h") || args.includes("--help")) {
  console.log("用法: node tools/pr-status.mjs [PR 号] [--json]");
  process.exit(0);
}

function gh(argv, { allowFail = false } = {}) {
  const bin = process.platform === "win32" ? "gh.exe" : "gh";
  const r = spawnSync(bin, argv, { encoding: "utf8", windowsHide: true, timeout: 30_000 });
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

function fail(msg, code = 1) {
  console.error(`✗ ${msg}`);
  process.exit(code);
}

let pr = prArg;
if (!pr) {
  const r = gh(["pr", "view", "--json", "number", "--jq", ".number"], { allowFail: true });
  pr = (r.stdout || "").trim();
  if (!pr) fail("当前分支没有 PR；给个号：node tools/pr-status.mjs <PR 号>", 64);
}

let pull;
let repo;
try {
  repo = repoSlug();
  pull = JSON.parse(
    gh([
      "pr",
      "view",
      pr,
      "--json",
      "number,title,state,isDraft,mergeable,mergeStateStatus,reviewDecision,headRefName,headRefOid,baseRefName,url,statusCheckRollup",
    ]).stdout,
  );
} catch (e) {
  fail(e.message);
}

const conflict = pull.mergeStateStatus === "DIRTY" || pull.mergeable === "CONFLICTING";
const rollup = Array.isArray(pull.statusCheckRollup) ? pull.statusCheckRollup : [];

/** 把 rollup（CheckRun / StatusContext 混合）与 check-runs API 统一成 {name, state}。 */
function normRollup(items) {
  return items.map((it) => {
    if (it.__typename === "StatusContext" || it.context) {
      const st = String(it.state || "").toUpperCase();
      return {
        name: it.context || it.name || "status",
        state: st === "SUCCESS" ? "success" : st === "PENDING" || st === "EXPECTED" ? "pending" : "failure",
      };
    }
    const name = it.name || it.context || "check";
    const st = String(it.status || "").toUpperCase();
    if (st && st !== "COMPLETED") return { name, state: "pending" };
    const conc = String(it.conclusion || "").toLowerCase();
    return { name, state: OK.has(conc) ? "success" : conc === "" ? "pending" : "failure" };
  });
}

let checks = normRollup(rollup);
let extraFetched = false;
if (checks.length === 0 && !conflict && pull.headRefOid) {
  try {
    const api = gh(["api", `repos/${repo}/commits/${pull.headRefOid}/check-runs?per_page=100&filter=latest`]);
    const runs = (JSON.parse(api.stdout).check_runs ?? []).map((r) => ({
      name: r.name,
      state:
        r.status !== "completed" ? "pending" : OK.has(String(r.conclusion || "").toLowerCase()) ? "success" : "failure",
    }));
    checks = runs;
    extraFetched = true;
  } catch {
    // 补查失败不致命：rollup 空就是真没有检查。
  }
}

const counts = { total: checks.length, success: 0, failure: 0, pending: 0 };
for (const c of checks) counts[c.state]++;
const failures = checks.filter((c) => c.state === "failure").map((c) => c.name);
const pending = checks.filter((c) => c.state === "pending").map((c) => c.name);

const summary = {
  number: pull.number,
  title: pull.title,
  state: pull.state,
  isDraft: pull.isDraft,
  url: pull.url,
  headRefName: pull.headRefName,
  headRefOid: pull.headRefOid,
  baseRefName: pull.baseRefName,
  mergeable: pull.mergeable,
  mergeStateStatus: pull.mergeStateStatus,
  reviewDecision: pull.reviewDecision,
  conflict,
  checks: { ...counts, failures, pending, fromCheckRunsApi: extraFetched },
};

if (jsonOut) {
  console.log(JSON.stringify(summary, null, 2));
  process.exit(0);
}

const head = `#${pull.number} ${pull.headRefName} → ${pull.baseRefName} · ${pull.state}${pull.isDraft ? "（draft）" : ""}${
  pull.reviewDecision ? ` · review=${pull.reviewDecision}` : ""
}`;
console.log(head);
console.log(pull.url);
console.log(`mergeable=${pull.mergeable} mergeStateStatus=${pull.mergeStateStatus}`);
if (conflict) {
  console.log("⚠ 有冲突（DIRTY / CONFLICTING）：CI 根本不会跑，先解冲突再 push；解完再查一次，别再轮询检查");
}
if (counts.total === 0) {
  console.log(conflict ? "checks: 0（有冲突时不会产生检查）" : "checks: 0（还没有任何检查）");
} else {
  console.log(
    `checks: ${counts.total} 个 · success ${counts.success} / failure ${counts.failure} / pending ${counts.pending}`,
  );
}
if (failures.length > 0) console.log(`✗ 失败: ${failures.join(", ")}`);
if (pending.length > 0) console.log(`…pending: ${pending.join(", ")}`);
