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

const NL_JS = String.fromCharCode(10);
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

// ---------------------------------------------------------------- 对比（#875）

const { readCompare, readLayers, readInstance, readTimeline, readScale } = await import("../src/learning/validate.ts");

test("一张正常的对比表：几样东西 × 几个方面", () => {
  const got = readCompare(
    view("compare", {
      items: [{ name: "索引" }, { name: "全表扫描" }],
      rows: [
        { aspect: "一次比较", values: ["扔掉一大半", "一行都不扔"] },
        { aspect: "额外占的地方", values: ["一棵树", "没有"] },
      ],
      bottom: "索引是拿空间换比较次数。",
    }),
  );
  assert.equal(got.ok, true);
  assert.deepEqual(
    got.value.items.map((item) => item.name),
    ["索引", "全表扫描"],
  );
  assert.equal(got.value.rows[0].values[1], "一行都不扔");
  assert.equal(got.value.bottom, "索引是拿空间换比较次数。");
  assert.deepEqual(got.warns, []);
});

test("对比表行列对不齐：整张降级，说清是哪一行", () => {
  const got = readCompare(
    view("compare", {
      items: [{ name: "索引" }, { name: "全表扫描" }],
      rows: [{ aspect: "一次比较", values: ["扔掉一大半"] }],
    }),
  );
  assert.equal(got.ok, false);
  assert.equal(got.problem.code, "misaligned");
  assert.equal(got.problem.id, "一次比较");
});

test("对比表列数不在 2~4：降级（一列不是对比，五列窄窗挤不下）", () => {
  const one = readCompare(view("compare", { items: [{ name: "索引" }], rows: [] }));
  assert.equal(one.problem.code, "too-few");
  const many = readCompare(
    view("compare", {
      items: [{ name: "a" }, { name: "b" }, { name: "c" }, { name: "d" }, { name: "e" }],
      rows: [{ aspect: "一次比较", values: ["1", "2", "3", "4", "5"] }],
    }),
  );
  assert.equal(many.problem.code, "too-many");
  assert.equal(many.problem.max, LIMITS.compareItems);
});

test("对比表没有方面或者没有东西：没东西可画", () => {
  assert.equal(
    readCompare(view("compare", { items: [{ name: "索引" }, { name: "缓存" }], rows: [] })).problem.code,
    "empty",
  );
  assert.equal(readCompare(view("compare", { items: [], rows: [] })).problem.code, "too-few");
});

// ---------------------------------------------------------------- 一层套一层

test("一层套一层：由外到里，名字 + 大白话", () => {
  const got = readLayers(
    view("layers", {
      layers: [
        { name: "应用", note: "你写的 SQL" },
        { name: "存储引擎", note: "决定数据怎么放" },
        { name: "页", note: "搬东西的最小单位" },
      ],
    }),
  );
  assert.equal(got.ok, true);
  assert.deepEqual(
    got.value.layers.map((layer) => layer.name),
    ["应用", "存储引擎", "页"],
  );
  assert.equal(got.value.layers[2].note, "搬东西的最小单位");
});

test("一层套一层至少要两层、最多六层", () => {
  assert.equal(readLayers(view("layers", { layers: [{ name: "只有一层" }] })).problem.code, "too-few");
  const many = Array.from({ length: LIMITS.layers + 1 }, (_, i) => ({ name: `第 ${i} 层` }));
  const got = readLayers(view("layers", { layers: many }));
  assert.equal(got.problem.code, "too-many");
  assert.equal(got.problem.max, LIMITS.layers);
});

test("层也可以只写一个名字（字符串）", () => {
  const got = readLayers(view("layers", { layers: ["应用", "存储引擎"] }));
  assert.equal(got.ok, true);
  assert.deepEqual(
    got.value.layers.map((layer) => layer.name),
    ["应用", "存储引擎"],
  );
  assert.equal(got.warns[0].code, "no-note");
});

// ---------------------------------------------------------------- 实物片段

test("贴一段代码：带行号、标出要看的那几行、注释挂在行尾", () => {
  const code = ["SELECT * FROM t WHERE a = 1;", "  -- 走索引", "SELECT * FROM t WHERE f(a) = 1;"].join(NL_JS);
  const got = readInstance(view("instance", { code, lang: "sql", marks: [{ line: 1, note: "这一句能走索引" }] }));
  assert.equal(got.ok, true);
  assert.equal(got.value.code.length, 3);
  assert.equal(got.value.code[1], "  -- 走索引");
  assert.equal(got.value.marks[0].line, 1);
  assert.equal(got.value.marks[0].note, "这一句能走索引");
});

