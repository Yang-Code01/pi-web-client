/**
 * 学习台的落盘层（#865）：建台 / 列台 / 写问答 / 软删 / 按目录名恢复 / 两套存储根 / 路径穿越。
 *
 * 这一层只跟真文件系统打交道 —— 探针与页面都靠它，所以它自己必须先把「两个工作区互不串」「删了
 * 还能捞回来」「拿到 `../` 不许写到根外面」这三件事钉死。上面的事（开题、AI、渲染）都不在这里。
 *
 *   node --experimental-strip-types bridge/tests/learning-store-unit.mjs
 *   （Node 22 要加 `--experimental-strip-types`；Node 26 起类型剥离默认开启。）
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const { LearningStore } = await import("../src/learning/store.ts");

const WS_A = "F:/proj-a";
const WS_B = "F:/proj-b";
/** 路径校验的报错只保证「说了这是路径问题」，不锁死整句文案。 */
const BAD_PATH = /路径|path|非法|invalid/i;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 每个用例一个干净根目录：互不干扰，也不会在仓库里留下东西。 */
const made = [];
function freshRoot() {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "learning-store-"));
  made.push(parent);
  // 根放在一层自己的父目录下面：要验证「没写到根外面」时，数的目录只要看这一层。
  const root = path.join(parent, "learning");
  fs.mkdirSync(root);
  return { parent, root, store: new LearningStore({ root }) };
}

test.after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

test("建台：立刻能在列表里看到，标题就是用户写的那句话", () => {
  const { store } = freshRoot();
  const made = store.createTopic({ wsKey: WS_A, title: "想学什么：数据库索引为什么快" });
  assert.ok(made.slug, "建台当场就该有 slug（不能等开题）");
  const list = store.listTopics({ wsKey: WS_A });
  assert.equal(list.length, 1);
  assert.equal(list[0].slug, made.slug);
  assert.equal(list[0].title, "想学什么：数据库索引为什么快", "开题跑完之前，标题先用用户那句话");
  assert.equal(list[0].qaCount, 0);
  assert.equal(list[0].lastQuestion, null);
});

test("列台：按最近使用排；两个工作区各自独立", async () => {
  const { store } = freshRoot();
  const first = store.createTopic({ wsKey: WS_A, title: "先建的那个" });
  const second = store.createTopic({ wsKey: WS_A, title: "后建的那个" });
  await sleep(6);
  store.writeQa({ wsKey: WS_A, slug: first.slug, qa: { id: "q1", q: "又问了一句", at: Date.now() } });
  assert.deepEqual(
    store.listTopics({ wsKey: WS_A }).map((t) => t.slug),
    [first.slug, second.slug],
    "刚问过话的那个排到最前",
  );

  const other = store.createTopic({ wsKey: WS_B, title: "另一个工作区的" });
  assert.deepEqual(
    store.listTopics({ wsKey: WS_B }).map((t) => t.slug),
    [other.slug],
    "别的学习台不会串到这个工作区",
  );
  assert.equal(store.listTopics({ wsKey: WS_A }).length, 2);
});

test("写问答：一个问答一个文件，列台能读出「最后问的问题」与问答数", () => {
  const { store } = freshRoot();
  const { slug } = store.createTopic({ wsKey: WS_A, title: "索引" });
  store.writeQa({ wsKey: WS_A, slug, qa: { id: "q1", q: "第一问", at: 1_000 } });
  store.writeQa({ wsKey: WS_A, slug, qa: { id: "q2", q: "第二问", at: 2_000 } });
  const row = store.listTopics({ wsKey: WS_A })[0];
  assert.equal(row.qaCount, 2);
  assert.equal(row.lastQuestion, "第二问", "最后问的那句按时间取，不按文件名");

  const detail = store.readTopic({ wsKey: WS_A, slug });
  assert.equal(detail.meta.title, "索引");
  assert.deepEqual(detail.qa.map((x) => x.id).sort(), ["q1", "q2"]);
  assert.equal(detail.qa.find((x) => x.id === "q2").q, "第二问");
});

