import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { mkdtemp, rm, mkdir, readdir, utimes, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { join } from "node:path";
const hook = registerHooks({
  resolve(id, ctx, next) {
    if (id !== "@earendil-works/pi-ai/providers/all") return next(id, ctx);
    const mock = `const models=[{id:'old',api:'openai-responses',type:'chat',contextWindow:100,maxTokens:60,compat:{old:true},thinkingLevelMap:{high:'high'}},{id:'gpt-6.2-astra',api:'openai-responses',type:'chat',contextWindow:1050000,maxTokens:128000},{id:'native-disabled',api:'openai-responses',type:'chat',contextWindow:100000,maxTokens:1000},{id:'native-notool',api:'openai-responses',type:'chat',contextWindow:100000,maxTokens:1000}];
 const filter=(ms,c)=>ms.filter(m=>!c||c.availableModelIds.includes(m.id));
 export const builtinProviders=()=>[{id:'github-copilot',auth:{oauth:{toAuth:async()=>({baseUrl:'https://api.individual.githubcopilot.com',apiKey:'fixture'})}},getModels:()=>models,getAllModels:()=>models,filterModels:filter,filterAllModels:filter}];`;
    return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(mock) };
  },
});
const { default: install } = await import("../ext/github-native-catalog.ts");
const { catalogCachePath, credentialCacheKey, fetchOfficialCatalog, resolveModel, wrapCopilotOAuth } =
  await import("../ext/github-native-catalog-core.mjs");
hook.deregister();
function provider() {
  let result;
  install({
    on(event) {
      assert.match(event, /^session_(start|shutdown)$/);
    },
    registerProvider(p) {
      result = p;
    },
  });
  assert.equal(result.id, "github-copilot");
  return result;
}
const worker = process.argv[2] === "--catalog-worker";
const dir = worker ? process.argv[3] : await mkdtemp(join(tmpdir(), "catalog-"));
const original = globalThis.fetch,
  originalDir = process.env.PI_CODING_AGENT_DIR;
