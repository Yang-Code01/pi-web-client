/**
 * @ 候选层的拼音筛选（`web/src/peer/pinyin.ts`）：中文名按首字母 / 全拼都该筛得到。
 *
 * 钉住三件事：常用读音优先、多音字两种读音都能命中、生僻字不炸（退化成汉字子串由调用方负责）。
 * 数据表是 `tools/gen-pinyin-table.mjs` 生成的，这里只验用法，不验表本身的内容。
 *
 * Run: node --experimental-strip-types --test web/tests/pinyin-unit.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import { pinyinScore, readingsOf } from "../src/peer/pinyin.ts";

test("首字母与全拼都是前缀命中", () => {
  assert.equal(pinyinScore("张伟", "zw"), 2);
  assert.equal(pinyinScore("张伟", "zhangwei"), 2);
  assert.equal(pinyinScore("王小明", "wxm"), 2);
});

test("中间命中算 1 分（排在后面）", () => {
  assert.equal(pinyinScore("张伟", "wei"), 1);
  assert.equal(pinyinScore("林小雨", "xiaoyu"), 1);
});

test("筛不到 / 空串 / 大写 / 汉字都返回 0（汉字子串由调用方匹配）", () => {
  assert.equal(pinyinScore("张伟", "xyz"), 0);
  assert.equal(pinyinScore("张伟", ""), 0);
  assert.equal(pinyinScore("张伟", "ZW"), 0);
  assert.equal(pinyinScore("张伟", "张"), 0);
  assert.equal(pinyinScore("Cindy", "cindy"), 0);
});

test("多音字：两种读音都进变体（这个名字里「乐」读 yue 也筛得到）", () => {
  assert.deepEqual(readingsOf("乐").slice(0, 2), ["le", "yue"]);
  assert.equal(pinyinScore("乐正", "lezheng"), 2);
  assert.equal(pinyinScore("乐正", "yuezheng"), 2);
});

test("多音字：姓氏读音 ceng / zeng 都能命中", () => {
  assert.ok(readingsOf("曾").includes("ceng"));
  assert.ok(readingsOf("曾").includes("zeng"));
  assert.equal(pinyinScore("曾伟", "zengwei"), 2);
  assert.equal(pinyinScore("曾伟", "cengwei"), 2);
});

test("表里没有的字不参与拼音（不抛错）", () => {
  assert.deepEqual(readingsOf("🐶"), []);
  assert.deepEqual(readingsOf("a"), []);
  // 只剩 Latin 字符时没有任何变体 → 0，交给子串匹配
  assert.equal(pinyinScore("a🐶b", "ab"), 0);
});