test("软删：挪进回收处，列表里没了，但文件还在；按目录名改回去就恢复", () => {
  const { store } = freshRoot();
  const { slug } = store.createTopic({ wsKey: WS_A, title: "会被删掉的" });
  const gone = store.deleteTopic({ wsKey: WS_A, slug });
  assert.deepEqual(store.listTopics({ wsKey: WS_A }), [], "删掉就不在列表里了");
  assert.ok(gone.name.endsWith(slug), `回收处的名字带原 slug（实际 ${gone.name}）`);

  const trash = store.listDeleted({ wsKey: WS_A });
  assert.equal(trash.length, 1);
  assert.equal(trash[0].name, gone.name);
  assert.equal(trash[0].title, "会被删掉的", "回收处也认得它原来叫什么");

  const back = store.restoreTopic({ wsKey: WS_A, name: gone.name });
  assert.equal(back.slug, slug);
  assert.deepEqual(
    store.listTopics({ wsKey: WS_A }).map((t) => t.slug),
    [slug],
    "恢复之后回到原来的位置",
  );
  assert.equal(store.listDeleted({ wsKey: WS_A }).length, 0);
});

test("两套根：切到「全局一份」之后两个根都能列，切回来数据还在", () => {
  const { store } = freshRoot();
  const mine = store.createTopic({ wsKey: WS_A, title: "跟着工作区的" });
  assert.equal(store.settings().location, "workspace", "默认跟着工作区");

  store.setLocation("global");
  assert.equal(store.settings().location, "global");
  assert.deepEqual(store.listTopics({ wsKey: WS_A }), [], "切到全局之后看到的不是工作区那份");
  const shared = store.createTopic({ wsKey: WS_A, title: "全局那份" });
  assert.deepEqual(
    store.listTopics({ wsKey: WS_A }).map((t) => t.slug),
    [shared.slug],
  );

  const other = store.otherRoot({ wsKey: WS_A });
  assert.equal(other.location, "workspace");
  assert.equal(other.count, 1, "「另有一份在工作区」要数得出来");

  assert.deepEqual(
    store.listTopics({ wsKey: WS_A, location: "workspace" }).map((t) => t.slug),
    [mine.slug],
    "另一份原地不动、照样能列（只读打开就靠这条）",
  );

  store.setLocation("workspace");
  assert.deepEqual(
    store.listTopics({ wsKey: WS_A }).map((t) => t.slug),
    [mine.slug],
    "切回来数据都在",
  );
  assert.equal(store.otherRoot({ wsKey: WS_A }).count, 1, "反过来说全局那份也还在");
});

test("路径穿越：`../` 一律拒绝，不会在根外面落下任何东西", () => {
  const { parent, store } = freshRoot();
  const before = fs.readdirSync(parent).length;

  assert.throws(() => store.createTopic({ wsKey: "../../etc", title: "x" }), BAD_PATH, "wsKey 里的 ..");
  const { slug } = store.createTopic({ wsKey: WS_A, title: "正常的一个" });
  assert.throws(() => store.listTopics({ wsKey: "../.." }), BAD_PATH, "列台也不吃坏的 wsKey");
  assert.throws(() => store.readTopic({ wsKey: WS_A, slug: "../x" }), BAD_PATH, "slug 里的 ..");
  assert.throws(
    () => store.writeQa({ wsKey: WS_A, slug, qa: { id: "../../x", q: "q", at: 1 } }),
    BAD_PATH,
    "问答 id 里的 ..",
  );
  assert.throws(() => store.restoreTopic({ wsKey: WS_A, name: "../ws" }), BAD_PATH, "回收处名字里的 ..");
  assert.equal(fs.readdirSync(parent).length, before, "根外面没有多出任何目录");
});

