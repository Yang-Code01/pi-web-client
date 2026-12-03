/**
 * 跨帧消息的形状校验（#864）。
 *
 * 这里测的是**边界**：`postMessage` 那头可以是任何东西（别的页面、旧版本的自己、手滑写错的
 * 载荷），所以「不认识的一律丢掉」比「尽量理解」重要。来源窗口与 origin 的比对需要 DOM，
 * 不在这一层 —— 那一条由 `probes/learning-zero-trace.mjs` 在真窗口里把关。
 *
 * Run: node --experimental-strip-types web/tests/learning-frame-unit.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import { initMessage, NO_WORKSPACE, parseFrame } from "../src/learning/frame.ts";

test("认得的初始化消息：语言与工作区各就各位", () => {
  assert.deepEqual(parseFrame({ type: "learning:init", lang: "ja", ws: "F:/proj-a" }), {
    type: "learning:init",
    lang: "ja",
    ws: "F:/proj-a",
  });
});

test("工作区缺了 / 是空串：兜底成「没有会话」，但消息还是初始化消息", () => {
  for (const ws of [undefined, null, "", "   ", 3]) {
    assert.deepEqual(parseFrame({ type: "learning:init", lang: "en", ws }), {
      type: "learning:init",
      lang: "en",
      ws: NO_WORKSPACE,
    });
  }
});

test("子页面的 Esc 转达：只认这一个类型", () => {
  assert.deepEqual(parseFrame({ type: "learning:esc" }), { type: "learning:esc" });
});

test("不认识的一律丢掉：非对象 / 数组 / 空 / 别的 type", () => {
  for (const data of [null, undefined, 0, "", "learning:init", [], { type: "peer-esc" }, { type: "learning:init" }]) {
    assert.equal(parseFrame(data), null, JSON.stringify(data) ?? String(data));
  }
});

test("语言是空串 / 非字符串就不算初始化消息", () => {
  const ok = { type: "learning:init", lang: "zh-Hans" };
  assert.ok(parseFrame(ok));
  assert.equal(parseFrame({ ...ok, lang: "" }), null);
  assert.equal(parseFrame({ ...ok, lang: "  " }), null);
  assert.equal(parseFrame({ ...ok, lang: 3 }), null);
  assert.equal(parseFrame({ ...ok, lang: null }), null);
});

test("主站那侧拼消息：语言给空了就用默认值，工作区给空了落到 NO_WORKSPACE", () => {
  assert.deepEqual(initMessage("en", "F:/proj-a"), { type: "learning:init", lang: "en", ws: "F:/proj-a" });
  assert.equal(initMessage("").lang, "zh-Hans");
  assert.equal(initMessage("   ").lang, "zh-Hans");
  assert.equal(initMessage("en").ws, NO_WORKSPACE);
  assert.equal(initMessage("en", "  ").ws, NO_WORKSPACE);
});
