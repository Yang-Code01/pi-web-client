/**
 * 换脑接管（D407）那条路上的 attach 重试。
 *
 * 现场：2026-12-09 11:36 那次热部署，新脑对 7 条活会话的 attach 全部报「壳 attached 超时」
 * （会话日志里 `===== ended: link: 壳 attached 超时 =====`），页面齐刷刷退回「只读预览」，而壳里的
 * pi 还在跑。壳里明明有那些子进程 —— 是脑那一刻正被 `sessions.list()` 的全盘扫描占着（985 份会话
 * 文件冷读实测 12 s），15 秒的窗口被吃干净；Node 醒来先跑已到期的定时器、再 poll，已经到齐的
 * `attached` 回帧就这样被丢掉。一次慢 = 整批接管一起失败。
 *
 * 这条测改后的语义：
 *   1. `adoptOnly`（换脑接管）用更宽的窗口（30s）并重试 —— 一次慢不再一枪定生死；
 *   2. 重试期间不结算链路（页面看不到「pi 进程意外退出」，也不用重新认得这条会话）；
 *   3. 别的路径（发消息时新开进程那条）保持原样：超时就是超时，不替它重试；
 *   4. 老脑被卡住、5 秒强杀之后锁才消失：那一下拿不到锁也要再试，而不是当场判失败。
 *
 * Run: node bridge/tests/adopt-retry-unit.mjs   (needs `npm --prefix bridge run build`)
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
// 重试之间的真实间隔（2s / 5s）在测试里没意义：收成 0，别让这条测试跑成十秒。
process.env.PI_WEB_ADOPT_RETRY_MS = "0";
import { RpcChild } from "../dist/rpc.js";
import { takeLockOrWait } from "../dist/adopt-retry.js";
import { shellTimeout } from "../dist/brainlink.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-attach-retry-"));
const logPath = path.join(tmp, "rpc.log");

/** 假壳：按 `timeouts` 次「超时」之后认领成功，记下每次用的窗口。 */
function fakeLink(opts) {
  const calls = [];
  const watchers = [];
  let left = opts.timeouts;
  return {
    calls,
    watchers,
    watch: (_id, watcher) => {
      watchers.push(watcher);
      return () => {};
    },
    attachSession: async (id, timeoutMs) => {
      calls.push({ id, timeoutMs });
      if (left > 0) {
        left -= 1;
        // 与真壳同一条路：超时的错误由 brainlink 的 ask() 造，重试按它的 code 认，不按文案。
        throw shellTimeout("attached");
      }
      return {
        pid: 4242,
        pending: { fromSeq: 0, toSeq: 0, lines: [], overflowed: false },
        lastWritten: 0,
        lastExit: null,
        lastStderr: null,
        pendingUi: [],
      };
    },
    spawnSession: () => {
      throw new Error("接管这条路不许新开进程");
    },
    stdin: () => true,
    ack: () => {},
    kill: () => {},
  };
}

function makeRpc(link, opts = {}) {
  return new RpcChild({
    cli: "fake-pi",
    args: [],
    cwd: tmp,
    logPath,
    sessionId: "s1",
    link,
    adoptOnly: true,
    ...opts,
  });
}

// 1) 超时两次、第三次落地：认领成功，窗口用的是放宽后的那档，全程不结算链路。
{
  const link = fakeLink({ timeouts: 2 });
  const rpc = makeRpc(link);
  const exits = [];
  rpc.on("exit", (reason) => exits.push(reason));
  rpc.start();
  const claim = await rpc.whenLinked();
  assert.equal("pid" in claim && claim.pid, 4242, "第三轮认领成功后要拿到壳里的 pid");
  assert.equal(link.calls.length, 3, "超时两次就要再试两次，第三次才落地");
  assert.deepEqual(
    link.calls.map((c) => c.timeoutMs),
    [30000, 30000, 30000],
    "接管这条路的 attach 窗口要放宽（默认 15s 会被一次全盘扫描吃干净）",
  );
  assert.deepEqual(exits, [], "重试期间链路不该结算（结算了页面就会看到「pi 进程意外退出」）");
  assert.equal(rpc.alive, true, "认领成功之后链路是活的");
  // 收尾：壳那边的子进程退出（这条测试里由假壳发一声），日志流跟着关掉，Windows 上才删得掉临时目录。
  link.watchers.at(-1).exit("测试结束");
  assert.equal(rpc.alive, false, "子进程退出后链路要结算");
}

