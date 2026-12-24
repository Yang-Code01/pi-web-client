/**
 * Unit: `bridge/src/custom-providers.ts` & `bridge/src/pilogin.ts` (isBuiltinLlamaEnabled)
 * 覆盖：apiKey 脱敏、ID 冲突校验、无损合并与 .bak 备份、删除影响预警、/v1/models 解析、
 *       !command 安全拒绝、requireStepUp 拦截、builtin:llama.cpp 禁用判定。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  classifyApiKey,
  computeDeleteImpact,
  deleteCustomProviderFromDisk,
  fetchCompatibleModels,
  fetchModelsForDraft,
  getCustomProviderView,
  handleProviderFrame,
  mergeCustomProviderDoc,
  validateCustomProviderInput,
} from "../src/custom-providers.ts";
import { isBuiltinLlamaEnabled } from "../src/pilogin.ts";
import { writeModelsWithBackup } from "../src/model-refresh.ts";

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
}
async function checkAsync(name, fn) {
  await fn();
  passed += 1;
}

check("classifyApiKey 永不回显明文", () => {
  assert.deepEqual(classifyApiKey(undefined), { mode: "none", display: "" });
  assert.deepEqual(classifyApiKey("   "), { mode: "none", display: "" });
  assert.deepEqual(classifyApiKey("sk-secret-123"), { mode: "literal", display: "" });
  assert.deepEqual(classifyApiKey("$LITELLM_API_KEY"), { mode: "env", display: "$LITELLM_API_KEY" });
  assert.deepEqual(classifyApiKey("${LITELLM_API_KEY}"), { mode: "env", display: "${LITELLM_API_KEY}" });
  assert.deepEqual(classifyApiKey("!pass show llm"), { mode: "command", display: "!pass show llm" });
});

check("isBuiltinLlamaEnabled 尊重最后一条匹配规则", () => {
  assert.equal(isBuiltinLlamaEnabled({}), true);
  assert.equal(isBuiltinLlamaEnabled({ extensions: ["-builtin:llama.cpp"] }), false);
  assert.equal(isBuiltinLlamaEnabled({ extensions: ["-builtin:llama.cpp", "+builtin:llama.cpp"] }), true);
  assert.equal(isBuiltinLlamaEnabled({ extensions: ["+builtin:llama.cpp", "-builtin:llama.cpp"] }), false);
});

check("validateCustomProviderInput 校验冲突 / URL / 模型", () => {
  const ctx = {
    editingId: null,
    builtinIds: new Set(["openai", "anthropic", "llama.cpp"]),
    existingIds: new Set(["wb2api"]),
  };
  const base = {
    id: "ollama",
    baseUrl: "http://localhost:11434/v1",
    models: [{ id: "qwen2.5-coder:7b" }],
  };
  assert.equal(validateCustomProviderInput(base, ctx).ok, true);

  const hitBuiltin = validateCustomProviderInput({ ...base, id: "openai" }, ctx);
  assert.equal(hitBuiltin.ok, false);
  assert.deepEqual(hitBuiltin.conflict, { type: "builtin", id: "openai" });

  const hitCustom = validateCustomProviderInput({ ...base, id: "wb2api" }, ctx);
  assert.equal(hitCustom.ok, false);
  assert.deepEqual(hitCustom.conflict, { type: "custom", id: "wb2api" });

  const editSelf = validateCustomProviderInput({ ...base, id: "wb2api" }, { ...ctx, editingId: "wb2api" });
  assert.equal(editSelf.ok, true);

  assert.equal(validateCustomProviderInput({ ...base, baseUrl: "ftp://bad" }, ctx).ok, false);
  assert.equal(validateCustomProviderInput({ ...base, models: [] }, ctx).ok, false);
  assert.equal(validateCustomProviderInput({ ...base, models: [{ id: "a" }, { id: "a" }] }, ctx).ok, false);
});

check("mergeCustomProviderDoc 无损保留高级字段与明文密钥", () => {
  const doc = {
    $schema: "https://pi.dev/schemas/models.schema.json",
    providers: {
      wb2api: {
        name: "WB2API",
        baseUrl: "http://127.0.0.1:7863/v1",
        api: "openai-completions",
        apiKey: "sk-real-secret",
        headers: { "X-Team": "core" },
        compat: { supportsUsageInStreaming: true },
        models: [
          {
            id: "m1",
            name: "Model 1",
            thinkingLevelMap: { low: "low" },
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            input: ["text", "image"],
            contextWindow: 65536,
          },
        ],
      },
    },
  };
  const merged = mergeCustomProviderDoc(
    doc,
    {
      id: "wb2api",
      name: "WB2API Local",
      baseUrl: "http://127.0.0.1:7864/v1",
      api: "openai-completions",
      apiKeyInput: "",
      models: [{ id: "m1", name: "Model 1 v2", contextWindow: "", maxTokens: 4096, reasoning: true, image: true }],
    },
    "wb2api",
  );
  const p = merged.nextDoc.providers.wb2api;
  assert.equal(merged.nextDoc.$schema, doc.$schema);
  assert.equal(p.apiKey, "sk-real-secret");
  assert.deepEqual(p.headers, { "X-Team": "core" });
  assert.deepEqual(p.compat, { supportsUsageInStreaming: true });
  assert.deepEqual(merged.preservedKeys.sort(), ["compat", "headers"]);
  assert.equal(p.models[0].name, "Model 1 v2");
  assert.equal("contextWindow" in p.models[0], false);
  assert.equal(p.models[0].maxTokens, 4096);
  assert.equal(p.models[0].reasoning, true);
  assert.deepEqual(p.models[0].thinkingLevelMap, { low: "low" });
  assert.deepEqual(p.models[0].cost, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
  assert.deepEqual(p.models[0].input, ["text", "image"]);

  const cleared = mergeCustomProviderDoc(
    doc,
    {
      id: "wb2api",
      baseUrl: "http://127.0.0.1:7863/v1",
      apiKeyInput: "",
      clearApiKey: true,
      models: [{ id: "m1", image: false }],
    },
    "wb2api",
  );
  assert.equal("apiKey" in cleared.nextDoc.providers.wb2api, false);
  assert.deepEqual(cleared.nextDoc.providers.wb2api.models[0].input, ["text"]);

  // 改模型 id 时通过 origId 保留原高级字段；显式 reasoning: false 不被删掉
  const renamed = mergeCustomProviderDoc(
    {
      providers: {
        wb2api: {
          baseUrl: "http://127.0.0.1:7863/v1",
          api: "openai-completions",
          models: [
            {
              id: "old-id",
              reasoning: false,
              compat: { supportsUsageInStreaming: false },
              cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
            },
          ],
        },
      },
    },
    {
      id: "wb2api",
      baseUrl: "http://127.0.0.1:7863/v1",
      models: [{ id: "new-id", origId: "old-id", reasoning: false }],
    },
    "wb2api",
  );
  const renamedModel = renamed.nextDoc.providers.wb2api.models[0];
  assert.equal(renamedModel.id, "new-id");
  assert.equal(renamedModel.reasoning, false);
  assert.deepEqual(renamedModel.compat, { supportsUsageInStreaming: false });
  assert.deepEqual(renamedModel.cost, { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 });
});

check("computeDeleteImpact 正确标出默认模型、auth.json 与 copilot 代理", () => {
  assert.deepEqual(computeDeleteImpact("wb2api", new Set(["wb2api"]), "wb2api"), {
    id: "wb2api",
    isDefault: true,
    hasAuth: true,
    isCopilotProxy: false,
  });
  assert.deepEqual(computeDeleteImpact("copilot", new Set(), "wb2api"), {
    id: "copilot",
    isDefault: false,
    hasAuth: false,
    isCopilotProxy: true,
  });
});

await checkAsync("fetchCompatibleModels 与 fetchModelsForDraft 安全策略", async () => {
  const seenHeaders = [];
  const fakeFetch = async (url, init) => {
    seenHeaders.push({ url, auth: init.headers.Authorization });
    return new Response(
      JSON.stringify({
        data: [
          { id: "qwen3:14b", name: "Qwen 3 14B" },
          { id: "qwen3:14b" },
          { id: "llama3.2", display_name: "Llama 3.2" },
        ],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
  const list = await fetchCompatibleModels("http://localhost:11434/v1/", "tok", fakeFetch);
  assert.deepEqual(list, [
    { id: "qwen3:14b", name: "Qwen 3 14B" },
    { id: "llama3.2", name: "Llama 3.2" },
  ]);
  assert.equal(seenHeaders[0].url, "http://localhost:11434/v1/models");
  assert.equal(seenHeaders[0].auth, "Bearer tok");

  await assert.rejects(
    () => fetchCompatibleModels("http://localhost:1/v1", "", async () => new Response("", { status: 401 })),
    /HTTP 401/,
  );
  await assert.rejects(
    () =>
      fetchCompatibleModels("http://localhost:1/v1", "", async () => new Response(JSON.stringify({}), { status: 200 })),
    /OpenAI 兼容/,
  );

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cp-unit-"));
  try {
    fs.writeFileSync(
      path.join(tmp, "models.json"),
      JSON.stringify({
        providers: {
          secretOne: { baseUrl: "http://localhost:11434/v1", apiKey: "sk-hidden", models: [{ id: "m1" }] },
          cmdOne: { baseUrl: "http://localhost:11434/v1", apiKey: "!echo secret", models: [{ id: "m1" }] },
          envOne: { baseUrl: "http://localhost:11434/v1", apiKey: "$MY_TOK", models: [{ id: "m1" }] },
        },
      }),
    );
    await fetchModelsForDraft(
      { baseUrl: "http://localhost:11434/v1", editingId: "secretOne" },
      { dir: tmp, fetchImpl: fakeFetch },
    );
    assert.equal(seenHeaders.at(-1).auth, "Bearer sk-hidden");

    await fetchModelsForDraft(
      { baseUrl: "http://localhost:11434/v1", editingId: "envOne" },
      { dir: tmp, env: { MY_TOK: "env-val" }, fetchImpl: fakeFetch },
    );
    assert.equal(seenHeaders.at(-1).auth, "Bearer env-val");

    await assert.rejects(
      () =>
        fetchModelsForDraft(
          { baseUrl: "http://localhost:11434/v1", editingId: "cmdOne" },
          { dir: tmp, fetchImpl: fakeFetch },
        ),
      /!command/,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

check("getCustomProviderView 脱敏 + deleteCustomProviderFromDisk 生成 .bak", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cp-disk-"));
  try {
    const file = path.join(tmp, "models.json");
    const original = JSON.stringify({
      providers: {
        demo: {
          baseUrl: "http://127.0.0.1:9000/v1",
          apiKey: "sk-must-hide",
          compat: { foo: 1 },
          models: [{ id: "m1" }],
        },
      },
    });
    writeModelsWithBackup(file, original, JSON.parse(original));
    fs.writeFileSync(path.join(tmp, "settings.json"), JSON.stringify({ defaultProvider: "demo" }));
    fs.writeFileSync(path.join(tmp, "auth.json"), JSON.stringify({ demo: { type: "api_key" } }));

    const view = getCustomProviderView("demo", tmp);
    assert.equal(view.keyMeta.mode, "literal");
    assert.equal(view.keyMeta.display, "");
    assert.equal(view.isDefault, true);
    assert.equal(view.hasAuth, true);
    assert.deepEqual(view.preservedKeys, ["compat"]);

    assert.equal(deleteCustomProviderFromDisk("demo", tmp).ok, true);
    assert.equal(fs.existsSync(`${file}.bak`), true);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")).providers, {});
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

await checkAsync("handleProviderFrame 写盘/删除/拉取全部经过 requireStepUp", async () => {
  let stepUpCalls = 0;
  const sent = [];
  const ctx = {
    cli: "",
    ws: {},
    send: (m) => sent.push(m),
    log: () => undefined,
    requireStepUp: async () => {
      stepUpCalls += 1;
      return false;
    },
    refreshCatalog: () => {
      throw new Error("should not refresh");
    },
    syncModelsWatch: () => {
      throw new Error("should not sync");
    },
  };
  assert.equal(await handleProviderFrame("customProvider.fetchModels", {}, ctx), true);
  assert.equal(await handleProviderFrame("customProvider.save", {}, ctx), true);
  assert.equal(await handleProviderFrame("customProvider.delete", {}, ctx), true);
  assert.equal(await handleProviderFrame("other.frame", {}, ctx), false);
  assert.equal(stepUpCalls, 3);
  assert.equal(sent.length, 0);
});

console.log(`custom-providers-unit: ${passed} passed`);
