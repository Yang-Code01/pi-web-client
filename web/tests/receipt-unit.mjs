/**
 * 自动评审修复轮的回执切分（`web/src/receipt.ts`，D462 补记）。
 *
 * 对话里那条回复以前就是一整块原始 JSON；现在页面把「人话小结」照常排开、
 * 把回执折成一张卡。切错了的两种代价都很难看：把普通回答里的 JSON 示例折走，
 * 或者老会话里那条纯 JSON 没被认出来、又摊回一大坨。
 *
 *   node --experimental-strip-types web/tests/receipt-unit.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import { asReceipt, normVerdict, receiptIn } from "../src/receipt.ts";

const receipt = {
  verdicts: [
    { path: "a.ts", line: 849, verdict: "fixed", why: "缓存类型改成可空" },
    { path: "b.ts", line: 0, verdict: "false positive", why: "这条不成立" },
    { path: "c.ts", line: 12, verdict: "不改", why: "留到下一轮" },
  ],
  note: "改了 a，判掉 b，c 下一轮",
};

test("围栏写法：小结留作正文，回执从正文里摘掉", () => {
  const text = ["第 3 轮 3 条意见都核实了：a 已修，b 误报，c 留到下一轮。", "", "```json", JSON.stringify(receipt), "```", ""].join("\n");
  const cut = receiptIn(text);
  assert.ok(cut);
  assert.equal(cut.prose.includes('"verdicts"'), false, "正文里不该留着回执");
  assert.equal(cut.receipt.fixed, 1);
  assert.equal(cut.receipt.fp, 1);
  assert.equal(cut.receipt.wont, 1);
  assert.equal(cut.receipt.items.length, 3);
  assert.equal(cut.receipt.note, receipt.note);
  assert.match(cut.receipt.raw, /\n {2}"verdicts"/, "原文是格式化过的 JSON");
});

test("老会话：整条就是一个 JSON，正文为空", () => {
  const cut = receiptIn(JSON.stringify(receipt));
  assert.ok(cut);
  assert.equal(cut.prose, "");
  assert.equal(cut.receipt.items.length, 3);
});

test("没有围栏、JSON 贴在最后：前面的小结仍然留下", () => {
  const cut = receiptIn(`小结：都处理了。\n${JSON.stringify(receipt)}`);
  assert.ok(cut);
  assert.equal(cut.prose, "小结：都处理了。");
  assert.equal(cut.receipt.fixed, 1);
});

test("围栏后面还有话：那段话不算回执，留在正文里", () => {
  const cut = receiptIn(`小结在这里。\n\`\`\`json\n${JSON.stringify(receipt)}\n\`\`\`\n提交 cedea8a 已推送。`);
  assert.ok(cut);
  assert.match(cut.prose, /^小结在这里。/);
  assert.match(cut.prose, /提交 cedea8a 已推送。$/);
});

test("普通回答里的 JSON 示例不折：没有 verdicts / path", () => {
  assert.equal(receiptIn('配置长这样：\n```json\n{"theme":"dark","size":14}\n```'), null);
  assert.equal(receiptIn('{"a":1}'), null);
  assert.equal(receiptIn("就是一段人话，没有回执"), null);
  assert.equal(receiptIn(""), null);
});

test("verdicts 写成对象映射也认；缺 path 但有 verdict 也算一条", () => {
  const cut = receiptIn(JSON.stringify({ verdicts: { 0: { verdict: "fixed", why: "改了" }, 1: { path: "b.ts", why: "没写判定" } } }));
  assert.ok(cut);
  assert.equal(cut.receipt.items.length, 2);
  assert.equal(cut.receipt.fixed, 1);
});

test("items 写法与宽松判定词", () => {
  const cut = receiptIn(JSON.stringify({ items: [{ path: "a.ts", verdict: "FP" }, { path: "b.ts", verdict: "done" }] }));
  assert.ok(cut);
  assert.equal(cut.receipt.fp, 1);
  assert.equal(cut.receipt.fixed, 1);
  assert.equal(normVerdict("false_positive"), "false-positive");
  assert.equal(normVerdict("WONT FIX"), "wontfix");
  assert.equal(normVerdict("随便"), "");
});

test("字符串里带花括号也不配错：按 JSON 的字符串规则扫", () => {
  const tricky = { verdicts: [{ path: "a.ts", verdict: "fixed", why: "把 `{a:1}` 换成对象" }], note: "含 } 的说明" };
  const cut = receiptIn(`说明。\n\`\`\`json\n${JSON.stringify(tricky)}\n\`\`\``);
  assert.ok(cut);
  assert.equal(cut.receipt.items[0].why, "把 `{a:1}` 换成对象");
});

test("asReceipt 直接喂非对象 / 空数组一律 null", () => {
  assert.equal(asReceipt(null), null);
  assert.equal(asReceipt([]), null);
  assert.equal(asReceipt({ verdicts: [] }), null);
  assert.equal(asReceipt({ verdicts: [{ why: "只有理由" }] }), null);
});