test("切到「全局一份」之后，另一个工作区也看得见同一份", () => {
  const { store } = freshRoot();
  store.setLocation("global");
  const shared = store.createTopic({ wsKey: WS_A, title: "两个工作区共用的一份" });
  assert.deepEqual(
    store.listTopics({ wsKey: WS_B }).map((t) => t.slug),
    [shared.slug],
    "全局那份不属于某一个工作区：换一个工作区照样看得见",
  );
  // 切回工作区：两个工作区各自那份仍然互不相干，全局那一条不会跟着跑过来。
  store.setLocation("workspace");
  assert.deepEqual(store.listTopics({ wsKey: WS_B }), [], "工作区里还没建过东西");
  assert.deepEqual(store.listTopics({ wsKey: WS_A }), [], "切回工作区之后，那一条全局的记录不会跟着跑过来");
});

test("回收处按根分开：在全局根里删的，恢复也回全局根", () => {
  const { store } = freshRoot();
  const mine = store.createTopic({ wsKey: WS_A, title: "工作区那份" });
  store.setLocation("global");
  const shared = store.createTopic({ wsKey: WS_A, title: "全局那份" });
  const gone = store.deleteTopic({ wsKey: WS_A, slug: shared.slug });
  assert.equal(store.listDeleted({ wsKey: WS_A, location: "workspace" }).length, 0, "工作区根的回收处是空的");
  const back = store.restoreTopic({ wsKey: WS_A, name: gone.name });
  assert.equal(back.slug, shared.slug);
  assert.deepEqual(
    store.listTopics({ wsKey: WS_A, location: "workspace" }).map((t) => t.slug),
    [mine.slug],
    "工作区那份完全没被碰过",
  );
});

// ------------------------------------------------------------ 用哪个模型问（#866）

test("记下用哪个模型问：存进 settings.json，下一次读还是它", () => {
  const { store, root } = freshRoot();
  store.setModel({ model: "wb2api/cn:glm-5.4", thinking: "high" });
  assert.deepEqual(store.settings(), { location: "workspace", model: "wb2api/cn:glm-5.4", thinking: "high" });
  const onDisk = JSON.parse(fs.readFileSync(path.join(root, "settings.json"), "utf8"));
  assert.equal(onDisk.model, "wb2api/cn:glm-5.4", "重启桥之后还在（页面不再自己存一份）");
  assert.equal(onDisk.thinking, "high");
});

test("只给一样就只动一样；给空串是清掉那一样", () => {
  const { store } = freshRoot();
  store.setModel({ model: "wb2api/cn:glm-5.4", thinking: "high" });
  store.setModel({ thinking: "low" });
  assert.equal(store.settings().model, "wb2api/cn:glm-5.4", "只想换档位，模型别跟着丢");
  assert.equal(store.settings().thinking, "low");
  store.setModel({ model: "" });
  assert.equal(store.settings().model, undefined, "空串＝回到全局默认");
  assert.equal(store.settings().thinking, "low");
});

test("坏模型串进不去：带空白会被 `--model` 拆成两个参数，档位只认 pi 那几个", () => {
  const { store } = freshRoot();
  for (const model of ["wb2api/cn:glm 5.4", "wb2api/x\n--tools", "a".repeat(300)]) {
    assert.throws(() => store.setModel({ model }), /模型|model/i, JSON.stringify(model));
  }
  assert.throws(() => store.setModel({ thinking: "insane" }), /档位|thinking/i);
  assert.deepEqual(store.settings(), { location: "workspace" }, "坏输入一样都不许写进去");
});

test("换存储位置不动模型：两件事各记各的", () => {
  const { store } = freshRoot();
  store.setModel({ model: "wb2api/cn:glm-5.4", thinking: "high" });
  store.setLocation("global");
  assert.deepEqual(store.settings(), { location: "global", model: "wb2api/cn:glm-5.4", thinking: "high" });
});

// ------------------------------------------------------------ 开题（#872）

