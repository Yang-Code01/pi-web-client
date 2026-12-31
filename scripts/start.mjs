#!/usr/bin/env node
/**
 * `npm start` / `npm run start:nobuild` 真正起的那个文件。
 *
 * 有 `bridge/dist/host.js` 就走壳（#634：壳持有端口和会话管道，热部署只换脑），
 * 否则退回 `bridge/dist/index.js`。`PI_HOST_DISABLE=1` 是留给排错的逃生口。
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { bridgeEntry } from "./bridge-entry.mjs";
import { EXIT_OK, forceRequested, preflight } from "./preflight.mjs";

const root = path.resolve(import.meta.dirname, "..");
const entry = bridgeEntry(root);

if (!fs.existsSync(entry)) {
  console.error(`找不到 ${entry} —— 先在仓库根目录跑一次 npm run build`);
  process.exit(1);
}

/**
 * `--force` 是给启动前那次检查的，不是给桥的：桥不认识这个参数，转过去只会被当成未知项。
 */
function bridgeArgs() {
  return process.argv.slice(2).filter((a) => a !== "--force" && !a.startsWith("--force="));
}

// 起之前再查一次（D448）：`start:nobuild` 与直跑都不经过 `npm start` 链里的那一步。
// 跟链首那次不是原子的，只能把「检查完到 listen 之间被抢」的空窗缩小一点（真被抢了由壳的
// EADDRINUSE 兜底）。端口空着时这一步一声不响。这次**不提问**：链首已经问过用户了，编译
// 几秒之后再问第二遍是同一件事；只有带着 `--force` 才在第二次也动手，否则照非交互的处理
// （印证据、给出口、退出 2）。
let preflightCode;
try {
  preflightCode = await preflight({ force: forceRequested(), ask: false });
} catch (err) {
  // 直跑 `scripts/preflight.mjs` 的入口有 `.then(ok, err)` 兜底，这条路也得有：异常不代表端口
  // 空着，给一句人能读的话、按「失败」退出，别把整段堆栈糊在终端上。
  console.error(`[preflight] 检查端口时出错：${String(err?.message ?? err)}`);
  process.exit(1);
}
if (preflightCode !== EXIT_OK) process.exit(preflightCode);

/**
 * 数据盘没接上就当场说清楚、不往下起（D658）：不然壳起来了、脑却反复退出，一分半钟后才停。
 * 话术与判断在桥那边只有一份；还没编出这个文件的旧产物里也就没有搬过家的数据，直接跳过。
 */
async function storageProblem() {
  const file = path.join(root, "bridge", "dist", "storage", "missing.js");
  if (!fs.existsSync(file)) return "";
  try {
    return (await import(pathToFileURL(file).href)).missingText();
  } catch (err) {
    return `✗ ${String(err?.message ?? err)}`;
  }
}
const problem = await storageProblem();
if (problem) {
  console.error(problem);
  process.exit(1);
}

const child = spawn(process.execPath, [entry, ...bridgeArgs()], {
  cwd: root,
  stdio: "inherit",
  windowsHide: true,
});

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    try {
      child.kill(sig);
    } catch {
      /* 已经没了 */
    }
  });
}
child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
