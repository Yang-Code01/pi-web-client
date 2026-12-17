/**
 * AI 监视采集器（`bridge/src/ssh-monitor.ts`）：
 * - 目标就是 ssh-store 里写死的三台 AI 服务器（带 logPath / modelUrl / modelKind / keyPath）；
 * - 每台一条持久 ssh，把 agent.py 喂给远端 python3，一行一条 NDJSON；
 * - 汇聚成 snapshot（gpus/sys/model/hist 180 点/logs 1500 行），worker 退出标 down 并按 retryMs 重连；
 * - 全部用假 spawner 喂数据，不碰真实服务器。
 *
 * Run: node --experimental-strip-types --test bridge/tests/ssh-monitor-unit.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const stateRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-ssh-monitor-"));
process.env.PI_WEB_STATE = stateRoot;
process.on("exit", () => {
  try {
    fs.rmSync(stateRoot, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});

const M = await import("../src/ssh-monitor.ts");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fakeSpawner() {
  const workers = [];
  const spawner = (target) => {
    const w = {
      target,
      lineCb: null,
      exitCb: null,
      killed: false,
      onLine(cb) {
        w.lineCb = cb;
      },
      onExit(cb) {
        w.exitCb = cb;
      },
      kill() {
        w.killed = true;
      },
      line(obj) {
        w.lineCb?.(JSON.stringify(obj));
      },
      exit(msg) {
        w.exitCb?.(msg);
      },
    };
    workers.push(w);
    return w;
  };
  return { workers, spawner };
}

function sampleRecord(over = {}) {
  return {
    t: 1797493638,
    gpus: [
      {
        i: 0,
        name: "NVIDIA GeForce RTX 5090",
        util: 50,
        memU: 1000,
        memT: 2000,
        temp: 60,
        pow: 200,
        powL: 400,
        fan: 30,
        clk: 2000,
      },
    ],
    procs: [{ pid: 10, mem: 100, name: "ninfer-serve" }],
    load: [0.1, 0.2, 0.3],
    gpu_err: "",
    log_err: "",
    log_mtime: 1797493600,
    sys: { cpu: 1.5, memT: 100, memA: 50, swapT: 10, swapF: 8, rx: 100, tx: 200, uptime: 3600, disks: [] },
    sys_static: { host: "ubuntu", os: "Ubuntu 24.04", cores: 8, threads: 16 },
    model: { kind: "ninfer", id: "qwen3.6", decode_tps: 100, prefill_tps: 200, running: 1, waiting: 0 },
    log: "line1\nline2\n",
    ...over,
  };
}

test("默认目标是写死的三台 AI 服务器（带 logPath / modelKind）", () => {
  const sp = fakeSpawner();
  const m = new M.SshMonitor({ spawner: sp.spawner });
  const snap = m.snapshot();
  assert.deepEqual(
    snap.servers.map((s) => s.id),
    ["ai-33", "ai-73", "ai-192"],
  );
  for (const s of snap.servers) {
    assert.ok(s.label);
    assert.ok(s.host);
    assert.ok(M.defaultMonitorTargets().some((t) => t.id === s.id && t.logPath && t.modelKind));
  }
  assert.equal(snap.interval, 5);
});

test("start 起 3 个 worker；收到 NDJSON 更新状态、历史点与日志", () => {
  const sp = fakeSpawner();
  const events = [];
  const m = new M.SshMonitor({ spawner: sp.spawner, onEvent: (s) => events.push(s) });
  assert.equal(m.running, false);
  m.start();
  assert.equal(m.running, true);
  assert.equal(sp.workers.length, 3);
  assert.ok(sp.workers.every((w) => w.target.keyPath.includes("gpu_monitor_key")));
  const w = sp.workers.find((x) => x.target.id === "ai-33");
  w.line(sampleRecord());
  const snap = m.snapshot();
  const s = snap.servers.find((x) => x.id === "ai-33");
  assert.equal(s.status, "up");
  assert.equal(s.gpus.length, 1);
  assert.equal(s.model.id, "qwen3.6");
  assert.equal(s.sys_static.host, "ubuntu");
  assert.equal(s.hist.length, 1);
  assert.deepEqual(s.hist[0].gpu, [50]);
  assert.deepEqual(s.hist[0].vram, [50]);
  assert.equal(s.hist[0].mem, 50);
  assert.equal(s.hist[0].run, 1);
  assert.equal(s.logs.length, 2);
  assert.equal(s.logs[0][1], "line1");
  assert.ok(events.length >= 2, "起 worker / 收数据都要推事件");
  m.stop();
  assert.equal(m.running, false);
});

test("历史最多 180 点、日志最多 1500 行", () => {
  const sp = fakeSpawner();
  const m = new M.SshMonitor({ spawner: sp.spawner });
  m.start();
  const w = sp.workers[0];
  for (let i = 0; i < 200; i++) w.line(sampleRecord({ t: 1797493638 + i, sys: { cpu: i, memT: 100, memA: 50 } }));
  assert.equal(m.snapshot().servers[0].hist.length, 180);
  const many = Array.from({ length: 1600 }, (_, i) => `l${i}`).join("\n");
  w.line(sampleRecord({ log: many }));
  assert.equal(m.snapshot().servers[0].logs.length, 1500);
  m.stop();
});

test("worker 退出 → down + 错误原因；retryMs 后重连；stop 之后不再重连", async () => {
  const sp = fakeSpawner();
  const m = new M.SshMonitor({ spawner: sp.spawner, retryMs: 25 });
  m.start();
  const first = sp.workers.find((x) => x.target.id === "ai-73");
  first.exit("Connection refused");
  const s = m.snapshot().servers.find((x) => x.id === "ai-73");
  assert.equal(s.status, "down");
  assert.match(s.err, /Connection refused/);
  await sleep(60);
  const for73 = sp.workers.filter((x) => x.target.id === "ai-73");
  assert.equal(for73.length, 2, "应该重连一次");
  m.stop();
  assert.ok(sp.workers.filter((w) => w !== first).every((w) => w.killed));
  const after = sp.workers.length;
  await sleep(60);
  assert.equal(sp.workers.length, after, "stop 之后不再重连");
});

test("坏 JSON 行被忽略，不把已有的好数据冲掉", () => {
  const sp = fakeSpawner();
  const m = new M.SshMonitor({ spawner: sp.spawner });
  m.start();
  const w = sp.workers[0];
  w.line(sampleRecord());
  w.lineCb("{not json");
  const s = m.snapshot().servers[0];
  assert.equal(s.status, "up");
  assert.equal(s.gpus.length, 1);
  m.stop();
});
