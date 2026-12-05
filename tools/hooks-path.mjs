#!/usr/bin/env node
/**
 * 让 husky 钩子在**每个 worktree** 里都真的跑（D539）。
 *
 *   node tools/hooks-path.mjs          修（幂等，改的是共享的 `core.hooksPath`）
 *   node tools/hooks-path.mjs --check  只检查：不是绝对路径的主检出 `.husky/_` 就退出 1
 *
 * 为什么要有它：`core.hooksPath` 现在写的是相对路径 `.husky/_`，git 在哪个检出里执行钩子，
 * 就按**那个检出**的根去解析它。主检出跑过 `npm install`（prepare → husky）才有 `.husky/_`；
 * `git worktree add` 出来的新检出只带版本库里跟过去的 `.husky/pre-commit`，没有 `.husky/_`，
 * 于是 git 静默认为「这个检出没有钩子」，pre-commit 里的 lint-staged 一次都不会跑。
 * 2026-12-05 main 的 CI 连红 4 次就是这么来的：`restart.mjs` 的 no-useless-assignment 从
 * 某个 worktree 里提交出来，本地钩子没拦，PR 红着又被合进 main。
 *
 * 修法：把 `core.hooksPath` 固定成**主检出** `<主检出>/.husky/_` 的绝对路径。它是共享配置，
 * 改一次所有检出（含以后新开的）都生效。husky 的 `h` 用 `$0` 反推 `<主检出>/.husky/pre-commit`
 * （那份内容是固定的 `npx lint-staged`），而钩子执行时的 cwd 仍是当前检出，所以 lint-staged
 * 盘的是当前检出自己的暂存文件。
 *
 * 局限：主检出被删/改名后这个绝对路径就失效，重新 `npm install` 再跑一次本脚本即可。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const checkOnly = process.argv.includes("--check");

function git(args, opts = {}) {
  return execFileSync("git", args, { encoding: "utf8", windowsHide: true, ...opts }).trim();
}

/** 主检出根：`--git-common-dir` 是共享的 `.git`，它的父目录就是主检出（裸仓库没有工作树，直接报错）。 */
function mainCheckout() {
  let common;
  try {
    common = git(["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  } catch {
    common = path.resolve(process.cwd(), git(["rev-parse", "--git-common-dir"]));
  }
  const root = path.dirname(common);
  if (path.basename(common) !== ".git") {
    throw new Error(`这不是一次常规检出（git-common-dir = ${common}），没有主检出可用`);
  }
  return root;
}

const samePath = (a, b) => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);

const root = mainCheckout();
const huskyDir = path.join(root, ".husky", "_");
const wanted = huskyDir.split(path.sep).join("/");

let current;
try {
  current = git(["config", "--get", "core.hooksPath"]);
} catch {
  current = "";
}

const already = current && path.isAbsolute(current) && samePath(path.resolve(current), huskyDir);
if (already) {
  console.log(`✓ core.hooksPath 已指向 ${wanted}`);
  process.exit(0);
}

if (checkOnly) {
  console.error(
    `✗ core.hooksPath = ${current || "（空）"}，不是主检出 .husky/_ 的绝对路径；` +
      `在 worktree 里钩子会被静默跳过。跑一次：node tools/hooks-path.mjs`,
  );
  process.exit(1);
}

if (current && path.isAbsolute(current) && !samePath(path.resolve(current), huskyDir) && fs.existsSync(current)) {
  console.error(
    `✗ core.hooksPath 已经指向别处（${current}），不动它；确认那是你要的钩子目录后手工改：\n` +
      `  git config --local core.hooksPath "${wanted}"`,
  );
  process.exit(1);
}

if (!fs.existsSync(path.join(huskyDir, "pre-commit")) && !fs.existsSync(path.join(huskyDir, "h"))) {
  console.error(`✗ ${huskyDir} 还不存在。先在主检出跑一次 npm install（prepare 里的 husky 会生成它），再跑本脚本。`);
  process.exit(1);
}

git(["config", "--local", "core.hooksPath", wanted]);
console.log(`✓ core.hooksPath: ${current || "（空）"} → ${wanted}（共享配置，所有检出生效）`);
