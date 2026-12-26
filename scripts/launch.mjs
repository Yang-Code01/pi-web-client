#!/usr/bin/env node
/**
 * `pi-web-client.exe`（launcher/launcher.cs）背后真正干活的那个文件，也能单独跑。
 *
 * 桥没在跑就在后台拉起 `scripts/start.mjs`，等它就绪，然后往 stdout 写两行：网址、状态目录。开窗口留给 exe：
 * 从这里 spawn 浏览器要么带 `windowsHide` 把窗口也藏了，要么违反 D387。
 *
 * 起之前先看要不要装依赖、要不要编译（刚 clone、刚 pull、改过源码），要就先做。进度也走 stdout，
 * 行首带 `@ `，exe 拿它当窗口里的状态文字。桥已经在跑时什么都不编：那归热部署管。
 *
 * 失败时原因写 stderr、退出码非 0，exe 拿它弹框。
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { bridgeEntry } from "./bridge-entry.mjs";
import { healthz, localBase, readHost, readPort, stateDir } from "./preflight.mjs";
import { staleDeps } from "./stale-deps.mjs";

const READY_MS = 60_000;
/** 进程里第一次 fetch 可能要 1.6 秒（有的机器装了安全软件），给短了会把在跑的服务认成没在跑。 */
const PROBE_MS = 5_000;
const LOG_TAIL_LINES = 15;
const PACKAGES = ["bridge", "peer", "web"];
/** 不算源码：依赖与产物。 */
const NOT_SOURCE = new Set(["node_modules", "dist", "dist.next", "dist.old", "tests"]);

const root = path.resolve(import.meta.dirname, "..");
const host = readHost();
const port = readPort();
const url = localBase(host, port);
const logFile = path.join(stateDir(), "launcher.log");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 壳先听端口、脑后就绪：只看端口会打开一张还连不上的页面。`brain` 是 null 说明还没起来；
 * 整个没有这个字段的是旧桥，答了就算好。 */
function ready(health) {
  const body = health?.body;
  return body?.ok === true && (!("brain" in body) || body.brain?.ready === true);
}

function fail(why) {
  let tail = "";
  try {
    const lines = fs.readFileSync(logFile, "utf8").trim().split(/\r?\n/);
    // 三个包并行编译，真正的报错常被别的包的输出压在下面：有报错行就只给报错行。
    const errors = lines.filter((l) => /\berror\b|^✗|\bERR!/i.test(l));
    tail = (errors.length ? errors.slice(0, LOG_TAIL_LINES) : lines.slice(-LOG_TAIL_LINES)).join("\n");
  } catch {
    /* 还没写出日志 */
  }
  console.error(`${why}\n\n${tail}\n\n日志：${logFile}`);
  process.exit(1);
}

/** 目录下有没有比 `since` 新的源码文件（pull 下来的、手改的都会更新 mtime）。 */
function hasNewer(dir, since) {
  return fs.readdirSync(dir, { withFileTypes: true }).some((e) => {
    if (NOT_SOURCE.has(e.name)) return false;
    const full = path.join(dir, e.name);
    return e.isDirectory() ? hasNewer(full, since) : fs.statSync(full).mtimeMs > since;
  });
}

function needsBuild() {
  const outputs = [bridgeEntry(root), path.join(root, "peer/dist/index.js"), path.join(root, "web/dist/index.html")];
  // build.mjs 全部编完才写它，所以它的时间就是「上次编好」的时间。
  const stamp = path.join(root, "bridge/dist/build-id.json");
  if (![...outputs, stamp].every((f) => fs.existsSync(f))) return true;
  const builtAt = fs.statSync(stamp).mtimeMs;
  return PACKAGES.some((pkg) => hasNewer(path.join(root, pkg), builtAt));
}

/** 跑一条命令，输出进日志；失败就报错退出。命令都是常量，`shell` 是为了 Windows 上的 npm.cmd。 */
async function runStep(what, note, command, log) {
  console.log(`@ 正在${what}（${note}）…`);
  const child = spawn(command, {
    cwd: root,
    env: { ...process.env, NO_COLOR: "1" },
    shell: true,
    stdio: ["ignore", log, log],
    windowsHide: true,
  });
  const code = await new Promise((done) => {
    child.on("error", () => done(-1));
    child.on("exit", done);
  });
  if (code !== 0) fail(`${what}失败（${command}，退出码 ${code}）。`);
}

async function prepare(log) {
  // 头一次要连 pi 本体和扩展一起备齐，走完整的 npm install；之后只补子包依赖，不动用户的全局目录。
  const firstTime = PACKAGES.some((pkg) => !fs.existsSync(path.join(root, pkg, "node_modules")));
  if (firstTime) await runStep("安装依赖", "第一次使用，可能要几分钟", "npm install", log);
  else if (PACKAGES.some((pkg) => staleDeps(root, pkg)))
    await runStep("更新依赖", "可能要一两分钟", "node scripts/bootstrap.mjs --deps-only", log);
  if (needsBuild()) await runStep("编译", "约一分钟", "node scripts/build.mjs", log);
  console.log("@ 正在启动服务…");
}

function startBridge(log) {
  const child = spawn(process.execPath, [path.join(root, "scripts", "start.mjs")], {
    cwd: root,
    detached: true,
    stdio: ["ignore", log, log],
    windowsHide: true,
  });
  child.unref();
  return child;
}

let health = await healthz(port, host, PROBE_MS);
if (health && health.body?.ok !== true) {
  console.error(`端口 ${port} 被别的程序占用了，服务起不来。\n\n换个端口：设环境变量 PI_WEB_PORT。`);
  process.exit(1);
}

let exited = null;
if (!health) {
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const log = fs.openSync(logFile, "w");
  await prepare(log);
  const child = startBridge(log);
  fs.closeSync(log);
  child.on("error", (err) => (exited = err.message));
  child.on("exit", (code) => (exited = `退出码 ${code}`));
}
const until = Date.now() + READY_MS;
while (!ready(health)) {
  if (exited !== null) fail(`服务没有起来（${exited}）。`);
  if (Date.now() > until) fail(`等了 ${READY_MS / 1000} 秒，服务还没就绪。`);
  await sleep(250);
  health = await healthz(port, host, PROBE_MS);
}

// 口令不在这里输出：exe 自己去状态目录读 passphrase.txt。
console.log(url);
console.log(stateDir());
