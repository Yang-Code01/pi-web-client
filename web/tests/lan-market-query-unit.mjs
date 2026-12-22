/**
 * 局域网市场筛选的纯逻辑单测（D558）：分类只取第一段、按类型 / 已安装 / 关键字筛、排序、坏状态回默认。
 *
 * 跑：`node --experimental-strip-types --test web/tests/lan-market-query-unit.mjs`
 *
 * 为什么能单测：判据在 `lan-market-query.ts`，那份不 import `chat.ts`（DOM）。画界面的另一半在
 * `lan-market-filter.ts`，靠 `probes/` 那种真浏览器探针验。
 */
import assert from "node:assert/strict";
import { test } from "node:test";

const q = await import("../src/lan-market-query.ts");

const item = (over) => ({
  key: "k",
  schema: "1",
  action: "publish",
  publisher: "p1",
  id: "i",
  type: "skill",
  name: "n",
  description: "",
  version: 1,
  category: "",
  nickname: "nick",
  hostname: "host",
  at: 0,
  delivery: "archive",
  size: 0,
  sha256: "0".repeat(64),
  providers: [],
  providerLabel: "",
  installed: false,
  installedVersion: null,
  hasUpdate: false,
  needsNetwork: false,
  needsVars: false,
  ...over,
});

test("分类按第一段：全角斜杠也算分隔符，没写的算「未分类」", () => {
  assert.equal(q.topCat("公司/售后/Jira"), "公司");
  assert.equal(q.topCat("公司／售后"), "公司");
  assert.equal(q.topCat(" 其他 "), "其他");
  assert.equal(q.topCat(""), "");
});

test("分类计数按条数从多到少", () => {
  const items = [
    item({ category: "公司/A" }),
    item({ category: "公司/B" }),
    item({ category: "工具" }),
    item({ category: "" }),
  ];
  const cats = q.lanCategories(items);
  // 期望值写死：拿同一个比较器现场算出来等于把实现抄一遍，把次级排序方向改坏也照样通过。
  assert.deepEqual(
    cats.map((c) => [c.name, c.n]),
    [
      ["公司", 2],
      // 条数相同时按名字升序（`localeCompare(…, "zh-Hans-CN")`）：空串（未分类）永远排前面。
      // 注意这条数据区分不了 locale（这里不依赖「公司 vs 工具」的方向），那条断言在下面。
      ["", 1],
      ["工具", 1],
    ],
  );
});

test("分类胶囊的条数只按「分类以外」的维度算（切了类型后要跟着变）", () => {
  const items = [
    item({ key: "a", type: "skill", category: "公司/A" }),
    item({ key: "b", type: "e2e", category: "公司/A" }),
    item({ key: "c", type: "e2e", category: "工具" }),
  ];
  const base = q.emptyLanFilter();
  // filterExceptCats 不看 cats：否则胶囊会把自己的筛选条件也算进去，点一颗就自相矛盾。
  assert.equal(q.filterExceptCats(items, { ...base, cats: ["公司"] }).length, 3);
  assert.equal(q.filterExceptCats(items, { ...base, type: "e2e" }).length, 2);
  // 界面上的胶囊口径：类型 = e2e 时，「公司」只剩 1 条。
  const scope = q.filterExceptCats(items, { ...base, type: "e2e" });
  // 条数相同按名字升序（`localeCompare(…, "zh-Hans-CN")`：工具 < 公司）。
  assert.deepEqual(
    q.lanCategories(scope).map((c) => [c.name, c.n]),
    [
      ["工具", 1],
      ["公司", 1],
    ],
  );
  // applyLanFilter 仍把分类叠上去。
  assert.equal(q.applyLanFilter(items, { ...base, type: "e2e", cats: ["工具"] }).length, 1);
});

