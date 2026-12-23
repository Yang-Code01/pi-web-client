#!/usr/bin/env node
/**
 * 并行跑完根 `npm run typecheck` 的全部检查（原来 7 条串行命令，冷缓存约 40–47s；并起来约等于最慢那条）。
 *
 *   node tools/typecheck.mjs          跑全部
 *   node tools/typecheck.mjs --verbose 通过项也打印输出
 *
 * 七项彼此独立、只读：notices --check、check-spawn-hidden、bridge / peer / web 三个 `tsc --noEmit`、
 * size-budget、docs-check。它们全都跑完再汇总（— 一次看到所有问题，而不是改一个再等一轮）；
 * 失败项输出附在末尾按名字分组打印（超 120 行保留首 10 + 尾 110 行，中间省略），通过项只报耗时。
 * npm 子命令直接走 `node npm-cli.js`，绕不开也不依赖 shell（与 scripts/bootstrap.mjs 一致），所有子进程带 `windowsHide: true`。
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const verbose = process.argv.includes("--verbose");

const NPM_CLI = (() => {
  const fromEnv = process.env.npm_execpath;
  if (fromEnv && /npm-cli\.js$/i.test(fromEnv) && fs.existsSync(fromEnv)) return fromEnv;
  const guess = path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
  return fs.existsSync(guess) ? guess : null;
})();

function npmRun(prefix, script) {
  if (NPM_CLI) return { cmd: process.execPath, args: [NPM_CLI, "--prefix", prefix, "run", script], shell: false };
  if (process.platform === "win32") return { cmd: `npm --prefix ${prefix} run ${script}`, args: [], shell: true };
  return { cmd: "npm", args: ["--prefix", prefix, "run", script], shell: false };
}

const nodeScript = (rel, ...extra) => ({
  cmd: process.execPath,
  args: [path.join(ROOT, rel), ...extra],
  shell: false,
});

const tasks = [
  { name: "notices", ...nodeScript("tools/notices.mjs", "--check") },
  { name: "spawn-hidden", ...nodeScript("tools/check-spawn-hidden.mjs") },
  { name: "bridge typecheck", ...npmRun("bridge", "typecheck") },
  { name: "peer typecheck", ...npmRun("peer", "typecheck") },
  { name: "web typecheck", ...npmRun("web", "typecheck") },
  { name: "size-budget", ...nodeScript("tools/size-budget.mjs") },
  { name: "docs-check", ...nodeScript("tools/docs-check.mjs") },
];

function run(task) {
  const started = Date.now();
  return new Promise((resolve) => {
    let out = "";
    const child = spawn(task.cmd, task.args, {
      cwd: ROOT,
      shell: task.shell,
      windowsHide: true,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("error", (e) => {
      out += `\n${e.message}`;
      resolve({ task, ok: false, ms: Date.now() - started, out });
    });
    child.on("close", (code) => resolve({ task, ok: code === 0, ms: Date.now() - started, out }));
  });
}

const t0 = Date.now();
const results = await Promise.all(tasks.map(run));
const total = ((Date.now() - t0) / 1000).toFixed(1);

const fmt = (ms) => `${(ms / 1000).toFixed(1)}s`;
const failed = results.filter((r) => !r.ok);

for (const r of results) {
  const mark = r.ok ? "✓" : "✗";
  const sec = fmt(r.ms);
  console.log(`${mark} ${r.task.name}（${sec}）`);
  if (r.ok && verbose && r.out.trim()) console.log(r.out.trimEnd());
}

if (failed.length > 0) {
  for (const r of failed) {
    console.error(`\n── ✗ ${r.task.name}（${fmt(r.ms)}）──`);
    const lines = r.out.trimEnd().split(/\r?\n/);
    const tail =
      lines.length > 120 ? [...lines.slice(0, 10), `…（省略 ${lines.length - 120} 行）`, ...lines.slice(-110)] : lines;
    console.error(tail.join("\n"));
  }
  console.error(
    `\n✗ typecheck 有 ${failed.length} 项失败：${failed.map((r) => r.task.name).join("、")}（总耗时 ${total}s）`,
  );
  process.exit(1);
}

const slowest = [...results].sort((a, b) => b.ms - a.ms)[0];
console.log(
  `\n✓ typecheck 全部通过：${results.length} 项并行，总耗时 ${total}s（最慢 ${slowest.task.name} ${fmt(slowest.ms)}）`,
);
