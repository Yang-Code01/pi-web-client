/**
 * D150 两段式目录的兜底：家目录里的旧 Copilot 扩展会让 full 的 github-copilot 少于 fast，
 * 这时沿用 fast 的并打一条日志让人去跑 `npm run install-pi-ext`。纯函数，不碰 pi、不耗模型。
 *
 *   node bridge/tests/catalog-guard-unit.mjs
 */
import assert from "node:assert/strict";
import { guardCopilotCatalog } from "../src/pi.ts";

let failures = 0;
const check = (name, fn) => {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`FAIL ${name} — ${err.message}`);
  }
};

const model = (provider, id) => ({ id, name: id, provider, levels: ["off"] });

const fast = [model("github-copilot", "new-a"), model("github-copilot", "new-b"), model("qwen-pool", "fast-only")];
const shadowedFull = [model("github-copilot", "old-a"), model("wb2api", "x"), model("qwen-pool", "full-only")];

check("full 的 github-copilot 更少：沿用 fast 的那些并记一条日志", () => {
  const logs = [];
  const out = guardCopilotCatalog(fast, shadowedFull, (line) => logs.push(line));
  assert.deepEqual(
    out.filter((m) => m.provider === "github-copilot").map((m) => m.id),
    ["new-a", "new-b"],
  );
  assert.deepEqual(
    out.filter((m) => m.provider !== "github-copilot").map((m) => m.id),
    ["x", "full-only"],
  );
  assert.equal(logs.length, 1);
  assert.match(logs[0], /install-pi-ext/);
  assert.match(logs[0], /1 条.*少于 fast 的 2 条/);
});

check("full 的 github-copilot 不少于 fast：原样返回 full，不记日志", () => {
  const logs = [];
  const fuller = [...shadowedFull, model("github-copilot", "new-c")];
  const out = guardCopilotCatalog(fast, fuller, (line) => logs.push(line));
  assert.deepEqual(out, fuller);
  assert.equal(logs.length, 0);
});

check("fast 没拿到 github-copilot（登录未就绪等）：原样返回 full，不记日志", () => {
  const logs = [];
  const out = guardCopilotCatalog([model("qwen-pool", "q")], shadowedFull, (line) => logs.push(line));
  assert.deepEqual(out, shadowedFull);
  assert.equal(logs.length, 0);
});

if (failures) {
  console.error(`\ncatalog-guard-unit: ${failures} 个用例失败`);
  process.exit(1);
}
console.log("\ncatalog-guard-unit: 全过");
