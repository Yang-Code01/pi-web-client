/**
 * `/api/learning/*`（#865）：列表页要的四件事 —— 列台、建台、软删 / 恢复、读写存储位置。
 *
 * 这一层只验「HTTP 上看得见的东西」：状态码、返回体、坏请求不把进程带走。真文件系统（临时目录），
 * 不碰 pi、不碰模型 —— 提问的流式响应是 #866 的事，这里不占位。
 *
 *   node --experimental-strip-types bridge/tests/learning-http-unit.mjs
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
/** 停止那条测试用的学习台名字（别的用例临时建，名字不定）。 */
const SLUG = "db-index";
const parents = [];

/** 起一个真 HTTP 服务：路由不认领就 404，认领了自己写响应。 */
async function serve(extra = {}) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "learning-http-"));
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
    const handled = await handleLearningRoute({ url, req, res, store, readBody, json, ...extra });
    if (!handled) json(res, 404, { error: "no route" });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, p, body) => {
    const res = await fetch(`${base}${p}`, {
      method,
      headers: body ? { "content-type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json() };
  };
  return { base, call, server, store };
}

test.after(() => {
  for (const dir of parents) fs.rmSync(dir, { recursive: true, force: true });
});

test("列台 → 建台 → 再列：建完当场就在列表里", async () => {
  const { call, server } = await serve();
  try {
    const empty = await call("GET", `/api/learning/topics?ws=${encodeURIComponent(WS)}`);
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.body.topics, []);
    assert.equal(empty.body.location, "workspace", "默认跟着工作区");

    const made = await call("POST", "/api/learning/topics", { ws: WS, title: "想学什么：索引为什么快" });
    assert.equal(made.status, 200);
    assert.ok(made.body.topic.slug);

    const list = await call("GET", `/api/learning/topics?ws=${encodeURIComponent(WS)}`);
    assert.equal(list.body.topics.length, 1);
    assert.equal(list.body.topics[0].title, "想学什么：索引为什么快");
    assert.equal(list.body.topics[0].qaCount, 0);
  } finally {
    server.close();
  }
});

test("删两下的第二下：删完进回收处，列表里没了；恢复回来还在列表里", async () => {
  const { call, server } = await serve();
  try {
    const { body: made } = await call("POST", "/api/learning/topics", { ws: WS, title: "会被删掉的" });
    const slug = made.topic.slug;
    const gone = await call("POST", `/api/learning/topics/${slug}/delete`, { ws: WS });
    assert.equal(gone.status, 200);
    assert.ok(gone.body.name.endsWith(slug));

    const after = await call("GET", `/api/learning/topics?ws=${encodeURIComponent(WS)}`);
    assert.deepEqual(after.body.topics, []);

    const trash = await call("GET", `/api/learning/deleted?ws=${encodeURIComponent(WS)}`);
    assert.equal(trash.body.items.length, 1);
    assert.equal(trash.body.items[0].title, "会被删掉的");

    const back = await call("POST", "/api/learning/deleted/restore", { ws: WS, name: gone.body.name });
    assert.equal(back.status, 200);
    assert.equal(back.body.slug, slug);
    const again = await call("GET", `/api/learning/topics?ws=${encodeURIComponent(WS)}`);
    assert.deepEqual(
      again.body.topics.map((t) => t.slug),
      [slug],
    );
  } finally {
    server.close();
  }
});

test("切存储位置：切到全局后列表是空的、但告诉页面「另一份在工作区有几份」", async () => {
  const { call, server } = await serve();
  try {
    await call("POST", "/api/learning/topics", { ws: WS, title: "跟着工作区的" });
    const cut = await call("POST", "/api/learning/settings", { location: "global" });
    assert.equal(cut.status, 200);
    assert.equal(cut.body.settings.location, "global");

    const list = await call("GET", `/api/learning/topics?ws=${encodeURIComponent(WS)}`);
    assert.deepEqual(list.body.topics, []);
    assert.equal(list.body.other.location, "workspace");
    assert.equal(list.body.other.count, 1);

    const read = await call("GET", `/api/learning/topics?ws=${encodeURIComponent(WS)}&location=workspace`);
    assert.equal(read.body.topics.length, 1, "另一份原地不动、照样能列");

    const back = await call("POST", "/api/learning/settings", { location: "workspace" });
    assert.equal(back.body.settings.location, "workspace");
  } finally {
    server.close();
  }
});

test("坏路径 / 找不到：400 与 404 各归各的，服务不塌", async () => {
  const { call, server } = await serve();
  try {
    const bad = await call("GET", `/api/learning/topics?ws=${encodeURIComponent("../../etc")}`);
    assert.equal(bad.status, 400);
    assert.ok(bad.body.error, "说清楚为什么不行");

    const badRestore = await call("POST", "/api/learning/deleted/restore", { ws: WS, name: "../ws" });
    assert.equal(badRestore.status, 400);

    const badLocation = await call("POST", "/api/learning/settings", { location: "everywhere" });
    assert.equal(badLocation.status, 400);

    const missing = await call("GET", `/api/learning/topics/nope-123?ws=${encodeURIComponent(WS)}`);
    assert.equal(missing.status, 404);

    const noRoute = await call("GET", "/api/learning/nothing-here");
    assert.equal(noRoute.status, 404, "不认识的路径交回给上层的 404");

    // 出错之后同一个服务照样能用。
    const ok = await call("GET", `/api/learning/topics?ws=${encodeURIComponent(WS)}`);
    assert.equal(ok.status, 200);
  } finally {
    server.close();
  }
});

test("选完模型存得住：POST settings 带 model/thinking，GET 回得来；不带就不动它", async () => {
  const { call, server } = await serve();
  try {
    const saved = await call("POST", "/api/learning/settings", {
      model: "wb2api/cn:glm-5.4",
      thinking: "high",
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.settings.location, "workspace", "只换模型时存储位置不该被打回默认");
    assert.equal(saved.body.settings.model, "wb2api/cn:glm-5.4");
    assert.equal(saved.body.settings.thinking, "high");

    const reread = await call("GET", "/api/learning/settings");
    assert.deepEqual(reread.body.settings, {
      location: "workspace",
      model: "wb2api/cn:glm-5.4",
      thinking: "high",
    });
    // 没挑过模型时真正在用的那一个（pi 全局的 defaultProvider + defaultModel）：页面拿它把
    // 「默认模型」四个字写成具体模型名。读的是这台机器的 pi 设置，所以只断言类型与形状。
    assert.equal(typeof reread.body.defaultModel, "string", "settings 要带上默认模型（可以是空串）");

    // 老请求（只有 location）照旧能用，模型不被清掉。
    const moved = await call("POST", "/api/learning/settings", { location: "global" });
    assert.equal(moved.body.settings.location, "global");
    assert.equal(moved.body.settings.model, "wb2api/cn:glm-5.4");

    // 只改一项：另一项原地不动（undefined 与空串不是一回事，空串才是「清掉」）。
    const level = await call("POST", "/api/learning/settings", { thinking: "low" });
    assert.equal(level.body.settings.model, "wb2api/cn:glm-5.4", "只改思考档位不能把模型清掉");
    assert.equal(level.body.settings.thinking, "low");

    const bad = await call("POST", "/api/learning/settings", { thinking: "insane" });
    assert.equal(bad.status, 400, "档位不认识就当场拒，别存进去等开题失败");
    assert.equal((await call("GET", "/api/learning/settings")).body.settings.thinking, "low");
  } finally {
    server.close();
  }
});

test("停止走明路：一条 POST 就把这条链的会话收掉（不等连接断，也不等模型跑完）", async () => {
  const stopped = [];
  const agent = {
    busy: () => true,
    ask: async () => ({ text: "", interrupted: true }),
    stop: (key) => stopped.push(key),
  };
  const { call, server } = await serve({ agent });
  try {
    const res = await call("POST", `/api/learning/topics/${SLUG}/stop`, { ws: WS, thread: "main" });
    assert.equal(res.status, 200);
    assert.equal(res.body.stopped, true);
    assert.deepEqual(stopped, [{ wsKey: WS, slug: SLUG, thread: "main" }], "停的就是这条链");

    // 没给 thread 就是主干：页面上的「停止」永远不带它。
    await call("POST", `/api/learning/topics/${SLUG}/stop`, { ws: WS });
    assert.equal(stopped[1].thread, "main");
  } finally {
    server.close();
  }
});

test("开题（#872）：建完是「准备中」，跑完写标题 + 底稿，列表跟着变", async () => {
  const { call, server } = await serve();
  try {
    const { body: made } = await call("POST", "/api/learning/topics", { ws: WS, title: "索引为什么快" });
    const slug = made.topic.slug;
    let list = await call("GET", `/api/learning/topics?ws=${encodeURIComponent(WS)}`);
    assert.equal(list.body.topics[0].preparing, true, "建完就是准备中");

    const saved = await call("POST", `/api/learning/topics/${slug}/meta`, {
      ws: WS,
      title: "B+ 树与索引",
      draft: '{"t":"text","md":"底稿"}' + String.fromCharCode(10),
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.topic.title, "B+ 树与索引");

    list = await call("GET", `/api/learning/topics?ws=${encodeURIComponent(WS)}`);
    assert.equal(list.body.topics[0].preparing, false, "跑完就不再是准备中");
    assert.equal(list.body.topics[0].title, "B+ 树与索引", "列表页不用刷新就是新标题");

    const read = await call("GET", `/api/learning/topics/${slug}?ws=${encodeURIComponent(WS)}`);
    assert.equal(
      read.body.meta.draft,
      '{"t":"text","md":"底稿"}' + String.fromCharCode(10),
      "底稿跟着读出来（后续提问要拼它）",
    );
  } finally {
    server.close();
  }
});

test("开题失败也能记下来：给 note 就算有结论，台子照样能读", async () => {
  const { call, server } = await serve();
  try {
    const { body: made } = await call("POST", "/api/learning/topics", { ws: WS, title: "开题会失败" });
    const slug = made.topic.slug;
    const saved = await call("POST", `/api/learning/topics/${slug}/meta`, { ws: WS, note: "桥没有回话" });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.topic.note, "桥没有回话");
    assert.ok(!saved.body.topic.preparing);
    const read = await call("GET", `/api/learning/topics/${slug}?ws=${encodeURIComponent(WS)}`);
    assert.equal(read.body.meta.title, "开题会失败", "标题没换就还是用户那句");

    const missing = await call("POST", "/api/learning/topics/nope-9/meta", { ws: WS, title: "x" });
    assert.equal(missing.status, 404);
  } finally {
    server.close();
  }
});

// ---------------------------------------------------------------- 追问链（#868）

/** 主干一条 + 从它长出来的链 c-1（两轮）+ 挂在 c-1 上的 c-2。 */
async function seedChains(store) {
  const made = store.createTopic({ wsKey: WS, title: "索引为什么快" });
  const slug = made.slug;
  const at = 1_700_000_000_000;
  store.writeQa({ wsKey: WS, slug, qa: { id: "qa-main", at, q: "索引为什么快", thread: "main", text: "{}" } });
  const anchor = { qa: "qa-main", start: 4, end: 6, text: "跳过" };
  store.writeQa({ wsKey: WS, slug, qa: { id: "c1-1", at: at + 10, q: "为什么叫跳过", thread: "c-1", anchor } });
  store.writeQa({ wsKey: WS, slug, qa: { id: "c1-2", at: at + 20, q: "还有呢", thread: "c-1" } });
  store.writeQa({
    wsKey: WS,
    slug,
    qa: {
      id: "c2-1",
      at: at + 30,
      q: "它是怎么跳的",
      thread: "c-2",
      anchor: { qa: "c1-2", start: 0, end: 2, text: "因为" },
    },
  });
  return slug;
}

test("读一份学习台：追问链跟着一起回来（主干不算链）", async () => {
  const { call, server, store } = await serve();
  try {
    const slug = await seedChains(store);
    const read = await call("GET", `/api/learning/topics/${slug}?ws=${encodeURIComponent(WS)}`);
    assert.equal(read.status, 200);
    assert.deepEqual(
      read.body.chains.map((chain) => chain.id),
      ["c-1", "c-2"],
    );
    assert.deepEqual(read.body.chains[0].anchor, { qa: "qa-main", start: 4, end: 6, text: "跳过" });
    assert.equal(read.body.chains[1].parent, "c-1");
    assert.equal(read.body.qa.length, 4, "问答照旧全量回来（页面自己按 thread 分组）");
  } finally {
    server.close();
  }
});

test("删一条链：它和挂在下面的链一起进回收处，回收处能列、能恢复", async () => {
  const { call, server, store } = await serve();
  try {
    const slug = await seedChains(store);
    const del = await call("POST", `/api/learning/topics/${slug}/chains/c-1/delete`, { ws: WS });
    assert.equal(del.status, 200);
    assert.equal(del.body.qa.length, 3, "级联删的三条合成一条回收记录");

    const after = await call("GET", `/api/learning/topics/${slug}?ws=${encodeURIComponent(WS)}`);
    assert.deepEqual(after.body.chains, [], "两条链都不见了");
    assert.deepEqual(
      after.body.qa.map((qa) => qa.id),
      ["qa-main"],
      "主干还在",
    );

    const trash = await call("GET", `/api/learning/topics/${slug}/chains/deleted?ws=${encodeURIComponent(WS)}`);
    assert.equal(trash.status, 200);
    assert.equal(trash.body.items.length, 1);
    assert.equal(trash.body.items[0].chain, "c-1");
    assert.equal(trash.body.items[0].qaCount, 3);

    const back = await call("POST", `/api/learning/topics/${slug}/chains/restore`, {
      ws: WS,
      name: trash.body.items[0].name,
    });
    assert.equal(back.status, 200);
    assert.equal(back.body.restored, 3);
    const listed = await call("GET", `/api/learning/topics/${slug}/chains/deleted?ws=${encodeURIComponent(WS)}`);
    assert.deepEqual(listed.body.items, [], "恢复之后回收处空了");
  } finally {
    server.close();
  }
});

test("链的坏请求：坏 id 400、不存在的链 404、名字不合法 400，都不把服务带塌", async () => {
  const { call, server, store } = await serve();
  try {
    const slug = await seedChains(store);
    assert.equal((await call("POST", `/api/learning/topics/${slug}/chains/main/delete`, { ws: WS })).status, 400);
    assert.equal((await call("POST", `/api/learning/topics/${slug}/chains/c-9/delete`, { ws: WS })).status, 404);
    assert.equal(
      (await call("POST", `/api/learning/topics/${slug}/chains/restore`, { ws: WS, name: "../x" })).status,
      400,
    );
    assert.equal(
      (await call("GET", `/api/learning/topics/nope-1/chains/deleted?ws=${WS}`)).status,
      200,
      "空台也照常回空列表",
    );
    // 服务还活着：紧接着列一次台子
    assert.equal((await call("GET", `/api/learning/topics?ws=${encodeURIComponent(WS)}`)).status, 200);
  } finally {
    server.close();
  }
});

// ---------------------------------------------------------------- 标记与页颜色（#870）

test("改写一条问答的看法：POST /qa/<id> 带上标记与页颜色，读回来还在", async () => {
  const { call, server, store } = await serve();
  try {
    const slug = await seedChains(store);
    const saved = await call("POST", `/api/learning/topics/${slug}/qa/qa-main`, {
      ws: WS,
      color: 5,
      marks: [{ start: 2, end: 4, text: "跳过" }],
      qmarks: [{ start: 0, end: 1, text: "索" }],
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.qa.color, 5);
    assert.deepEqual(saved.body.qa.marks, [{ start: 2, end: 4, text: "跳过" }]);
    const read = await call("GET", `/api/learning/topics/${slug}?ws=${encodeURIComponent(WS)}`);
    const row = read.body.qa.find((qa) => qa.id === "qa-main");
    assert.equal(row.color, 5);
    assert.deepEqual(row.qmarks, [{ start: 0, end: 1, text: "索" }]);
    assert.equal(row.q, "索引为什么快", "问题没被动过");

    const cleared = await call("POST", `/api/learning/topics/${slug}/qa/qa-main`, { ws: WS, color: null });
    assert.equal(cleared.body.qa.color, undefined, "null 是清掉那一档");
    assert.deepEqual(cleared.body.qa.marks, [{ start: 2, end: 4, text: "跳过" }], "没给的那项不动");
  } finally {
    server.close();
  }
});

test("看法写坏：颜色越界 400、问答不存在 404、坏标记逐条丢掉但请求成功", async () => {
  const { call, server, store } = await serve();
  try {
    const slug = await seedChains(store);
    assert.equal((await call("POST", `/api/learning/topics/${slug}/qa/qa-main`, { ws: WS, color: 18 })).status, 400);
    assert.equal((await call("POST", `/api/learning/topics/${slug}/qa/nope-1`, { ws: WS, color: 1 })).status, 404);
    const messy = await call("POST", `/api/learning/topics/${slug}/qa/qa-main`, {
      ws: WS,
      marks: [{ start: 9, end: 3, text: "反着的" }, { start: 0, end: 2, text: "好的" }, "不是对象"],
    });
    assert.equal(messy.status, 200);
    assert.deepEqual(messy.body.qa.marks, [{ start: 0, end: 2, text: "好的" }]);
  } finally {
    server.close();
  }
});

// ---------------------------------------------------------------- 复述与思维模型（#871）

test("思维模型：GET /thoughts 跨学习台给收藏的图；复述稿不计入列表页问答数", async () => {
  const { call, server, store } = await serve();
  try {
    const one = store.createTopic({ wsKey: WS, title: "索引" });
    const two = store.createTopic({ wsKey: WS, title: "哈希" });
    store.writeQa({
      wsKey: WS,
      slug: one.slug,
      qa: { id: "m1", at: 10, q: "问一", thread: "main", text: "答一", kept: [1] },
    });
    store.writeQa({
      wsKey: WS,
      slug: two.slug,
      qa: { id: "r1", at: 20, q: "复述", thread: "retell-m1", text: "复述稿", kept: [0] },
    });

    const thoughts = await call("GET", `/api/learning/thoughts?ws=${encodeURIComponent(WS)}`);
    assert.equal(thoughts.status, 200);
    assert.deepEqual(
      thoughts.body.items.map((item) => [item.qaId, item.title, item.kept]),
      [
        ["r1", "哈希", [0]],
        ["m1", "索引", [1]],
      ],
    );

    const list = await call("GET", `/api/learning/topics?ws=${encodeURIComponent(WS)}`);
    const row = list.body.topics.find((topic) => topic.slug === two.slug);
    assert.equal(row.qaCount, 0, "复述稿不是一轮问答");
    assert.equal(row.lastQuestion, null);

    const saved = await call("POST", `/api/learning/topics/${one.slug}/qa/m1`, { ws: WS, kept: [0, 2] });
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.body.qa.kept, [0, 2]);
    const cleared = await call("POST", `/api/learning/topics/${one.slug}/qa/m1`, { ws: WS, kept: [] });
    assert.deepEqual(cleared.body.qa.kept, [], "再点一下取消：空数组");
  } finally {
    server.close();
  }
});

// ---------------------------------------------------------------- 保存资料（#873）

test("读资料：GET /files 给回正文；带上级目录的 400、不存在 404、别的目录读不到", async () => {
  const { call, server, store } = await serve();
  try {
    const made = store.createTopic({ wsKey: WS, title: "索引为什么快" });
    const slug = made.slug;
    // 模型写下的那份资料：直接按目录结构落到 files/ 里（写那一侧归 #893，这里不模拟模型）。
    const files = path.join(store.root(), "ws");
    const hit = fs
      .readdirSync(files, { recursive: true, withFileTypes: true })
      .find((entry) => entry.isDirectory() && entry.name === "files");
    // 开题时 store 就会建好 files/；找不到说明夹具坏了 —— 宁可在这里炸，也别把文件写进进程 cwd。
    assert.ok(hit, "开题之后 topics/<slug>/files 应该存在");
    const base = path.join(hit.parentPath ?? hit.path, hit.name);
    fs.mkdirSync(path.dirname(path.join(base, "速查.md")), { recursive: true });
    fs.writeFileSync(path.join(base, "速查.md"), "# 速查\n跳过大半行\n");

    const got = await call(
      "GET",
      `/api/learning/files?ws=${encodeURIComponent(WS)}&slug=${slug}&path=files/${encodeURIComponent("速查.md")}`,
    );
    assert.equal(got.status, 200);
    assert.equal(got.body.text, "# 速查\n跳过大半行\n");

    const up = await call(
      "GET",
      `/api/learning/files?ws=${encodeURIComponent(WS)}&slug=${slug}&path=files/${encodeURIComponent("../topic.json")}`,
    );
    assert.equal(up.status, 400, "带上级目录的读不到");
    const inner = await call("GET", `/api/learning/files?ws=${encodeURIComponent(WS)}&slug=${slug}&path=topic.json`);
    assert.equal(inner.status, 400, "不在 files/ 下的读不到");
    const missing = await call(
      "GET",
      `/api/learning/files?ws=${encodeURIComponent(WS)}&slug=${slug}&path=files/nope.md`,
    );
    assert.equal(missing.status, 404);
  } finally {
    server.close();
  }
});