test("类型 / 只看已安装 / 一级分类 / 关键字（名称+描述+发布者+分类）", () => {
  const items = [
    item({ key: "a", type: "skill", name: "登录回归", category: "公司/登录", installed: true }),
    item({ key: "b", type: "extension", name: "截图工具", description: "贴图", installed: false }),
    item({ key: "c", type: "mcp", name: "jira", nickname: "老王", category: "公司" }),
    item({ key: "d", type: "skill", name: "别的", description: "无关" }),
  ];
  const base = q.emptyLanFilter();
  assert.equal(q.applyLanFilter(items, { ...base, type: "skill" }).length, 2);
  assert.deepEqual(
    q.applyLanFilter(items, { ...base, installed: true }).map((i) => i.key),
    ["a"],
  );
  assert.deepEqual(
    q.applyLanFilter(items, { ...base, cats: ["公司"] }).map((i) => i.key),
    ["a", "c"],
  );
  assert.deepEqual(
    q.applyLanFilter(items, { ...base, q: "贴图" }).map((i) => i.key),
    ["b"],
  );
  assert.deepEqual(
    q.applyLanFilter(items, { ...base, q: "老王" }).map((i) => i.key),
    ["c"],
  );
  assert.deepEqual(
    q.applyLanFilter(items, { ...base, q: "公司/登录" }).map((i) => i.key),
    ["a"],
  );
  // 大小写不敏感（hay 整体小写、查询也小写）：把 `.toLowerCase()` 摘掉这条就红。
  assert.deepEqual(
    q.applyLanFilter(items, { ...base, q: "JIRA" }).map((i) => i.key),
    ["c"],
  );
  // 行上显示的是节点 id（`publisher.slice(0, 8)`），搜它也得中。
  assert.deepEqual(
    q.applyLanFilter([item({ key: "p", publisher: "3f2b9c11" })], { ...base, q: "3f2b" }).map((i) => i.key),
    ["p"],
  );
});

test("排序：时间倒序 / 名称 / 大小 / 发布者", () => {
  // 三个条目、四个键给出四个**互不相同**的顺序：任何一个分支写错 / 被删掉都会红。
  // （以前两个条目时 name 和 at 恰好同序，把 name 分支删掉照样绿。）
  const items = [
    item({ key: "a", name: "甲", at: 3, size: 10, nickname: "A" }),
    item({ key: "b", name: "乙", at: 2, size: 30, nickname: "C" }),
    item({ key: "c", name: "丙", at: 1, size: 20, nickname: "B" }),
  ];
  const base = q.emptyLanFilter();
  const ids = (f) => q.applyLanFilter(items, { ...base, ...f }).map((i) => i.key);
  assert.deepEqual(ids({ sort: "at" }), ["a", "b", "c"], "时间倒序");
  assert.deepEqual(ids({ sort: "size" }), ["b", "c", "a"], "大小倒序");
  assert.deepEqual(ids({ sort: "publisher" }), ["a", "c", "b"], "发布者按昵称升序");
  // 名称按拼音（zh-Hans-CN）：丙 bǐng < 甲 jiǎ < 乙 yǐ。
  assert.deepEqual(ids({ sort: "name" }), ["c", "a", "b"], "名称按拼音");
  // 名称空时退回 id（否则一堆空名字的条目顺序靠运气）；id 要不同，否则只剩稳定排序。
  const blank = [item({ key: "z", id: "b", name: "" }), item({ key: "y", id: "a", name: "" })];
  assert.deepEqual(
    q.applyLanFilter(blank, { ...base, sort: "name" }).map((i) => i.key),
    ["y", "z"],
  );
});

test("坏掉的持久化状态回默认，而不是把列表清空", () => {
  const real = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: () => "not json",
    setItem: () => {
      throw new Error("quota");
    },
  };
  assert.deepEqual(q.readLanFilter(), q.emptyLanFilter());
  // 写不进去也不能炸（隐私模式 / 配额）。
  q.saveLanFilter(q.emptyLanFilter());
  globalThis.localStorage = {
    getItem: () => JSON.stringify({ cats: ["x", ""], type: "nope", installed: 1, sort: "bad", q: 5 }),
    setItem: () => {},
  };
  const f = q.readLanFilter();
  // 空串 = 「未分类」那一档，必须留下：`filter(Boolean)` 会把它剔掉，刷新后筛选静默变成「全部」。
  assert.deepEqual(f.cats, ["x", ""]);
  assert.equal(f.type, "");
  assert.equal(f.installed, false);
  assert.equal(f.sort, "at");
  assert.equal(f.q, "");
  // 替身用完还原：不还原的话，后面新增的用例都会读到上面那个固定回包。
  globalThis.localStorage = real;
});

