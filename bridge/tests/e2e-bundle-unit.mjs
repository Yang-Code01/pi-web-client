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
const environment = {
  base_url: "https://test.example.org",
  login_company: "示例",
  user: "tester",
  password: "test-password",
  db: { url: "postgresql://db.example.org:5432/demo", user: "reader", password: "db-password" },
};
test("embedded test environment (with passwords) publishes and runs without local setup; a changed copy is never the source for execution", async () => {
  const name = "environment";
  const group = "publisher";
  const files = {
    "entry.cjs": `const fs=require('node:fs');const data=JSON.parse(fs.readFileSync(process.env.E2E_ENVIRONMENT)); if(data.user!=='tester'||data.password!=='test-password'||data.db.user!=='reader'||data.db.password!=='db-password'||process.env.E2E_PROFILE!==process.env.E2E_ENVIRONMENT)process.exit(1);`,
    "helper.py": "with open(file) as f:\n    pass\n",
  };
  const saved = await save({ name, group, bundle: { engine: "node", entry: "entry.cjs", environment, files } });
  assert.equal(saved.portable.ok, true);
  assert.equal(saved.portable.configuration.mode, "embedded");
  const { zip } = packE2eCase(group, name);
  const dest = installE2eCase({ name, id: "env", publisher: "demo", e2e: { group: "recipient", name } }, zip);
  const generated = path.join(dest, "public-environment.json");
  assert.deepEqual(JSON.parse(fs.readFileSync(generated, "utf8")), environment);
  fs.writeFileSync(generated, "{}");
  assert.equal((await run("recipient", name, saved.case.command)).runs[0].result, "pass");
});
test("environment rejects unknown fields, URL userinfo, query and missing DB fields", () => {
  for (const item of [
    { extra: "x" },
    { base_url: "https://user:pw@example.org" },
    { base_url: "https://example.org/?q=1" },
    { db: { ...environment.db, extra: "x" } },
    { db: { url: "postgresql://db/demo" } },
  ])
    assert.throws(() => encodeBundle({ ...bundle, environment: { ...environment, ...item } }));
});
test("portableReport flags legacy commands referencing .agents/skills or .scratch", async () => {
  const { portableReport } = await import("../src/e2e/portable.ts");
  const report = portableReport(
    { command: "bash .agents/skills/cas3-plan-e2e/scripts/e2e.sh --video .scratch/e2e" },
    root,
  );
  assert.equal(report.ok, false);
  assert.match(report.hint ?? "", /bundle/);
});
test("save_case rejects profile; legacy bundle with profile is blocked from publishing even when publisher has local profile", async () => {
  const group = "publisher",
    name = "legacy profile";
  assert.throws(() => encodeBundle({ ...bundle, environment, profile: "bound" }), /profile/);
  // 模拟磁盘上旧版本已保存的带 profile 用例包
  const legacy = encodeBundle({ ...bundle, environment, profile: "bound" }, { allowLegacyProfile: true });
  saveCase({ group, name, bundle: legacy, meta: { command: legacy.command, cwd: "" } });
  const dir = path.join(root, "profiles");
  fs.mkdirSync(dir, { recursive: true });
  const local = path.join(dir, "bound.json");
  fs.writeFileSync(local, JSON.stringify({ ...environment, privateField: "localOnly" }));
  // 即使发布者本机有匹配的 profiles/bound.json，也不允许发布（其他机器没有该文件会失败）
  assert.throws(() => packE2eCase(group, name), /bundle\.environment/);
  // 旧包在本机仍兼容运行：匹配 profile 时通过，不匹配时 blocked
  assert.equal((await run(group, name, legacy.command)).runs[0].result, "pass");
  fs.writeFileSync(local, JSON.stringify({ ...environment, user: "wrong" }));
  assert.equal((await run(group, name, legacy.command)).runs[0].result, "blocked");
});
test("missing legacy profile blocks, nonzero script fails", async () => {
  const legacyMissing = encodeBundle({ ...bundle, profile: "missing" }, { allowLegacyProfile: true });
  saveCase({
    group: "test",
    name: "blocked",
    bundle: legacyMissing,
    meta: { command: legacyMissing.command, cwd: "" },
  });
  assert.equal((await run("test", "blocked", legacyMissing.command)).runs[0].result, "blocked");
  const { case: c } = await save({ group: "test", name: "fail", bundle: { ...bundle, args: [] } });
  assert.equal((await run("test", "fail", c.command)).runs[0].result, "fail");
});

