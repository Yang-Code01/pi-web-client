#!/usr/bin/env node
/**
 * 把仓库里的 `bridge/ext/github-native-catalog.ts` 装到 pi 的用户级扩展目录。
 *
 * 为什么要装这一份：bridge 探测模型时用 `-e` 自己加载它（网页侧无需另装），但**独立 pi CLI
 * 不加载它** —— CLI 只认 pi 内置的 github-copilot 模型表 + 登录时落盘在 auth.json 里的
 * `availableModelIds`，上游上了新模型要等 pi 升级或重新刷新 token 才跟上。家目录里装一份，
 * CLI 与网页会话共用同一份联网目录（同一份 `cache/web-copilot-v2`）。
 *
 * 顺带清理历史遗留：家目录里如果还留着一份手写的旧版 `github-native-catalog.ts`，它在全量
 * 加载时后注册、会覆盖 bridge 自己的扩展（模型面板 27 → 23）。这里按内容哈希比对，不一致就
 * 先备份 `.bak-<时间戳>` 再覆盖。
 *
 *   npm run install-pi-ext            # 安装 / 对齐（幂等）
 *   node tools/install-pi-extension.mjs --check   # 只报告，不一致退出 1
 *   node tools/install-pi-extension.mjs --agent-dir <dir>  # 指定 pi 的 agent 目录
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE = path.join(REPO, "bridge", "ext", "github-native-catalog.ts");
const FILE_NAME = "github-native-catalog.ts";

function argValue(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function expandTilde(p) {
  if (p === "~") return os.homedir();
  if (p.startsWith("~/") || (process.platform === "win32" && p.startsWith("~\\"))) {
    return path.join(os.homedir(), p.slice(2));
  }
  return p;
}

/** 与 pi 自己的 `~/.pi/agent` 解析一致：`PI_CODING_AGENT_DIR`，否则 `~/.pi/agent`。 */
function agentDir() {
  const explicit = argValue("--agent-dir");
  const env = explicit ?? process.env.PI_CODING_AGENT_DIR;
  return path.resolve(env ? expandTilde(env) : path.join(os.homedir(), ".pi", "agent"));
}

function backupStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function uniqueBackup(target) {
  const base = `${target}.bak-${backupStamp()}`;
  let candidate = base;
  for (let n = 1; fs.existsSync(candidate); n += 1) candidate = `${base}-${n}`;
  return candidate;
}

const checkOnly = process.argv.includes("--check");
const source = fs.readFileSync(SOURCE, "utf8");
const target = path.join(agentDir(), "extensions", FILE_NAME);

const current = fs.existsSync(target) ? fs.readFileSync(target, "utf8") : null;

if (current === source) {
  console.log(`✓ 已是仓库版：${target}`);
  process.exit(0);
}

const state = current === null ? "缺失" : "与仓库版不一致（旧版或改过）";

if (checkOnly) {
  console.error(`✗ ${target}：${state}\n  跑一次：npm run install-pi-ext`);
  process.exit(1);
}

if (current !== null) {
  const backup = uniqueBackup(target);
  fs.copyFileSync(target, backup);
  console.log(`! 发现${state}，已备份到：${backup}`);
}

fs.mkdirSync(path.dirname(target), { recursive: true });
fs.writeFileSync(target, source);
console.log(`✓ 已安装：${target}`);
