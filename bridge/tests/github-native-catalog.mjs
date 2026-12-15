import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
const hook = registerHooks({
  resolve(id, ctx, next) {
    if (id !== "@earendil-works/pi-ai/providers/all") return next(id, ctx);
    const mock = `const models=[{id:'old',api:'openai-responses',type:'chat',contextWindow:100}];
 const filter=(ms,c)=>ms.filter(m=>!c||c.availableModelIds.includes(m.id));
 export const builtinProviders=()=>[{id:'github-copilot',auth:{oauth:{toAuth:async()=>({baseUrl:'https://api.individual.githubcopilot.com',apiKey:'fixture'})}},getModels:()=>models,getAllModels:()=>models,filterModels:filter,filterAllModels:filter}];`;
    return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(mock) };
  },
});
const { default: install } = await import("../ext/github-native-catalog.ts");
hook.deregister();
function provider() {
  let result;
  install({
    on(event) {
      assert.equal(event, "session_start");
    },
    registerProvider(p) {
      result = p;
    },
  });
  assert.equal(result.id, "github-copilot");
  return result;
}
const dir = await mkdtemp(join(tmpdir(), "catalog-"));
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
let calls = 0;
let data = [
  row,
  row,
  { ...row, id: "unknown", supported_endpoints: ["/unsupported"] },
  { ...row, id: "disabled", policy: { state: "disabled" } },
];
globalThis.fetch = async () => {
  calls++;
  return Response.json({ data });
};
try {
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
      ["new-vendor"],
    );
    assert.equal(ms[0].contextWindow, 8000);
    assert.equal(ms[0].maxTokens, 500);
    assert.equal(ms[0].reasoning, true);
    assert.deepEqual(ms[0].input, ["text", "image"]);
  }
  const offline = provider();
  await offline.refreshModels({ ...ctx, allowNetwork: false });
  assert.equal(offline.getModels()[0].id, row.id);
  assert.equal(calls, 1);
  await offline.refreshModels({ ...ctx, allowNetwork: false, credential: { ...credential, refresh: "account-B" } });
  assert.equal(offline.getModels()[0].id, "old");
  data = null;
  await a.refreshModels({ ...ctx, force: true });
  assert.equal(a.getModels()[0].id, row.id);
  data = [{ ...row, policy: { state: "disabled" } }];
  await a.refreshModels({ ...ctx, force: true });
  assert.deepEqual(a.getModels(), []);
} finally {
  globalThis.fetch = original;
  if (originalDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = originalDir;
  await rm(dir, { recursive: true, force: true });
}