test("新开的学习台是「准备中」：开题还没跑完时列表页要能看出来", () => {
  const { store } = freshRoot();
  const made = store.createTopic({ wsKey: WS_A, title: "索引为什么快" });
  assert.equal(made.preparing, true);
  const row = store.listTopics({ wsKey: WS_A })[0];
  assert.equal(row.preparing, true, "列表页那一行也要带着这个标记");
  assert.equal(row.title, "索引为什么快", "开题跑完之前，标题先用用户那句");
});

test("开题跑完：标题换掉、底稿存下、准备中摘掉", () => {
  const { store } = freshRoot();
  const made = store.createTopic({ wsKey: WS_A, title: "索引为什么快" });
  const after = store.updateTopic({
    wsKey: WS_A,
    slug: made.slug,
    title: "B+ 树与索引",
    draft: '{"t":"text","md":"底稿第一行"}\n{"t":"start","items":["先问什么？"]}\n',
    preparing: false,
  });
  assert.equal(after.title, "B+ 树与索引");
  assert.match(after.draft, /底稿第一行/);
  assert.ok(!after.preparing, "跑完就不该再挂着「准备中」（字段直接不留）");

  const read = store.readTopic({ wsKey: WS_A, slug: made.slug });
  assert.equal(read.meta.title, "B+ 树与索引", "读一份时取的也是新标题");
  assert.equal(store.listTopics({ wsKey: WS_A })[0].preparing, false);
});

test("开题失败：学习台照样在，`preparing` 摘掉、原因能存进 note", () => {
  const { store } = freshRoot();
  const made = store.createTopic({ wsKey: WS_A, title: "开题会失败" });
  store.updateTopic({ wsKey: WS_A, slug: made.slug, preparing: false, note: "桥没有回话" });
  const read = store.readTopic({ wsKey: WS_A, slug: made.slug });
  assert.ok(!read.meta.preparing, "失败了也算「有结论」，别再显示准备中");
  assert.equal(read.meta.note, "桥没有回话", "失败原因写在 meta 上，页面直接显示");
  assert.equal(store.listTopics({ wsKey: WS_A }).length, 1, "台子还在");
});

test("改标题不清底稿，改底稿不清标题（各写各的）", () => {
  const { store } = freshRoot();
  const made = store.createTopic({ wsKey: WS_A, title: "原标题" });
  store.updateTopic({ wsKey: WS_A, slug: made.slug, draft: "底稿" });
  store.updateTopic({ wsKey: WS_A, slug: made.slug, title: "新标题" });
  const read = store.readTopic({ wsKey: WS_A, slug: made.slug });
  assert.equal(read.meta.title, "新标题");
  assert.equal(read.meta.draft, "底稿");
});

test("改一个不存在的学习台：报 not-found，不建目录", () => {
  const { store } = freshRoot();
  assert.throws(() => store.updateTopic({ wsKey: WS_A, slug: "nope-1", title: "x" }), /没有这个学习台/);
});

// ---------------------------------------------------------------- 追问链（#868）

/** 一条主干问答 + 一条从它长出来的链（链里两轮）。锚点是「正文第 4~6 个字」。 */
function seedChains(store) {
  const made = store.createTopic({ wsKey: WS_A, title: "索引为什么快" });
  const slug = made.slug;
  const at = 1_700_000_000_000;
  store.writeQa({ wsKey: WS_A, slug, qa: { id: "qa-main", at, q: "索引为什么快", thread: "main", text: "{}" } });
  const anchor = { qa: "qa-main", start: 4, end: 6, text: "跳过" };
  store.writeQa({
    wsKey: WS_A,
    slug,
    qa: { id: "c1-1", at: at + 10, q: "为什么叫跳过", thread: "c-1", anchor, text: "{}" },
  });
  store.writeQa({ wsKey: WS_A, slug, qa: { id: "c1-2", at: at + 20, q: "还有呢", thread: "c-1", text: "{}" } });
  store.writeQa({
    wsKey: WS_A,
    slug,
    qa: {
      id: "c2-1",
      at: at + 30,
      q: "那它是怎么跳的",
      thread: "c-2",
      anchor: { qa: "c1-1", start: 0, end: 2, text: "因为" },
      text: "{}",
    },
  });
  return { slug, at };
}

