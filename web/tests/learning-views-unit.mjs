/**
 * 结构化图的**规则**（#874）：树 / 关联 / 时序三种图，模型给的数据什么算能用、什么算越界。
 *
 * 这一层不建节点、不碰 DOM —— 页面怎么摆由 `web/src/learning/views/*.ts` 与探针管，
 * 这里只钉「能不能画、越界时那句原因是什么」。越界必须**只降级那一张图**，
 * 所以读数据失败一律返回一个 `problem`（码 + 上限），而不是抛错。
 *
 *   node --experimental-strip-types web/tests/learning-views-unit.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";

const { readTree, readWeb, readFlow, LIMITS, RELS } = await import("../src/learning/validate.ts");

const node = (name, note = "", children = []) => ({ name, note, children });
const view = (kind, rest) => ({ t: "view", kind, title: "图上看什么", alt: "一句话", ...rest });

// ---------------------------------------------------------------- 层级树

test("一棵正常的树：名字、大白话、子节点都留着", () => {
  const got = readTree(
    view("tree", {
      root: node("数据库", "存东西的地方", [
        node("索引", "排好序的目录", [node("B+ 树", "三层，矮胖")]),
        node("日志", "先记下来再改"),
      ]),
    }),
  );
  assert.equal(got.ok, true);
  assert.equal(got.value.root.name, "数据库");
  assert.equal(got.value.root.children[0].children[0].note, "三层，矮胖");
  assert.deepEqual(got.warns, []);
});

test("层级超过五层就降级，并说清上限", () => {
  let leaf = node("第 6 层");
  for (let i = 5; i >= 1; i -= 1) leaf = node(`第 ${i} 层`, "", [leaf]);
  const got = readTree(view("tree", { root: leaf }));
  assert.equal(got.ok, false);
  assert.equal(got.problem.code, "too-deep");
  assert.equal(got.problem.max, LIMITS.treeDepth);
  assert.equal(LIMITS.treeDepth, 5);
});

test("一层超过十项就降级", () => {
  const kids = Array.from({ length: LIMITS.treeWidth + 1 }, (_, i) => node(`孩子 ${i + 1}`));
  const got = readTree(view("tree", { root: node("根", "", kids) }));
  assert.equal(got.ok, false);
  assert.equal(got.problem.code, "too-wide");
  assert.equal(got.problem.max, LIMITS.treeWidth);
});

test("根没有名字：没东西可画，降级而不是画一张空图", () => {
  for (const root of [undefined, null, 42, { note: "只有大白话" }]) {
    const got = readTree(view("tree", { root }));
    assert.equal(got.ok, false, `root = ${JSON.stringify(root)}`);
    assert.equal(got.problem.code, "no-root");
  }
});

test("节点缺大白话只警告：真术语仍然画得出来", () => {
  const got = readTree(view("tree", { root: node("数据库", "", [node("索引")]) }));
  assert.equal(got.ok, true);
  assert.equal(got.warns[0].code, "no-note");
  assert.equal(got.value.root.children[0].name, "索引");
});

test("坏孩子（不是对象）丢掉并警告，不连累整棵树", () => {
  const got = readTree(view("tree", { root: node("数据库", "", ["乱写", 7, node("索引", "排好序的目录")]) }));
  assert.equal(got.ok, true);
  assert.equal(got.value.root.children.length, 1);
  assert.equal(got.warns[0].code, "bad-child");
});

// ---------------------------------------------------------------- 关联

test("一张正常的关联图：中心 + 每条关系", () => {
  const got = readWeb(
    view("web", {
      center: { name: "索引" },
      links: [
        { name: "B+ 树", note: "索引长这样", rel: "instance-of" },
        { name: "全表扫描", note: "它省掉的那些事", rel: "contrast" },
      ],
    }),
  );
  assert.equal(got.ok, true);
  assert.equal(got.value.center, "索引");
  assert.deepEqual(
    got.value.links.map((link) => link.name),
    ["B+ 树", "全表扫描"],
  );
  assert.deepEqual(got.warns, []);
});

test("关系词不在白名单里：照画，只警告（原文照样显示）", () => {
  const got = readWeb(view("web", { center: { name: "索引" }, links: [{ name: "缓存", rel: "说不清" }] }));
  assert.equal(got.ok, true);
  assert.equal(got.value.links[0].rel, "说不清");
  assert.ok(
    got.warns.some((warn) => warn.code === "unknown-rel"),
    `警告里有 unknown-rel（${JSON.stringify(got.warns)}）`,
  );
  assert.equal(RELS.length, 11);
});

test("关联超过十条就降级", () => {
  const links = Array.from({ length: LIMITS.webLinks + 1 }, (_, i) => ({ name: `东西 ${i + 1}`, rel: "has" }));
  const got = readWeb(view("web", { center: { name: "索引" }, links }));
  assert.equal(got.ok, false);
  assert.equal(got.problem.code, "too-many");
  assert.equal(got.problem.max, LIMITS.webLinks);
});

test("没有中心，或者一条关系都没有：没东西可画", () => {
  assert.equal(readWeb(view("web", { links: [{ name: "缓存", rel: "has" }] })).problem.code, "no-center");
  assert.equal(readWeb(view("web", { center: { name: "索引" }, links: [] })).problem.code, "empty");
});

test("关联的备注可以没有：警告一句，名字照样画", () => {
  const got = readWeb(view("web", { center: { name: "索引" }, links: [{ name: "缓存", rel: "has" }] }));
  assert.equal(got.ok, true);
  assert.equal(got.warns[0].code, "no-note");
});

// ---------------------------------------------------------------- 时序

const flowView = (actors, steps) => view("flow", { actors, steps });

test("一张正常的时序图：角色 + 一步交接", () => {
  const got = readFlow(
    flowView(
      [
        { id: "app", name: "应用" },
        { id: "db", name: "数据库" },
      ],
      [{ from: "app", to: "db", at: "第 1 步", title: "发一条查询", body: "带上索引那几列" }],
    ),
  );
  assert.equal(got.ok, true);
  assert.deepEqual(
    got.value.actors.map((actor) => actor.name),
    ["应用", "数据库"],
  );
  assert.equal(got.value.steps[0].from, "app");
  assert.equal(got.value.steps[0].to, "db");
  assert.deepEqual(got.warns, []);
});

test("引用了不存在的角色：整张降级，并且说是哪个 id", () => {
  const got = readFlow(flowView([{ id: "app", name: "应用" }], [{ from: "app", to: "cache", title: "读缓存" }]));
  assert.equal(got.ok, false);
  assert.equal(got.problem.code, "unknown-actor");
  assert.equal(got.problem.id, "cache");
});

test("角色超过五个、步骤超过十步都降级", () => {
  const many = Array.from({ length: LIMITS.flowActors + 1 }, (_, i) => ({ id: `a${i}`, name: `角色 ${i}` }));
  assert.equal(readFlow(flowView(many, [{ from: "a0", to: "a1" }])).problem.code, "too-many");
  const steps = Array.from({ length: LIMITS.flowSteps + 1 }, () => ({ from: "a", to: "b" }));
  const got = readFlow(
    flowView(
      [
        { id: "a", name: "甲" },
        { id: "b", name: "乙" },
      ],
      steps,
    ),
  );
  assert.equal(got.problem.code, "too-many");
  assert.equal(got.problem.max, LIMITS.flowSteps);
});

test("没有角色或者没有步骤：没东西可画", () => {
  assert.equal(readFlow(flowView([], [])).problem.code, "no-actors");
  assert.equal(readFlow(flowView([{ id: "a", name: "甲" }], [])).problem.code, "empty");
});

test("一步缺标题只警告：谁交给谁仍然画得出来", () => {
  const got = readFlow(
    flowView(
      [
        { id: "a", name: "甲" },
        { id: "b", name: "乙" },
      ],
      [{ from: "a", to: "b" }],
    ),
  );
  assert.equal(got.ok, true);
  assert.equal(got.warns[0].code, "no-title");
});
