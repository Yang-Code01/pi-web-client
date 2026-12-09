/**
 * 局域网市场筛选的纯逻辑单测（D552）：分类只取第一段、按类型 / 已安装 / 关键字筛、排序、坏状态回默认。
 *
 * 跑：`node --experimental-strip-types --test web/tests/lan-market-query-unit.mjs`
 *
 * 为什么能单测：判据在 `lan-market-query.ts`，那份不 import `chat.ts`（DOM）。画界面的另一半在
 * `lan-market-filter.ts`，靠 `probes/` 那种真浏览器探针验。
 */
import assert from "node:assert/strict";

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

let failed = 0;
const test = (name, fn) => {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (err) {
    failed++;
    console.log(`FAIL ${name}\n     ${err.message}`);
  }
};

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
  assert.deepEqual(
    cats.map((c) => [c.name, c.n]),
    [
      ["公司", 2],
      ["", 1],
      ["工具", 1],
    ].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
  );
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
});

test("排序：时间倒序 / 名称 / 大小 / 发布者", () => {
  const items = [
    item({ key: "a", name: "乙", at: 1, size: 10, nickname: "B" }),
    item({ key: "b", name: "甲", at: 9, size: 30, nickname: "A" }),
  ];
  const base = q.emptyLanFilter();
  assert.deepEqual(
    q.applyLanFilter(items, { ...base, sort: "at" }).map((i) => i.key),
    ["b", "a"],
  );
  assert.deepEqual(
    q.applyLanFilter(items, { ...base, sort: "size" }).map((i) => i.key),
    ["b", "a"],
  );
  assert.deepEqual(
    q.applyLanFilter(items, { ...base, sort: "publisher" }).map((i) => i.key),
    ["b", "a"],
  );
  // 名称排序按拼音（`localeCompare(…, "zh-Hans-CN")`）：甲 jiǎ < 乙 yǐ。
  assert.deepEqual(
    q.applyLanFilter(items, { ...base, sort: "name" }).map((i) => i.key),
    ["b", "a"],
  );
  // 名称空时退回 id（否则一堆空名字的条目顺序靠运气）。
  // id 要不同：名称空时退回 id 排序，两条 id 一样就只剩稳定排序、这条断言也就没意义了。
  const blank = [item({ key: "z", id: "b", name: "" }), item({ key: "y", id: "a", name: "" })];
  assert.deepEqual(
    q.applyLanFilter(blank, { ...base, sort: "name" }).map((i) => i.key),
    ["y", "z"],
  );
});

test("坏掉的持久化状态回默认，而不是把列表清空", () => {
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
});

if (failed) {
  console.error(`\n${failed} 个用例失败`);
  process.exit(1);
}
console.log("\nlan-market-query-unit: ok");