test("标了一行不存在的行号：跳过它并警告，代码照画", () => {
  const got = readInstance(view("instance", { code: "a\nb", marks: [{ line: 9, note: "没有这一行" }] }));
  assert.equal(got.ok, true);
  assert.deepEqual(got.value.marks, []);
  assert.equal(got.warns[0].code, "bad-line");
});

test("也可以给一张「标签 - 值」表（没有代码的时候）", () => {
  const got = readInstance(
    view("instance", {
      rows: [
        { label: "端口", value: "17864" },
        { label: "口令", value: "test" },
      ],
    }),
  );
  assert.equal(got.ok, true);
  assert.deepEqual(
    got.value.rows.map((row) => [row.label, row.value]),
    [
      ["端口", "17864"],
      ["口令", "test"],
    ],
  );
});

test("既没有代码也没有标签表：降级", () => {
  assert.equal(readInstance(view("instance", {})).problem.code, "empty");
});

// ---------------------------------------------------------------- 时间线

test("时间线：按先后一串事件", () => {
  const got = readTimeline(
    view("timeline", {
      events: [
        { at: "2026-11", title: "先有单机数据库", body: "一台机器一个库" },
        { at: "2026-12", title: "再分库分表", body: "一张表放不下" },
      ],
    }),
  );
  assert.equal(got.ok, true);
  assert.deepEqual(
    got.value.events.map((event) => event.at),
    ["2026-11", "2026-12"],
  );
});

test("时间线超过十件事就降级；一件都没有也降级", () => {
  const many = Array.from({ length: LIMITS.timelineEvents + 1 }, (_, i) => ({ title: `第 ${i + 1} 件` }));
  assert.equal(readTimeline(view("timeline", { events: many })).problem.code, "too-many");
  assert.equal(readTimeline(view("timeline", { events: [] })).problem.code, "empty");
});

test("时间线的事件缺标题：只警告，那一行照样画（有正文就还有话可说）", () => {
  const got = readTimeline(view("timeline", { events: [{ at: "2026-11", body: "单机数据库就够用了" }] }));
  assert.equal(got.ok, true);
  assert.equal(got.warns[0].code, "no-title");
});

test("时间线的事件只有时间、什么也没说：整张降级", () => {
  assert.equal(readTimeline(view("timeline", { events: [{ at: "2026-11" }] })).problem.code, "empty");
});

// ---------------------------------------------------------------- 按比例

test("按比例画大小：宽度按数值比", () => {
  const got = readScale(
    view("scale", {
      items: [
        { name: "一次内存读", value: 100 },
        { name: "一次磁盘读", value: 100000 },
        { name: "一次网络往返", value: 10000000 },
      ],
    }),
  );
  assert.equal(got.ok, true);
  assert.deepEqual(
    got.value.items.map((item) => item.value),
    [100, 100000, 10000000],
  );
  assert.equal(got.value.max, 10000000);
});

test("数值读不出来（字符串 / null / 负数）：整张降级，说清是哪一样", () => {
  for (const value of ["很快", null, -5, Number.NaN]) {
    const got = readScale(
      view("scale", {
        items: [
          { name: "内存读", value: 1 },
          { name: "磁盘读", value },
        ],
      }),
    );
    assert.equal(got.ok, false, `value = ${String(value)}`);
    assert.equal(got.problem.code, "bad-value");
    assert.equal(got.problem.id, "磁盘读");
  }
});

test("按比例最多八样；少于两样就不叫比", () => {
  const many = Array.from({ length: LIMITS.scaleItems + 1 }, (_, i) => ({ name: `东西 ${i}`, value: i + 1 }));
  assert.equal(readScale(view("scale", { items: many })).problem.code, "too-many");
  assert.equal(readScale(view("scale", { items: [{ name: "只有一个", value: 1 }] })).problem.code, "too-few");
});

// ---------------------------------------------------------------- 因果链（#876）

const { readCause, readAnalogy, readFormula } = await import("../src/learning/validate.ts");

