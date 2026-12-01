#!/usr/bin/env node
/**
 * 顶层 e2e（issue #813 的验收缝）：**终端搬进壳**。
 *
 * 终端从脑挪到壳里之后，用户能感觉到的那几件事：
 *   1. 脑（通过壳）能开一个真 shell，敲进去的命令跑起来，输出回到脑；
 *   2. 换脑（热部署）不打断终端：新脑 term-list 还能看到它、term-history 拿得到历史输出；
 *   3. 换脑后写入照样到同一个终端，term-data 回到新脑（老脑收不到）；
 *   4. term-close 之后终端进程退出，壳把 term-exit 发给脑，list 变空。
 *
 * 真脑要用真 pi、真 state 目录，跑一遍太贵；这里只考「壳持有 Terminals」那一半。
 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const HOST = path.join(ROOT, "bridge", "dist", "host.js");
const BRAIN = path.join(import.meta.dirname, "fixtures", "fake-brain.mjs");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "pi-host-term-e2e-"));
const BRAINS = path.join(TMP, "brains");
fs.mkdirSync(BRAINS, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function killTree(pid) {
  if (!pid) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    return;
  }
  const kids = spawnSync("pgrep", ["-P", String(pid)], { encoding: "utf8" });
  for (const line of String(kids.stdout ?? "").split(/\s+/)) {
    if (line) killTree(Number(line));
  }
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    /* 已经没了 */
  }
}

async function freePort() {
  const srv = net.createServer();
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const port = srv.address().port;
  await new Promise((r) => srv.close(r));
  return port;
}

async function until(fn, what, ms = 20000) {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`超时：${what}`);
    await sleep(80);
  }
}

function readBrain(pid) {
  try {
    return JSON.parse(fs.readFileSync(path.join(BRAINS, `brain-${pid}.json`), "utf8"));
  } catch {
    return null;
  }
}

