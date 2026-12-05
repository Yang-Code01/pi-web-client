/**
 * 提问的 NDJSON 流（#866）：`POST /api/learning/topics/<slug>/ask`。
 *
 * 这一层的形状是「外部看得见的」：响应头是 NDJSON、帧只有四种、`reset` 之后前面作废、停止或断开
 * 时已出的内容存成「中断了」、同一条追问链第二次请求被明确拒、模型侧出错只回错误帧不影响进程。
 *
 * 模型那侧是假的（注入的 agent），所以不用 pi、不花模型调用。
 *
 *   node --experimental-strip-types bridge/tests/learning-ask-unit.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { json } from "../src/http-io.ts";

const { LearningStore } = await import("../src/learning/store.ts");
const { handleLearningRoute } = await import("../src/learning/http.ts");

const WS = "F:/proj-a";
const parents = [];

/** 假 agent：行为由用例指定，记下每一次 ask / stop。 */
function fakeAgent(behaviour = {}) {
  const calls = [];
  return {
    calls,
    busy: () => Boolean(behaviour.busy),
    stop: (key) => calls.push({ kind: "stop", key }),
    async ask(key, input) {
      calls.push({ kind: "ask", key, input });
      if (behaviour.fail) throw new Error("模型挂了");
      if (behaviour.reset) {
        input.onDelta?.("我查一下");
        input.onReset?.();
      }
      input.onDelta?.("第一段");
      input.onDelta?.("第二段");
      if (behaviour.hold) await new Promise((r) => setTimeout(r, behaviour.hold));
      // reset 之后前面那截作废：最终正文只有 reset 之后的「第一段第二段」（两条分支本来就应该一样）。
      return { text: "第一段第二段", interrupted: Boolean(behaviour.interrupted) };
    },
  };
}

async function serve(agent) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "learning-ask-"));
  parents.push(parent);
  const store = new LearningStore({ root: path.join(parent, "learning") });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const readBody = async (r) => {
      const chunks = [];
      for await (const c of r) chunks.push(c);
      const text = Buffer.concat(chunks).toString("utf8");
      return text ? JSON.parse(text) : {};
    };
    const handled = await handleLearningRoute({ url, req, res, store, agent, readBody, json });
    if (!handled) json(res, 404, { error: "no route" });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const made = await store.createTopic({ wsKey: WS, title: "索引" });
  return { base, server, store, slug: made.slug };
}

/** 把一整个 NDJSON 响应拆成帧。 */
const framesOf = (text) =>
  text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));

test.after(() => {
  for (const dir of parents) fs.rmSync(dir, { recursive: true, force: true });
});

test("正常一问：先若干 delta，最后一帧 done 带全文与 interrupted:false", async () => {
  const agent = fakeAgent();
  const { base, server, slug } = await serve(agent);
  try {
    const res = await fetch(`${base}/api/learning/topics/${slug}/ask`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ws: WS, q: "索引为什么快" }),
    });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /application\/x-ndjson/);
    const frames = framesOf(await res.text());
    assert.deepEqual(
      frames.map((f) => Object.keys(f)[0]),
      ["delta", "delta", "done"],
      `帧的顺序是「边收边发，最后一帧 done」（实际 ${JSON.stringify(frames)}）`,
    );
    assert.equal(frames[0].delta, "第一段");
    assert.equal(frames[2].done, true);
    assert.equal(frames[2].text, "第一段第二段");
    assert.equal(frames[2].interrupted, false);
    assert.equal(agent.calls[0].input.text, "索引为什么快");
  } finally {
    server.close();
  }
});

test("模型去查资料：先来一帧 reset（前面作废），回来的正文只有 reset 之后的", async () => {
  const agent = fakeAgent({ reset: true });
  const { base, server, slug } = await serve(agent);
  try {
    const res = await fetch(`${base}/api/learning/topics/${slug}/ask`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ws: WS, q: "要查资料的问" }),
    });
    const frames = framesOf(await res.text());
    const reset = frames.findIndex((f) => f.reset === true);
    assert.ok(reset > 0, `要有 reset 帧（实际 ${JSON.stringify(frames)}）`);
    assert.equal(frames[reset].status, "reset");
    assert.equal(frames.at(-1).done, true);
  } finally {
    server.close();
  }
});

