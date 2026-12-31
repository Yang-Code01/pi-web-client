#!/usr/bin/env node
/**
 * 「存储位置」端到端（D658）：真壳 + 真脑 + 真内网通 + 假 pi，把一份状态目录搬到别处、搬回来。
 *
 * 单测（`storage-switch-unit.mjs`）考的是文件层；这里考的是「真的有一套进程开着这些目录」时：
 *   1. 联机复制时服务照常用；
 *   2. 切换：会话进程收掉、脑换一代、壳不动，期间页面问得到进度，别的接口明说稍后再来；
 *   3. 每个目录都真的切过去了 —— Windows 上只要脑或内网通还漏着一个句柄，这条就红；
 *   4. 切换后登录态还在（口令 / 密钥没搬）、历史绝对路径还读得到、新写的东西落在新位置；
 *   5. 切换中途被杀，下一个脑接着做完；
 *   6. 删旧数据只删旧的；搬回默认位置；
 *   7. 数据盘没接上时不假装「一切正常但数据全没了」，说清楚怎么办。
 *
 * 前置：`npm run build:bridge && npm run build:peer`。只碰临时目录与系统分配的端口。
 */
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { WebSocket } from "ws";
import { freePort } from "../../tools/free-port.mjs";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const HOST = path.join(ROOT, "bridge", "dist", "host.js");
const BRAIN = path.join(ROOT, "bridge", "dist", "index.js");
const PEER = path.join(ROOT, "peer", "dist", "index.js");
const FAKE_PI = path.join(import.meta.dirname, "fixtures", "fake-pi.mjs");
for (const file of [HOST, BRAIN, PEER]) if (!fs.existsSync(file)) throw new Error(`缺少 ${file} —— 先 npm run build`);

const TMP = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "pwc-move-")));
const STATE = path.join(TMP, "state");
const PEER_STATE = path.join(TMP, "peer");
const DISK = path.join(TMP, "disk");
const BASE = path.join(DISK, "pi-web-client");
const CWD = path.join(TMP, "work");
for (const dir of [DISK, CWD]) fs.mkdirSync(dir, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const step = (text) => console.log(`· ${text}`);

async function until(fn, what, ms = 40_000) {
  const t0 = Date.now();
  let last;
  for (;;) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (err) {
      last = err;
    }
    if (Date.now() - t0 > ms) throw new Error(`超时：${what}${last ? `（${last.message}）` : ""}`);
    await sleep(100);
  }
}

function killTree(pid) {
  if (!pid) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    return;
  }
  const kids = spawnSync("pgrep", ["-P", String(pid)], { encoding: "utf8" });
  for (const line of String(kids.stdout ?? "").split(/\s+/)) if (line) killTree(Number(line));
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    /* 已经没了 */
  }
}

const port = await freePort();
const peerPort = await freePort();
const base = `http://127.0.0.1:${port}`;
const env = {
  ...process.env,
  PI_WEB_PORT: String(port),
  PI_WEB_STATE: STATE,
  PI_AGENT_DIR: path.join(TMP, "agent"),
  PI_PEER_STATE: PEER_STATE,
  PI_PEER_PORT: String(peerPort),
  PI_PEER_BIND: "127.0.0.1",
  PI_PEER_GROUP: "239.255.42.98", // 别的组播组：不和这台机器上真的内网通互相发现
  PI_PEER_ANNOUNCE_PORT: String(await freePort()),
  PI_BIN: FAKE_PI,
  PI_WEB_OPEN: "0",
  PI_WEB_WHATS_NEW: "0",
};
delete env.PI_HOST_LINK;

const put = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const isLink = (p) => fs.lstatSync(p).isSymbolicLink();