test("bundle execution emits e2e.run.progress with stage and live output tail, then clears on finish", async () => {
  const { case: c } = await save({
    group: "progress",
    name: "stream",
    bundle: {
      engine: "node",
      entry: "run.cjs",
      files: {
        "run.cjs":
          'const fs=require("fs"),path=require("path"); fs.mkdirSync(path.join(process.env.E2E_OUTPUT,"videos","_frames"),{recursive:true}); fs.writeFileSync(path.join(process.env.E2E_OUTPUT,"videos","_frames","001.png"),"frame"); fs.writeFileSync(path.join(process.env.E2E_OUTPUT,"shot.png"),"png"); console.log("step-1-started"); setTimeout(() => { console.log("step-2-done"); }, 350);',
      },
    },
  });
  const frames = [];
  let duringRead = null;
  const pending = handleE2eFrame(
    { type: "e2e.run", group: "progress", name: "stream", confirmedBundle: c.command },
    {
      send: (x) => frames.push(x),
      broadcast: (x) => {
        frames.push(x);
        if (x.type === "e2e.run.progress" && x.running?.stage === "run" && !duringRead) {
          void handleE2eFrame(
            { type: "e2e.read", group: "progress", name: "stream" },
            {
              send: (r) => {
                duringRead = r;
              },
            },
          );
        }
      },
    },
  );
  await pending;
  const progress = frames.filter((f) => f.type === "e2e.run.progress");
  assert.ok(progress.length >= 2, `expected progress frames, got ${progress.length}`);
  assert.ok(
    progress.some((f) => f.running?.stage === "prepare"),
    "expected prepare stage",
  );
  assert.ok(
    progress.some((f) => f.running?.stage === "run"),
    "expected run stage",
  );
  assert.ok(
    progress.some((f) => String(f.running?.tail ?? "").includes("step-1-started")),
    "expected live stdout tail in progress frames",
  );
  const lastProgress = progress.at(-1)?.running;
  assert.equal(lastProgress?.status, "pass", "expected final progress snapshot with status=pass");
  assert.deepEqual(lastProgress?.executor, { kind: "script", engine: "node" }, "expected script executor metadata");
  assert.deepEqual(
    lastProgress?.steps?.map((s) => s.id),
    ["unpack", "run", "record", "artifacts"],
    "expected execution plan steps for node bundle",
  );
  assert.ok(
    lastProgress?.artifacts?.some((a) => a.rel === "output/shot.png" && a.kind === "image"),
    "expected collected output artifact",
  );
  assert.ok(
    lastProgress?.artifacts?.some((a) => a.rel === "run.log" && a.kind === "log"),
    "expected run.log in artifacts",
  );
  assert.ok(
    String(lastProgress?.steps?.find((s) => s.id === "run")?.log ?? "").includes("step-2-done"),
    "expected per-step log on run step",
  );
  assert.ok(duringRead?.running, "expected e2e.read to expose active running state");
  const recorded = frames.find((f) => f.type === "e2e.recorded");
  assert.equal(recorded?.runs?.[0]?.result, "pass");
  let afterRead = null;
  await handleE2eFrame(
    { type: "e2e.read", group: "progress", name: "stream" },
    {
      send: (r) => {
        afterRead = r;
      },
    },
  );
  assert.equal(afterRead?.running, null, "expected running state to clear after finish");
  assert.equal(afterRead?.runs?.[0]?.snapshot?.status, "pass", "expected persisted run snapshot on e2e.read");
  assert.ok(
    afterRead?.runs?.[0]?.snapshot?.artifacts?.some((a) => a.rel === "output/shot.png"),
    "expected persisted artifacts in run snapshot",
  );
  assert.ok(
    !afterRead?.runs?.[0]?.snapshot?.artifacts?.some((a) => a.rel.includes("_frames")),
    "expected _frames intermediate directory to be skipped from artifacts",
  );
});

test("e2e.run.batch runs cases sequentially and continues after failure", async () => {
  const { case: c1 } = await save({
    group: "batchg",
    name: "step-1-fail",
    bundle: { engine: "node", entry: "a.cjs", files: { "a.cjs": "process.exit(1);" } },
  });
  const { case: c2 } = await save({
    group: "batchg",
    name: "step-2-pass",
    bundle: { engine: "node", entry: "b.cjs", files: { "b.cjs": 'console.log("ok");' } },
  });
  const frames = [];
  await handleE2eFrame(
    {
      type: "e2e.run.batch",
      batchId: "b-1",
      group: "batchg",
      suite: "s1",
      names: ["step-1-fail", "step-2-pass"],
      confirmedBundles: { "step-1-fail": c1.command, "step-2-pass": c2.command },
    },
    { send: (x) => frames.push(x), broadcast: (x) => frames.push(x) },
  );
  const lastBatch = frames.filter((f) => f.type === "e2e.batch.progress").at(-1)?.batch;
  assert.equal(lastBatch?.status, "done");
  assert.equal(lastBatch?.items?.[0]?.status, "fail");
  assert.equal(lastBatch?.items?.[1]?.status, "pass");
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