test("列链：主干不算链；链带着锚点、父链与轮数", () => {
  const { store } = freshRoot();
  const { slug } = seedChains(store);
  const chains = store.listChains({ wsKey: WS_A, slug });
  assert.deepEqual(
    chains.map((c) => c.id),
    ["c-1", "c-2"],
    "按第一次提问的时间排；主干（main）不是链",
  );
  const first = chains[0];
  assert.deepEqual(first.anchor, { qa: "qa-main", start: 4, end: 6, text: "跳过" });
  assert.equal(first.parent, null, "锚在主干的问答上：没有父链");
  assert.equal(first.qaCount, 2, "同一线程的两轮算同一条链");
  assert.equal(first.lastQuestion, "还有呢");
  assert.equal(chains[1].parent, "c-1", "父链由锚点落在哪条问答上推出来，不另存一份");
  assert.equal(chains[1].qaCount, 1);
});

test("删链：挂在它下面的链一起进回收处，主干与别的链不动", () => {
  const { store } = freshRoot();
  const { slug } = seedChains(store);
  const got = store.deleteChain({ wsKey: WS_A, slug, chainId: "c-1" });
  assert.ok(got.name, "回收处那条的名字");
  assert.equal(got.qa.length, 3, "c-1 两轮 + 挂在它下面的 c-2 一轮");
  assert.deepEqual(store.listChains({ wsKey: WS_A, slug }), [], "两条链都没了");
  const left = store.readTopic({ wsKey: WS_A, slug }).qa.map((qa) => qa.id);
  assert.deepEqual(left, ["qa-main"], "主干那一轮还在");
  const trash = store.listDeletedChains({ wsKey: WS_A, slug });
  assert.equal(trash.length, 1, "级联删的几条合成回收处的一条");
  assert.equal(trash[0].chain, "c-1");
  assert.equal(trash[0].qaCount, 3);
});

test("删一条没挂子链的：只挪它自己", () => {
  const { store } = freshRoot();
  const { slug } = seedChains(store);
  const got = store.deleteChain({ wsKey: WS_A, slug, chainId: "c-2" });
  assert.equal(got.qa.length, 1);
  assert.deepEqual(
    store.listChains({ wsKey: WS_A, slug }).map((c) => c.id),
    ["c-1"],
  );
});

test("恢复：问答文件回到原位，链又能列出来（级联的那几条一起）", () => {
  const { store } = freshRoot();
  const { slug } = seedChains(store);
  const name = store.deleteChain({ wsKey: WS_A, slug, chainId: "c-1" }).name;
  const back = store.restoreChain({ wsKey: WS_A, slug, name });
  assert.equal(back.chain, "c-1");
  assert.equal(back.restored, 3);
  assert.deepEqual(
    store.listChains({ wsKey: WS_A, slug }).map((c) => c.id),
    ["c-1", "c-2"],
  );
  assert.deepEqual(store.listDeletedChains({ wsKey: WS_A, slug }), [], "恢复之后回收处不再有它");
});

test("恢复撞上同一 id：不覆盖已有的那一份，跳过它", () => {
  const { store } = freshRoot();
  const { slug, at } = seedChains(store);
  const name = store.deleteChain({ wsKey: WS_A, slug, chainId: "c-2" }).name;
  store.writeQa({
    wsKey: WS_A,
    slug,
    qa: { id: "c2-1", at: at + 99, q: "后来又问过同一号", thread: "c-2", text: "{}" },
  });
  const back = store.restoreChain({ wsKey: WS_A, slug, name });
  assert.equal(back.restored, 0);
  assert.equal(back.skipped, 1);
  const read = store.readTopic({ wsKey: WS_A, slug });
  assert.equal(read.qa.find((qa) => qa.id === "c2-1").q, "后来又问过同一号", "原地那份不被旧文件盖掉");
});

