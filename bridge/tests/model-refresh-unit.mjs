/**
 * 按供应商刷新模型目录（`bridge/src/model-refresh.ts` / Issue #1096）：
 *
 *  - `$ENV_VAR` / `${ENV_VAR}` 凭据解析与缺失中止；
 *  - `copilot` 同步：强拉官方 /models 并更新盘缓存 + 拉代理 /v1/models + 严格过滤
 *    （保留已有未禁用的 claude-opus-5、新增 picker=true、不引入未收录 gpt-4.1、移除下线/禁用项）；
 *  - 元数据合并：已有保留 1M/compat/thinkingLevelMap，新增按协议设 baseUrl 与继承；
 *  - 滚动备份 models.json.bak + 原子写回 + syncWatch；无变更不重写；
 *  - 未登录 / 官方失败 / 代理失败 / 空列表严格中止，不改 models.json 与 .bak；
 *  - `github-copilot` 强制更新盘缓存与重载目录；失败不清空旧缓存；
 *  - 其它供应商重载目录并算差异；同供应商并发防重。
 *
 *   node bridge/tests/model-refresh-unit.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createCatalogHub, createModelRefresher, resolveApiKey } from "../src/model-refresh.ts";

let failures = 0;
const check = async (name, fn) => {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`FAIL ${name} — ${err.stack ?? err.message}`);
  }
};

function makeFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-model-refresh-"));
  const modelsFile = path.join(dir, "models.json");
  const authFile = path.join(dir, "auth.json");
  const baseModels = {
    providers: {
      copilot: {
        name: "Copilot Proxy",
        baseUrl: "http://127.0.0.1:4141/v1",
        api: "openai-completions",
        apiKey: "$COPILOT_PROXY_TOKEN",
        models: [
          {
            id: "claude-opus-5",
            name: "Claude Opus 5 (Copilot)",
            reasoning: true,
            input: ["text", "image"],
            contextWindow: 1000000,
            maxTokens: 64000,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            thinkingLevelMap: { low: "low", high: "high", max: "max" },
            api: "anthropic-messages",
            baseUrl: "http://127.0.0.1:4141",
            compat: { forceAdaptiveThinking: true, supportsLongCacheRetention: false },
          },
          {
            id: "removed-model",
            name: "Removed (Copilot)",
            reasoning: false,
            input: ["text"],
            contextWindow: 128000,
            maxTokens: 8192,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            api: "openai-responses",
          },
        ],
      },
    },
  };
  fs.writeFileSync(modelsFile, `${JSON.stringify(baseModels, null, 2)}\n`, "utf8");
  fs.writeFileSync(authFile, JSON.stringify({ "github-copilot": { type: "oauth", refresh: "tok-refresh-1" } }), "utf8");
  return { dir, modelsFile, authFile, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

const nativeModels = [
  {
    id: "claude-opus-5.5",
    api: "anthropic-messages",
    contextWindow: 328000,
    maxTokens: 128000,
    reasoning: true,
    input: ["text", "image"],
    headers: { "Editor-Version": "test" },
  },
  {
    id: "gpt-5.4-nano",
    api: "openai-responses",
    contextWindow: 128000,
    maxTokens: 16000,
    reasoning: false,
    input: ["text"],
  },
];

const fakeNative = {
  id: "github-copilot",
  auth: {
    oauth: { toAuth: async () => ({ apiKey: "official-key", baseUrl: "https://api.business.githubcopilot.com" }) },
  },
  getModels: () => nativeModels,
};

function officialPayload() {
  return {
    data: [
      {
        id: "claude-opus-5",
        model_picker_enabled: false,
        policy: { state: "enabled" },
        supported_endpoints: ["/v1/messages", "/chat/completions"],
        capabilities: {
          type: "chat",
          limits: { max_context_window_tokens: 264000, max_output_tokens: 64000 },
          supports: { tool_calls: true, vision: true, reasoning: true },
        },
      },
      {
        id: "claude-opus-5.6",
        model_picker_enabled: true,
        policy: { state: "enabled" },
        supported_endpoints: ["/v1/messages", "/chat/completions"],
        capabilities: {
          type: "chat",
          limits: { max_context_window_tokens: 328000, max_output_tokens: 128000 },
          supports: { tool_calls: true, vision: true, reasoning: true },
        },
      },
      {
        id: "gpt-4.1",
        model_picker_enabled: false,
        policy: { state: "enabled" },
        supported_endpoints: ["/chat/completions"],
        capabilities: {
          type: "chat",
          limits: { max_context_window_tokens: 128000, max_output_tokens: 16000 },
          supports: { tool_calls: true, vision: true, reasoning: false },
        },
      },
      {
        id: "text-embedding-3-small",
        model_picker_enabled: false,
        supported_endpoints: ["/embeddings"],
        capabilities: { type: "embeddings" },
      },
      {
        id: "disabled-chat",
        model_picker_enabled: true,
        policy: { state: "disabled" },
        supported_endpoints: ["/chat/completions"],
        capabilities: { type: "chat", limits: { max_context_window_tokens: 128000, max_output_tokens: 4000 } },
      },
    ],
  };
}

function proxyPayload() {
  return {
    data: [
      { id: "claude-opus-5", display_name: "Claude Opus 5", supported_endpoints: ["/v1/messages"] },
      {
        id: "claude-opus-5.6",
        display_name: "Claude Opus 5.6",
        supported_endpoints: ["/v1/messages", "/chat/completions"],
      },
      { id: "gpt-4.1", display_name: "GPT-4.1", supported_endpoints: ["/chat/completions"] },
      { id: "text-embedding-3-small", display_name: "Embedding", supported_endpoints: ["/embeddings"] },
      { id: "disabled-chat", display_name: "Disabled", supported_endpoints: ["/chat/completions"] },
    ],
  };
}

await check("resolveApiKey 支持字面量、$ENV、${ENV}，缺失环境变量报错且不泄露密钥", async () => {
  assert.equal(resolveApiKey("plain-key", {}), "plain-key");
  assert.equal(resolveApiKey("$MY_TOK", { MY_TOK: "secret-1" }), "secret-1");
  assert.equal(resolveApiKey("${MY_TOK}", { MY_TOK: "secret-2" }), "secret-2");
  assert.throws(() => resolveApiKey("$MISSING_TOK", {}), /MISSING_TOK/);
});

await check(
  "copilot 同步：过滤保留 claude-opus-5、新增 claude-opus-5.6、不引入 gpt-4.1、写备份与 syncWatch",
  async () => {
    const fx = makeFixture();
    const prevFetch = globalThis.fetch;
    let syncCalls = 0;
    let reloadCalls = 0;
    let seenAuthHeader = "";
    const fetchMock = async (url, init) => {
      const s = String(url);
      if (s.includes("githubcopilot.com/models")) return Response.json(officialPayload());
      if (s.includes("127.0.0.1:4141/v1/models")) {
        seenAuthHeader = init?.headers?.Authorization ?? "";
        return Response.json(proxyPayload());
      }
      throw new Error(`unexpected url: ${s}`);
    };
    globalThis.fetch = fetchMock;
    try {
      const refresher = createModelRefresher({
        agentDir: () => fx.dir,
        env: () => ({ COPILOT_PROXY_TOKEN: "proxy-secret" }),
        fetchImpl: fetchMock,
        loadNative: async () => fakeNative,
        syncWatch: () => {
          syncCalls += 1;
        },
        reloadCatalog: async () => {
          reloadCalls += 1;
          return [];
        },
      });
      const res = await refresher.refresh("copilot", "r1");
      assert.equal(res.ok, true);
      assert.equal(res.added, 1);
      assert.equal(res.removed, 1);
      assert.equal(res.count, 2);
      assert.equal(seenAuthHeader, "Bearer proxy-secret");
      assert.equal(syncCalls, 1);
      assert.equal(reloadCalls, 1);

      const saved = JSON.parse(fs.readFileSync(fx.modelsFile, "utf8"));
      const list = saved.providers.copilot.models;
      assert.deepEqual(
        list.map((m) => m.id),
        ["claude-opus-5", "claude-opus-5.6"],
      );
      assert.equal(list[0].contextWindow, 1000000, "已有条目保留更大的 contextWindow");
      assert.equal(list[1].name, "Claude Opus 5.6 (Copilot)");
      assert.equal(list[1].api, "anthropic-messages");
      assert.equal(list[1].baseUrl, "http://127.0.0.1:4141", "anthropic-messages 去掉 /v1");
      assert.deepEqual(list[1].compat, { forceAdaptiveThinking: true, supportsLongCacheRetention: false });
      assert.deepEqual(list[1].thinkingLevelMap, { low: "low", high: "high", max: "max" });
      assert.deepEqual(list[1].cost, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
      assert.equal(fs.existsSync(`${fx.modelsFile}.bak`), true, "写入滚动备份 models.json.bak");
      const cacheDir = path.join(fx.dir, "cache", "web-copilot-v2");
      assert.equal(fs.readdirSync(cacheDir).filter((f) => f.endsWith(".json")).length, 1, "同步更新盘缓存");

      // 再次刷新内容无变化：不重写 models.json / 不覆盖 .bak
      const bakMtime = fs.statSync(`${fx.modelsFile}.bak`).mtimeMs;
      const res2 = await refresher.refresh("copilot", "r2");
      assert.equal(res2.ok, true);
      assert.equal(res2.added, 0);
      assert.equal(res2.removed, 0);
      assert.equal(res2.upToDate, true);
      assert.equal(fs.statSync(`${fx.modelsFile}.bak`).mtimeMs, bakMtime);
    } finally {
      globalThis.fetch = prevFetch;
      fx.cleanup();
    }
  },
);

await check("copilot 未登录或代理异常时严格中止，不改 models.json 与 .bak", async () => {
  const fx = makeFixture();
  const original = fs.readFileSync(fx.modelsFile, "utf8");
  fs.rmSync(fx.authFile);
  let proxyCalled = 0;
  try {
    const refresher = createModelRefresher({
      agentDir: () => fx.dir,
      env: () => ({ COPILOT_PROXY_TOKEN: "proxy-secret" }),
      fetchImpl: async () => {
        proxyCalled += 1;
        return Response.json(proxyPayload());
      },
      loadNative: async () => fakeNative,
      reloadCatalog: async () => [],
    });
    const res = await refresher.refresh("copilot");
    assert.equal(res.ok, false);
    assert.match(res.error ?? "", /登录/);
    assert.equal(proxyCalled, 0, "未登录时不该再向代理发带鉴权请求");
    assert.equal(fs.readFileSync(fx.modelsFile, "utf8"), original);
    assert.equal(fs.existsSync(`${fx.modelsFile}.bak`), false);
  } finally {
    fx.cleanup();
  }

  const fx2 = makeFixture();
  const original2 = fs.readFileSync(fx2.modelsFile, "utf8");
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json(officialPayload());
  try {
    const refresher = createModelRefresher({
      agentDir: () => fx2.dir,
      env: () => ({ COPILOT_PROXY_TOKEN: "proxy-secret" }),
      fetchImpl: async () => Response.json({ data: [] }),
      loadNative: async () => fakeNative,
      reloadCatalog: async () => [],
    });
    const res = await refresher.refresh("copilot");
    assert.equal(res.ok, false);
    assert.match(res.error ?? "", /空/);
    assert.equal(fs.readFileSync(fx2.modelsFile, "utf8"), original2);
    assert.equal(fs.existsSync(`${fx2.modelsFile}.bak`), false);
  } finally {
    globalThis.fetch = prevFetch;
    fx2.cleanup();
  }

  const fx3 = makeFixture();
  const original3 = fs.readFileSync(fx3.modelsFile, "utf8");
  const prevFetch3 = globalThis.fetch;
  globalThis.fetch = async () => new Response("boom", { status: 502 });
  try {
    const refresher = createModelRefresher({
      agentDir: () => fx3.dir,
      env: () => ({ COPILOT_PROXY_TOKEN: "proxy-secret" }),
      fetchImpl: async () => Response.json(proxyPayload()),
      loadNative: async () => fakeNative,
      reloadCatalog: async () => [],
    });
    const res = await refresher.refresh("copilot");
    assert.equal(res.ok, false);
    assert.match(res.error ?? "", /502/);
    assert.equal(fs.readFileSync(fx3.modelsFile, "utf8"), original3);
    assert.equal(fs.existsSync(`${fx3.modelsFile}.bak`), false);
  } finally {
    globalThis.fetch = prevFetch3;
    fx3.cleanup();
  }

  const fx4 = makeFixture();
  const original4 = fs.readFileSync(fx4.modelsFile, "utf8");
  const prevFetch4 = globalThis.fetch;
  globalThis.fetch = async () => Response.json(officialPayload());
  try {
    const refresher = createModelRefresher({
      agentDir: () => fx4.dir,
      env: () => ({ COPILOT_PROXY_TOKEN: "proxy-secret" }),
      fetchImpl: async () => new Response("proxy down", { status: 500 }),
      loadNative: async () => fakeNative,
      reloadCatalog: async () => [],
    });
    const res = await refresher.refresh("copilot");
    assert.equal(res.ok, false);
    assert.match(res.error ?? "", /500/);
    assert.equal(fs.readFileSync(fx4.modelsFile, "utf8"), original4);
    assert.equal(fs.existsSync(`${fx4.modelsFile}.bak`), false);
  } finally {
    globalThis.fetch = prevFetch4;
    fx4.cleanup();
  }
});

await check("createCatalogHub：仅元数据变更（contextWindow/levels/name）仍广播新 catalog", async () => {
  const sent = [];
  const socket = { readyState: 1, send: (raw) => sent.push(JSON.parse(raw)) };
  let version = 1;
  const listOf = () => [
    {
      id: "claude-opus-5",
      name: version === 1 ? "Claude Opus 5" : "Claude Opus 5 (Updated)",
      provider: "copilot",
      contextWindow: version === 1 ? 264000 : 1000000,
      levels: version === 1 ? ["low", "high"] : ["low", "medium", "high", "max"],
      supportsImages: true,
    },
  ];
  const hub = createCatalogHub({
    cli: "",
    modelsFast: async () => [],
    models: async () => listOf(),
    clients: () => [socket],
    log: () => undefined,
    watchModels: () => ({ sync: () => undefined }),
  });
  await hub.push(socket, { resend: true });
  assert.equal(sent.filter((m) => m.type === "catalog" && m.phase === "full").length, 1);
  version = 2;
  await hub.push(socket, { bustCache: true });
  const fulls = sent.filter((m) => m.type === "catalog" && m.phase === "full");
  assert.equal(fulls.length, 2, "仅元数据变更也应再次广播 full catalog");
  assert.equal(fulls[1].models[0].contextWindow, 1000000);
});

await check("github-copilot 强拉官方目录写盘缓存并重载目录；失败不重载", async () => {
  const fx = makeFixture();
  const prevFetch = globalThis.fetch;
  let reloads = 0;
  globalThis.fetch = async () => Response.json(officialPayload());
  try {
    const refresher = createModelRefresher({
      agentDir: () => fx.dir,
      loadNative: async () => fakeNative,
      currentModels: () => [
        { id: "claude-opus-5", name: "Claude Opus 5", provider: "github-copilot", levels: ["high"] },
      ],
      reloadCatalog: async () => {
        reloads += 1;
        return [
          { id: "claude-opus-5", name: "Claude Opus 5", provider: "github-copilot", levels: ["high"] },
          { id: "claude-opus-5.6", name: "Claude Opus 5.6", provider: "github-copilot", levels: ["high"] },
        ];
      },
    });
    const okRes = await refresher.refresh("github-copilot");
    assert.equal(okRes.ok, true);
    assert.equal(okRes.added, 1);
    assert.equal(okRes.count, 2);
    assert.equal(reloads, 1);

    globalThis.fetch = async () => new Response("nope", { status: 500 });
    const badRes = await refresher.refresh("github-copilot");
    assert.equal(badRes.ok, false);
    assert.equal(reloads, 1, "失败时不重刷旧目录");
  } finally {
    globalThis.fetch = prevFetch;
    fx.cleanup();
  }
});

function makeCustomFixture(providerCfg = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-custom-sync-"));
  const modelsFile = path.join(dir, "models.json");
  const doc = {
    providers: {
      wb2_mac: {
        name: "wb2_mac 本机",
        baseUrl: "http://127.0.0.1:7863/v1/",
        api: "openai-completions",
        apiKey: "$WB2_KEY",
        compat: { supportsDeveloperRole: false },
        models: [
          {
            id: "cn:glm-5.3-flash",
            name: "GLM-5.3-Flash（x0.08）",
            reasoning: true,
            thinkingLevelMap: { off: null, low: "low", high: "high", max: "max" },
            input: ["text", "image"],
            contextWindow: 1000000,
            maxTokens: 131072,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          },
          { id: "cn:old-model", name: "Old", input: ["text"] },
        ],
        ...providerCfg,
      },
    },
  };
  fs.writeFileSync(modelsFile, `${JSON.stringify(doc, null, 2)}\n`, "utf8");
  return { dir, modelsFile, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

function upstreamPayload() {
  return {
    data: [
      {
        id: "cn:glm-5.3-flash",
        name: "GLM-5.3-Flash",
        credits: "x0.08",
        context_length: 1000000,
        max_output_tokens: 131072,
        supports_images: true,
        supports_reasoning: true,
        reasoning_supported_efforts: ["low", "high", "max"],
      },
      {
        id: "cn:kimi-k3.2-flash",
        name: "Kimi-K3.2-Flash",
        credits: "x0.10",
        context_length: 1000000,
        max_output_tokens: 128000,
        supports_images: true,
        supports_reasoning: true,
        only_reasoning: true,
        reasoning_supported_efforts: ["low", "medium", "high", "xhigh", "max"],
      },
      { id: "cn:glm-5.4-flash" },
      { id: "cn:hy4-preview-f" },
    ],
  };
}

await check("自定义供应商刷新：向上游 /models 同步，以上游为准并保留已有字段", async () => {
  const fx = makeCustomFixture();
  const urls = [];
  const auths = [];
  let syncCalls = 0;
  let reloadCalls = 0;
  const refresher = createModelRefresher({
    agentDir: () => fx.dir,
    env: () => ({ WB2_KEY: "sk-test" }),
    fetchImpl: async (url, init) => {
      urls.push(String(url));
      auths.push(init?.headers?.Authorization ?? "");
      return Response.json(upstreamPayload());
    },
    syncWatch: () => {
      syncCalls += 1;
    },
    reloadCatalog: async () => {
      reloadCalls += 1;
      return [];
    },
  });
  const res = await refresher.refresh("wb2_mac", "c1");
  assert.equal(res.ok, true);
  assert.equal(urls[0], "http://127.0.0.1:7863/v1/models");
  assert.equal(auths[0], "Bearer sk-test");
  assert.equal(res.added, 3);
  assert.equal(res.removed, 1);
  assert.equal(res.count, 4);
  assert.equal(res.upToDate, false);
  assert.equal(syncCalls, 1);
  assert.equal(reloadCalls, 1);

  const saved = JSON.parse(fs.readFileSync(fx.modelsFile, "utf8"));
  const list = saved.providers.wb2_mac.models;
  assert.deepEqual(
    list.map((m) => m.id),
    ["cn:glm-5.3-flash", "cn:kimi-k3.2-flash", "cn:glm-5.4-flash", "cn:hy4-preview-f"],
  );
  assert.equal(list[0].name, "GLM-5.3-Flash（x0.08）", "已有模型保留名称");
  assert.deepEqual(
    list[0].thinkingLevelMap,
    { off: null, low: "low", high: "high", max: "max" },
    "已有模型保留 thinkingLevelMap",
  );
  assert.equal(list[1].name, "Kimi-K3.2-Flash（x0.10）");
  assert.equal(list[1].reasoning, true);
  assert.equal(list[1].contextWindow, 1000000);
  assert.equal(list[1].maxTokens, 128000);
  assert.deepEqual(list[1].input, ["text", "image"]);
  assert.deepEqual(list[1].thinkingLevelMap, {
    off: null,
    minimal: null,
    low: "low",
    medium: "medium",
    high: "high",
    xhigh: "xhigh",
    max: "max",
  });
  assert.deepEqual(list[1].cost, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
  assert.equal(list[2].contextWindow, 1000000, "同家族新模型继承模板的 contextWindow");
  assert.equal(list[2].maxTokens, 131072);
  assert.equal(list[2].reasoning, true);
  assert.deepEqual(list[2].thinkingLevelMap, { off: null, low: "low", high: "high", max: "max" });
  assert.equal(list[3].name, "cn:hy4-preview-f");
  assert.deepEqual(list[3].input, ["text"]);
  assert.equal(fs.existsSync(`${fx.modelsFile}.bak`), true, "写入滚动备份 models.json.bak");

  const bakMtime = fs.statSync(`${fx.modelsFile}.bak`).mtimeMs;
  const res2 = await refresher.refresh("wb2_mac", "c2");
  assert.equal(res2.ok, true);
  assert.equal(res2.upToDate, true);
  assert.equal(res2.added, 0);
  assert.equal(res2.removed, 0);
  assert.equal(syncCalls, 1, "无变更不触发 syncWatch");
  assert.equal(fs.statSync(`${fx.modelsFile}.bak`).mtimeMs, bakMtime, "无变更不覆盖 .bak");
  fx.cleanup();
});

await check("自定义供应商刷新：上游失败 / 密钥不安全时严格中止，不改 models.json 与 .bak", async () => {
  const fx = makeCustomFixture();
  const original = fs.readFileSync(fx.modelsFile, "utf8");
  let fetched = 0;
  const calls = { reload: 0, sync: 0 };
  const make = (over = {}) =>
    createModelRefresher({
      agentDir: () => fx.dir,
      env: () => ({}),
      fetchImpl: async () => {
        fetched += 1;
        return Response.json(upstreamPayload());
      },
      syncWatch: () => {
        calls.sync += 1;
      },
      reloadCatalog: async () => {
        calls.reload += 1;
        return [];
      },
      ...over,
    });

  // 上游 HTTP 错误
  let res = await make({
    env: () => ({ WB2_KEY: "sk-test" }),
    fetchImpl: async () => new Response("boom", { status: 502 }),
  }).refresh("wb2_mac");
  assert.equal(res.ok, false);
  assert.match(res.error ?? "", /502/);
  assert.equal(fs.readFileSync(fx.modelsFile, "utf8"), original);
  assert.equal(fs.existsSync(`${fx.modelsFile}.bak`), false);
  assert.equal(calls.reload, 0, "上游失败不重载旧目录");

  // 上游空列表
  res = await make({ env: () => ({ WB2_KEY: "sk-test" }), fetchImpl: async () => Response.json({ data: [] }) }).refresh(
    "wb2_mac",
  );
  assert.equal(res.ok, false);
  assert.match(res.error ?? "", /空/);
  assert.equal(fs.readFileSync(fx.modelsFile, "utf8"), original);

  // 缺失环境变量
  res = await make({ env: () => ({}) }).refresh("wb2_mac");
  assert.equal(res.ok, false);
  assert.match(res.error ?? "", /WB2_KEY/);
  assert.equal(fetched, 0, "缺密钥不该发请求");

  // !command 不执行
  const fx2 = makeCustomFixture({ apiKey: "!echo hi" });
  const original2 = fs.readFileSync(fx2.modelsFile, "utf8");
  res = await make({ agentDir: () => fx2.dir }).refresh("wb2_mac");
  assert.equal(res.ok, false);
  assert.match(res.error ?? "", /!command/);
  assert.equal(fs.readFileSync(fx2.modelsFile, "utf8"), original2);
  assert.equal(calls.sync, 0, "失败不触发 syncWatch");
  assert.equal(calls.reload, 0, "失败不重载目录");
  fx2.cleanup();
  fx.cleanup();
});

await check("自定义供应商刷新：请求期间 models.json 被改，写回不覆盖其它改动", async () => {
  const fx = makeCustomFixture();
  const initial = JSON.parse(fs.readFileSync(fx.modelsFile, "utf8"));
  initial.providers.other = {
    name: "Other",
    baseUrl: "http://127.0.0.1:9000/v1",
    models: [{ id: "old-other", name: "Old other" }],
  };
  fs.writeFileSync(fx.modelsFile, `${JSON.stringify(initial, null, 2)}\n`, "utf8");
  const refresher = createModelRefresher({
    agentDir: () => fx.dir,
    env: () => ({ WB2_KEY: "sk-test" }),
    fetchImpl: async () => {
      // 等上游响应期间，另一个供应商的刷新写了 models.json
      const mid = JSON.parse(fs.readFileSync(fx.modelsFile, "utf8"));
      mid.providers.other.models = [{ id: "new-other", name: "New other" }];
      fs.writeFileSync(fx.modelsFile, `${JSON.stringify(mid, null, 2)}\n`, "utf8");
      return Response.json(upstreamPayload());
    },
    reloadCatalog: async () => [],
  });
  const res = await refresher.refresh("wb2_mac");
  assert.equal(res.ok, true);
  const saved = JSON.parse(fs.readFileSync(fx.modelsFile, "utf8"));
  assert.deepEqual(
    saved.providers.other.models.map((m) => m.id),
    ["new-other"],
    "其它供应商的并发改动不被覆盖",
  );
  assert.deepEqual(
    saved.providers.wb2_mac.models.map((m) => m.id),
    ["cn:glm-5.3-flash", "cn:kimi-k3.2-flash", "cn:glm-5.4-flash", "cn:hy4-preview-f"],
  );
  const bak = JSON.parse(fs.readFileSync(`${fx.modelsFile}.bak`, "utf8"));
  assert.deepEqual(
    bak.providers.other.models.map((m) => m.id),
    ["new-other"],
    ".bak 备份的是最新一份内容",
  );
  fx.cleanup();
});

await check("自定义供应商刷新：models 混入无效元素时过滤后合并与统计", async () => {
  const fx = makeCustomFixture();
  const doc = JSON.parse(fs.readFileSync(fx.modelsFile, "utf8"));
  doc.providers.wb2_mac.models.push("garbage", 123, { name: "no-id" });
  fs.writeFileSync(fx.modelsFile, `${JSON.stringify(doc, null, 2)}\n`, "utf8");
  const refresher = createModelRefresher({
    agentDir: () => fx.dir,
    env: () => ({ WB2_KEY: "sk-test" }),
    fetchImpl: async () => Response.json(upstreamPayload()),
    reloadCatalog: async () => [],
  });
  const res = await refresher.refresh("wb2_mac");
  assert.equal(res.ok, true);
  assert.equal(res.added, 3);
  assert.equal(res.removed, 1);
  assert.equal(res.count, 4);
  const saved = JSON.parse(fs.readFileSync(fx.modelsFile, "utf8"));
  assert.deepEqual(
    saved.providers.wb2_mac.models.map((m) => m.id),
    ["cn:glm-5.3-flash", "cn:kimi-k3.2-flash", "cn:glm-5.4-flash", "cn:hy4-preview-f"],
  );
  fx.cleanup();
});

await check("其它供应商重载目录并算差异，且同供应商并发防重", async () => {
  const emptyAgent = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-empty-agent-"));
  let release;
  const gate = new Promise((r) => {
    release = r;
  });
  try {
    const refresher = createModelRefresher({
      agentDir: () => emptyAgent,
      currentModels: () => [{ id: "m1", name: "M1", provider: "demo-provider", levels: ["off"] }],
      reloadCatalog: async () => {
        await gate;
        return [
          { id: "m1", name: "M1", provider: "demo-provider", levels: ["off"] },
          { id: "m2", name: "M2", provider: "demo-provider", levels: ["high"] },
        ];
      },
    });
    const first = refresher.refresh("demo-provider", "c1");
    const dup = await refresher.refresh("demo-provider", "c2");
    assert.equal(dup.ok, false);
    assert.match(dup.error ?? "", /正在刷新/);
    release();
    const done = await first;
    assert.equal(done.ok, true);
    assert.equal(done.added, 1);
    assert.equal(done.removed, 0);
    assert.equal(done.count, 2);
  } finally {
    fs.rmSync(emptyAgent, { recursive: true, force: true });
  }
});

console.log(failures ? `\n${failures} failed` : "\nall ok");
process.exit(failures ? 1 : 0);