test("因果链：一环接一环，至少两环", () => {
  const got = readCause(
    view("cause", {
      chain: [
        { name: "索引排好序", note: "目录按大小排好了" },
        "比到一半就能停",
        { name: "少读很多行", note: "比较次数掉下来" },
      ],
    }),
  );
  assert.equal(got.ok, true);
  assert.deepEqual(
    got.value.links.map((link) => link.title),
    ["索引排好序", "比到一半就能停", "少读很多行"],
  );
  assert.equal(got.value.links[1].note, "");
  assert.equal(got.warns[0].code, "no-note");
});

test("因果链只有一环（或者环太多）：不画", () => {
  assert.equal(readCause(view("cause", { chain: ["只有一环"] })).problem.code, "too-few");
  const many = Array.from({ length: LIMITS.cause + 1 }, (_, i) => `第 ${i} 环`);
  assert.equal(readCause(view("cause", { chain: many })).problem.code, "too-many");
});

test("没有链：没东西可画", () => {
  assert.equal(readCause(view("cause", {})).problem.code, "empty");
});

// ---------------------------------------------------------------- 比喻

test("比喻：像的地方 + 哪里不像，两样都要", () => {
  const got = readAnalogy(
    view("analogy", {
      pairs: [
        { left: "索引", right: "字典的目录" },
        { left: "全表扫描", right: "一页页翻" },
      ],
      breaks: "书里的目录只指向页码，索引还要自己判断这行符不符合条件",
    }),
  );
  assert.equal(got.ok, true);
  assert.deepEqual(got.value.pairs[1], { left: "全表扫描", right: "一页页翻" });
  assert.deepEqual(got.value.breaks, ["书里的目录只指向页码，索引还要自己判断这行符不符合条件"]);
});

test("比喻没写「哪里不像」：拒绝画（只讲像的比喻会把人带偏）", () => {
  const got = readAnalogy(view("analogy", { pairs: [{ left: "索引", right: "目录" }] }));
  assert.equal(got.ok, false);
  assert.equal(got.problem.code, "no-breaks");
});

test("比喻：像的地方可以成对写，也可以只给一边的名字（另一边照抄）", () => {
  const got = readAnalogy(view("analogy", { pairs: [["索引", "目录"], { left: "日志" }], breaks: ["不一样的地方"] }));
  assert.equal(got.ok, true);
  assert.deepEqual(got.value.pairs[0], { left: "索引", right: "目录" });
  assert.deepEqual(got.value.pairs[1], { left: "日志", right: "" });
  assert.equal(got.warns[0].code, "bad-shape");
});

test("比喻一对都没写：没东西可画", () => {
  assert.equal(readAnalogy(view("analogy", { pairs: [], breaks: ["不像"] })).problem.code, "empty");
});

// ---------------------------------------------------------------- 公式

test("公式：tex + 每个符号的解释 + 一句大白话读法", () => {
  const got = readFormula(
    view("formula", {
      tex: "T = 1 - \frac{1}{N}",
      parts: [
        { sym: "T", means: "读得有多快（省下的比例）" },
        { sym: "N", means: "索引这一页能装几行" },
      ],
      read: "一页能装 N 行，那么比较次数最多是 N 分之一，省下的是 1 减掉它。",
    }),
  );
  assert.equal(got.ok, true);
  assert.equal(got.value.tex, "T = 1 - \frac{1}{N}");
  assert.equal(got.value.parts[1].sym, "N");
  assert.ok(got.value.read.includes("一页能装 N 行"));
});

test("公式缺符号解释、或缺大白话读法：不画（排版得再漂亮也不解释不了它）", () => {
  assert.equal(readFormula(view("formula", { tex: "x", read: "读一遍" })).problem.code, "no-parts");
  assert.equal(
    readFormula(view("formula", { tex: "x", parts: [{ sym: "x", means: "那个未知数" }] })).problem.code,
    "no-read",
  );
  assert.equal(
    readFormula(view("formula", { parts: [{ sym: "x", means: "那个未知数" }], read: "读" })).problem.code,
    "empty",
  );
});

test("公式的符号太多：降级（一屏解释不完就不该塞）", () => {
  const parts = Array.from({ length: LIMITS.formulaParts + 1 }, (_, i) => ({ sym: `s${i}`, means: `第 ${i} 个` }));
  const got = readFormula(view("formula", { tex: "x", parts, read: "读一遍" }));
  assert.equal(got.problem.code, "too-many");
  assert.equal(got.problem.max, LIMITS.formulaParts);
});