test("链 id 校验：路径穿越与主干 / 开题这两个保留名都进不去", () => {
  const { store } = freshRoot();
  const { slug } = seedChains(store);
  for (const chainId of ["../c-1", "c-1/../x", "main", "opening", "", "C-1"]) {
    assert.throws(() => store.deleteChain({ wsKey: WS_A, slug, chainId }), BAD_PATH, chainId);
  }
  assert.equal(store.listChains({ wsKey: WS_A, slug }).length, 2, "一条都没被删掉");
});

test("回收处的链按时间倒序；同一个链名删两次各占一条", async () => {
  const { store } = freshRoot();
  const { slug, at } = seedChains(store);
  store.deleteChain({ wsKey: WS_A, slug, chainId: "c-1" });
  await sleep(4);
  store.writeQa({ wsKey: WS_A, slug, qa: { id: "c2-1", at: at + 50, q: "再来一次", thread: "c-2", text: "{}" } });
  store.deleteChain({ wsKey: WS_A, slug, chainId: "c-2" });
  const trash = store.listDeletedChains({ wsKey: WS_A, slug });
  assert.equal(trash.length, 2);
  assert.equal(trash[0].chain, "c-2", "最近删的排前面");
  assert.deepEqual(trash.map((row) => row.qaCount).sort(), [1, 3]);
});

// ---------------------------------------------------------------- 标记与页颜色（#870）

test("改写一条问答的标记与页颜色：只动给的那一项，问题与正文原样", () => {
  const { store } = freshRoot();
  const made = store.createTopic({ wsKey: WS_A, title: "索引为什么快" });
  const slug = made.slug;
  store.writeQa({
    wsKey: WS_A,
    slug,
    qa: { id: "qa-1", at: 1, q: "问", thread: "main", text: "答", interrupted: true },
  });

  const marked = store.updateQa({
    wsKey: WS_A,
    slug,
    id: "qa-1",
    marks: [{ start: 3, end: 5, text: "跳过" }],
  });
  assert.deepEqual(marked.marks, [{ start: 3, end: 5, text: "跳过" }]);
  assert.equal(marked.color, undefined, "没给的那一项不动");
  assert.equal(marked.text, "答", "正文原样");

  const colored = store.updateQa({ wsKey: WS_A, slug, id: "qa-1", color: 7 });
  assert.equal(colored.color, 7);
  assert.deepEqual(colored.marks, [{ start: 3, end: 5, text: "跳过" }], "改颜色不影响标记");
  assert.equal(colored.q, "问", "问题原样");
  assert.equal(colored.interrupted, true, "中断标记也原样");
});

test("页颜色只认 0~17：写成 18 / -1 / 字符串一律 400，不改文件", () => {
  const { store } = freshRoot();
  const made = store.createTopic({ wsKey: WS_A, title: "索引为什么快" });
  store.writeQa({ wsKey: WS_A, slug: made.slug, qa: { id: "qa-1", at: 1, q: "问", text: "答" } });
  for (const color of [18, -1, 3.5, "3"]) {
    assert.throws(
      () => store.updateQa({ wsKey: WS_A, slug: made.slug, id: "qa-1", color }),
      /颜色|color|档/i,
      String(color),
    );
  }
  assert.equal(store.readTopic({ wsKey: WS_A, slug: made.slug }).qa[0].color, undefined);
});

