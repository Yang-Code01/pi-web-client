#!/usr/bin/env node
/**
 * `pi-web-client.exe`（launcher/launcher.cs）背后真正干活的那个文件，也能单独跑。
 *
 * 桥没在跑就在后台拉起 `scripts/start.mjs`，等它就绪，然后把网址写到 stdout。开窗口留给 exe：
 * 从这里 spawn 浏览器要么带 `windowsHide` 把窗口也藏了，要么违反 D387。
 *
 * 后台启动没有控制台，桥首次打印的登录口令没人看得见：第一次开窗口（或带 `--passphrase`）时把它写在
 * stdout 第二行，由 exe 弹框。口令不拼进网址 —— 那会留在浏览器历史和进程命令行里。
 *
 * 失败时原因写 stderr、退出码非 0，exe 拿它弹框。
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { healthz, localBase, readHost, readPort, stateDir } from "./preflight.mjs";

const READY_MS = 60_000;
/** 进程里第一次 fetch 可能要 1.6 秒（有的机器装了安全软件），给短了会把在跑的服务认成没在跑。 */
const PROBE_MS = 5_000;
const LOG_TAIL_LINES = 15;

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
    tail = fs.readFileSync(logFile, "utf8").trim().split(/\r?\n/).slice(-LOG_TAIL_LINES).join("\n");
  } catch {
    /* 还没写出日志 */
  }
  console.error(`${why}\n\n${tail}\n\n日志：${logFile}`);
  process.exit(1);
}

function startBridge() {
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const log = fs.openSync(logFile, "w");
  const child = spawn(process.execPath, [path.join(root, "scripts", "start.mjs")], {
    cwd: root,
    detached: true,
    stdio: ["ignore", log, log],
    windowsHide: true,
  });
  fs.closeSync(log);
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
  const child = startBridge();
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

/** 要显示的口令；不用显示、或者明文文件没了（只剩 hash）就返回空串。 */
function passphraseToShow() {
  const marker = path.join(stateDir(), "launcher-passphrase-shown");
  const firstWindow = !process.argv.includes("--no-window") && !fs.existsSync(marker);
  if (!firstWindow && !process.argv.includes("--passphrase")) return "";
  try {
    const pass = fs.readFileSync(path.join(stateDir(), "passphrase.txt"), "utf8").trim();
    if (pass) fs.writeFileSync(marker, "");
    return pass;
  } catch {
    return "";
  }
}

console.log(url);
const passphrase = passphraseToShow();
if (passphrase) console.log(passphrase);
