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
import { initMessage, parseFrame } from "../src/learning/frame.ts";

test("认得的初始化消息：三个字段各就各位", () => {
  const msg = parseFrame({ type: "learning:init", theme: "mac-dark", lang: "ja", scale: 1.25 });
  assert.deepEqual(msg, { type: "learning:init", theme: "mac-dark", lang: "ja", scale: 1.25 });
});

test("不认识的一律丢掉：非对象 / 数组 / 空 / 别的 type", () => {
  for (const data of [null, undefined, 0, "", "learning:init", [], { type: "peer-esc" }, { type: "learning:init" }]) {
    assert.equal(parseFrame(data), null, JSON.stringify(data) ?? String(data));
  }
});

test("字段缺一个就丢：主题或语言是空串 / 非字符串都不算", () => {
  const ok = { type: "learning:init", theme: "mac-light", lang: "zh-Hans", scale: 1 };
  assert.ok(parseFrame(ok));
  assert.equal(parseFrame({ ...ok, theme: "" }), null);
  assert.equal(parseFrame({ ...ok, theme: 3 }), null);
  assert.equal(parseFrame({ ...ok, lang: "  " }), null);
  assert.equal(parseFrame({ ...ok, lang: null }), null);
});

test("字号倍率不认识就回落到 1：0、负数、NaN、字符串都不许当倍率", () => {
  const ok = { type: "learning:init", theme: "mac-light", lang: "en" };
  for (const scale of [0, -1, Number.NaN, "1.5", null, undefined]) {
    assert.equal(parseFrame({ ...ok, scale })?.scale, 1, String(scale));
  }
  assert.equal(parseFrame({ ...ok, scale: 1.5 })?.scale, 1.5);
});

test("主站那侧拼消息：给空了就用默认值，绝不发出空串", () => {
  assert.deepEqual(initMessage("mac-dark", "en", 1.25), {
    type: "learning:init",
    theme: "mac-dark",
    lang: "en",
    scale: 1.25,
  });
  assert.equal(initMessage("", "", 1).theme, "mac-light");
  assert.equal(initMessage("", "", 1).lang, "zh-Hans");
});
