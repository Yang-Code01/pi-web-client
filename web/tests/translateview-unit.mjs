/**
 * 预览里的翻译对照（D241）：只测不需要 DOM 的那几个纯函数 —— 默认目标语言怎么猜、语言名怎么显示、
 * 整篇译文怎么按节拼回去。按钮、选择器、同步确认卡的形状由浏览器探针把关。
 *
 * Run: node --experimental-strip-types web/tests/translateview-unit.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  guessTrLang,
  resolveTrModel,
  trElapsed,
  trLangLabel,
  trNote,
  trPendingHead,
  trText,
  TR_LANGS,
} from "../src/translateview.ts";

// ---------------------------------------------------------------- 默认翻成什么

test("日文源（有假名）默认翻中文", () => {
  assert.equal(guessTrLang("## 対象ツール\n\n対象：注文の変更ができるかどうかを確認する。"), "zh");
});

test("中文源默认翻英文", () => {
  assert.equal(guessTrLang("# 变更一览\n\n对象：检查能否修改订单。"), "en");
});

test("英文源、代码、空文本都兜底翻中文", () => {
  assert.equal(guessTrLang("# Message changes\n\nCheck whether the order can be updated."), "zh");
  assert.equal(guessTrLang(""), "zh");
  assert.equal(guessTrLang("```ts\nconst a = 1;\n```"), "zh");
});

test("只看开头两万字：长长的代码块不会把语言判断冲掉", () => {
  const jp = "メッセージ変更一覧\n".repeat(500);
  assert.equal(guessTrLang(`${jp}\n${"x".repeat(40000)}`), "zh");
});

// ---------------------------------------------------------------- 语言名

test("语言 id 显示成自称，不认识的 id 原样返回", () => {
  assert.deepEqual(
    TR_LANGS.map((l) => [l.id, l.label]),
    [
      ["zh", "中文"],
      ["en", "English"],
      ["ja", "日本語"],
      ["ko", "한국어"],
    ],
  );
  assert.equal(trLangLabel("ja"), "日本語");
  assert.equal(trLangLabel("fr"), "fr");
});

// ---------------------------------------------------------------- 整篇译文

test("译文按节用一个空行拼回去，没有 doc 时是空串", () => {
  assert.equal(
    trText({
      sections: [
        { heading: "", out: "A" },
        { heading: "## x", out: "B" },
      ],
    }),
    "A\n\nB",
  );
  assert.equal(trText(null), "");
});

// ---------------------------------------------------------------- 默认模型怎么找

test("默认模型：精确命中、同 id 换个 provider、彻底没有", () => {
  const cat = ["copilot/gpt-6-luna", "github-copilot/gpt-6-luna", "copilot/gpt-6"];
  // 精确命中
  assert.equal(resolveTrModel(cat, "copilot/gpt-6-luna"), "copilot/gpt-6-luna");
  // 同一个模型挂在另一个命名空间下也算找到了（优先 copilot/）
  assert.equal(resolveTrModel(["github-copilot/gpt-6-luna"], "copilot/gpt-6-luna"), "github-copilot/gpt-6-luna");
  // 两个都有时先挑 copilot/
  assert.equal(resolveTrModel(cat.slice().reverse(), "github-copilot/gpt-6"), "copilot/gpt-6");
  // 没设过、已经下架，都退回空串（由调用方提示重挑）
  assert.equal(resolveTrModel(cat, ""), "");
  assert.equal(resolveTrModel(cat, "copilot/gone"), "");
  // 只有裸 id 的旧偏好也能救回来，但返回的一定是目录里的全名（带 provider）
  assert.equal(resolveTrModel(cat, "gpt-6"), "copilot/gpt-6");
});

// ---------------------------------------------------------------- 副行（D392）

test("副行把「正在翻 N 块」跟在节标题后面", () => {
  assert.equal(trNote({ note: "## 対象ツール", inflight: 2 }), "## 対象ツール · 正在翻 2 块");
});

test("没有在飞的块只写节标题；旧桥不带 inflight 也不炸", () => {
  assert.equal(trNote({ note: "## 対象ツール", inflight: 0 }), "## 対象ツール");
  assert.equal(trNote({ note: "开头" }), "开头");
  assert.equal(trNote(null), "");
});

test("队尾那行：还差几节 + 正在翻几块", () => {
  assert.equal(trPendingHead(3, 2), "还有 3 节在队列里 · 正在翻 2 块");
  assert.equal(trPendingHead(1, 0), "还有 1 节在队列里");
});

test("已用时间只在跑的时候有字", () => {
  assert.equal(trElapsed(null), "");
  assert.equal(trElapsed({ status: "done", startedAt: Date.now() - 5000 }), "");
  assert.match(trElapsed({ status: "running", startedAt: Date.now() - 4200 }), /^已用 \d+ s$/);
});
