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
 *   1. `adoptOnly`（换脑接管）用更宽的窗口（25s，两次）并重试 —— 一次慢不再一枪定生死；
 *   2. 重试期间不结算链路（页面看不到「pi 进程意外退出」，也不用重新认得这条会话）；
 *   3. 别的路径（发消息时新开进程那条）保持原样：超时就是超时，不替它重试；
 *   4. 老脑被卡住、5 秒强杀之后锁才消失：那一下拿不到锁也要再试，而不是当场判失败；
 *   5. 认领落地前收到的行先攒着（不处理也不 ack）—— 壳的 ack 单调，先 ack 新行会把更早那批
 *      「上一代没确认」的行一起裁走；认领一扫尾再按 seq 顺序喂进去，一条不丢、一条不重。
 *
 * Run: node bridge/tests/adopt-retry-unit.mjs   (needs `npm --prefix bridge run build`)
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
// 重试之间的真实间隔（2s / 5s）在测试里没意义：收成 0，别让这条测试跑成十秒。
process.env.PI_WEB_ADOPT_RETRY_MS = "0";
// 认领前的实时行上限也收紧：第 11 段要能在两行里就撞到「攒不下」，不必真攒 8 MB。
process.env.PI_WEB_LINK_LIVE_MAX_BYTES = "200";
import { RpcChild } from "../dist/rpc.js";
import { takeLockOrWait } from "../dist/adopt-retry.js";
import { shellTimeout } from "../dist/brainlink.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-attach-retry-"));
// 第 12 段会真的建 Session / 拿锁：状态目录指到临时目录，别写到用户真在用的那份。
process.env.PI_WEB_STATE = path.join(tmp, "state");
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