test("颜色给 null 是清掉；标记给空数组合法（全删）", () => {
  const { store } = freshRoot();
  const made = store.createTopic({ wsKey: WS_A, title: "索引为什么快" });
  store.writeQa({ wsKey: WS_A, slug: made.slug, qa: { id: "qa-1", at: 1, q: "问", text: "答" } });
  store.updateQa({ wsKey: WS_A, slug: made.slug, id: "qa-1", color: 4, marks: [{ start: 0, end: 1, text: "答" }] });
  const cleared = store.updateQa({ wsKey: WS_A, slug: made.slug, id: "qa-1", color: null, marks: [] });
  assert.equal(cleared.color, undefined);
  assert.deepEqual(cleared.marks, []);
});

test("标记的形状：偏移要整数、end 大于 start、原文不能空、数量有上限", () => {
  const { store } = freshRoot();
  const made = store.createTopic({ wsKey: WS_A, title: "索引为什么快" });
  const slug = made.slug;
  store.writeQa({ wsKey: WS_A, slug, qa: { id: "qa-1", at: 1, q: "问", text: "答" } });
  const got = store.updateQa({
    wsKey: WS_A,
    slug,
    id: "qa-1",
    marks: [
      { start: 0, end: 2, text: "好的" },
      { start: 5, end: 3, text: "反着的" },
      { start: 0, end: 2, text: "   " },
      { start: "1", end: 2, text: "不是数字" },
      { start: -3, end: 1, text: "负的" },
      "不是对象",
    ],
  });
  assert.deepEqual(got.marks, [{ start: 0, end: 2, text: "好的" }], "只留得下那一处合法的");
});

test("改一条不存在的问答：not-found，不建文件", () => {
  const { store } = freshRoot();
  const made = store.createTopic({ wsKey: WS_A, title: "索引为什么快" });
  assert.throws(() => store.updateQa({ wsKey: WS_A, slug: made.slug, id: "nope-1", color: 1 }), /没有这条问答/);
});

// ---------------------------------------------------------------- 复述与思维模型（#871）

test("复述那一轮不算追问链，也不进列表页的问答数", () => {
  const { store } = freshRoot();
  const made = store.createTopic({ wsKey: WS_A, title: "索引为什么快" });
  const slug = made.slug;
  store.writeQa({ wsKey: WS_A, slug, qa: { id: "m1", at: 10, q: "问", thread: "main", text: "答" } });
  store.writeQa({
    wsKey: WS_A,
    slug,
    qa: { id: "r1", at: 20, q: "我的复述", thread: "retell-m1", text: "复述的回答" },
  });
  const list = store.listTopics({ wsKey: WS_A });
  assert.equal(list[0].qaCount, 1, "列表页数的是一轮问答，不是复述稿");
  assert.equal(list[0].lastQuestion, "问", "「最后问的那句」不该被复述顶掉");
  assert.deepEqual(store.listChains({ wsKey: WS_A, slug }), [], "复述那一轮不是一条追问链");
  // 但复述稿本身还在（页面要读它）。
  assert.equal(store.readTopic({ wsKey: WS_A, slug }).qa.length, 2);
});

test("思维模型：跨学习台收集标了 kept 的问答，按时间倒序", async () => {
  const { store } = freshRoot();
  const one = store.createTopic({ wsKey: WS_A, title: "索引" });
  const two = store.createTopic({ wsKey: WS_A, title: "哈希" });
  store.writeQa({
    wsKey: WS_A,
    slug: one.slug,
    qa: { id: "m1", at: 10, q: "问一", thread: "main", text: "答一", kept: [1] },
  });
  await sleep(4);
  store.writeQa({
    wsKey: WS_A,
    slug: two.slug,
    qa: { id: "r9", at: 20, q: "复述", thread: "retell-m1", text: "复述稿", kept: [0, 2] },
  });
  store.writeQa({ wsKey: WS_A, slug: two.slug, qa: { id: "m2", at: 30, q: "没收藏", thread: "main", text: "答" } });
  const items = store.listThoughts({ wsKey: WS_A });
  assert.deepEqual(
    items.map((item) => [item.qaId, item.slug, item.title, item.kept]),
    [
      ["r9", two.slug, "哈希", [0, 2]],
      ["m1", one.slug, "索引", [1]],
    ],
  );
  assert.equal(items[0].text, "复述稿", "列表页要靠它把那几张图重画出来");
});

