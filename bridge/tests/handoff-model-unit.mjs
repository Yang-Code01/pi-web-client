import test from "node:test";
import assert from "node:assert/strict";
import { initialModelArgs, initialModelStatePatch, planHandoffLaunch } from "../src/handoff.ts";

test("planHandoffLaunch: 无启动参数时把当前运行期模型与思考档位放进一次性 initialModel", () => {
  const res = planHandoffLaunch(
    {},
    { provider: "github-copilot", model: "gemini-4-neon", modelName: "Gemini 4 Neon", thinkingLevel: "high" },
  );
  assert.deepEqual(res.launch, {});
  assert.deepEqual(res.initialModel, {
    provider: "github-copilot",
    model: "gemini-4-neon",
    name: "Gemini 4 Neon",
    thinking: "high",
  });
});

test("planHandoffLaunch: 旧会话带 launch.model 且中途切过模型时，以当前运行期模型为准且不把旧模型带进 launch.json", () => {
  const res = planHandoffLaunch(
    { model: "openai/gpt-5", thinking: "low", tools: "read,grep", offline: true },
    { provider: "wb2_mac", model: "cn:deepseek-v4.1-flash", thinkingLevel: "xhigh" },
  );
  assert.deepEqual(res.launch, { tools: "read,grep", offline: true });
  assert.deepEqual(res.initialModel, {
    provider: "wb2_mac",
    model: "cn:deepseek-v4.1-flash",
    thinking: "xhigh",
  });
});

test("planHandoffLaunch: 显式的 off 思考档位不会被旧 launch.thinking 覆盖", () => {
  const res = planHandoffLaunch(
    { model: "openai/gpt-5", thinking: "high" },
    { provider: "openrouter", model: "anthropic/claude-3.5-sonnet", thinkingLevel: "off" },
  );
  assert.deepEqual(res.launch, {});
  assert.deepEqual(res.initialModel, {
    provider: "openrouter",
    model: "anthropic/claude-3.5-sonnet",
    thinking: "off",
  });
});

test("planHandoffLaunch: 运行期没有 thinkingLevel 时回退到合法的 launch.thinking；非法档位被忽略", () => {
  const fallback = planHandoffLaunch({ thinking: "medium" }, { provider: "stub", model: "m1" });
  assert.deepEqual(fallback.launch, {});
  assert.deepEqual(fallback.initialModel, { provider: "stub", model: "m1", thinking: "medium" });

  const invalid = planHandoffLaunch({}, { provider: "stub", model: "m1", thinkingLevel: "turbo" });
  assert.deepEqual(invalid.initialModel, { provider: "stub", model: "m1" });
});

test("planHandoffLaunch: 运行期模型缺失（降级路径）时原样保留 launch 参数", () => {
  const res = planHandoffLaunch({ model: "stub/fake-model", thinking: "low", offline: true }, {});
  assert.deepEqual(res.launch, { model: "stub/fake-model", thinking: "low", offline: true });
  assert.equal(res.initialModel, undefined);
});

test("planHandoffLaunch: 没有 provider 时只继承 model，不造空 provider", () => {
  const res = planHandoffLaunch({}, { model: "claude-opus-5-5", thinkingLevel: "max" });
  assert.deepEqual(res.initialModel, { model: "claude-opus-5-5", thinking: "max" });
});

test("initialModelArgs: 拆开传 --provider 与 --model，支持同 id 跨 provider 及含 / 或 : 的模型 id", () => {
  assert.deepEqual(initialModelArgs({ provider: "wb2_mac", model: "cn:deepseek-v4.1-flash", thinking: "high" }), [
    "--provider",
    "wb2_mac",
    "--model",
    "cn:deepseek-v4.1-flash",
    "--thinking",
    "high",
  ]);
  assert.deepEqual(
    initialModelArgs({ provider: "openrouter", model: "anthropic/claude-3.5-sonnet", thinking: "off" }),
    ["--provider", "openrouter", "--model", "anthropic/claude-3.5-sonnet", "--thinking", "off"],
  );
  assert.deepEqual(initialModelArgs({ model: "claude-opus-5-5" }), ["--model", "claude-opus-5-5"]);
  assert.deepEqual(initialModelArgs({ provider: "stub", model: "m1", thinking: "bad" }), [
    "--provider",
    "stub",
    "--model",
    "m1",
  ]);
  assert.deepEqual(initialModelArgs(null), []);
  assert.deepEqual(initialModelArgs({ provider: "stub", model: "bad\nid" }), []);
});

test("initialModelStatePatch: 冷启预填只写存在的字段", () => {
  assert.deepEqual(initialModelStatePatch(null), {});
  assert.deepEqual(
    initialModelStatePatch({ provider: "wb2_mac", model: "cn:deepseek-v4.1-flash", name: "DS", thinking: "high" }),
    { provider: "wb2_mac", model: "cn:deepseek-v4.1-flash", modelName: "DS", thinkingLevel: "high" },
  );
  assert.deepEqual(initialModelStatePatch({ model: "m1" }), { model: "m1" });
});
