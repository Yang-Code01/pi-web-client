/**
 * 工作流页的会话侧状态（#964）：`skills` / `skill.installed` 两份技能清单怎么缓存、什么时候重问。
 *
 * 这里出过的都是同一类错：把「还没读到 / 别的会话 / 扫失败」当成权威结果，于是面板劝人重装已经装好的
 * 技能。所以每条都钉住「什么时候发请求、什么时候不收帧、换会话与换 cwd 之后还认不认旧缓存」。
 *
 * Run: node --experimental-strip-types web/tests/workflow-session-unit.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import { WorkflowSession } from "../src/workflow-session.ts";

const workflow = { id: "w", name: "w", summary: "", origin: "builtin", overridesBuiltin: false, steps: [] };

/** 一个假 App：想改哪一格就改哪一格，`sent` 记下所有发出去的帧。 */
function makeHost() {
  const host = {
    sent: [],
    sessionId: "s1",
    /** null = 会话数据还没到（App 里 `this.session` 为空的那一瞬）。 */
    session: { cwd: "E:/proj", owned: true, running: false },
    visible: true,
    repaints: 0,
    send(msg) {
      host.sent.push(msg);
    },
  };
  const wf = new WorkflowSession({
    sessionId: () => host.sessionId,
    session: () => host.session,
    items: () => [],
    hasOlderHistory: () => false,
    panelTabs: () => ({}),
    workflowFor: () => workflow,
    send: (msg) => host.send(msg),
    syncHint() {},
    visible: () => host.visible,
    repaint: () => {
      host.repaints += 1;
    },
  });
  return { host, wf, count: (type) => host.sent.filter((m) => m.type === type).length };
}

test("liveSkills：还没收到 skills 帧时为空，并按会话只要一次", () => {
  const { wf, count, host } = makeHost();
  assert.equal(wf.liveSkills(), null, "还没读到 ≠ pi 一个都不认");
  assert.equal(wf.liveSkills(), null, "同一会话里重画不该反复发");
  assert.equal(count("skills"), 1);
  assert.equal(host.sent[0].sessionId, "s1");
});

test("liveSkills：丢了就重试（60 秒后），不会永久空着", () => {
  const { wf, count } = makeHost();
  const realNow = Date.now;
  try {
    Date.now = () => 1_000;
    wf.liveSkills();
    assert.equal(count("skills"), 1);
    Date.now = () => 30_000;
    wf.liveSkills();
    assert.equal(count("skills"), 1, "窗口内不重发");
    Date.now = () => 62_000;
    wf.liveSkills();
    assert.equal(count("skills"), 2, "过了 60 秒还没收到，再要一次");
  } finally {
    Date.now = realNow;
  }
});

test("skills 帧：只认本会话，名字归一；可见时重画一次", () => {
  const { wf, host, count } = makeHost();
  assert.equal(wf.liveSkills(), null, "先发一帧去要");
  const before = host.repaints;
  assert.equal(
    wf.note({ type: "skills", sessionId: "s1", commands: [{ name: "skill:to-spec" }, { name: "implement" }] }),
    false,
  );
  assert.deepEqual([...wf.liveSkills()].sort(), ["implement", "to-spec"]);
  assert.equal(host.repaints, before + 1);
  wf.note({ type: "skills", sessionId: "s2", commands: [{ name: "other" }] });
  assert.deepEqual([...wf.liveSkills()].sort(), ["implement", "to-spec"], "别的会话的帧不盖自己");
  assert.equal(count("skills"), 1, "已经拿到就不再要");
});

test("换会话：旧清单作废，重新要一帧", () => {
  const { wf, host, count } = makeHost();
  wf.note({ type: "skills", sessionId: "s1", commands: [{ name: "to-spec" }] });
  host.sessionId = "s2";
  assert.equal(wf.liveSkills(), null, "别的会话的技能不算数");
  assert.equal(host.sent.at(-1).sessionId, "s2");
  assert.equal(count("skills"), 1);
});

test("installedOnDisk：会话数据没到就不问，免得只扫到全局根被当成权威", () => {
  const { wf, host, count } = makeHost();
  host.session = null;
  assert.equal(wf.installedOnDisk(), null);
  assert.equal(count("skill.installed"), 0, "此时发出去的扫描只含全局技能根");
  host.session = { cwd: "E:/proj", owned: true, running: false };
  assert.equal(wf.installedOnDisk(), null);
  assert.equal(count("skill.installed"), 1, "会话到了才问，且带 cwd");
  assert.equal(host.sent.at(-1).cwd, "E:/proj");
});

test("installedOnDisk：按「会话 + cwd」缓存，换 cwd 要重问；别的 cwd 的帧不收", () => {
  const { wf, host, count } = makeHost();
  wf.installedOnDisk();
  wf.note({ type: "skill.installed", cwd: "E:/other", items: [{ name: "x" }] });
  assert.equal(wf.installedOnDisk(), null, "不是这个会话 cwd 的清单不能当权威");
  wf.note({ type: "skill.installed", cwd: "E:/proj", items: [{ name: "to-spec" }] });
  assert.deepEqual([...wf.installedOnDisk()], ["to-spec"]);
  assert.equal(count("skill.installed"), 1, "命中缓存不再问");
  host.session = { cwd: "E:/another", owned: true, running: false };
  assert.equal(wf.installedOnDisk(), null);
  assert.equal(count("skill.installed"), 2, "cwd 变了要重问");
});

test("installedOnDisk：扫描失败不缓存空清单；rescan 只在用过且可见时立刻重问", () => {
  const { wf, host, count } = makeHost();
  wf.installedOnDisk();
  wf.note({ type: "skill.installed", cwd: "E:/proj", items: [], error: "boom" });
  assert.equal(wf.installedOnDisk(), null, "失败之后仍是未知，不是「盘上空」");
  assert.equal(count("skill.installed"), 1, "失败不自动重发（避免死循环）");

  wf.note({ type: "skill.installed", cwd: "E:/proj", items: [{ name: "to-spec" }] });
  assert.deepEqual([...wf.installedOnDisk()], ["to-spec"]);
  wf.rescan();
  assert.equal(count("skill.installed"), 2, "轮末 + 可见 + 用过：立刻重问");
  assert.equal(wf.installedOnDisk(), null);

  host.visible = false;
  wf.note({ type: "skill.installed", cwd: "E:/proj", items: [{ name: "x" }] });
  wf.rescan();
  assert.equal(count("skill.installed"), 2, "不可见时只作废缓存，不立刻问");
  assert.equal(wf.installedOnDisk(), null);
  assert.equal(count("skill.installed"), 3, "切回工作流页时自己补问一帧");
});

test("installedOnDisk：请求丢了会重试（60 秒），不会让三态静默失效", () => {
  const { wf, count } = makeHost();
  const realNow = Date.now;
  try {
    Date.now = () => 1_000;
    assert.equal(wf.installedOnDisk(), null);
    assert.equal(count("skill.installed"), 1);
    Date.now = () => 30_000;
    assert.equal(wf.installedOnDisk(), null);
    assert.equal(count("skill.installed"), 1, "窗口内不重发");
    Date.now = () => 62_000;
    assert.equal(wf.installedOnDisk(), null);
    assert.equal(count("skill.installed"), 2, "过了 60 秒还没回帧，再要一次");
  } finally {
    Date.now = realNow;
  }
});
