/**
 * 模型配置分享：载荷组装 / 合并（纯函数）+ 桥端发送与导入（临时 agentDir + 假 PeerHost）。
 *
 *   node --experimental-strip-types --test bridge/tests/provider-share-unit.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const ROOT = path.join(REPO, ".scratch", "provider-share-unit");
const AGENT = path.join(ROOT, "agent");
fs.rmSync(ROOT, { recursive: true, force: true });
fs.mkdirSync(AGENT, { recursive: true });
process.env.PI_AGENT_DIR = AGENT;
process.env.PI_WEB_PI_PKG =
  process.env.PI_WEB_PI_PKG ??
  path.join(path.dirname(process.execPath), "node_modules", "@earendil-works", "pi-coding-agent");

const { resolvePi } = await import("../src/pi.ts");
const { buildProviderSharePayload, readProviderShare, providerShareFallback, mergeProviderShareIntoModelsDoc } =
  await import("../src/provider-share.ts");
const { sendProviderShare, importProviderShare, localShareContext } = await import("../src/provider-share-api.ts");

const LITELLM = {
  baseUrl: "http://10.6.2.192:4000/v1",
  api: "openai-completions",
  apiKey: "sk-litellm-secret",
  headers: { "X-Team": "infra" },
  compat: { supportsDeveloperRole: false },
  models: [{ id: "claude-sonnet-4", name: "Claude Sonnet 4", contextWindow: 200000 }],
};

function fakePeer(opts = {}) {
  const calls = [];
  const online = opts.online ?? [];
  const groups = opts.groups ?? [];
  const failFor = opts.failFor ?? [];
  return {
    calls,
    view: () => ({ status: { online: online.map((nodeId) => ({ nodeId })), nodeId: "me" } }),
    groups: async () => ({ ok: true, groups: groups.map((id) => ({ id, name: id })) }),
    history: async () => ({ entries: opts.entries ?? [] }),
    sendText: async (peer, text, _via, _replyTo, extra) => {
      if (failFor.includes(peer)) throw new Error("对方不在线且不可排队");
      calls.push({ peer, text, extra });
      return { ok: true, id: `card-${peer}`, at: 1, seq: 1 };
    },
  };
}

test("buildProviderSharePayload：自定义 provider 原样带额外字段、apiKey 只在开关打开时附带", () => {
  const modelsDoc = { providers: { litellm: LITELLM } };
  const noKey = buildProviderSharePayload({ providerId: "litellm", includeKey: false, modelsDoc, authDoc: {} });
  assert.equal(noKey.builtin, false);
  assert.equal(noKey.provider.id, "litellm");
  assert.equal(noKey.provider.baseUrl, LITELLM.baseUrl);
  assert.deepEqual(noKey.provider.models, LITELLM.models);
  assert.deepEqual(noKey.provider.headers, LITELLM.headers);
  assert.deepEqual(noKey.provider.compat, LITELLM.compat);
  assert.equal("apiKey" in noKey.provider, false);
  assert.deepEqual(noKey.key, { included: false, mode: "literal" });
  assert.match(providerShareFallback(noKey), /litellm/);

  const withKey = buildProviderSharePayload({ providerId: "litellm", includeKey: true, modelsDoc, authDoc: {} });
  assert.deepEqual(withKey.key, { included: true, value: "sk-litellm-secret" });

  const env = buildProviderSharePayload({
    providerId: "litellm",
    includeKey: true,
    modelsDoc: { providers: { litellm: { ...LITELLM, apiKey: "$LITELLM_KEY" } } },
    authDoc: {},
  });
  assert.deepEqual(env.key, { included: false, mode: "env", ref: "$LITELLM_KEY" });

  const cmd = buildProviderSharePayload({
    providerId: "litellm",
    includeKey: true,
    modelsDoc: { providers: { litellm: { ...LITELLM, apiKey: "!pass show llm" } } },
    authDoc: {},
  });
  assert.deepEqual(cmd.key, { included: false, mode: "command", ref: "!pass show llm" });

  const none = buildProviderSharePayload({
    providerId: "litellm",
    includeKey: true,
    modelsDoc: { providers: { litellm: { ...LITELLM, apiKey: undefined } } },
    authDoc: {},
  });
  assert.deepEqual(none.key, { included: false, mode: "none" });
});

test("buildProviderSharePayload：内置 provider 必须带明文 key；OAuth / 无配置都拒", () => {
  const modelsDoc = { providers: {} };
  const authDoc = {
    deepseek: { type: "api_key", key: "sk-ds-secret" },
    "github-copilot": { type: "oauth", access: "x" },
  };
  assert.throws(
    () => buildProviderSharePayload({ providerId: "deepseek", includeKey: false, modelsDoc, authDoc }),
    /只能附带 API key/,
  );
  const builtin = buildProviderSharePayload({
    providerId: "deepseek",
    includeKey: true,
    modelsDoc,
    authDoc,
    builtinInfo: { name: "DeepSeek", baseUrl: "https://api.deepseek.com/v1" },
  });
  assert.equal(builtin.builtin, true);
  assert.equal(builtin.provider.models.length, 0);
  assert.deepEqual(builtin.key, { included: true, value: "sk-ds-secret" });
  assert.throws(
    () => buildProviderSharePayload({ providerId: "github-copilot", includeKey: true, modelsDoc, authDoc }),
    /OAuth/,
  );
  assert.throws(
    () =>
      buildProviderSharePayload({
        providerId: "deepseek",
        includeKey: true,
        modelsDoc,
        authDoc: { deepseek: { type: "api_key", key: "$DEEPSEEK_KEY" } },
      }),
    /环境变量/,
  );
  assert.throws(
    () => buildProviderSharePayload({ providerId: "nope", includeKey: true, modelsDoc, authDoc }),
    /没有可分享/,
  );
});

test("mergeProviderShareIntoModelsDoc：改名、覆盖、保留原 key / env 引用 / 命令引用不写入", () => {
  const withKey = buildProviderSharePayload({
    providerId: "litellm",
    includeKey: true,
    modelsDoc: { providers: { litellm: LITELLM } },
    authDoc: {},
  });
  const doc = { providers: { litellm: { ...LITELLM } } };
  const added = mergeProviderShareIntoModelsDoc(doc, withKey, "litellm-2", false);
  assert.equal(added.nextDoc.providers["litellm-2"].apiKey, "sk-litellm-secret");
  assert.equal(added.nextDoc.providers["litellm-2"].headers["X-Team"], "infra");
  assert.equal("litellm-2" === "id", false);
  assert.throws(() => mergeProviderShareIntoModelsDoc(doc, withKey, "litellm", false), /已有同名/);
  assert.throws(() => mergeProviderShareIntoModelsDoc(doc, withKey, "bad id!", true), /provider id/);

  const noKey = buildProviderSharePayload({
    providerId: "litellm",
    includeKey: false,
    modelsDoc: { providers: { litellm: LITELLM } },
    authDoc: {},
  });
  const overwritten = mergeProviderShareIntoModelsDoc(doc, noKey, "litellm", true);
  assert.equal(overwritten.nextDoc.providers.litellm.apiKey, "sk-litellm-secret");

  const envPayload = buildProviderSharePayload({
    providerId: "litellm",
    includeKey: true,
    modelsDoc: { providers: { litellm: { ...LITELLM, apiKey: "$LITELLM_KEY" } } },
    authDoc: {},
  });
  const envMerged = mergeProviderShareIntoModelsDoc(doc, envPayload, "litellm", true);
  assert.equal(envMerged.nextDoc.providers.litellm.apiKey, "$LITELLM_KEY");

  const cmdPayload = buildProviderSharePayload({
    providerId: "litellm",
    includeKey: true,
    modelsDoc: { providers: { litellm: { ...LITELLM, apiKey: "!pass show llm" } } },
    authDoc: {},
  });
  const cmdMerged = mergeProviderShareIntoModelsDoc(doc, cmdPayload, "litellm", true);
  assert.equal(cmdMerged.nextDoc.providers.litellm.apiKey, "sk-litellm-secret");
  const cmdNew = mergeProviderShareIntoModelsDoc(doc, cmdPayload, "litellm-3", false);
  assert.equal("apiKey" in cmdNew.nextDoc.providers["litellm-3"], false);
});

test("sendProviderShare：读本地 models.json 发好友和群，离线排队 / 单人失败互不影响", async () => {
  fs.writeFileSync(path.join(AGENT, "models.json"), JSON.stringify({ providers: { litellm: LITELLM } }, null, 2));
  const peer = fakePeer({ online: ["f1"], groups: ["g1"], failFor: ["bad"] });
  const res = await sendProviderShare("unused-cli", peer, {
    providerId: "litellm",
    includeKey: true,
    recipients: ["f1", "f2", "g1", "bad"],
  });
  assert.deepEqual(
    res.recipients.map((r) => [r.peer, r.status]),
    [
      ["f1", "sent"],
      ["f2", "queued"],
      ["g1", "sent"],
      ["bad", "failed"],
    ],
  );
  assert.equal(peer.calls.length, 3);
  assert.equal(peer.calls[0].extra.providerShare.key.value, "sk-litellm-secret");
  assert.match(peer.calls[0].text, /模型配置/);
  await assert.rejects(
    () => sendProviderShare("unused-cli", peer, { providerId: "litellm", recipients: [] }),
    /至少选一个/,
  );
});

test("importProviderShare：从收到的卡片导入 models.json（改名 / 冲突 / 保留 key）", async () => {
  const cli = resolvePi().cli;
  const payload = buildProviderSharePayload({
    providerId: "litellm",
    includeKey: false,
    now: 1765000000000,
    modelsDoc: { providers: { litellm: LITELLM } },
    authDoc: {},
  });
  const card = { id: "c1", kind: "text", providerShare: payload };
  const peer = fakePeer({ entries: [card] });
  fs.writeFileSync(path.join(AGENT, "models.json"), JSON.stringify({ providers: { litellm: LITELLM } }, null, 2));
  const result = await importProviderShare(cli, peer, { peer: "f1", id: "c1", providerId: "litellm-2" });
  assert.deepEqual(result, { id: "litellm-2", target: "models.json", overwrote: false });
  const saved = JSON.parse(fs.readFileSync(path.join(AGENT, "models.json"), "utf8"));
  assert.equal(saved.providers["litellm-2"].baseUrl, LITELLM.baseUrl);
  assert.equal("apiKey" in saved.providers["litellm-2"], false);
  assert.ok(fs.existsSync(path.join(AGENT, "models.json.bak")));

  // 覆盖同名且卡片没带 key：保留本机原 key
  const overwritten = await importProviderShare(cli, peer, {
    peer: "f1",
    id: "c1",
    providerId: "litellm",
    overwrite: true,
  });
  assert.equal(overwritten.overwrote, true);
  const saved2 = JSON.parse(fs.readFileSync(path.join(AGENT, "models.json"), "utf8"));
  assert.equal(saved2.providers.litellm.apiKey, "sk-litellm-secret");

  await assert.rejects(
    () => importProviderShare(cli, peer, { peer: "f1", id: "c1", providerId: "litellm" }),
    /已有同名/,
  );
  await assert.rejects(() => importProviderShare(cli, peer, { peer: "f1", id: "missing" }), /不在了/);
  const ctx = await localShareContext(cli);
  assert.ok(ctx.ids.includes("litellm"));
  assert.ok(Array.isArray(ctx.builtinIds) && ctx.builtinIds.length > 0);
  const clean = readProviderShare(card.providerShare);
  assert.equal(clean?.provider.id, "litellm");
});

test("importProviderShare：内置 provider 附带 key 时写 auth.json", async () => {
  const cli = resolvePi().cli;
  const payload = {
    v: 1,
    builtin: true,
    provider: { id: "openai", name: "OpenAI", baseUrl: "https://api.openai.com/v1", models: [] },
    key: { included: true, value: "sk-share-openai" },
    createdAt: 1765000000000,
  };
  const peer = fakePeer({ entries: [{ id: "c9", kind: "text", providerShare: payload }] });
  const result = await importProviderShare(cli, peer, { peer: "f1", id: "c9" });
  assert.deepEqual(result, { id: "openai", target: "auth.json", overwrote: true });
  const auth = JSON.parse(fs.readFileSync(path.join(AGENT, "auth.json"), "utf8"));
  assert.equal(auth.openai.type, "api_key");
  assert.equal(auth.openai.key, "sk-share-openai");
});