let host = null;
let logs = [];
function startHost(extra = {}) {
  logs = [];
  const child = spawn(process.execPath, [HOST], { env: { ...env, ...extra }, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", (c) => logs.push(String(c)));
  child.stderr.on("data", (c) => logs.push(String(c)));
  child.on("exit", (code) => (child.code = code ?? -1));
  host = child;
  return child;
}
const health = async () => (await fetch(`${base}/healthz`)).json();
/** 平常的脑（不是搬家模式那个）就绪。 */
const ready = (not = 0) =>
  until(async () => {
    const h = await health();
    if (!h.brain?.ready || h.brain.pid === not) return null;
    const res = await fetch(`${base}/api/storage/progress`);
    return res.status === 401 ? h : null;
  }, "平常的脑就绪");

let cookie = "";
const api = async (p, body) => {
  const res = await fetch(base + p, {
    method: body === undefined ? "GET" : "POST",
    headers: { cookie, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const storage = async () => (await api("/api/storage")).body;
const phaseIs = (phase, what) =>
  until(async () => {
    const snap = await storage();
    if (snap?.failure) throw new Error(`${snap.failure.code} ${snap.failure.error}`);
    return snap?.phase === phase && !snap.measuring ? snap : null;
  }, what);

try {
  // 口令固定 test；顺便埋几份「搬之前就有」的数据
  execFileSync(process.execPath, [BRAIN, "--passphrase", "test"], { env, stdio: "ignore", timeout: 60_000 });
  const LEGACY = path.join(STATE, "uploads", "s1", "图 1.png"); // 历史会话里写死的就是这种绝对路径
  put(LEGACY, "png");
  put(path.join(STATE, "ctxlog", "ab", "one.jsonl"), "{}\n");
  put(path.join(PEER_STATE, "inbox", "收到的.zip"), "zip");
  put(path.join(STATE, "github", "pat", "me.secret"), "secret");

  startHost();
  const first = await ready();
  const hostPid = first.pid;
  const login = await fetch(`${base}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase: "test" }),
  });
  cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
  await until(async () => (await fetch(`http://127.0.0.1:${peerPort}/status`)).ok, "内网通起来");

  // ------------------------------------------------------------ 1. 选位置
  step("选位置：不合适的当场拒绝，理由各有各的 code");
  for (const [dir, code] of [
    [path.join(STATE, "notes"), "storage_no_dir"],
    [STATE, "storage_inside_home"],
    [ROOT, "storage_in_repo"],
    ["relative/dir", "storage_not_absolute"],
    ["\\\\nas\\share", process.platform === "win32" ? "storage_network" : "storage_not_absolute"],
  ]) {
    const out = await api("/api/storage/check", { dir });
    assert.equal(out.status, 409, dir);
    assert.equal(out.body.code, code, dir);
  }
  put(path.join(TMP, "busy", "pi-web-client", "别人的.txt"), "x");
  assert.equal((await api("/api/storage/check", { dir: path.join(TMP, "busy") })).body.code, "storage_not_empty");
  const check = await api("/api/storage/check", { dir: DISK });
  assert.equal(check.body.base, BASE, "在选中的目录里套一层自己的文件夹");
  assert.equal((await fetch(`${base}/api/storage`)).status, 401, "没登录看不到");
  const tunnel = await fetch(`${base}/api/storage`, { headers: { cookie, "cf-connecting-ip": "1.2.3.4" } });
  assert.equal(tunnel.status, 403, "公网隧道不给看也不给动");

  // ------------------------------------------------------------ 2. 联机复制
  step("联机复制：复制的同时会话照常跑");
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { cookie } });
  const seen = [];
  ws.on("message", (buf) => seen.push(JSON.parse(buf.toString())));
  await new Promise((r, j) => (ws.on("open", r), ws.on("error", j)));
  ws.send(JSON.stringify({ type: "create", cwd: CWD, name: "搬家时在跑的会话" }));
  const sessionId = (await until(() => seen.find((m) => m.type === "session.state" && m.session?.id), "会话建好"))
    .session.id;
  ws.send(JSON.stringify({ type: "prompt", sessionId, text: "SLOW 跑一个长任务" }));
  const live = await until(
    async () => (await health()).sessions?.find((s) => s.id === sessionId && s.turnActive),
    "会话在跑",
  );

  assert.equal((await api("/api/storage/switch", {})).body.code, "storage_busy", "没复制完不能切");
  const started = await api("/api/storage/start", { dir: DISK });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  const copied = await phaseIs("copied", "复制完");
  assert.equal(copied.target, BASE);
  assert.equal(copied.busy.running, 1, "要告诉用户会打断几个会话");
  assert.equal(copied.respawn, true);
  assert.equal(isLink(path.join(STATE, "ctxlog")), false, "复制阶段什么都不切");
  if (process.platform === "win32") {
    const acl = spawnSync("icacls", [BASE], { encoding: "utf8", windowsHide: true }).stdout;
    assert.equal(copied.aclOk, true);
    assert.doesNotMatch(acl, /Authenticated Users|BUILTIN\\Users|Everyone/, "新位置不能对别的账号开放");
  }

  // 复制之后、切换之前又写了东西：停机那一遍要补上
  fs.appendFileSync(path.join(STATE, "ctxlog", "ab", "one.jsonl"), '{"late":1}\n');
  put(path.join(STATE, "notes", "items", "late", "body.html"), "late");

  // ------------------------------------------------------------ 3. 切换
  step("切换：会话收掉、脑换一代、壳不动；期间问得到进度");
  const oldBrain = first.brain.pid;
  const sw = await api("/api/storage/switch", {});
  assert.equal(sw.status, 200, JSON.stringify(sw.body));
  assert.equal(sw.body.phase, "switching");
  const seenMoving = { json: false, page: false, busy: false, snap: false };
  const watch = (async () => {
    for (const end = Date.now() + 40_000; Date.now() < end; await sleep(15)) {
      const probe = await fetch(`${base}/api/storage/progress`).catch(() => null);
      if (probe?.status !== 200) {
        if (seenMoving.json) return;
        continue;
      }
      seenMoving.json = (await probe.json()).moving === true;
      const page = await fetch(`${base}/`, { headers: { "accept-language": "ja" } }).catch(() => null);
      if (page?.ok && (await page.text()).includes("保存場所を切り替えています")) seenMoving.page = true;
      const other = await fetch(`${base}/api/sessions`).catch(() => null);
      if (other?.status === 503 && (await other.json()).code === "storage_moving") seenMoving.busy = true;
      const snap = await api("/api/storage").catch(() => null);
      if (snap?.status === 200 && snap.body.phase === "switching") seenMoving.snap = true;
    }
  })();
  const second = await ready(oldBrain);
  await watch;
  assert.deepEqual(seenMoving, { json: true, page: true, busy: true, snap: true });
  assert.equal(second.pid, hostPid, "壳不该换");
  assert.equal(second.sessions.length, 0, "会话进程要收掉");
  assert.throws(() => process.kill(live.pid, 0), "pi 进程真的没了");

  // ------------------------------------------------------------ 4. 切完之后
  step("切完：每个目录都切过去了，登录态还在，老路径读得到，新东西落在新位置");
  const done = await phaseIs("idle", "切完之后的快照");
  assert.deepEqual(done.last.stuck, [], "有目录没搬过去 = 还有谁漏着句柄");
  assert.deepEqual(done.stray, []);
  assert.equal(done.base, BASE);
  assert.ok(isLink(path.join(STATE, "logs")) && isLink(path.join(STATE, "filesearch")));
  assert.ok(isLink(path.join(PEER_STATE, "inbox")) && isLink(path.join(PEER_STATE, "logs")));
  assert.equal(fs.readFileSync(LEGACY, "utf8"), "png");
  assert.match(fs.readFileSync(path.join(BASE, "bridge", "ctxlog", "ab", "one.jsonl"), "utf8"), /late/);
  assert.equal(fs.readFileSync(path.join(BASE, "bridge", "notes", "items", "late", "body.html"), "utf8"), "late");
  assert.equal(fs.readFileSync(path.join(PEER_STATE, "inbox", "收到的.zip"), "utf8"), "zip");
  for (const kept of ["passphrase.txt", "secret", path.join("github", "pat", "me.secret")]) {
    assert.ok(fs.existsSync(path.join(STATE, kept)), `${kept} 留在原处`);
    assert.equal(fs.existsSync(path.join(BASE, "bridge", kept)), false, `${kept} 不该跟着搬`);
  }
  assert.ok(isLink(path.join(STATE, "exports")), "还没用过的目录也先链好");
  await until(() => fs.existsSync(path.join(BASE, "bridge", "logs", "bridge.log")), "新日志写在新位置");
  await until(async () => (await fetch(`http://127.0.0.1:${peerPort}/status`)).ok, "内网通回来了");
  assert.ok(done.old.paths.length >= 2, "旧数据还留着，等用户删");

  // ------------------------------------------------------------ 5. 删旧数据
  step("删旧数据：只删旧的，新的一个不少");
  assert.equal((await api("/api/storage/purge", {})).status, 200);
  const purged = await until(async () => {
    const snap = await storage();
    return snap.phase === "idle" && !snap.old ? snap : null;
  }, "旧数据删完");
  assert.equal(purged.failure, null);
  assert.equal(
    fs.readdirSync(STATE).some((name) => name.startsWith(".old-")),
    false,
  );
  assert.equal(fs.readFileSync(LEGACY, "utf8"), "png");

  // ------------------------------------------------------------ 6. 搬回默认位置，中途被杀
  step("搬回默认位置；切换中途把脑杀掉，下一个脑接着做完");
  assert.equal((await api("/api/storage/start", { dir: DISK })).body.code, "storage_same");
  const big = path.join(BASE, "bridge", "artifacts", "big.bin");
  put(big, Buffer.alloc(48 * 1024 * 1024, 1));
  assert.equal((await api("/api/storage/start", {})).status, 200);
  await phaseIs("copied", "往回复制完");
  put(big, Buffer.alloc(64 * 1024 * 1024, 2)); // 留点活给停机那一遍，好让我们杀得到它
  const brain2 = (await health()).brain.pid;
  await api("/api/storage/switch", {});
  const mover = await until(async () => {
    const probe = await fetch(`${base}/api/storage/progress`);
    if (probe.status !== 200) return null;
    const pid = (await health()).brain?.pid;
    return pid && pid !== brain2 ? pid : null;
  }, "搬家模式起来");
  process.kill(mover, "SIGKILL");
  await until(async () => {
    const pid = (await health()).brain?.pid;
    return pid && pid !== mover;
  }, "壳又拉起一个");
  await ready(mover);
  assert.match(logs.join(""), /开始切换到 默认位置（第 2 次）/, "前提：第一次真的死在半路了");
  const back = await phaseIs("idle", "搬回来之后的快照");
  assert.equal(back.base, null);
  assert.deepEqual(back.last.stuck, []);
  assert.equal(isLink(path.join(STATE, "artifacts")), false);
  assert.equal(fs.statSync(path.join(STATE, "artifacts", "big.bin")).size, 64 * 1024 * 1024);
  assert.equal(fs.readFileSync(LEGACY, "utf8"), "png");
  assert.equal((await api("/api/storage/purge", {})).status, 200);
  await until(async () => !(await storage()).old, "那块盘上的旧数据删完");
  await until(() => !fs.existsSync(BASE), "空壳和标记也收掉");

  // ------------------------------------------------------------ 7. 放弃
  step("复制好了又不想搬：放弃，副本删掉，原来的不动");
  assert.equal((await api("/api/storage/start", { dir: DISK })).status, 200);
  await phaseIs("copied", "再复制一遍");
  assert.equal((await api("/api/storage/cancel", {})).status, 200);
  await phaseIs("idle", "放弃完");
  await until(() => !fs.existsSync(BASE), "副本删掉");
  assert.equal(fs.readFileSync(LEGACY, "utf8"), "png");

  // ------------------------------------------------------------ 8. 数据盘没接上
  step("数据盘没接上：说清楚，不在默认位置长出一套空的");
  await api("/api/storage/start", { dir: DISK });
  await phaseIs("copied", "最后再搬一次");
  const brain3 = (await health()).brain.pid;
  await api("/api/storage/switch", {});
  await ready(brain3);
  ws.close();
  await fetch(`${base}/api/host/stop`, { method: "POST", headers: { origin: base, "sec-fetch-site": "same-origin" } });
  await until(() => host.code !== undefined, "壳退出");
  fs.renameSync(DISK, `${DISK}-unplugged`);

  const pre = spawnSync(process.execPath, [path.join(ROOT, "scripts", "start.mjs")], {
    env,
    encoding: "utf8",
    timeout: 30_000,
    windowsHide: true,
  });
  assert.equal(pre.status, 1, "启动脚本当场就该停下");
  assert.match(pre.stdout + pre.stderr, /✗ 数据在 .*读不到/s);
  startHost();
  await until(() => logs.join("").includes("现在读不到这个位置"), "脑自己也会说（绕过脚本直起时）");
  assert.ok(isLink(path.join(STATE, "ctxlog")), "链接不能被换成空目录");
  killTree(host.pid);

  fs.renameSync(`${DISK}-unplugged`, DISK);
  startHost();
  await ready();
  assert.equal(fs.readFileSync(LEGACY, "utf8"), "png", "接回来就都在");
  killTree(host.pid);

  step("盘真的没了：--storage-default 从空的开始，口令还在");
  fs.renameSync(DISK, `${DISK}-dead`);
  const reset = execFileSync(process.execPath, [BRAIN, "--storage-default"], {
    env,
    encoding: "utf8",
    timeout: 60_000,
  });
  assert.match(reset, /已经改回默认位置/);
  assert.ok(reset.includes(path.join(STATE, ".old-")), "旧数据还没删时要告诉他在哪：这时它是唯一的一份");
  startHost();
  await ready();
  assert.equal((await storage()).base, null, "登录态还认：密钥没跟着那块盘走");

  step("那块盘又接回来了：不许拿这边的空目录把它冲掉");
  fs.renameSync(`${DISK}-dead`, DISK);
  for (const action of ["check", "start"])
    assert.equal((await api(`/api/storage/${action}`, { dir: DISK })).body.code, "storage_leftover", action);
  assert.equal(fs.readFileSync(path.join(BASE, "bridge", "uploads", "s1", "图 1.png"), "utf8"), "png");

  console.log("storage-move-e2e: 全部通过");
} catch (err) {
  console.error(err);
  console.error("---- 壳 / 脑日志尾巴 ----\n" + logs.join("").split("\n").slice(-60).join("\n"));
  process.exitCode = 1;
} finally {
  killTree(host?.pid);
  await sleep(500);
  const { removeTree } = await import("../dist/storage/tree.js");
  await removeTree(TMP).catch(() => {});
}
process.exit(process.exitCode ?? 0);