// 2) 一直超时：重试次数用尽才结算，并把原因原样交出来。
{
  const link = fakeLink({ timeouts: 99 });
  const rpc = makeRpc(link);
  rpc.start();
  const claim = await rpc.whenLinked();
  assert.ok("error" in claim, "全都试完还是不行要如实告诉 adopt()");
  assert.match(String(claim.error.message), /壳 attached 超时/, "原因不能被重试吃掉");
  assert.equal(link.calls.length, 3, "总共 3 次（首发 + 2 次重试），不是无限重试");
  assert.equal(rpc.alive, false, "放弃之后链路结算掉，交给 exit 清理收尾");
}

// 3) 别的路径（没有 adoptOnly）：超时不重试，也不改用宽窗口 —— 它就是发消息时那条。
{
  const link = fakeLink({ timeouts: 99 });
  const rpc = makeRpc(link, { adoptOnly: false, args: ["--mode", "rpc"] });
  rpc.start();
  const claim = await rpc.whenLinked();
  assert.ok("error" in claim);
  assert.equal(link.calls.length, 1, "非接管路径不许偷偷重试");
  assert.deepEqual(
    link.calls.map((c) => c.timeoutMs),
    [undefined],
    "非接管路径继续用默认窗口",
  );
}

// 4) 壳明确说「没有这个子进程」：不重试，直接交给 spawn（接管路径则是失败）。
{
  const spawns = [];
  const link = {
    watch: () => () => {},
    attachSession: async () => {
      throw new Error("no-child");
    },
    spawnSession: async (req) => {
      spawns.push(req.sessionId);
      return { pid: 7 };
    },
    stdin: () => true,
    ack: () => {},
    kill: () => {},
  };
  const rpc = makeRpc(link, { adoptOnly: false, args: ["--mode", "rpc"] });
  rpc.start();
  const claim = await rpc.whenLinked();
  assert.equal("pid" in claim && claim.pid, 7, "no-child 时照旧新开一个进程");
  assert.deepEqual(spawns, ["s1"]);
}

// 5) 重试窗口里链路先被结算了（壳报 exit / 用户点了停止）：立刻收手，别再 attach 一次。
{
  const watchers = [];
  const calls = [];
  const link = {
    watch: (_id, watcher) => {
      watchers.push(watcher);
      return () => {};
    },
    attachSession: async (id, timeoutMs) => {
      calls.push({ id, timeoutMs });
      // 第一次就在等回帧的这 30 秒里收到「进程退出了」，然后照旧是一次超时。
      watchers[0].exit("壳说这个进程退出了");
      throw shellTimeout("attached");
    },
    spawnSession: () => {
      throw new Error("接管这条路不许新开进程");
    },
    stdin: () => true,
    ack: () => {},
    kill: () => {},
  };
  const rpc = makeRpc(link);
  rpc.start();
  const claim = await rpc.whenLinked();
  // whenLinked 一结算就返回，循环还在后面：等它真跑完（间隔是 0），再数到底 attach 了几次。
  await new Promise((r) => setTimeout(r, 50));
  assert.ok("error" in claim, "链路已经结算，认领要如实失败");
  assert.equal(calls.length, 1, "已经结算的链路不许再 attach 第二、第三次（每次还要等满 30 秒）");
  assert.equal(rpc.alive, false);
}

