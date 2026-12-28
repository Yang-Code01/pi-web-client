/**
 * 笔记搜索定位纯模型单测：查询解析（多关键词 OR / #标签）、重叠去重（长词优先）、上下文摘要。
 *
 *   node --experimental-strip-types --test web/tests/notes-search-unit.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import { findTermRanges, matchesSearch, noteSearchExcerpt, parseNoteQuery } from "../src/notes/model.ts";

let seq = 0;
function note(over) {
  seq += 1;
  return {
    id: over?.id ?? `n-test-${seq}`,
    kind: "chore",
    status: "none",
    title: "",
    body: "<p>正文</p>",
    tags: [],
    shots: [],
    createdAt: 1,
    updatedAt: 1000 + seq,
    archivedAt: null,
    deletedAt: null,
    ...over,
  };
}

test("parseNoteQuery：空串、#标签、多关键词拆分去重并转小写", () => {
  assert.deepEqual(parseNoteQuery("   "), { kind: "empty" });
  assert.deepEqual(parseNoteQuery("#调研"), { kind: "tag", tagNeedle: "调研" });
  assert.deepEqual(parseNoteQuery("# 调研"), { kind: "tag", tagNeedle: "调研" });
  assert.deepEqual(parseNoteQuery("#"), { kind: "empty" });
  assert.deepEqual(parseNoteQuery(" 陈   DNS  陈 "), {
    kind: "terms",
    terms: ["陈", "dns"],
  });
});

test("matchesSearch：普通多关键词按 OR（包含任意一个词即命中）且不区分大小写", () => {
  const n1 = note({ title: "客户备忘", body: "<p>下周一和陈经理对齐</p>" });
  const n2 = note({ title: "网络", body: "<p>内部 dns 解析检查</p>" });
  const n3 = note({ title: "无关", body: "<p>今天天气不错</p>" });
  assert.equal(matchesSearch(n1, "陈 dns"), true);
  assert.equal(matchesSearch(n2, "陈 DNS"), true);
  assert.equal(matchesSearch(n3, "陈 dns"), false);
  assert.equal(matchesSearch(note({ body: "<p>什么都没有</p>", tags: ["陈"] }), "陈 dns"), true);
  assert.equal(matchesSearch(note({ title: "chen" }), "CHEN"), true);
  // 与 findTermRanges 口径一致："İ" 不含独立子串 "i"，列表搜索也不应命中而正文却高亮 0 处
  assert.equal(matchesSearch(note({ body: "<p>İ 配置</p>" }), "i"), false);
  assert.equal(matchesSearch(note({ body: "<p>İ 配置</p>" }), "i\u0307"), true);
});

test("matchesSearch：# 开头保持标签子串匹配语义，不查正文也不拆词", () => {
  const tagged = note({ title: "标题", body: "<p>正文不含</p>", tags: ["调研", "bug"] });
  assert.equal(matchesSearch(tagged, "#调研"), true);
  assert.equal(matchesSearch(tagged, "#调 dns"), false);
  assert.equal(matchesSearch(note({ title: "调研", tags: [] }), "#调研"), false);
});

test("findTermRanges：相邻区间各自保留、重叠区间长词优先且同一字符不重复计", () => {
  // 「陈经理」与「陈」：0-3 长词优先，后面 6-7 的「陈」单独算一处
  assert.deepEqual(findTermRanges("陈经理和陈", ["陈", "陈经理"]), [
    { start: 0, end: 3 },
    { start: 4, end: 5 },
  ]);
  // 不同起点重叠：「ABCD」里「ab」0-2 先出现，「bc」1-3 重叠跳过
  assert.deepEqual(findTermRanges("abcd", ["bc", "ab"]), [{ start: 0, end: 2 }]);
  // 多词按文档位置统一排序，大小写不敏感
  assert.deepEqual(findTermRanges("DNS 检查 dns 和 CHEN", ["chen", "dns"]), [
    { start: 0, end: 3 },
    { start: 7, end: 10 },
    { start: 13, end: 17 },
  ]);
  assert.deepEqual(findTermRanges("正文", []), []);
  // 小写化会变长的字符（İ → i̇，长度 1 → 2）：区间必须切原串位置，不偏移也不越界
  assert.deepEqual(findTermRanges("İx陈", ["x", "陈"]), [
    { start: 1, end: 2 },
    { start: 2, end: 3 },
  ]);
  // 按完整原字符粒度匹配："İ" 的完整小写是 "i\u0307"，只命中整个字符区间 [0,1)，绝不产生零长度区间
  assert.deepEqual(findTermRanges("İabc", ["i\u0307"]), [{ start: 0, end: 1 }]);
  assert.deepEqual(findTermRanges("İabc", ["i"]), []);
  assert.deepEqual(findTermRanges("İabc", ["\u0307"]), []);
});

test("noteSearchExcerpt：命中在正文深处时围绕首个命中截取并带省略号，上下文里能搜到全部词", () => {
  const paras = [
    "sid-aws-root205",
    "weichen.jiang",
    ...Array.from({ length: 20 }, (_, i) => `第 ${i} 批例行巡检网络路由与容器健康检查记录正常完毕。`),
    "备注：上次老陈说内网 DNS 要走 223.5.5.5。",
  ];
  const n = note({ body: `<p>${paras.join("</p><p>")}</p>` });
  const ex = noteSearchExcerpt(n, "陈", 100);
  assert.ok(ex.startsWith("…"), `应以省略号开头：${ex}`);
  assert.ok(ex.includes("陈"), `摘要里必须包含命中词：${ex}`);
  assert.ok(ex.indexOf("陈") < 30, `命中词不应贴着摘要末尾：${ex}`);
  // 多关键词：摘要围绕最靠前的命中（「陈」在文中比后面的 dns 更靠前，或者靠前的 DNS 词）
  const ex2 = noteSearchExcerpt(n, "不存在词 dns", 100);
  assert.ok(ex2.toLowerCase().includes("dns"), `多词中靠前者应被截入摘要：${ex2}`);
});

test("noteSearchExcerpt：命中靠近开头、只在标题/标签命中、tag 查询时取正文开头", () => {
  const n = note({
    title: "陈旧的脚本",
    body: `<p>这是一段非常简短的开头正文，然后是很长的说明文字。</p><p>${"补充材料说明。".repeat(40)}</p>`,
    tags: ["调研"],
  });
  assert.ok(noteSearchExcerpt(n, "陈", 100).startsWith("这是一段"));
  assert.ok(noteSearchExcerpt(n, "脚本", 100).startsWith("这是一段"));
  assert.ok(noteSearchExcerpt(n, "#调研", 100).startsWith("这是一段"));
  assert.equal(noteSearchExcerpt(note({ body: "" }), "陈"), "");
  // 前缀含扩长字符 İ 且首命中超过 30 字时，裁剪起点仍落在原串坐标、能完整截到命中词
  const padded = note({ body: `<p>İ${"常规前置说明文字填充段落".repeat(4)}关键词命中在此</p>` });
  const ex = noteSearchExcerpt(padded, "关键词");
  assert.ok(ex.includes("关键词命中在此"), `摘要必须包含完整命中词：${ex}`);
  assert.ok(ex.startsWith("…"));
});
