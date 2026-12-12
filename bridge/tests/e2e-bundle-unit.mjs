import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import os from "node:os";
import { test, after } from "node:test";
const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi 用例 "));
process.env.PI_WEB_STATE = root;
after(() => fs.rmSync(root, { recursive: true, force: true }));
const { encodeBundle, checkLegacy, decodeBundle } = await import("../src/e2e/bundle.ts");
const { serveE2eMcp, e2eMcpUrl } = await import("../src/e2e/mcp.ts");
const { handleE2eFrame } = await import("../src/e2e/frames.ts");
const { readCase, saveCase } = await import("../src/e2e/store.ts");
const { packE2eCase, installE2eCase } = await import("../src/market-e2e.ts");
const bundle = {
  engine: "node",
  entry: "tests/main.cjs",
  args: ["<case>/shared/test.cjs", "<work>", "<output>"],
  files: {
    "tests/main.cjs": `const [helper, work, out]=process.argv.slice(2); if(require(helper)!==42 || work!==process.cwd()) process.exit(2); console.log(out);`,
    "shared/test.cjs": "module.exports=42;",
  },
};
test("reject missing entry, project dependencies, unsafe paths, malformed locks and changed payload", () => {
  assert.throws(() => checkLegacy("bash .agents/skills/cas3-plan-e2e/scripts/e2e.sh --video .scratch/e2e"));
  for (const part of [
    { entry: "missing" },
    { args: ["<case>/missing"] },
    { python: "3.12", requirements: ["pip"] },
    ...["../foo", "env.json", "a/CON", "A/../b", "c:/else", "a\\b"].map((key) => ({
      files: { ...bundle.files, [key]: "a" },
    })),
  ])
    assert.throws(() => encodeBundle({ ...bundle, ...part }));
  const { command, raw } = encodeBundle(bundle);
  assert.throws(() => decodeBundle(command, raw.replace("42", "43")));
  saveCase({ group: "old", name: "broken", meta: { command: "bash .agents/skills/cas3-plan-e2e/scripts/e2e.sh" } });
  assert.throws(() => packE2eCase("old", "broken"), /bundle/);
});
async function save(args) {
  const server = http.createServer((req, res) => serveE2eMcp(req, res, new URL(req.url, "http://localhost"), true));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const response = await fetch(e2eMcpUrl(server.address().port), {
      method: "POST",
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "save_case", arguments: args },
      }),
    });
    const { result } = await response.json();
    assert.ok(!result.isError, result.content[0].text);
    return JSON.parse(result.content[0].text);
  } finally {
    server.close();
  }
}
async function run(group, name, confirmedBundle) {
  let reply;
  await handleE2eFrame(
    { type: "e2e.run", group, name, confirmedBundle },
    {
      send: (x) => {
        reply = x;
      },
    },
  );
  return reply;
}
test("MCP → market → different directory → explicit confirmation → independent work/output → ledger", async () => {
  const name = "example";
  const group = "received";
  const saved = await save({ group: "sender", name, bundle });
  const cmd = saved.case.command;
  const { zip } = packE2eCase("sender", name);
  fs.rmSync(saved.dir, { recursive: true });
  installE2eCase({ name, id: "test", publisher: "test", e2e: { group, name } }, zip);
  assert.equal((await run(group, name, "stale")).type, "e2e.error");
  for (let i = 0; i < 2; i++) {
    const r = await run(group, name, cmd);
    assert.equal(r.type, "e2e.recorded", r.message);
    assert.equal(r.runs[0].result, "pass", r.runs[0].note);
  }
  const { runs } = readCase(group, name);
  assert.notEqual(runs[0].note, runs[1].note);
});
test("missing profile blocks, nonzero script fails", async () => {
  for (const [name, part] of [
    ["blocked", { profile: "missing" }],
    ["fail", { args: [] }],
  ]) {
    const { case: c } = await save({ group: "test", name, bundle: { ...bundle, ...part } });
    assert.equal((await run("test", name, c.command)).runs[0].result, name);
  }
});
if (process.argv.includes("--python-smoke"))
  test("bundled bash launcher resolves the Python script without the publisher skill", async () => {
    const { case: c } = await save({
      group: "test",
      name: "bash",
      bundle: {
        engine: "bash",
        entry: "runtime/scripts/e2e.sh",
        python: "3.14",
        args: ["--video", "<work>", "<case>/tests/test.py"],
        files: {
          "runtime/scripts/e2e.sh": 'set -eu\n"$E2E_PYTHON" "$3" "$2"\n',
          "tests/test.py": "import pathlib, sys; assert pathlib.Path(sys.argv[1]).samefile(pathlib.Path.cwd())",
        },
      },
    });
    const r = await run("test", "bash", c.command);
    assert.equal(r.runs[0].result, "pass", r.runs[0].note);
  });
if (process.argv.includes("--python-smoke"))
  test("local Python and cache reuse", async () => {
    const { case: c } = await save({
      group: "test",
      name: "python",
      bundle: {
        engine: "python",
        entry: "test.py",
        python: "3.14",
        files: { "test.py": "import sys; assert sys.prefix != sys.base_prefix" },
      },
    });
    for (let i = 0; i < 2; i++) {
      const r = await run("test", "python", c.command);
      assert.equal(r.runs[0].result, "pass", r.runs[0].note);
    }
  });