function latestStats() {
  try {
    const files = fs
      .readdirSync(BRAINS)
      .filter((f) => /^brain-\d+\.json$/.test(f))
      .map((f) => ({ f, t: fs.statSync(path.join(BRAINS, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t);
    if (!files.length) return null;
    return JSON.parse(fs.readFileSync(path.join(BRAINS, files[0].f), "utf8"));
  } catch {
    return null;
  }
}

async function brainOf(pid) {
  return until(() => (readBrain(pid)?.port ? readBrain(pid) : null), `假脑 ${pid} 的 stats`);
}

const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const logs = [];
const host = spawn(process.execPath, [HOST], {
  env: {
    ...process.env,
    PI_WEB_PORT: String(port),
    PI_HOST_BRAIN: BRAIN,
    PI_FAKE_BRAIN_OUT_DIR: BRAINS,
    PI_HOST_OBSERVE_MS: "800",
    PI_WEB_STATE: path.join(TMP, "state"),
    PI_WEB_OPEN: "0",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
host.stdout.on("data", (c) => logs.push(String(c)));
host.stderr.on("data", (c) => logs.push(String(c)));

const get = async (url) => {
  const res = await fetch(base + url);
  return { status: res.status, body: await res.json().catch(() => null) };
};
const brainGet = async (p, pid) => {
  const s = pid ? readBrain(pid) : latestStats();
  if (!s?.port) throw new Error("假脑还没报端口");
  const res = await fetch(`http://127.0.0.1:${s.port}${p}`);
  return res.json();
};

let exitCode = null;
host.on("exit", (code) => {
  exitCode = code ?? -1;
});

try {
  // 等脑接上（壳起来之前 fetch 会失败，until 的探针要自己吞掉连接错误）。
  await until(async () => {
    try {
      return (await get("/api/host/status")).body?.brain?.ready;
    } catch {
      return false;
    }
  }, "假脑就绪");
  let curPid = (await get("/api/host/status")).body.brain.pid;
  await brainOf(curPid);

  // 1. 脑让壳开一个终端，壳回报 opened。
  const marker = `hi-term-${Math.random().toString(36).slice(2, 10)}`;
  await brainGet("/term-open", curPid);
  const opened = await until(() => readBrain(curPid)?.termOpened, "壳回报 term-opened");
  assert.ok(opened.id, "term-opened 要带终端 id");
  assert.ok(opened.shell, "term-opened 要带 shell 名");

  // 2. 敲一行 echo，输出回到脑。
  await brainGet(`/term-input?id=${opened.id}&data=${encodeURIComponent(`echo ${marker}\r`)}`, curPid);
  await until(
    () => readBrain(curPid)?.termData?.some((d) => String(d).includes(marker)),
    `终端输出回显 ${marker}`,
  );

  // 3. 换脑：终端活在壳里，新脑 list 还能看到它、history 拿得到历史输出。
  const oldPid = curPid;
  await brainGet("/deploy?action=swap", oldPid);
  const nextBrain = await until(async () => {
    const b = (await get("/api/host/status")).body?.brain;
    return b?.ready && b.pid !== oldPid ? b : null;
  }, "新一代脑接管");
  curPid = nextBrain.pid;
  await brainOf(curPid);

  const listed = await until(() => {
    void brainGet("/term-list", curPid).catch(() => {});
    const s = readBrain(curPid);
    return s?.termListed?.items?.some((it) => it.id === opened.id) ? s.termListed : null;
  }, "新脑 term-list 还能看到换脑前开的终端");
  assert.ok(Array.isArray(listed.shells) && listed.shells.length > 0, "term-listed 要带 shells");

  await brainGet(`/term-history?id=${opened.id}`, curPid);
  const hist = await until(() => readBrain(curPid)?.termHistory, "新脑拿到 term-history");
  assert.ok(String(hist.data ?? "").includes(marker), "term-history 要含换脑前的输出");

  // 4. 换脑后写入：新脑能收到回显，老脑收不到新的 term-data。
  const afterSwap = `after-swap-${Math.random().toString(36).slice(2, 8)}`;
  await brainGet(`/term-input?id=${opened.id}&data=${encodeURIComponent(`echo ${afterSwap}\r`)}`, curPid);
  await until(
    () => readBrain(curPid)?.termData?.some((d) => String(d).includes(afterSwap)),
    `换脑后的输入回显 ${afterSwap}`,
  );
  // 老脑挂着的几秒里不该再收到 term-data（数据只发给当前脑）。
  await sleep(300);
  assert.ok(
    !readBrain(oldPid)?.termData?.some((d) => String(d).includes(afterSwap)),
    "换脑后的 term-data 不能发给老脑",
  );

  // 5. 关终端：进程退出，壳把 term-exit 发给当前脑，list 变空。
  await brainGet(`/term-close?id=${opened.id}`, curPid);
  await until(
    () => readBrain(curPid)?.termExits?.some((e) => e.id === opened.id),
    "壳把 term-exit 发给脑",
  );
  await until(async () => {
    void brainGet("/term-list", curPid).catch(() => {});
    const s = readBrain(curPid);
    return s?.termListed && !s.termListed.items.some((it) => it.id === opened.id) ? s.termListed : null;
  }, "关掉的终端从 list 里消失");

  console.log("host-term-e2e: ok");
} catch (err) {
  console.error(String(err?.stack ?? err));
  console.error(`--- host 日志 ---\n${logs.join("").slice(-4000)}`);
  console.error(`--- 假脑状态 ---\n${JSON.stringify(latestStats(), null, 2)}`);
  try {
    host.kill();
  } catch {
    /* ignore */
  }
  process.exitCode = 1;
} finally {
  if (exitCode === null) {
    killTree(host.pid);
    await Promise.race([new Promise((r) => host.once("exit", r)), sleep(5000)]);
  }
  try {
    fs.rmSync(TMP, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}
