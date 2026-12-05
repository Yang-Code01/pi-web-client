/**
 * 流式切块（#866）：模型一行一个 JSON 对象地吐，页面要边收边画。
 *
 * 这一层只管「把已经收到的文本切成能解析的块」，不碰 DOM、不认块的含义。三条底线：
 * ① 已经写完的块一定切出来（哪怕后面还有半个）；② 末尾没写完的那个尽力补全，补不上就返回 null
 * （调用方据此「静默等待」，不弹错误）；③ 中间有一行坏的不许把整条流带崩。
 *
 *   node --experimental-strip-types web/tests/learning-stream-unit.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";

const { scanStream } = await import("../src/learning/stream.ts");

const text = (md) => JSON.stringify({ t: "text", md });
const view = (kind, title) => JSON.stringify({ t: "view", kind, title });

test("三个完整对象：全都切出来，没有半截的", () => {
  const input = `${text("第一句")}\n${view("draw", "一张图")}\n${text("收尾")}\n`;
  const { done, live } = scanStream(input);
  assert.equal(done.length, 3);
  assert.deepEqual(done[0], { t: "text", md: "第一句" });
  assert.deepEqual(done[1], { t: "view", kind: "draw", title: "一张图" });
  assert.equal(live, null);
});

test("只有空白 / 空串：什么都切不出来", () => {
  for (const input of ["", "   ", "\n\n"]) {
    const { done, live } = scanStream(input);
    assert.deepEqual(done, []);
    assert.equal(live, null);
  }
});

test("末尾没写完：前面的照常出来，最后那个补全后给成 live", () => {
  const input = `${text("先说一句")}\n{"t":"text","md":"还在写`;
  const { done, live } = scanStream(input);
  assert.equal(done.length, 1);
  assert.deepEqual(live, { t: "text", md: "还在写" }, "补个引号 + 右括号就能解析");
});

test("末尾停在半个键上：补不上就是 null，不是炸", () => {
  const input = `${text("前面这句算数")}\n{"t":`;
  const { done, live } = scanStream(input);
  assert.equal(done.length, 1, "已写完的那句不受影响");
  assert.equal(live, null, '补不全就当还没有（`{"t"}` 不是合法 JSON）');
});

test("字符串里的括号与转义引号不参与结构判断", () => {
  const input = `${text('图里写了 {"a":1} 和 "引号"')}\n${text("第二句")}`;
  const { done } = scanStream(input);
  assert.equal(done.length, 2);
  assert.equal(done[0].md, '图里写了 {"a":1} 和 "引号"');
});

test("中间夹一行坏 JSON：跳过它，后面的照常切", () => {
  const input = `${text("好的")}\n{"t":"text",,}\n${text("也是好的")}`;
  const { done } = scanStream(input);
  assert.deepEqual(
    done.map((b) => b.md),
    ["好的", "也是好的"],
  );
});

test("嵌套的数组与对象照样算一个块", () => {
  const block = JSON.stringify({ t: "view", kind: "compare", items: [{ name: "内存" }, { name: "磁盘" }] });
  const { done } = scanStream(`${block}\n`);
  assert.equal(done.length, 1);
  assert.equal(done[0].items.length, 2);
});

test("补全补不到就回退到上一个逗号：宁可少一点，也不要整条不给", () => {
  // `"title":` 后面什么都没有 —— 补引号补不出来，回退到 `"kind":"draw"` 那一截就合法了。
  const input = `${text("前面")}\n{"t":"view","kind":"draw","title":`;
  const { done, live } = scanStream(input);
  assert.equal(done.length, 1);
  assert.deepEqual(live, { t: "view", kind: "draw" });
});

test("正文里一个游离的左括号不吞掉后面的块（JSON 对象在 `{` 之后紧跟的一定是键名引号）", () => {
  // 模型先写了一句带花括号的话，再开始吐块：`{这不是 JSON` 这种候选必须当场丢掉，
  // 否则它的深度永远回不到 0，后面每一个块都会被当成它的内容。
  const input = `好，先看这段 {这不是 JSON\n${text("第一块")}\n${text("第二块")}\n`;
  const { done } = scanStream(input);
  assert.deepEqual(
    done.map((b) => b.md),
    ["第一块", "第二块"],
  );
});

test("漂亮的缩进（`{` 之后先换行）照样是一个块", () => {
  const pretty = `{\n  "t": "text",\n  "md": "缩进写也对"\n}`;
  const { done } = scanStream(`${pretty}\n`);
  assert.equal(done.length, 1);
  assert.equal(done[0].md, "缩进写也对");
});

test("块里带空对象 / 嵌套对象：外层照样是一个完整的块", () => {
  // `[{}]` 里的 `{` 曾经也置 opened，紧跟着的 `}` 被当成「这不是 JSON」，把外层候选的 start/depth
  // 一起清掉 —— 整块静默消失，用户看到的是「模型写的这张图没画出来」。
  const nested = '{"t":"view","kind":"layers","items":[{}],"title":"a"}';
  const { done } = scanStream(`${nested}\n`);
  assert.equal(done.length, 1);
  assert.equal(done[0].kind, "layers");
  assert.equal(done[0].title, "a");
});
