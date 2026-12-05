/**
 * 回答里的块（#866）：种类、正文、`steps` 的每一页。
 *
 * 这一层只管「块里说了什么」，不建节点（建节点那条路由 `probes/learning-ask.mjs` 在真页面上量）。
 * 之所以把它单独拆出来：模型写的东西形状天天变，而「一页一页说完」的模型必须是可测的纯函数。
 *
 *   node --experimental-strip-types web/tests/learning-blocks-unit.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";

const { blockKind, blockText, blockTitle, blockAlt, stepPages, titleOf, startersOf, filesOf, stepsMode } =
  await import("../src/learning/blocks.ts");

const SVG = '<svg viewBox="0 0 720 300"><text x="10" y="20">图</text></svg>';

test("三种认识的块：text / draw / steps", () => {
  assert.equal(blockKind({ t: "text", md: "先说一句" }), "text");
  assert.equal(blockKind({ t: "view", kind: "draw", svg: SVG }), "draw");
  assert.equal(blockKind({ t: "view", kind: "steps", steps: [], svg: SVG }), "steps");
  assert.equal(blockKind({ t: "saved", path: "files/x.md" }), "saved");
});

test("有三种结构化图归 view：树 / 关联 / 时序（#874），别的先给占位", () => {
  assert.equal(blockKind({ t: "view", kind: "tree", root: { name: "x" } }), "view");
  assert.equal(blockKind({ t: "view", kind: "web", center: { name: "x" }, links: [] }), "view");
  assert.equal(blockKind({ t: "view", kind: "flow", actors: [], steps: [] }), "view");
});

test("不认识的种类归 other：还没画的图别当 text 硬渲染", () => {
  // `compare` 在 #875 已注册（`views/index.ts` 的 DRAWERS），不能拿它当「不认识」的例子：
  // 用 `compare` 的话这条断言与实现直接矛盾（`blockKind` 回 "view"）—— 以前没接进 CI，一直没暴露。
  for (const block of [{ t: "view", kind: "hologram" }, { t: "view" }, { t: "blob" }, {}, { t: "text" }]) {
    const kind = blockKind(block);
    assert.ok(["other", "text"].includes(kind), JSON.stringify(block));
    if (block.t === "view" || block.t === undefined || block.t === "blob") assert.equal(kind, "other");
  }
});

test("text 块：正文去掉首尾空白；空块给空串，不抛错", () => {
  assert.equal(blockText({ t: "text", md: "  两句话\n第二句  " }), "两句话\n第二句");
  assert.equal(blockText({ t: "text" }), "");
  assert.equal(blockText({ t: "text", md: 42 }), "");
});

test("标题与 alt：缺了就是空串（调用方据此决定要不要那行）", () => {
  assert.equal(blockTitle({ t: "view", kind: "draw", title: " 这张图在看什么 " }), "这张图在看什么");
  assert.equal(blockTitle({ t: "view", kind: "draw" }), "");
  assert.equal(blockAlt({ t: "view", kind: "draw", alt: "画了一把钥匙" }), "画了一把钥匙");
  assert.equal(blockAlt({ t: "view", kind: "draw" }), "");
});

test("steps：每页一句话 + 一张图；页自己的图优先，没有就用顶层那张", () => {
  const pages = stepPages({
    t: "view",
    kind: "steps",
    svg: SVG,
    steps: [{ say: "第一页", svg: "<svg viewBox='0 0 1 1'></svg>" }, { say: "第二页" }, {}],
  });
  assert.equal(pages.length, 3, "写了三页就是三页（哪怕第三页什么都没有）");
  assert.equal(pages[0].say, "第一页");
  assert.match(pages[0].svg, /viewBox='0 0 1 1'/, "页自己的图优先");
  assert.equal(pages[1].svg, SVG, "没有自己的图就用顶层那张");
  assert.equal(pages[2].say, "");
});

test("steps 形状坏掉：不是数组 / 里面不是对象都不抛错，能取几页取几页", () => {
  assert.deepEqual(stepPages({ t: "view", kind: "steps", svg: SVG, steps: "一页" }), []);
  assert.deepEqual(stepPages({ t: "view", kind: "steps", steps: undefined }), []);
  const mixed = stepPages({ t: "view", kind: "steps", svg: SVG, steps: [null, 3, "第五页", { say: "第六页" }] });
  assert.equal(mixed.length, 4, "不是对象的那几项也占一页（当空页），别把后面的挤掉");
  assert.equal(mixed[3].say, "第六页");
  assert.equal(mixed[0].say, "");
});

// ------------------------------------------------------------ 开题（#872）那一轮的元信息块

test("开题起的标题：取第一个 `title` 块，空的就别换（继续用用户那句）", () => {
  assert.equal(titleOf([{ t: "title", text: " B+ 树与索引 " }]), "B+ 树与索引");
  assert.equal(
    titleOf([
      { t: "text", md: "底稿" },
      { t: "title", text: "后面的也算" },
    ]),
    "后面的也算",
  );
  assert.equal(
    titleOf([
      { t: "title", text: "   " },
      { t: "title", text: "第二个" },
    ]),
    "第二个",
  );
  assert.equal(titleOf([{ t: "text", md: "没有标题" }]), "");
  assert.equal(titleOf([]), "");
});

test("起步问题：最多三个，非字符串与空的都不收", () => {
  assert.deepEqual(startersOf([{ t: "start", items: ["一", "二", "三", "四"] }]), ["一", "二", "三"]);
  assert.deepEqual(startersOf([{ t: "start", items: [" 一 ", 3, null, "", "二"] }]), ["一", "二"]);
  assert.deepEqual(startersOf([{ t: "text", md: "x" }]), []);
  assert.deepEqual(startersOf([{ t: "start", items: "不是数组" }]), []);
});

test("资料路径：`files` 块里的那几项（后续提问要拼进上下文）", () => {
  assert.deepEqual(filesOf([{ t: "files", items: ["https://example.com/a", "files/速查.md"] }]), [
    "https://example.com/a",
    "files/速查.md",
  ]);
  assert.deepEqual(filesOf([{ t: "files" }]), []);
});

test("这几个元信息块不进正文（`meta` 那一类不画）", () => {
  for (const block of [
    { t: "title", text: "x" },
    { t: "start", items: ["a"] },
    { t: "files", items: ["b"] },
  ]) {
    assert.equal(blockKind(block), "meta", JSON.stringify(block));
  }
});

// ------------------------------------------------------------ 一步步翻（#867）

const marked = () =>
  `<svg viewBox="0 0 100 50"><g data-step="1" data-say="第一页"><text>甲</text></g><g data-step="2" data-say="第二页"><text>乙</text></g></svg>`;

test("这张图怎么翻：三张形状各走各的路", () => {
  // 共用一张图 + data-step → 逐页露
  assert.equal(stepsMode({ t: "view", kind: "steps", svg: marked(), steps: [{}, {}] }), "progressive");
  // 每页各一张图 → 一页一张地切
  assert.equal(
    stepsMode({
      t: "view",
      kind: "steps",
      svg: "<svg viewBox='0 0 1 1'></svg>",
      steps: [{ svg: "<svg viewBox='0 0 2 2'></svg>" }, { svg: "<svg viewBox='0 0 3 3'></svg>" }],
    }),
    "pages",
  );
  // 共用一张图但一处标注都没有 → 降级
  assert.equal(
    stepsMode({ t: "view", kind: "steps", svg: "<svg viewBox='0 0 9 9'><text>整张</text></svg>", steps: [{}] }),
    "flat",
  );
});

test("页码标错了（0 / 负数 / 非数字）等于没标 → 还是降级", () => {
  const wrong =
    '<svg viewBox="0 0 10 10"><g data-step="0"><text>零</text></g><g data-step="x"><text>非数字</text></g></svg>';
  assert.equal(stepsMode({ t: "view", kind: "steps", svg: wrong, steps: [{}] }), "flat");
});
