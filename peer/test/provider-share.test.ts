import assert from "node:assert/strict";
import { test } from "node:test";
import { incomingExtras, outgoingExtras } from "../src/message-extras.ts";
import { normalizeProviderShare } from "../src/provider-share.ts";

function custom(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    v: 1,
    builtin: false,
    provider: {
      id: "litellm",
      name: "litellm",
      baseUrl: "http://10.6.2.192:4000/v1",
      api: "openai-completions",
      models: [{ id: "claude-sonnet-4", name: "Claude Sonnet 4", contextWindow: 200000 }],
      headers: { "X-Team": "infra" },
      compat: { supportsDeveloperRole: false },
      extra: "drop me",
    },
    key: { included: true, value: "sk-litellm-secret" },
    createdAt: 1765000000000,
    ...over,
  };
}

test("合法的 providerShare 只留下协议认识的字段", () => {
  const got = normalizeProviderShare({
    ...custom(),
    extra: "drop me",
    provider: { ...(custom().provider as object), apiKey: "should vanish", extra: "drop me" },
  });
  assert.deepEqual(got, {
    v: 1,
    builtin: false,
    provider: {
      id: "litellm",
      name: "litellm",
      baseUrl: "http://10.6.2.192:4000/v1",
      api: "openai-completions",
      models: [{ id: "claude-sonnet-4", name: "Claude Sonnet 4", contextWindow: 200000 }],
      headers: { "X-Team": "infra" },
      compat: { supportsDeveloperRole: false },
      extra: "drop me",
    },
    key: { included: true, value: "sk-litellm-secret" },
    createdAt: 1765000000000,
  });
});

test("key 四种形状都认；env / command 只带引用，builtin 必须带明文 key", () => {
  assert.deepEqual(normalizeProviderShare(custom({ key: { included: false, mode: "none" } }))?.key, {
    included: false,
    mode: "none",
  });
  assert.deepEqual(normalizeProviderShare(custom({ key: { included: false, mode: "literal" } }))?.key, {
    included: false,
    mode: "literal",
  });
  assert.deepEqual(
    normalizeProviderShare(custom({ key: { included: false, mode: "env", ref: "$COPILOT_PANEL_KEY" } }))?.key,
    {
      included: false,
      mode: "env",
      ref: "$COPILOT_PANEL_KEY",
    },
  );
  assert.deepEqual(
    normalizeProviderShare(custom({ key: { included: false, mode: "command", ref: "!pass show llm" } }))?.key,
    {
      included: false,
      mode: "command",
      ref: "!pass show llm",
    },
  );
  assert.equal(normalizeProviderShare(custom({ key: { included: false, mode: "env", ref: "not-an-env" } })), null);
  assert.equal(
    normalizeProviderShare(custom({ key: { included: false, mode: "command", ref: "pass show llm" } })),
    null,
  );

  const builtin = custom({
    builtin: true,
    provider: { id: "deepseek", name: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", models: [] },
    key: { included: true, value: "sk-ds-secret" },
  });
  assert.equal(normalizeProviderShare(builtin)?.builtin, true);
  assert.equal(normalizeProviderShare({ ...builtin, key: { included: false, mode: "none" } }), null);
});

test("坏形状 / 超限 / 危险键都拒或剥", () => {
  assert.equal(normalizeProviderShare("not an object"), null);
  assert.equal(normalizeProviderShare(custom({ v: 2 })), null);
  assert.equal(normalizeProviderShare(custom({ createdAt: 0 })), null);
  assert.equal(normalizeProviderShare(custom({ provider: { id: "x", baseUrl: "not-a-url", models: [] } })), null);
  assert.equal(
    normalizeProviderShare(custom({ provider: { id: "x", baseUrl: "http://x/v1", models: [{ name: "no id" }] } })),
    null,
  );
  assert.equal(normalizeProviderShare(custom({ key: { included: true, value: "" } })), null);
  assert.equal(normalizeProviderShare(custom({ key: { included: true, value: "x".repeat(9000) } })), null);

  const dirty = JSON.parse(
    '{"v":1,"builtin":false,"provider":{"id":"p","baseUrl":"http://x/v1","models":[],"__proto__":{"polluted":true}},' +
      '"key":{"included":false,"mode":"none"},"createdAt":1}',
  );
  const got = normalizeProviderShare(dirty);
  assert.ok(got);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(got.provider, "__proto__"), false);

  const huge = custom({
    provider: {
      id: "p",
      baseUrl: "http://x/v1",
      models: [{ id: "m", padding: "x".repeat(70 * 1024) }],
    },
  });
  assert.equal(normalizeProviderShare(huge), null);
});

test("extras 收发：合法载荷随文字消息带上，坏载荷按普通文本降级", () => {
  const out = outgoingExtras({ providerShare: custom() });
  assert.equal(out.providerShare?.provider.id, "litellm");
  assert.throws(() => outgoingExtras({ providerShare: custom({ v: 9 }) }), /模型配置分享格式不对/);

  const logs: string[] = [];
  const incoming = incomingExtras({ providerShare: custom() }, (m) => logs.push(m));
  assert.equal(incoming.providerShare?.provider.id, "litellm");
  assert.deepEqual(logs, []);

  const bad = incomingExtras({ providerShare: custom({ v: 9 }) }, (m) => logs.push(m));
  assert.equal(bad.providerShare, undefined);
  assert.match(logs[0] ?? "", /模型配置分享格式不对/);
});