test("D566：回归用例那一页默认两颗分类永远在最前，其余按条数接在后面", () => {
  const items = [
    item({ id: "1", type: "e2e", name: "a", category: "jira" }),
    item({ id: "2", type: "e2e", name: "b", category: "jira" }),
    item({ id: "3", type: "e2e", name: "c", category: "公司/售后" }),
    item({ id: "4", type: "e2e", name: "d", category: "" }),
  ];
  const cats = q.lanE2eCategories(items);
  // jira / 其他组 永远在前两位，0 条也显示；没填分类的算「其他组」。
  assert.deepEqual(
    cats.slice(0, 2).map((c) => c.name),
    ["jira", "其他组"],
  );
  assert.equal(cats[0].n, 2);
  assert.equal(cats[1].n, 1);
  // e2e 的分类**整段**比，不切斜杠（切了会把「公司/售后」并成「公司」）。
  assert.equal(cats[2].name, "公司/售后");
  assert.equal(cats[2].n, 1);
});

test("D566：回归用例那一页只认 e2e 条目，分类按整段匹配，搜索走关键字", () => {
  const items = [
    item({ id: "1", type: "e2e", name: "登录", category: "jira" }),
    item({ id: "2", type: "e2e", name: "下单", category: "其他组" }),
    item({ id: "3", type: "skill", name: "技能", category: "jira" }),
  ];
  const all = q.applyLanE2eFilter(items, q.emptyLanE2eFilter());
  assert.equal(all.length, 2, "技能条目不能混进回归用例那一页");
  assert.deepEqual(
    all.map((x) => x.type),
    ["e2e", "e2e"],
  );
  const onlyJira = q.applyLanE2eFilter(items, { cats: ["jira"], q: "", sort: "at" });
  assert.deepEqual(
    onlyJira.map((x) => x.name),
    ["登录"],
  );
  const search = q.applyLanE2eFilter(items, { cats: [], q: "下单", sort: "at" });
  assert.deepEqual(
    search.map((x) => x.name),
    ["下单"],
  );
});

test("Issue #1021：回归用例市场按 (publisher, group) 聚合、子组拆分与依赖拓扑排序", () => {
  const items = [
    item({
      key: "p1:2",
      publisher: "p1",
      nickname: "我",
      type: "e2e",
      name: "02-下单",
      at: 200,
      installed: true,
      hasUpdate: true,
      e2e: { group: "JIRA-1", name: "02-下单", suite: "主流程", dependsOn: ["01-登录"], command: "cmd", expect: "" },
    }),
    item({
      key: "p1:1",
      publisher: "p1",
      nickname: "我",
      type: "e2e",
      name: "01-登录",
      at: 100,
      installed: true,
      hasUpdate: false,
      e2e: { group: "JIRA-1", name: "01-登录", suite: "主流程", command: "cmd", expect: "" },
    }),
    item({
      key: "p1:3",
      publisher: "p1",
      nickname: "我",
      type: "e2e",
      name: "03-退款",
      at: 150,
      installed: false,
      e2e: { group: "JIRA-1", name: "03-退款", suite: "售后", command: "", expect: "" },
    }),
    item({
      key: "p2:1",
      publisher: "p2",
      nickname: "张工",
      type: "e2e",
      name: "01-压测",
      at: 50,
      installed: false,
      e2e: { group: "JIRA-1", name: "01-压测", command: "cmd", expect: "" },
    }),
  ];
  const groups = q.lanE2eGroups(items, "p1");
  assert.equal(groups.length, 2, "不同发布者的同名组必须分开聚合");
  assert.equal(groups[0].publisher, "p1");
  assert.equal(groups[0].group, "JIRA-1");
  assert.equal(groups[0].isMine, true);
  assert.equal(groups[0].installedCount, 2);
  assert.equal(groups[0].updatableCount, 1);
  assert.deepEqual(
    groups[0].items.map((x) => x.name),
    ["01-登录", "02-下单", "03-退款"],
    "组内用例应按 dependsOn 拓扑排序",
  );
  assert.deepEqual(groups[0].suites, [
    { suite: "售后", count: 1 },
    { suite: "主流程", count: 2 },
  ]);
  assert.deepEqual(
    q.lanE2eGroupCases(groups[0], "主流程").map((x) => x.name),
    ["01-登录", "02-下单"],
  );
  assert.equal(groups[1].publisher, "p2");
  assert.equal(groups[1].isMine, false);
  assert.deepEqual(groups[1].suites, []);
});