process.env.PI_CODING_AGENT_DIR = dir;
const credential = { type: "oauth", refresh: "account-A", availableModelIds: ["old"] };
const ctx = {
  credential,
  signal: new AbortController().signal,
  allowNetwork: true,
  async publish({ update }) {
    update();
    return true;
  },
};
const row = {
  id: "new-vendor",
  model_picker_enabled: true,
  supported_endpoints: ["/responses"],
  capabilities: {
    type: "chat",
    limits: { max_context_window_tokens: 8000, max_output_tokens: 500 },
    supports: { vision: true, reasoning: true },
  },
};
const oldRow = {
  ...row,
  id: "old",
  capabilities: {
    type: "chat",
    limits: { max_context_window_tokens: 50, max_output_tokens: 20 },
    supports: { vision: false, reasoning: false },
  },
};
const familyRow = {
  ...row,
  id: "gpt-6.3-astra",
  capabilities: {
    type: "chat",
    limits: { max_context_window_tokens: 400000, max_output_tokens: 128000 },
    supports: { vision: true, reasoning: true },
  },
};
const highRow = {
  ...row,
  id: "gpt-6.4-astra",
  capabilities: {
    type: "chat",
    limits: { max_context_window_tokens: 1200000, max_output_tokens: 128000 },
    supports: { vision: true, reasoning: true },
  },
};
let calls = 0;
let data = [
  row,
  row,
  oldRow,
  familyRow,
  { ...familyRow, id: "gpt-6.2-astra", model_picker_enabled: false },
  { ...row, id: "native-disabled", model_picker_enabled: false, policy: { state: "disabled" } },
  {
    ...row,
    id: "native-notool",
    model_picker_enabled: false,
    capabilities: {
      type: "chat",
      limits: { max_context_window_tokens: 8000, max_output_tokens: 500 },
      supports: { tool_calls: false },
    },
  },
  highRow,
  { ...row, id: "enabled-picker-off", model_picker_enabled: false, policy: { state: "enabled" } },
  { ...row, id: "not-listed-picker-off", model_picker_enabled: false },
  { ...row, id: "unknown", supported_endpoints: ["/unsupported"] },
  { ...row, id: "disabled", policy: { state: "disabled" } },
];
globalThis.fetch = async () => {
  calls++;
  if (worker) await new Promise((resolve) => setTimeout(resolve, 250));
  return Response.json({ data });
};
if (worker) {
  const p = provider();
  await p.refreshModels(ctx);
  assert.equal(p.getModels()[0].id, row.id);
  console.log(calls);
} else
  try {
    const run = () =>
      promisify(execFile)(process.execPath, [process.argv[1], "--catalog-worker", dir], {
        windowsHide: true,
        timeout: 15000,
      });
    const workers = await Promise.all([run(), run()]);
    assert.equal(
      workers.reduce((sum, r) => sum + Number(r.stdout), 0),
      1,
    );
    const cache = join(dir, "cache", "web-copilot-v2");
    const file = join(
      cache,
      (await readdir(cache)).find((f) => f.endsWith(".json")),
    );
    await rm(file);
    const lock = file + ".lock";
    await mkdir(lock);
    await utimes(lock, 1, 1);
    await provider().refreshModels(ctx);
    assert.equal(calls, 1);
    await rm(file);
    calls = 0;
    const a = provider(),
      b = provider();
    await a.refreshModels({ ...ctx, credential: undefined });
    assert.equal(calls, 0);
    await Promise.all([a.refreshModels(ctx), b.refreshModels(ctx)]);
    assert.equal(calls, 1);
    for (const p of [a, b]) {
      const ms = p.filterModels(p.getModels(), credential);
      assert.deepEqual(
        ms.map((m) => m.id),
        ["new-vendor", "old", "gpt-6.3-astra", "gpt-6.2-astra", "gpt-6.4-astra", "enabled-picker-off"],
      );
      const byId = new Map(ms.map((m) => [m.id, m]));
      assert.equal(byId.get("new-vendor").contextWindow, 8000);
      assert.equal(byId.get("new-vendor").maxTokens, 500);
      assert.equal(byId.get("new-vendor").reasoning, true);
      assert.deepEqual(byId.get("new-vendor").input, ["text", "image"]);
      assert.equal(byId.get("old").contextWindow, 100);
      assert.equal(byId.get("old").maxTokens, 60);
      assert.equal(byId.get("gpt-6.3-astra").contextWindow, 1050000);
      assert.equal(byId.get("gpt-6.3-astra").maxTokens, 128000);
      assert.equal(byId.get("gpt-6.4-astra").contextWindow, 1200000);
    }
    const offline = provider();
    await offline.refreshModels({ ...ctx, allowNetwork: false });
    assert.equal(offline.getModels()[0].id, row.id);
    assert.equal(calls, 1);
    await offline.refreshModels({ ...ctx, allowNetwork: false, credential: { ...credential, refresh: "account-B" } });
    assert.equal(offline.getModels()[0].id, "old");
    assert.equal(a.getModels()[0].compat, undefined);
    assert.equal(a.getModels()[0].thinkingLevelMap, undefined);
    data = [{ ...row, capabilities: { type: "chat" } }];
    await a.refreshModels({ ...ctx, force: true });
    const recovered = provider();
    await recovered.refreshModels({ ...ctx, allowNetwork: false });
    assert.equal(recovered.getModels()[0].id, row.id);
    data = null;
    await a.refreshModels({ ...ctx, force: true });
    assert.equal(a.getModels()[0].id, row.id);
    data = [{ ...row, policy: { state: "disabled" } }];
    await a.refreshModels({ ...ctx, force: true });
    assert.deepEqual(a.getModels(), []);

    // direct 模式：refresh 遇 403/404 自动回落到 /copilot_internal/user；401 不回落；toAuth 直接返回 apiBase
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.endsWith("/copilot_internal/user")) {
        return Response.json({
          login: "direct-u",
          copilot_plan: "business",
          endpoints: { api: "https://api.business.githubcopilot.com" },
        });
      }
      if (u === "https://api.business.githubcopilot.com/models") {
        return Response.json({ data: [row] });
      }
      return new Response("not found", { status: 404 });
    };
    const wrapped = wrapCopilotOAuth({
      refresh: async (c) => {
        if (c.refresh === "revoked") throw new Error("401 Unauthorized: bad token");
        throw new Error("403 Forbidden: cannot exchange");
      },
      toAuth: async () => ({ apiKey: "native-key", baseUrl: "https://api.individual.githubcopilot.com" }),
    });
    const refreshedDirect = await wrapped.refresh(
      { type: "oauth", refresh: "gho_direct" },
      new AbortController().signal,
    );
    assert.equal(refreshedDirect.authMode, "direct");
    assert.equal(refreshedDirect.apiBase, "https://api.business.githubcopilot.com");
    assert.deepEqual(refreshedDirect.availableModelIds, ["new-vendor"]);
    assert.deepEqual(await wrapped.toAuth(refreshedDirect), {
      apiKey: "gho_direct",
      baseUrl: "https://api.business.githubcopilot.com",
    });
    await assert.rejects(
      () => wrapped.refresh({ type: "oauth", refresh: "revoked" }, new AbortController().signal),
      /401/,
    );
    const nativeStub = {
      id: "github-copilot",
      auth: {
        oauth: { toAuth: async () => ({ apiKey: "wrong", baseUrl: "https://api.individual.githubcopilot.com" }) },
      },
      getModels: () => [{ id: "old", api: "openai-responses", type: "chat", contextWindow: 100, maxTokens: 60 }],
    };
    const directCatalog = await fetchOfficialCatalog(nativeStub, refreshedDirect, new AbortController().signal);
    assert.equal(directCatalog.snapshot.entries[0].id, "new-vendor");
    // 兼容 "HTTP 403" 形式文案触发 direct 回落
    const wrappedHttpMsg = wrapCopilotOAuth({
      refresh: async () => {
        throw new Error("Copilot token exchange failed (HTTP 403)");
      },
      toAuth: async () => ({ apiKey: "native-key", baseUrl: "https://api.individual.githubcopilot.com" }),
    });
    const refreshedHttp = await wrappedHttpMsg.refresh(
      { type: "oauth", refresh: "gho_direct" },
      new AbortController().signal,
    );
    assert.equal(refreshedHttp.authMode, "direct");
    globalThis.fetch = origFetch;

    // 同系列更早内置版本继承 compat（剔除 allowedFallbackModels）与 thinkingLevelMap
    const claudeChat = [
      {
        id: "claude-sonnet-4.6",
        api: "anthropic-messages",
        provider: "github-copilot",
        baseUrl: "https://api.individual.githubcopilot.com",
        type: "chat",
        contextWindow: 1000000,
        maxTokens: 32000,
        reasoning: true,
        compat: { supportsStrictTools: true, forceAdaptiveThinking: true },
        thinkingLevelMap: { max: "max", minimal: "low" },
      },
      {
        id: "claude-sonnet-5.5",
        api: "anthropic-messages",
        provider: "github-copilot",
        baseUrl: "https://api.individual.githubcopilot.com",
        type: "chat",
        contextWindow: 1000000,
        maxTokens: 128000,
        reasoning: true,
        compat: {
          supportsStrictTools: true,
          forceAdaptiveThinking: true,
          supportsTemperature: false,
          supportsMidConvoEffort: true,
          allowedFallbackModels: [{ provider: "github-copilot", model: "claude-sonnet-5" }],
        },
        thinkingLevelMap: { xhigh: "xhigh", max: "max", off: null },
      },
      {
        id: "claude-opus-4.8",
        api: "anthropic-messages",
        provider: "github-copilot",
        baseUrl: "https://api.individual.githubcopilot.com",
        type: "chat",
        contextWindow: 1000000,
        maxTokens: 64000,
        reasoning: true,
        compat: { supportsStrictTools: true, forceAdaptiveThinking: true, supportsTemperature: false },
        thinkingLevelMap: { xhigh: "xhigh", max: "max", minimal: "low" },
      },
      {
        id: "claude-opus-5.5",
        api: "anthropic-messages",
        provider: "github-copilot",
        baseUrl: "https://api.individual.githubcopilot.com",
        type: "chat",
        contextWindow: 1000000,
        maxTokens: 128000,
        reasoning: true,
        compat: {
          supportsStrictTools: true,
          forceAdaptiveThinking: true,
          supportsTemperature: false,
          supportsMidConvoEffort: true,
        },
        thinkingLevelMap: {
          minimal: null,
          low: "low",
          medium: "medium",
          high: "high",
          xhigh: "xhigh",
          max: "max",
          off: null,
        },
      },
    ];
    const mkClaudeRow = (id, overrides = {}) => ({
      id,
      endpoints: ["/v1/messages"],
      context: 328000,
      output: 128000,
      vision: true,
      reasoning: true,
      picker: true,
      enabled: true,
      ...overrides,
    });
    const [sonnet56] = resolveModel(mkClaudeRow("claude-sonnet-5.6"), claudeChat);
    assert.deepEqual(sonnet56.compat, {
      supportsStrictTools: true,
      forceAdaptiveThinking: true,
      supportsTemperature: false,
      supportsMidConvoEffort: true,
    });
    assert.deepEqual(sonnet56.thinkingLevelMap, { xhigh: "xhigh", max: "max", off: null });
    assert.equal(sonnet56.contextWindow, 1000000);
    // 深拷贝隔离，修改返回对象不污染内置表
    sonnet56.compat.forceAdaptiveThinking = false;
    sonnet56.thinkingLevelMap.max = "high";
    assert.equal(claudeChat[1].compat.forceAdaptiveThinking, true);
    assert.equal(claudeChat[1].thinkingLevelMap.max, "max");
    // claude-opus-5 只从更早的 4.8 继承，不反向借用 5.5 的 supportsMidConvoEffort
    const [opus5] = resolveModel(mkClaudeRow("claude-opus-5"), claudeChat);
    assert.deepEqual(opus5.compat, {
      supportsStrictTools: true,
      forceAdaptiveThinking: true,
      supportsTemperature: false,
    });
    assert.deepEqual(opus5.thinkingLevelMap, { xhigh: "xhigh", max: "max", minimal: "low" });
    // 比所有内置版本都更早的模型不继承新版专属开关
    const [sonnet45] = resolveModel(mkClaudeRow("claude-sonnet-4.5"), claudeChat);
    assert.equal(sonnet45.compat, undefined);
    assert.equal(sonnet45.thinkingLevelMap, undefined);
    // 显式 non-reasoning 模型不继承推理开关
    const [nonReasoning] = resolveModel(mkClaudeRow("claude-sonnet-5.6", { reasoning: false }), claudeChat);
    assert.equal(nonReasoning.compat, undefined);
    assert.equal(nonReasoning.thinkingLevelMap, undefined);
    // 全新无版本系列不借用其他 Claude 系列的兼容开关
    const [otherFamily] = resolveModel(mkClaudeRow("claude-nova-1.0"), claudeChat);
    assert.equal(otherFamily.compat, undefined);
    assert.equal(otherFamily.thinkingLevelMap, undefined);
    // 现有内置模型若切换协议，从目标协议的同系列更早版本继承
    const [switched] = resolveModel(mkClaudeRow("claude-sonnet-5.6"), [
      ...claudeChat,
      {
        id: "claude-sonnet-5.6",
        api: "openai-completions",
        type: "chat",
        contextWindow: 200000,
        maxTokens: 64000,
        reasoning: true,
        compat: { supportsStore: false },
      },
    ]);
    assert.equal(switched.compat.forceAdaptiveThinking, true);
    assert.equal(switched.compat.supportsStore, undefined);
    // pi 可能在任何一次 refreshModels 落地前就解析 --model（并发的离线刷新互相取消），
    // 所以装好扩展那一刻就得能拿到磁盘缓存里的动态模型 (D648)。
    await writeFile(join(dir, "auth.json"), JSON.stringify({ "github-copilot": credential }));
    await mkdir(join(dir, "cache", "web-copilot-v2"), { recursive: true });
    await writeFile(
      catalogCachePath(dir, credentialCacheKey(credential)),
      JSON.stringify({
        at: 1,
        entries: [
          { id: "old", endpoints: ["/responses"] },
          { id: "new-on-disk", endpoints: ["/responses"], context: 8000, output: 500 },
        ],
      }),
    );
    assert.deepEqual(
      provider()
        .getModels()
        .map((m) => m.id),
      ["old", "new-on-disk"],
    );
  } finally {
    globalThis.fetch = original;
    if (originalDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = originalDir;
    await rm(dir, { recursive: true, force: true });
  }