test("kept 只收非负整数：空数组是「全取消」，坏值丢掉", () => {
  const { store } = freshRoot();
  const made = store.createTopic({ wsKey: WS_A, title: "索引" });
  store.writeQa({ wsKey: WS_A, slug: made.slug, qa: { id: "m1", at: 1, q: "问", text: "答" } });
  const kept = store.updateQa({
    wsKey: WS_A,
    slug: made.slug,
    id: "m1",
    kept: [2, 2, 0, -1, 1.5, "3", null],
  });
  assert.deepEqual(kept.kept, [0, 2], "去重、排序、坏值丢掉");
  const cleared = store.updateQa({ wsKey: WS_A, slug: made.slug, id: "m1", kept: [] });
  assert.deepEqual(cleared.kept, [], "空数组就是全取消（不是「什么都不动」）");
});

// ---------------------------------------------------------------- 保存资料（#873）

/** 往学习台的 files/ 里放一份资料（模拟模型写下的那份）。 */
function seedFile(store, rel, text) {
  const dir = path.join(store.root());
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory() && entry.name === "files") {
      const base = path.join(entry.parentPath ?? entry.path, entry.name);
      const target = path.join(base, rel);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, text);
      return target;
    }
  }
  throw new Error("没有 files/ 目录");
}

test("读 AI 存下的资料：只认学习台自己的 files/，正文原样给回来", () => {
  const { store } = freshRoot();
  const made = store.createTopic({ wsKey: WS_A, title: "索引为什么快" });
  seedFile(store, "速查表.md", "# 速查表\n\n- 跳过大半行\n");
  const got = store.readFile({ wsKey: WS_A, slug: made.slug, path: "files/速查表.md" });
  assert.equal(got.text, "# 速查表\n\n- 跳过大半行\n");
  assert.equal(got.path, "files/速查表.md");
});

test("Windows 风格的分隔符认作同一份路径；NUL 字节当场当坏路径拒掉", () => {
  const { store } = freshRoot();
  const made = store.createTopic({ wsKey: WS_A, title: "索引为什么快" });
  seedFile(store, "速查表.md", "# 速查表\n");
  assert.equal(store.readFile({ wsKey: WS_A, slug: made.slug, path: "files\\速查表.md" }).text, "# 速查表\n");
  assert.throws(
    () => store.readFile({ wsKey: WS_A, slug: made.slug, path: `files/速查${String.fromCharCode(0)}表.md` }),
    /路径|path|资料/i,
    "NUL 要在这里就拒，不能落到 fs 上变成 500",
  );
});

test("资料路径：带上级目录 / 绝对路径 / 不在 files/ 下的，一律拒绝", () => {
  const { store } = freshRoot();
  const made = store.createTopic({ wsKey: WS_A, title: "索引为什么快" });
  for (const bad of [
    "files/../topic.json",
    "../topic.json",
    "/etc/passwd",
    "C:/Windows/win.ini",
    "qa/x.json",
    "files\\..\\topic.json",
    "files/",
    "",
  ]) {
    assert.throws(() => store.readFile({ wsKey: WS_A, slug: made.slug, path: bad }), /路径|path|非法|资料/i, bad);
  }
});

test("资料不存在：not-found；太大：说清楚上限", () => {
  const { store } = freshRoot();
  const made = store.createTopic({ wsKey: WS_A, title: "索引为什么快" });
  assert.throws(() => store.readFile({ wsKey: WS_A, slug: made.slug, path: "files/没有这个.md" }), /没有这份资料/);
  seedFile(store, "大文件.md", "x".repeat(600 * 1024));
  assert.throws(() => store.readFile({ wsKey: WS_A, slug: made.slug, path: "files/大文件.md" }), /太大|512/);
});