test("停下来（客户端断开）：桥收到 stop，已出的内容存成「中断了」", async () => {
  const agent = fakeAgent({ hold: 400, interrupted: true });
  const { base, server, store, slug } = await serve(agent);
  try {
    const ctrl = new AbortController();
    const pending = fetch(`${base}/api/learning/topics/${slug}/ask`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ws: WS, q: "会被停掉的一问" }),
      signal: ctrl.signal,
    }).catch(() => null);
    await new Promise((r) => setTimeout(r, 120));
    ctrl.abort();
    await pending;
    // 服务端要下一次写才会发现对端没了（Node 的 close 事件就是这么来的），所以等到这一轮过完再断言。
    await new Promise((r) => setTimeout(r, 800));
    assert.ok(
      agent.calls.some((c) => c.kind === "stop"),
      "断开时桥要真的把会话停掉（不然进程一直挂着）",
    );
    const rows = store.readTopic({ wsKey: WS, slug }).qa;
    assert.equal(rows.length, 1, "停下来之前收到的内容不能丢");
    assert.equal(rows[0].interrupted, true, "存成「中断了」");
    assert.equal(rows[0].q, "会被停掉的一问");
  } finally {
    server.close();
  }
});

test("同一时刻只允许一次：第二条请求被 409 拒绝，不会插队", async () => {
  const agent = fakeAgent({ busy: true });
  const { base, server, slug } = await serve(agent);
  try {
    const res = await fetch(`${base}/api/learning/topics/${slug}/ask`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ws: WS, q: "第二问" }),
    });
    assert.equal(res.status, 409);
    const body = await res.json();
    assert.match(body.error, /正在回答/);
    assert.equal(agent.calls.length, 0, "被拒的请求根本不该交给模型");
  } finally {
    server.close();
  }
});

test("模型挂了：回一帧 error（带已出的部分），桥不塌，下一条请求照常", async () => {
  const agent = fakeAgent({ fail: true });
  const { base, server, slug } = await serve(agent);
  try {
    const res = await fetch(`${base}/api/learning/topics/${slug}/ask`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ws: WS, q: "会挂的一问" }),
    });
    assert.equal(res.status, 200, "流已经开始写了，状态码只能是 200；错误在帧里");
    const frames = framesOf(await res.text());
    const last = frames.at(-1);
    assert.equal(last.error, true);
    assert.match(last.message, /模型挂了/);
    assert.equal(typeof last.partial, "string");

    // 桥还在：同一条路径的下一次请求照样能跑（这里换了另一个 agent 不好换，就验 404 路径仍正常）。
    const missing = await fetch(`${base}/api/learning/topics/nope/ask`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ws: WS, q: "x" }),
    });
    assert.equal(missing.status, 404);
  } finally {
    server.close();
  }
});

test("没有这个问题 / 空问题：400，不交给模型", async () => {
  const agent = fakeAgent();
  const { base, server, slug } = await serve(agent);
  try {
    const empty = await fetch(`${base}/api/learning/topics/${slug}/ask`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ws: WS, q: "   " }),
    });
    assert.equal(empty.status, 400);
    assert.equal(agent.calls.length, 0);
  } finally {
    server.close();
  }
});

test('开题那一轮不落成问答：`thread: "opening"` 的正文留在 draft 里，不进 qa/', async () => {
  const agent = fakeAgent();
  const { base, server, store, slug } = await serve(agent);
  const post = async (body) => {
    const res = await fetch(`${base}/api/learning/topics/${slug}/ask`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ws: WS, ...body }),
    });
    return { status: res.status, text: await res.text() };
  };
  try {
    const opening = await post({ q: "开题", thread: "opening" });
    assert.equal(opening.status, 200);
    assert.match(opening.text, /第一段/, "开题那一轮照样有回答");

    await post({ q: "真问题" });
    const read = store.readTopic({ wsKey: WS, slug });
    assert.equal(read.qa.length, 1, "只有用户真正问的那一句进了 qa/");
    assert.equal(read.qa[0].q, "真问题");
  } finally {
    server.close();
  }
});

test("发给模型的那段与历史里那一句可以不同：`prompt` 进模型，`q` 进 qa/", async () => {
  const agent = fakeAgent();
  const { base, server, store, slug } = await serve(agent);
  try {
    await fetch(`${base}/api/learning/topics/${slug}/ask`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ws: WS,
        q: "短问题",
        prompt: "【这个学习台的底稿】\n底稿正文\n\n【这一次的问题】\n短问题",
      }),
    });
    const asked = agent.calls.find((c) => c.kind === "ask");
    assert.match(asked.input.text, /底稿正文/, "模型收到的是拼过的那段");
    const read = store.readTopic({ wsKey: WS, slug });
    assert.equal(read.qa[0].q, "短问题", "历史里存的是短的那一句");
  } finally {
    server.close();
  }
});

// ---------------------------------------------------------------- 追问链的锚点（#868）

const askWith = (base, slug, body) =>
  fetch(`${base}/api/learning/topics/${slug}/ask`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }).then((res) => res.text());

