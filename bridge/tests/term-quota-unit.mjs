/**
 * 终端的数量规则（#848）：用户终端不再有「最多 4 个」这道门，AI 标签从「6 条上限」改成
 * 「已退出的只留最新 20 个」。这里从 `Terminals` 的公开方法上量，不去看内部字段。
 *
 * 跑法：node --experimental-strip-types --test bridge/tests/term-quota-unit.mjs
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { Terminals } from "../src/terminal.ts";
import { AiQuota } from "../src/term-quota.ts";

// node-pty 的 ConPTY 句柄会把事件循环挂住：用例跑完给一秒收尾，然后退出。
after(() => setTimeout(() => process.exit(process.exitCode ?? 0), 1000).unref());

function rig() {
  const events = [];
  const terminals = new Terminals({
    onData: () => {},
    onExit: (id, code) => events.push({ exit: id, code }),
    onGone: (id) => events.push({ gone: id }),
  });
  after(() => terminals.closeAll());
  return { terminals, events };
}

const spec = () => ({ cols: 80, rows: 24, cwd: process.cwd() });

async function until(pred, ms = 20000) {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error("timed out waiting for the shells to report");
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** 会自己退出的短命令（跨平台，不靠 Windows 专属工具）。 */
const shortCmd = (tag) => `echo ${tag}`;
/** 撑住不退的命令，用来造「全部还在跑」。 */
const slowCmd = 'node -e "setTimeout(()=>{}, 5000)"';

test("user tabs: opening a fifth terminal is not refused", () => {
  const { terminals } = rig();
  const opened = [];
  for (let i = 1; i <= 5; i += 1) {
    const res = terminals.open(spec());
    assert.equal(res.error, undefined, `terminal #${i} was refused: ${res.error ?? ""}`);
    opened.push(res.id);
  }
  assert.equal(terminals.list().length, 5);
});

/** 不提权：直接给一个假的中转结果（它只关心「能开、能数」）。 */
const fakeElevate = async () => ({
  write: () => {},
  resize: () => {},
  kill: () => {},
});

test("admin tabs count the same way: an eighth tab is still allowed", async () => {
  const { terminals } = rig();
  for (let i = 1; i <= 4; i += 1) assert.equal(terminals.open(spec()).error, undefined);
  for (let i = 5; i <= 8; i += 1) {
    const res = await terminals.openAdmin(spec(), fakeElevate);
    assert.equal(res.error, undefined, `admin tab #${i} was refused: ${res.error ?? ""}`);
  }
  assert.equal(terminals.list().length, 8);
});

test("quota counts the commands that are still starting (they wait for UAC, tags do not exist yet)", () => {
  const quota = new AiQuota();
  const tab = (owner) => ({ ai: { owner, endedAt: null } });
  const nineteen = Array.from({ length: 19 }, (_, i) => [`t${i}`, tab("o")]);
  assert.equal(quota.refusal("o", nineteen), null, "19 running is fine");
  // 第 20 条正在等 UAC：它还没有标签，但名额已经占了 —— 同时到达的第 21 条必须被挡回去。
  quota.reserve("o");
  assert.equal(quota.refusal("o", nineteen)?.errCode, "term_ai_limit");
  quota.release("o");
  assert.equal(quota.refusal("o", nineteen), null, "released → a new one may start");
});

test("AI commands: seven running at once, none refused", () => {
  const { terminals } = rig();
  for (let i = 1; i <= 7; i += 1) {
    const res = terminals.open({ ...spec(), command: slowCmd, owner: "sess-a" });
    assert.equal(res.error, undefined, `AI command #${i} was refused: ${res.error ?? ""}`);
  }
  assert.equal(terminals.list().filter((t) => t.ai).length, 7);
});

test("AI commands: the 21st one running at once is refused, and killing one frees the slot", async () => {
  const { terminals, events } = rig();
  const ids = [];
  for (let i = 1; i <= 20; i += 1) {
    const res = terminals.open({ ...spec(), command: slowCmd, owner: "sess-a" });
    assert.equal(res.error, undefined, `AI command #${i} was refused: ${res.error ?? ""}`);
    ids.push(res.id);
  }
  const extra = terminals.open({ ...spec(), command: slowCmd, owner: "sess-a" });
  assert.equal(extra.errCode, "term_ai_limit", `the 21st should be refused, got ${JSON.stringify(extra)}`);
  assert.match(String(extra.error), /20/, "the refusal names the cap");
  // 杀掉一条：它退出后名额就回来了（已退出的标签不算跑着的）。
  assert.equal(terminals.kill(ids[0]), true);
  await until(() => events.filter((e) => e.exit).length >= 1, 20000);
  const again = terminals.open({ ...spec(), command: slowCmd, owner: "sess-a" });
  assert.equal(again.error, undefined, `after killing one: ${again.error ?? ""}`);
});

test("AI tabs: only the newest 20 finished tabs are kept", async () => {
  const { terminals, events } = rig();
  // 先一口气起 20 条（正好是 MAX_AI_RUNNING 的上限），全退掉之后再起第 21 条：
  // 并发那道阀门与「已退出留多少」是两回事，这里只量后者。
  for (let i = 0; i < 20; i += 1) {
    const res = terminals.open({ ...spec(), command: shortCmd(`t${i}`), owner: "sess-a" });
    assert.equal(res.error, undefined, `AI command #${i + 1} was refused: ${res.error ?? ""}`);
  }
  await until(() => events.filter((e) => e.exit).length === 20);
  const last = terminals.open({ ...spec(), command: shortCmd("t20"), owner: "sess-a" });
  assert.equal(last.error, undefined, `the 21st (after they all exited): ${last.error ?? ""}`);
  await until(() => events.filter((e) => e.exit).length === 21);
  const left = terminals.list().map((t) => t.id);
  assert.equal(left.length, 20, `finished tabs kept: ${left.length}`);
  const gone = events.filter((e) => e.gone).map((e) => e.gone);
  assert.equal(gone.length, 1, `tabs dropped: ${gone.length}`);
  assert.ok(!left.includes(gone[0]), "the dropped tab is the one that left the list");
});