// 6) 老脑还没交锁：等一下再拿，而不是一次撞死（它被卡住时锁要到 5s 强杀之后才消失）。
{
  let left = 2;
  let calls = 0;
  const ok = await takeLockOrWait(() => {
    calls += 1;
    if (left > 0) {
      left -= 1;
      return false;
    }
    return true;
  });
  assert.equal(ok, true, "前两次拿不到不等于没戏：老脑退出之后锁就能拿到");
  assert.equal(calls, 3, "拿到就停，别多试");

  calls = 0;
  const never = await takeLockOrWait(() => {
    calls += 1;
    return false;
  });
  assert.equal(never, false, "锁一直被别的进程拿着就要如实返回 false");
  assert.equal(calls, 3, "总共试 3 次就放弃，别把接管无限拖下去");
}

// 7) 重试的 attach 快照里还带着「已经实时收过」的行（ack 还在路上）：只补 ack，不能处理第二遍。
{
  const live = JSON.stringify({ type: "event", event: { type: "agent_start" } });
  let first = true;
  let watcher = null;
  const acks = [];
  const link = {
    watch: (_id, w) => {
      watcher = w;
      return () => {};
    },
    attachSession: async () => {
      if (first) {
        first = false;
        // 壳回 attach 之前就已经把这个脑记成 owner 了：这次超时的窗口里，行照样推过来、被处理并 ack。
        watcher.line(live, 7);
        throw shellTimeout("attached");
      }
      // 壳的未确认窗口要到 ack 到账才裁，于是第二次 attach 的快照里还有这一行。
      return {
        pid: 4242,
        pending: { fromSeq: 7, toSeq: 7, lines: [{ seq: 7, line: live }], overflowed: false },
        lastWritten: 7,
        lastExit: null,
        lastStderr: null,
        pendingUi: [],
      };
    },
    spawnSession: () => {
      throw new Error("接管这条路不许新开进程");
    },
    stdin: () => true,
    ack: (_id, seq) => acks.push(seq),
    kill: () => {},
  };
  const rpc = makeRpc(link);
  const events = [];
  rpc.on("event", (ev) => events.push(ev));
  rpc.start();
  const claim = await rpc.whenLinked();
  assert.equal("pid" in claim && claim.pid, 4242, "第二轮认领成功");
  assert.equal(events.length, 1, "同一行只许处理一次：重放的表单会多出一张、卡片会再画一遍");
  assert.ok(acks.includes(7), "跳过的那一行也要补 ack，壳才敢把它从窗口里裁掉");
}

// 8) 重试时壳的 pendingUi 还会把「已经实时收过、也答过」的表单再交回来一次：按 id 去重，别多一张。
{
  const ui = JSON.stringify({ type: "extension_ui_request", id: "ui-1", method: "confirm", title: "要跑这条命令吗" });
  let first = true;
  let watcher = null;
  const link = {
    watch: (_id, w) => {
      watcher = w;
      return () => {};
    },
    attachSession: async () => {
      if (first) {
        first = false;
        // 超时窗口里这张表单实时到了，处理并 ack 掉 —— 壳的 ack 会把它从 pending 窗口裁走。
        watcher.line(ui, 5);
        throw shellTimeout("attached");
      }
      // 但壳的 pendingUi 要到「回答写回 stdin」才清，于是它又出现在第二次 attach 的回包里。
      return {
        pid: 4242,
        pending: { fromSeq: 6, toSeq: 5, lines: [], overflowed: false },
        lastWritten: 5,
        lastExit: null,
        lastStderr: null,
        pendingUi: [ui],
      };
    },
    spawnSession: () => {
      throw new Error("接管这条路不许新开进程");
    },
    stdin: () => true,
    ack: () => {},
    kill: () => {},
  };
  const rpc = makeRpc(link);
  const uis = [];
  rpc.on("ui_request", (req) => uis.push(req));
  rpc.start();
  const claim = await rpc.whenLinked();
  assert.equal("pid" in claim && claim.pid, 4242, "第二轮认领成功");
  assert.equal(uis.length, 1, "同一张表单只能出现一次：页面上多一张就没人答、pi 那边也一直等");
}

await new Promise((r) => setTimeout(r, 100)); // 等日志流把 fd 放掉再删目录（Windows）

fs.rmSync(tmp, { recursive: true, force: true });
console.log("adopt-retry-unit: ok");
process.exit(0);