// 1) 第一次超时、重试落地：认领成功，窗口用的是放宽后的那档，全程不结算链路。
{
  const link = fakeLink({ timeouts: 1 });
  const rpc = makeRpc(link);
  const exits = [];
  rpc.on("exit", (reason) => exits.push(reason));
  rpc.start();
  const claim = await rpc.whenLinked();
  assert.equal("pid" in claim && claim.pid, 4242, "重试那轮认领成功后要拿到壳里的 pid");
  assert.equal(link.calls.length, 2, "超时一次就再试一次");
  assert.deepEqual(
    link.calls.map((c) => c.timeoutMs),
    [25000, 25000],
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
  assert.equal(link.calls.length, 2, "总共 2 次（首发 + 1 次重试），不是无限重试");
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
      // 第一次就在等回帧的这 25 秒里收到「进程退出了」，然后照旧是一次超时。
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
  assert.equal(calls.length, 1, "已经结算的链路不许再 attach 第二次（那一次还要等满 25 秒）");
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

// 7) 重试的 attach 快照里还带着「认领窗口里推过来的那行」（它只攒在 linkLive、没处理也没 ack）：
//    由快照先处理一次，linkLive 里那份按 seq 跳过 —— 同一行只处理一遍，并且照样要 ack。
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
        // 壳回 attach 之前就已经把这个脑记成 owner 了：这次超时的窗口里，行照样推过来（只进 linkLive）。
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
  assert.equal(events.length, 1, "快照处理过的那一行，linkLive 里那份要按 seq 跳过（否则卡片会再画一遍）");
  assert.ok(acks.includes(7), "跳过的那一行也要补 ack，壳才敢把它从窗口里裁掉");
}

// 8) 重试时壳的 pendingUi 还会把认领窗口里推过来的那张表单再交回来一次：按 id 去重，别多一张。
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
        // 超时窗口里这张表单推过来了（只进 linkLive）；壳的 pendingUi 要到「回答写回 stdin」才清。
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

// 9) 认领落地前收到的行不能当场 ack：壳的 ack 是单调的，先 ack 了新行，更早那批「上一代没确认」
//    的行会被一起裁走 —— 第二次 attach 的快照就空了，那一段永远丢（顺序也会反）。
{
  const evt = (tag) => JSON.stringify({ type: "event", event: { type: "agent_start", tag } });
  const held = [{ seq: 4, line: evt("A") }]; // 上一代脑没确认的那一行，还躺在壳的窗口里
  let watcher = null;
  let calls = 0;
  const acks = [];
  const link = {
    watch: (_id, w) => {
      watcher = w;
      return () => {};
    },
    attachSession: async () => {
      calls += 1;
      if (calls === 1) {
        // 这一轮超时（回帧没等到）。窗口里又进了一行 B —— 它不能在这儿被 ack 掉。
        held.push({ seq: 5, line: evt("B") });
        watcher.line(evt("B"), 5);
        throw shellTimeout("attached");
      }
      return {
        pid: 4242,
        pending: {
          fromSeq: held[0]?.seq ?? 6,
          toSeq: held[held.length - 1]?.seq ?? 5,
          lines: [...held],
          overflowed: false,
        },
        lastWritten: 5,
        lastExit: null,
        lastStderr: null,
        pendingUi: [],
      };
    },
    spawnSession: () => {
      throw new Error("接管这条路不许新开进程");
    },
    stdin: () => true,
    // 与壳一样：ack(N) 会把窗口里所有 seq <= N 的行一起裁掉。
    ack: (_id, seq) => {
      acks.push(seq);
      while (held.length && held[0].seq <= seq) held.shift();
    },
    kill: () => {},
  };
  const rpc = makeRpc(link);
  const seen = [];
  rpc.on("event", (ev) => seen.push(ev.event.tag));
  rpc.start();
  const claim = await rpc.whenLinked();
  assert.equal("pid" in claim && claim.pid, 4242, "重试那轮认领成功");
  assert.deepEqual(seen, ["A", "B"], "老行和新行都不能丢，而且必须按 seq 顺序交给上层");
  assert.ok(acks.includes(4) && acks.includes(5), "认领扫尾时这两行都要 ack 回去");
}

// 10) no-child 走 spawn 那条路：壳在回 `spawned` 之前就把本脑记成 owner，同一批里推来的行也要喂掉
//     （否则新会话最早的 session_start / 首段 delta 就这么静默没了，而且一直不 ack）。
{
  const first = JSON.stringify({ type: "event", event: { type: "session_start" } });
  let watcher = null;
  const acks = [];
  const link = {
    watch: (_id, w) => {
      watcher = w;
      return () => {};
    },
    attachSession: async () => {
      throw new Error("no-child");
    },
    spawnSession: async () => {
      // 与壳一样：owner 已经记上，`spawned` 还在路上，pi 的头几帧已经到了。
      watcher.line(first, 1);
      return { pid: 7 };
    },
    stdin: () => true,
    ack: (_id, seq) => acks.push(seq),
    kill: () => {},
  };
  const rpc = makeRpc(link, { adoptOnly: false, args: ["--mode", "rpc"] });
  const events = [];
  rpc.on("event", (ev) => events.push(ev));
  rpc.start();
  const claim = await rpc.whenLinked();
  assert.equal("pid" in claim && claim.pid, 7, "no-child 时照旧新开一个进程");
  assert.equal(events.length, 1, "spawn 等待期间推来的行要在认领后喂掉（新会话的开头不能丢）");
  assert.deepEqual(acks, [1], "喂完要 ack，壳才敢把它从窗口里裁掉");
}

// 11) 认领前的实时行攒到上限：丢掉就行（不 ack），绝不能 finish() —— 那会把壳里好好跑着的 pi 杀掉。
//     丢掉的行没被 ack，壳的窗口里还在：下一次 attach 的快照会把它补回来（11a）；
//     如果这次认领就落地了，快照是在这些行之前取的，这一段就只剩一句人话（11b）。
{
  const big = (tag) => JSON.stringify({ type: "event", event: { type: "message_update", tag, pad: "x".repeat(200) } });
  /** 假壳：第一次超时（窗口里那两行攒不下、被丢掉），第二次按壳的真实语义交回未 ack 的行。 */
  const run = async (snapshotHasLines) => {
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
          // 两次尝试之间进的两行，超过测试压到的 200 字节上限。
          watcher.line(big("a"), 1);
          watcher.line(big("b"), 2);
          throw shellTimeout("attached");
        }
        // 真壳的 Broker.pending 会把所有未 ack 的行带回来 —— 这两行从没 ack 过，所以一定还在。
        const lines = snapshotHasLines
          ? [
              { seq: 1, line: big("a") },
              { seq: 2, line: big("b") },
            ]
          : [];
        return {
          pid: 4242,
          pending: { fromSeq: snapshotHasLines ? 1 : 3, toSeq: 2, lines, overflowed: false },
          lastWritten: 2,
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
    return { claim, rpc, events, acks };
  };

  // 11a：丢掉的两行从没 ack → 第二次 attach 的快照里还有它们 → 补回来、只处理一遍。
  {
    const { claim, rpc, events, acks } = await run(true);
    assert.equal("pid" in claim && claim.pid, 4242, "攒不下不等于接管失败");
    assert.equal(rpc.alive, true);
    assert.deepEqual(
      events.map((e) => e.event.tag),
      ["a", "b"],
      "丢掉的行由下一次 attach 的快照按序补回来",
    );
    assert.deepEqual(acks, [1, 2], "补回来的行处理完要 ack");
  }

  // 11b：这次认领就落地了，快照是在那两行之前取的（窗口是空的）→ 这一段只留一句人话，不再 finish。
  {
    const { claim, rpc, events, acks } = await run(false);
    assert.equal("pid" in claim && claim.pid, 4242, "攒不下只是少几行，接管照样要落地");
    assert.equal(rpc.alive, true, "不许因为攒不下就结算链路（壳里的 pi 还好好的）");
    assert.deepEqual(events, [], "丢掉的行不处理");
    assert.deepEqual(acks, [], "也绝不 ack —— ack 会把壳窗口里更早的行一起裁掉");
  }
}

// 12) `Session.adopt` 这边新加的两条判定：被关掉（tail 已停）就一步都不走；已经有人接上了就别挂第二个 rpc。
{
  const { Session } = await import("../dist/sessions.js");
  const { setBrainLink } = await import("../dist/brainlink.js");
  const lockOf = (id) => path.join(process.env.PI_WEB_STATE, "locks", `${id}.lock`);

  /** 假壳：记下 attach 了几次，回一个能立刻落地的认领包。 */
  const mount = () => {
    const calls = [];
    setBrainLink({
      calls,
      turnActive: () => false,
      watch: () => () => {},
      attachSession: async (id, timeoutMs) => {
        calls.push({ id, timeoutMs });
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
    });
    return calls;
  };

  // (a) 会话在这期间被 close()/sleep() 关掉了（tail 已停）：不拿锁、也不 attach。
  {
    const id = "s4444444-4444-4444-8444-444444444444";
    const calls = mount();
    const s = new Session("fake-pi", null, { id });
    assert.equal(await s.adopt(), false, "会话已经关掉，接管应当直接放弃");
    assert.equal(calls.length, 0, "不该为此去 attach");
    assert.equal(fs.existsSync(lockOf(id)), false, "更不该拿锁 —— 拿了没人放，终端里的 pi 就永远进不来");
  }

  // (b) 等锁那几秒里已被别的路径接活：算接管成功，但不要再挂第二个 rpc。
  {
    const id = "s5555555-5555-4555-8555-555555555555";
    const calls = mount();
    const s = new Session("fake-pi", null, { id });
    s.rpc = { alive: true };
    assert.equal(await s.adopt(), true, "别人接上了就等于接管成功");
    assert.equal(calls.length, 0, "不要再挂第二个 rpc（两个都 alive 会让帧与 stdin 走两条路）");
  }

  // (c) 还该接（tail 在跑）：拿锁 + attach 一次，接管落地。
  {
    const id = "s6666666-6666-4666-8666-666666666666";
    const calls = mount();
    const s = new Session("fake-pi", null, { id });
    s.startTail();
    assert.equal(await s.adopt(), true, "tail 还在跑说明会话该接");
    assert.equal(calls.length, 1, "该接就 attach 一次");
    assert.equal(fs.existsSync(lockOf(id)), true, "接管成功要拿着这把锁");
    s.stopTail();
  }
  setBrainLink(null);
}

await new Promise((r) => setTimeout(r, 100)); // 等日志流把 fd 放掉再删目录（Windows）

fs.rmSync(tmp, { recursive: true, force: true });
console.log("adopt-retry-unit: ok");
process.exit(0);