test("追问链的提问带着锚点落盘：哪条回答的第几个字到第几个字", async () => {
  const agent = fakeAgent();
  const { base, server, store, slug } = await serve(agent);
  try {
    await fetch(`${base}/api/learning/topics/${slug}/ask`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ws: WS, q: "索引为什么快", thread: "main" }),
    });
    const main = store.readTopic({ wsKey: WS, slug }).qa[0];

    await askWith(base, slug, {
      ws: WS,
      q: "为什么叫跳过",
      thread: "c-1",
      anchor: { qa: main.id, start: 3, end: 5, text: "跳过" },
    });
    const read = store.readTopic({ wsKey: WS, slug });
    const chainQa = read.qa.find((qa) => qa.thread === "c-1");
    assert.deepEqual(chainQa.anchor, { qa: main.id, start: 3, end: 5, text: "跳过" });
    assert.equal(chainQa.q, "为什么叫跳过", "落盘的是短的那一句");
    const chains = store.listChains({ wsKey: WS, slug });
    assert.deepEqual(
      chains.map((chain) => chain.id),
      ["c-1"],
    );
    assert.equal(chains[0].anchor.qa, main.id);
  } finally {
    server.close();
  }
});

test("锚点写坏了不牵连这一句：选文没了就只丢锚点，问题照样答", async () => {
  const agent = fakeAgent();
  const { base, server, store, slug } = await serve(agent);
  try {
    await fetch(`${base}/api/learning/topics/${slug}/ask`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ws: WS, q: "主干", thread: "main" }),
    });
    const main = store.readTopic({ wsKey: WS, slug }).qa[0];
    const bad = [
      { qa: main.id, start: 5, end: 3, text: "反着的" },
      { qa: main.id, start: 0, end: 2, text: "   " },
      { qa: main.id, start: "0", end: 2, text: "不是数字" },
      { qa: "no-such-qa", start: 0, end: 2, text: "找不到那条回答" },
      "不是对象",
      null,
    ];
    for (const anchor of bad) {
      const raw = await askWith(base, slug, { ws: WS, q: "还是问", thread: "c-2", anchor });
      assert.match(raw, /"done":true/, JSON.stringify(anchor));
      const saved = store.readTopic({ wsKey: WS, slug }).qa.filter((qa) => qa.thread === "c-2");
      assert.equal(saved.length, bad.indexOf(anchor) + 1, "每一句都落了盘（坏锚点不是拒绝的理由）");
      assert.equal(saved[saved.length - 1].anchor, undefined, `坏锚点不该落盘：${JSON.stringify(anchor)}`);
    }
  } finally {
    server.close();
  }
});

test("锚点选文过长会被截到上限，区间跟着夹回来", async () => {
  const agent = fakeAgent();
  const { base, server, store, slug } = await serve(agent);
  try {
    await fetch(`${base}/api/learning/topics/${slug}/ask`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ws: WS, q: "主干", thread: "main" }),
    });
    const main = store.readTopic({ wsKey: WS, slug }).qa[0];
    const long = "字".repeat(5000);
    await askWith(base, slug, {
      ws: WS,
      q: "选了一大段",
      thread: "c-3",
      anchor: { qa: main.id, start: 10, end: 10 + long.length, text: long },
    });
    const chainQa = store.readTopic({ wsKey: WS, slug }).qa.find((qa) => qa.thread === "c-3");
    assert.ok(chainQa.anchor.text.length <= 2000, "选文按上限截断");
    assert.equal(chainQa.anchor.end - chainQa.anchor.start, chainQa.anchor.text.length, "区间与选文对得上");
  } finally {
    server.close();
  }
});

test("done 帧带回落盘的问答 id：刚答完的这一条当场就能被选中追问（#868）", async () => {
  const agent = fakeAgent();
  const { base, server, store, slug } = await serve(agent);
  try {
    const raw = await askWith(base, slug, { ws: WS, q: "索引为什么快", thread: "main" });
    const done = framesOf(raw).find((frame) => frame.done === true) ?? {};
    assert.ok(done.id, "done 帧里有 id");
    const saved = store.readTopic({ wsKey: WS, slug }).qa;
    assert.equal(saved.length, 1);
    assert.equal(saved[0].id, done.id, "带回来的就是落在 qa/ 里的那一条");
    // 开题那一轮不落盘，也就不带 id。
    const opening = await askWith(base, slug, { ws: WS, q: "开题", thread: "opening" });
    assert.equal(framesOf(opening).find((frame) => frame.done === true)?.id, undefined);
  } finally {
    server.close();
  }
});
