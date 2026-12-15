import assert from "node:assert/strict";
import { registerHooks } from "node:module";
const hook = registerHooks({
  resolve(id, ctx, next) {
    if (id !== "@earendil-works/pi-ai/providers/all") return next(id, ctx);
    const mock = `const models=[{id:'gpt-6.2-astra',api:'responses'}];
 const filter=(ms,c)=>ms.filter(m=>!c || c.availableModelIds.includes(m.id));
 export const builtinProviders=()=>[{id:'github-copilot',getModels:()=>models,getAllModels:()=>models,filterModels:filter,filterAllModels:filter}];`;
    return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(mock) };
  },
});
const { default: install } = await import("../ext/github-native-catalog.ts");
hook.deregister();
install({
  registerProvider(p) {
    assert.equal(p.id, "github-copilot");
    const c = { type: "oauth", availableModelIds: ["gpt-6.3-astra", "unknown", "gpt-6.3-astra"] };
    assert.deepEqual(
      p.filterModels(p.getModels(), c).map((m) => m.id),
      ["gpt-6.3-astra"],
    );
    assert.equal(p.getModels().length, 2);
    c.availableModelIds = [];
    assert.deepEqual(p.filterAllModels(p.getAllModels(), c), []);
    assert.equal(p.getModels().length, 1);
  },
});
