/**
 * 跨帧消息的形状校验（#864 / #866）。
 *
 * 这里测的是**边界**：`postMessage` 那头可以是任何东西（别的页面、旧版本的自己、手滑写错的
 * 载荷），所以「不认识的一律丢掉」比「尽量理解」重要。来源窗口与 origin 的比对需要 DOM，
 * 不在这一层 —— 那一条由 `probes/learning-zero-trace.mjs` 在真窗口里把关。
 *
 *   node --experimental-strip-types web/tests/learning-frame-unit.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  initMessage,
  modelCancelledMessage,
  modelKeyOf,
  modelPickedMessage,
  modelRefOfKey,
  closingMessage,
  openModelSheetMessage,
  NO_WORKSPACE,
  parseFrame,
} from "../src/learning/frame.ts";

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

// ---------------------------------------------------------------- 模型窗（#866）

const REF = { provider: "wb2api", id: "cn:glm-5.4", level: "high" };

test("请求开模型窗：reqId 与预选模型各就各位", () => {
  assert.deepEqual(parseFrame({ type: "learning:open-model-sheet", reqId: "r1", model: REF }), {
    type: "learning:open-model-sheet",
    reqId: "r1",
    model: { provider: "wb2api", id: "cn:glm-5.4", level: "high" },
  });
});

test("请求开模型窗但还没挑过模型：仍然认，`model` 是 null（不预选，不是坏消息）", () => {
  for (const model of [undefined, null, "", 3, {}, [], { provider: "wb2api" }, { provider: "wb2api", id: "  " }]) {
    assert.deepEqual(parseFrame({ type: "learning:open-model-sheet", reqId: "r2", model }), {
      type: "learning:open-model-sheet",
      reqId: "r2",
      model: null,
    });
  }
});

test("模型的来源可以不知道（老记录只存了 id）：空串照收，id 是硬要求", () => {
  assert.deepEqual(parseFrame({ type: "learning:open-model-sheet", reqId: "r3", model: { id: "sonnet" } }).model, {
    provider: "",
    id: "sonnet",
    level: "",
  });
});

test("reqId 空 / 非字符串 / 超长：整条丢掉（一次性凭据不能含糊）", () => {
  for (const reqId of [undefined, null, "", "   ", 7, {}, [], "x".repeat(200)]) {
    assert.equal(
      parseFrame({ type: "learning:open-model-sheet", reqId, model: REF }),
      null,
      JSON.stringify(reqId) ?? String(reqId),
    );
    assert.equal(parseFrame({ type: "learning:model-cancelled", reqId }), null);
    assert.equal(parseFrame({ type: "learning:model-picked", reqId, model: REF }), null);
  }
});

test("选中：没有 id 的「模型」不算选中，整条丢掉", () => {
  assert.deepEqual(parseFrame({ type: "learning:model-picked", reqId: "r4", model: REF }), {
    type: "learning:model-picked",
    reqId: "r4",
    model: { provider: "wb2api", id: "cn:glm-5.4", level: "high" },
  });
  for (const model of [undefined, null, "", {}, { provider: "wb2api" }, { id: "" }]) {
    assert.equal(parseFrame({ type: "learning:model-picked", reqId: "r4", model }), null);
  }
});

test("取消：只带 reqId，多给的字段不进来", () => {
  assert.deepEqual(parseFrame({ type: "learning:model-cancelled", reqId: "r5", model: REF }), {
    type: "learning:model-cancelled",
    reqId: "r5",
  });
});

test("关窗通知：主站发、子页面认（在途那一句靠它停掉）", () => {
  assert.deepEqual(parseFrame({ type: "learning:closing" }), { type: "learning:closing" });
  assert.deepEqual(parseFrame(closingMessage()), { type: "learning:closing" });
});

test("两段拼给 pi 的 `--model`：provider/id 往返；id 自己带斜杠也不切错", () => {
  assert.equal(modelKeyOf(REF), "wb2api/cn:glm-5.4");
  assert.deepEqual(modelRefOfKey("wb2api/cn:glm-5.4", "low"), { provider: "wb2api", id: "cn:glm-5.4", level: "low" });
  assert.deepEqual(modelRefOfKey("openrouter/google/gemini-pro"), {
    provider: "openrouter",
    id: "google/gemini-pro",
    level: "",
  });
  // 只写了 id（手改过 settings.json）：没有来源，交给模型目录按 id 认那一行。
  assert.deepEqual(modelRefOfKey("sonnet"), { provider: "", id: "sonnet", level: "" });
  assert.equal(modelRefOfKey(""), null);
  assert.equal(modelRefOfKey("   "), null);
  assert.equal(modelRefOfKey("/x"), null);
});

test("构造器与解析对得上：三条消息往返之后还是同一份", () => {
  for (const data of [
    openModelSheetMessage("r6", REF),
    openModelSheetMessage("r7", null),
    modelPickedMessage("r8", REF),
    modelCancelledMessage("r9"),
  ]) {
    assert.deepEqual(parseFrame(data), data, JSON.stringify(data));
  }
});