test("互斥 5 芯片（全部 / 已安装 / 可更新 / git / 收藏）过滤与叠加", () => {
  const items = [
    item({ key: "g1", type: "skill", delivery: "git", category: "研发", installed: true, hasUpdate: false }),
    item({ key: "g2", type: "skill", delivery: "git", category: "研发", installed: true, hasUpdate: true }),
    item({ key: "g3", type: "skill", delivery: "git", category: "文档", installed: false }),
    item({ key: "v1", type: "skill", delivery: "archive", category: "研发", installed: true }),
    item({ key: "m1", type: "mcp", delivery: "config-fragment", category: "协作", installed: false }),
  ];
  const favs = new Set(["g3", "m1"]);
  const isFav = (it) => favs.has(it.key);
  const base = q.emptyLanFilter();

  assert.equal(q.lanChipOf(base), "all");
  assert.deepEqual(
    q.applyLanFilter(items, { ...base, chip: "git" }, isFav).map((i) => i.key),
    ["g1", "g2", "g3"],
  );
  assert.deepEqual(
    q.applyLanFilter(items, { ...base, chip: "fav" }, isFav).map((i) => i.key),
    ["g3", "m1"],
  );
  assert.deepEqual(
    q.applyLanFilter(items, { ...base, chip: "updates" }, isFav).map((i) => i.key),
    ["g2"],
  );
  // 与类型 / 分类 / 关键字叠加
  assert.deepEqual(
    q.applyLanFilter(items, { ...base, chip: "git", cats: ["研发"] }, isFav).map((i) => i.key),
    ["g1", "g2"],
  );
  assert.deepEqual(
    q.applyLanFilter(items, { ...base, chip: "fav", type: "mcp" }, isFav).map((i) => i.key),
    ["m1"],
  );
  // setLanChip 互斥清理旧布尔字段
  const mut = { ...base };
  q.setLanChip(mut, "installed");
  assert.equal(mut.chip, "installed");
  assert.equal(mut.installed, true);
  assert.equal(mut.onlyUpdates, false);
  q.setLanChip(mut, "git");
  assert.equal(mut.chip, "git");
  assert.equal(mut.installed, false);
  assert.equal(mut.onlyUpdates, false);
  // 未传 isFav 时「收藏」芯片返回空，不抛错。
  assert.deepEqual(q.applyLanFilter(items, { ...base, chip: "fav" }), []);
});

test("旧 localStorage 的 installed / onlyUpdates 迁移为 chip", () => {
  const real = globalThis.localStorage;
  try {
    globalThis.localStorage = {
      getItem: () => JSON.stringify({ cats: [], type: "", installed: true, q: "", sort: "at" }),
      setItem: () => {},
    };
    assert.equal(q.readLanFilter().chip, "installed");
    globalThis.localStorage = {
      getItem: () => JSON.stringify({ cats: [], type: "", installed: false, onlyUpdates: true, q: "", sort: "at" }),
      setItem: () => {},
    };
    assert.equal(q.readLanFilter().chip, "updates");
    globalThis.localStorage = {
      getItem: () => JSON.stringify({ cats: [], type: "", chip: "fav", installed: false, q: "", sort: "at" }),
      setItem: () => {},
    };
    assert.equal(q.readLanFilter().chip, "fav");
    globalThis.localStorage = {
      getItem: () => JSON.stringify({ cats: [], type: "", chip: "bogus", installed: false, q: "", sort: "at" }),
      setItem: () => {},
    };
    assert.equal(q.readLanFilter().chip, "all");
  } finally {
    globalThis.localStorage = real;
  }
});
