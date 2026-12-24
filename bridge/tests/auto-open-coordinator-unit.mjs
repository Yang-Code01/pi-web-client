/**
 * 自动呼出协调器判定与置前状态机单测（#1117 T1，切片 B）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const SRC = path.resolve(import.meta.dirname, "../src");
const { AutoOpen } = await import(pathToFileURL(path.join(SRC, "auto-open.ts")).href);

function makeEnv(overrides = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-ao-trig-"));
  const configFile = path.join(tmp, "auto-open.json");
  const { initialConfig = { enabled: true }, ...hostOverrides } = typeof overrides === "function" ? {} : overrides;
  if (initialConfig !== null) fs.writeFileSync(configFile, JSON.stringify(initialConfig));
  const opened = [];
  const sent = [];
  const focusCalls = [];
  const localClient = { id: "local-1", readyState: 1, publicReq: false, send() {} };
  const pubClient = { id: "pub-1", readyState: 1, publicReq: true, send() {} };
  const state = {
    anyLocal: false,
    muted: new Set(),
    sessions: {
      s1: { owned: true, scratch: false },
      s2: { owned: true, scratch: false },
      sScratch: { owned: true, scratch: true },
      sTerm: { owned: false, scratch: false },
    },
    pending: new Set(),
    localClients: [localClient],
  };
  const host = {
    configFile,
    pagePort: () => 17864,
    openPage: (u) => opened.push(u),
    isMuted: (sid) => state.muted.has(sid),
    canOpenSession: (sid) => {
      const s = state.sessions[sid];
      return Boolean(s && s.owned && !s.scratch);
    },
    isItemStillPending: (_sid, id) => state.pending.has(id),
    clients: () => [...state.localClients, pubClient],
    isLocalClient: (c) => !c.publicReq,
    anyLocalPresent: () => state.anyLocal,
    send: (c, f) => sent.push({ c, f }),
    broadcast: () => {},
    focusWindow: async (hint) => {
      focusCalls.push(hint);
      return false;
    },
    ...(typeof overrides === "function" ? overrides({ focusCalls }) : hostOverrides),
  };
  const ao = new AutoOpen(host);
  const ask = (id, sid = "s1", extra = {}) => {
    state.pending.add(id);
    ao.onAsk({
      id,
      sessionId: sid,
      sessionName: `会话-${sid}`,
      questions: [{ prompt: `问题 ${id} 内容` }, { prompt: "第二题" }],
      ...extra,
    });
  };
  const approval = (id, sid = "s2") => {
    state.pending.add(id);
    ao.onApproval({ id, sessionId: sid, title: "需要确认", message: "npm run build" });
  };
  const cleanup = () => {
    ao.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  };
  return { ao, host, state, opened, sent, focusCalls, localClient, pubClient, ask, approval, cleanup };
}

const tick = () => new Promise((r) => setTimeout(r, 20));

test("默认配置（无 auto-open.json）下不自动呼出也不跑置前", async () => {
  const env = makeEnv({ initialConfig: null });
  try {
    assert.equal(env.ao.stateSnapshot().enabled, false);
    assert.equal(env.ao.stateSnapshot().effectiveEnabled, false);
    env.ask("d1");
    env.approval("d2");
    await tick();
    assert.equal(env.opened.length, 0);
    assert.equal(env.focusCalls.length, 0);
  } finally {
    env.cleanup();
  }
});

test("本机 anyLocalPresent 为 true 时不呼出且不记 seen；切走后同 id 仍能呼出；呼出后去重", async () => {
  const env = makeEnv();
  try {
    env.state.anyLocal = true;
    env.ask("a1");
    await tick();
    assert.equal(env.opened.length, 0);
    assert.equal(env.focusCalls.length, 0);

    // 人切走，同一个 id 再次触发（本机无连接 → 直接深链）
    env.state.anyLocal = false;
    env.state.localClients = [];
    env.ask("a1");
    await tick();
    assert.equal(env.opened.length, 1);
    assert.equal(env.opened[0], "http://127.0.0.1:17864/?autoOpen=a1#/s/s1");

    // 同一 id 再来不重复呼出
    env.ask("a1");
    await tick();
    assert.equal(env.opened.length, 1);
  } finally {
    env.cleanup();
  }
});

test("只有隧道客户端连着（本机 connected 为空）时即使隧道 present 也照常深链；排除 A 层/静音/随手问/非 owned", async () => {
  const env = makeEnv();
  try {
    env.state.localClients = [];
    env.state.anyLocal = false; // 隧道 present 但 anyLocalPresent=false

    env.state.muted.add("s1");
    env.ask("m1", "s1");
    env.ask("scr1", "sScratch");
    env.ask("t1", "sTerm");
    env.ask("en1", "s1");
    env.state.muted.delete("s1");
    env.ask("ok1", "s1");
    env.approval("ok2", "s2");
    await tick();
    assert.deepEqual(env.opened, [
      "http://127.0.0.1:17864/?autoOpen=ok1#/s/s1",
      "http://127.0.0.1:17864/?autoOpen=ok2#/s/s2",
    ]);

    // A 层关闭不呼出
    await env.ao.handleFrame(
      { type: "auto.open.set", action: "mute-today" },
      { publicReq: false, send: () => {}, requireStepUp: async () => true },
    );
    env.ask("off1", "s1");
    await tick();
    assert.equal(env.opened.length, 2);

    // B 层关闭不影响 A 层深链呼出
    await env.ao.handleFrame(
      { type: "auto.open.set", action: "explain-never" },
      { publicReq: false, send: () => {}, requireStepUp: async () => true },
    );
    await env.ao.handleFrame(
      { type: "auto.open.set", action: "resume-today" },
      { publicReq: false, send: () => {}, requireStepUp: async () => true },
    );
    env.ask("boff1", "s1");
    await tick();
    assert.equal(env.opened.length, 3);
  } finally {
    env.cleanup();
  }
});

test("有本机客户端：focusWindow=true 只给单个本机客户端发 auto.open.show（优先最近 present），绝不给隧道发", async () => {
  const local2 = { id: "local-2", readyState: 1, publicReq: false, send() {} };
  const env = makeEnv(({ focusCalls: fc }) => ({
    focusWindow: async (hint) => {
      fc.push(hint);
      return true;
    },
    lastPresentAt: (c) => (c.id === "local-2" ? 200 : c.id === "local-1" ? 100 : 0),
  }));
  env.state.localClients.push(local2);
  try {
    env.ask("q1", "s1");
    env.ask("q1", "s1"); // 同事件重放去重
    await tick();
    assert.equal(env.focusCalls.length, 1);
    assert.deepEqual(env.focusCalls[0], { itemId: "q1", sessionId: "s1" });
    assert.equal(env.opened.length, 0);
    assert.equal(env.sent.length, 1);
    assert.equal(env.sent[0].c.id, "local-2");
    assert.deepEqual(env.sent[0].f, {
      type: "auto.open.show",
      sessionId: "s1",
      itemId: "q1",
      kind: "ask",
      sessionName: "会话-s1",
      preview: "问题 q1 内容",
      questionCount: 2,
    });
  } finally {
    env.cleanup();
  }
});

test("并发置前合并：只跑一次 focusWindow；主目标被答掉时落到候选第一个存活项；全没了则取消", async () => {
  const resolvers = [];
  const env = makeEnv({
    focusWindow: (hint) =>
      new Promise((resolve) => {
        resolvers.push({ hint, resolve });
      }),
  });
  try {
    env.ask("m1", "s1");
    env.ask("c1", "s2");
    env.approval("c2", "s2");
    assert.equal(resolvers.length, 1); // 不并发第二个置前

    // 主目标 m1 在置前途中被答掉
    env.state.pending.delete("m1");
    resolvers[0].resolve(true);
    await tick();
    assert.equal(env.opened.length, 0);
    assert.equal(env.sent.length, 1);
    assert.equal(env.sent[0].f.itemId, "c1");
    assert.equal(env.sent[0].f.sessionId, "s2");
    assert.equal(env.sent[0].f.kind, "ask");

    // 新一轮：全部候选在置前途中消失 → 取消呼出（不发 show、不开深链）
    env.ask("m2", "s1");
    env.ask("c3", "s2");
    assert.equal(resolvers.length, 2);
    env.state.pending.clear();
    resolvers[1].resolve(true);
    await tick();
    assert.equal(env.sent.length, 1);
    assert.equal(env.opened.length, 0);
  } finally {
    env.cleanup();
  }
});

test("置前回调前复查：A 层被关则放弃；静音候选被跳过；focusWindow=false / 超时 / 本机全断开回退深链", async () => {
  const resolvers = [];
  let mode = "defer";
  const env = makeEnv({
    focusWindow: () => {
      if (mode === "false") return Promise.resolve(false);
      if (mode === "defer") return new Promise((resolve) => resolvers.push(resolve));
      return Promise.resolve(true);
    },
    focusTimeoutMs: 80,
  });
  const setLocal = async (payload) =>
    env.ao.handleFrame(
      { type: "auto.open.set", ...payload },
      { publicReq: false, send: () => {}, requireStepUp: async () => true },
    );
  try {
    // 1. 置前途中 A 层被 mute-today 关掉 → 放弃
    env.ask("k1");
    await setLocal({ action: "mute-today" });
    resolvers.shift()(true);
    await tick();
    assert.equal(env.sent.length, 0);
    assert.equal(env.opened.length, 0);
    await setLocal({ action: "resume-today" });

    // 2. focusWindow=false → 深链
    mode = "false";
    env.ask("k2", "s1");
    await tick();
    assert.deepEqual(env.opened, ["http://127.0.0.1:17864/?autoOpen=k2#/s/s1"]);

    // 3. focusWindow=true 但返回时本机客户端已全部断开 → 回退深链
    mode = "true";
    env.ask("k3", "s1");
    // k3 同步 resolve(true)，在 then 前先断开
    env.state.localClients = [];
    await tick();
    assert.equal(env.opened.at(-1), "http://127.0.0.1:17864/?autoOpen=k3#/s/s1");

    // 4. 超时护栏：focusWindow 永不 settle → 超时回退深链
    env.state.localClients = [env.localClient];
    mode = "defer";
    env.ask("k4", "s2");
    await new Promise((r) => setTimeout(r, 140));
    assert.equal(env.opened.at(-1), "http://127.0.0.1:17864/?autoOpen=k4#/s/s2");

    // 5. 候选中静音项被跳过，落到未静音项
    resolvers.length = 0;
    env.ask("s-muted", "s1");
    env.ask("s-live", "s2");
    env.state.muted.add("s1");
    resolvers[0](true);
    await tick();
    assert.equal(env.sent.at(-1).f.itemId, "s-live");
  } finally {
    env.cleanup();
  }
});

test("置前任务在途时本机客户端全断开，新 ask 合并进在途任务而不是立即开深链（避免双窗口）", async () => {
  const resolvers = [];
  const env = makeEnv({
    focusWindow: () => new Promise((resolve) => resolvers.push(resolve)),
  });
  try {
    env.ask("job-main", "s1");
    assert.equal(resolvers.length, 1);
    // 置前途中所有本机客户端断开
    env.state.localClients = [];
    env.ask("job-late", "s2");
    assert.equal(env.opened.length, 0, "在途任务未结算前不应立即 openPage 开第一个深链");
    // 置前失败（false）→ settleFocus 统一为首个存活目标只开一次深链
    resolvers[0](false);
    await tick();
    assert.equal(env.opened.length, 1);
    assert.ok(env.opened[0].includes("job-main"));
  } finally {
    env.cleanup();
  }
});
