#!/usr/bin/env node
/**
 * 一条命令开好可用的 worktree（D539 的「开」那一步）：建检出 + 跑 hooks-path + 连依赖 + 打印下一步。
 *
 *   node tools/worktree-add.mjs <branch> [--base <ref>] [--dir <路径>] [--no-deps]
 *   node tools/worktree-add.mjs --detach <ref> [--dir <路径>] [--no-deps]   只读评审用，不建分支
 *
 * 默认位置：<主检出父目录>/<仓库名>-wt/<branch>，即 F:/pi-web-client-wt/feat/xxx。
 * 建完自动做两件容易漏的事：
 * - `node tools/hooks-path.mjs`：让共享的 core.hooksPath 指向主检出 .husky/_（幂等，主检出装过依赖就必有）；
 * - 把 root / web / bridge / peer 四个 node_modules 用 junction（Windows）/ 符号链接连回主检出，
 *   省一次 20–40s 的 npm install（对齐 .pi/skills/pi-web-e2e-test/lib/worktree.mjs 的做法）。
 *
 * 为什么要有它：以前每次开 worktree 都得 `git worktree add` → 手工 `node tools/hooks-path.mjs` →
 * 手工连四个链接（或干脆忘了钩子，D539 那次 main 连红就是这么来的；又或者评审时把仓库
 * `git archive` 到 /tmp 重新装一遍依赖）。删除 worktree 仍走 `node tools/worktree-remove.mjs`。
 */
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const DEPS = ["node_modules", "web/node_modules", "bridge/node_modules", "peer/node_modules"];

function git(args, opts = {}) {
  return execFileSync("git", args, { encoding: "utf8", windowsHide: true, ...opts }).trim();
}

function fail(msg, code = 1) {
  console.error(`✗ ${msg}`);
  process.exit(code);
}

function mainCheckout() {
  let common;
  try {
    common = git(["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  } catch {
    common = path.resolve(process.cwd(), git(["rev-parse", "--git-common-dir"]));
  }
  if (path.basename(common) !== ".git") fail(`这不是一次常规检出（git-common-dir = ${common}），没有主检出可用`);
  return path.dirname(common);
}

/** 解析参数：<branch|ref>、--base、--dir、--detach、--no-deps。 */
function parseArgs(argv) {
  const opts = { detach: false, deps: true, base: "main", dir: null, positional: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--detach") opts.detach = true;
    else if (a === "--no-deps") opts.deps = false;
    else if (a === "--base" || a === "--dir") {
      const v = argv[++i];
      if (!v || v.startsWith("--")) fail(`${a} 后面要跟一个值`);
      if (a === "--base") opts.base = v;
      else opts.dir = v;
    } else if (a === "-h" || a === "--help") {
      console.log("用法: node tools/worktree-add.mjs <branch> [--base <ref>] [--dir <路径>] [--no-deps]");
      console.log("      node tools/worktree-add.mjs --detach <ref> [--dir <路径>] [--no-deps]");
      process.exit(0);
    } else if (a.startsWith("--")) fail(`不认识的参数 ${a}`);
    else opts.positional.push(a);
  }
  return opts;
}

function branchExists(branch) {
  const r = spawnSync("git", ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], { windowsHide: true });
  return r.status === 0;
}

/** 已登记的 worktree 里谁占着这个分支（`worktree list --porcelain` 的 branch 行）。 */
function branchCheckout(branch, main) {
  const list = git(["-C", main, "worktree", "list", "--porcelain"]).split(/\r?\n/);
  let dir = null;
  for (const line of list) {
    if (line.startsWith("worktree ")) dir = path.resolve(line.slice(9));
    else if (line === `branch refs/heads/${branch}` && dir) return dir;
  }
  return null;
}

const opts = parseArgs(process.argv.slice(2));
if (opts.positional.length === 0)
  fail("用法: node tools/worktree-add.mjs <branch> [--base <ref>] [--dir <路径>] [--no-deps]", 64);
if (opts.positional.length > 1) fail(`多余的参数：${opts.positional.slice(1).join(" ")}`);

const main = mainCheckout();
const repoName = path.basename(main);
const wtBase = path.join(path.dirname(main), `${repoName}-wt`);
const arg = opts.positional[0];

let dir;
let branch = null;
let existedBefore = false;
let gitArgs;
if (opts.detach) {
  let sha = arg;
  try {
    sha = git(["-C", main, "rev-parse", "--short", arg]);
  } catch {
    fail(`认不出要检出的 ref：${arg}`);
  }
  dir = path.resolve(opts.dir ?? path.join(wtBase, `detached-${sha}`));
  gitArgs = ["-C", main, "worktree", "add", "--detach", dir, arg];
} else {
  branch = arg;
  existedBefore = branchExists(branch);
  const occupied = branchCheckout(branch, main);
  if (occupied) fail(`分支 ${branch} 已经被 worktree 占用：${occupied}`);
  dir = path.resolve(opts.dir ?? path.join(wtBase, branch));
  gitArgs = existedBefore
    ? ["-C", main, "worktree", "add", dir, branch]
    : ["-C", main, "worktree", "add", dir, "-b", branch, opts.base];
}

if (fs.existsSync(dir)) fail(`目标目录已存在：${dir}`);

fs.mkdirSync(path.dirname(dir), { recursive: true });
const add = spawnSync("git", gitArgs, { encoding: "utf8", windowsHide: true });
if (add.status !== 0) {
  fail(`git worktree add 失败：\n${(add.stderr || add.stdout || "").trim()}`);
}

const linked = [];
const missing = [];
if (opts.deps) {
  for (const rel of DEPS) {
    const target = path.join(main, rel);
    const link = path.join(dir, rel);
    if (!fs.existsSync(target)) {
      missing.push(rel);
      continue;
    }
    if (fs.existsSync(link)) continue;
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");
    linked.push(rel);
  }
}

const hooks = spawnSync(process.execPath, [path.join(main, "tools", "hooks-path.mjs")], {
  encoding: "utf8",
  windowsHide: true,
});
const hooksLine = (hooks.stdout || hooks.stderr || "").trim().split(/\r?\n/).pop() || "";

const what = opts.detach ? `detached @ ${arg}` : existedBefore ? `${branch}（已有分支）` : `${branch} ← ${opts.base}`;
console.log(`✓ worktree: ${dir}（${what}）`);
if (!opts.deps) console.log("  依赖：跳过（--no-deps），需要时手工连 node_modules");
else if (linked.length > 0) console.log(`  依赖：连了 ${linked.join(", ")}（→ 主检出）`);
else console.log("  依赖：主检出已没有可连的 node_modules，按需 npm install");
if (missing.length > 0) console.log(`  注意：主检出缺少 ${missing.join(", ")}，先在主检出 npm install 再连`);
console.log(`  钩子：${hooks.status === 0 ? hooksLine : `⚠ ${hooksLine || "hooks-path 失败"}`}`);
console.log(`  cd ${dir}`);
