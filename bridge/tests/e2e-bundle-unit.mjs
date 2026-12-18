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
const { readBatches } = await import("../src/e2e/batch.ts");
const { artifactsRoot, cleanStats } = await import("../src/e2e/clean.ts");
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
const passBundle = {
  engine: "node",
  entry: "run.cjs",
  files: {
    "run.cjs":
      'const fs=require("node:fs"),path=require("node:path"); fs.writeFileSync(path.join(process.env.E2E_OUTPUT,"shot.png"),"png"); console.log("ok");',
  },
};

test("e2e.run.batch 落批量执行记录与摘要，按范围区分整组/当前列表", async () => {
  const { case: pass } = await save({ group: "batchrec", name: "pass", bundle: passBundle });
  const { case: fail } = await save({
    group: "batchrec",
    name: "fail",
    bundle: { engine: "node", entry: "bad.cjs", files: { "bad.cjs": "process.exit(1);" } },
  });
  const frames = [];
  await handleE2eFrame(
    {
      type: "e2e.run.batch",
      batchId: "brec-1",
      group: "batchrec",
      suite: "",
      scope: "group",
      names: ["pass", "fail"],
      confirmedBundles: { pass: pass.command, fail: fail.command },
    },
    { send: (x) => frames.push(x), broadcast: (x) => frames.push(x) },
  );
  const recorded = frames.find((f) => f.type === "e2e.batch.recorded");
  assert.equal(recorded?.summary?.scope, "group");
  assert.equal(recorded?.summary?.total, 2);
  assert.equal(recorded?.summary?.pass, 1);
  assert.equal(recorded?.summary?.fail, 1);
  assert.equal(Object.hasOwn(recorded?.summary ?? {}, "items"), false, "广播带摘要不带全文");

  let lib = null;
  await handleE2eFrame({ type: "e2e.list" }, { send: (x) => (lib = x) });
  const sum = lib?.batchSummaries?.find((x) => x.group === "batchrec" && x.id === "brec-1");
  assert.equal(sum?.total, 2, "库快照带批量摘要");

  let reply = null;
  await handleE2eFrame({ type: "e2e.batches", group: "batchrec" }, { send: (x) => (reply = x) });
  assert.equal(reply?.type, "e2e.batches");
  assert.equal(reply?.history?.length, 1);
  const rec = reply?.history?.[0];
  assert.equal(rec?.items?.[0]?.status, "pass");
  assert.ok(
    rec?.items?.[0]?.run?.artifacts?.some((a) => a.rel === "output/shot.png"),
    "批量记录保留每条的执行快照与产物",
  );
  assert.equal(rec?.items?.[1]?.status, "fail");

  const frames2 = [];
  await handleE2eFrame(
    {
      type: "e2e.run.batch",
      batchId: "brec-2",
      group: "batchrec",
      scope: "list",
      names: ["pass"],
      confirmedBundles: { pass: pass.command },
    },
    { send: (x) => frames2.push(x), broadcast: (x) => frames2.push(x) },
  );
  const list = readBatches("batchrec");
  assert.equal(list.length, 2, "同组批量记录按时间追加");
  assert.equal(list[0].id, "brec-2");
  assert.equal(list[0].scope, "list");
  assert.equal(list[0].items.length, 1);
});

test("中止的批量也落 aborted 记录，保留已完成条目与产物", async () => {
  const { case: pass } = await save({ group: "abortg", name: "pass", bundle: passBundle });
  const { case: slow } = await save({
    group: "abortg",
    name: "slow",
    bundle: { engine: "node", entry: "slow.cjs", files: { "slow.cjs": "setTimeout(() => {}, 4000);" } },
  });
  const { case: tail } = await save({ group: "abortg", name: "tail", bundle: passBundle });
  const frames = [];
  let aborted = false;
  await handleE2eFrame(
    {
      type: "e2e.run.batch",
      batchId: "ab-1",
      group: "abortg",
      scope: "list",
      names: ["pass", "slow", "tail"],
      confirmedBundles: { pass: pass.command, slow: slow.command, tail: tail.command },
    },
    {
      send: (x) => frames.push(x),
      broadcast: (x) => {
        frames.push(x);
        if (!aborted && x.type === "e2e.batch.progress" && x.batch?.items?.[1]?.status === "running") {
          aborted = true;
          void handleE2eFrame({ type: "e2e.run.batch.abort", batchId: "ab-1" }, { send: (y) => frames.push(y) });
        }
      },
    },
  );
  const rec = readBatches("abortg")[0];
  assert.equal(rec?.id, "ab-1");
  assert.equal(rec?.status, "aborted");
  assert.equal(rec?.items?.length, 3);
  assert.equal(rec?.items?.[0]?.status, "pass");
  assert.ok(rec?.items?.[0]?.run?.artifacts?.some((a) => a.rel === "output/shot.png"));
  assert.equal(rec?.items?.[2]?.status, "blocked");
  assert.equal(rec?.items?.[2]?.error, "已中止执行");
  assert.equal(rec?.items?.[2]?.run, undefined);
  const recorded = frames.find((f) => f.type === "e2e.batch.recorded");
  assert.equal(recorded?.summary?.status, "aborted");
  assert.equal(recorded?.summary?.blocked, 1);
});

test("e2e.group.records 返回整组每条 case 的元数据与最近一次记录（没跑过为 null）", async () => {
  const { case: pass } = await save({ group: "grp-rec", name: "first", bundle: passBundle });
  await run("grp-rec", "first", pass.command);
  saveCase({
    group: "grp-rec",
    name: "second",
    body: "# second",
    meta: { command: "", suite: "S1", dependsOn: ["first"] },
  });
  saveCase({ group: "other-grp", name: "outside", meta: { command: "" } });
  let reply = null;
  await handleE2eFrame({ type: "e2e.group.records", group: "grp-rec" }, { send: (x) => (reply = x) });
  assert.equal(reply?.type, "e2e.group.records");
  assert.equal(reply?.group, "grp-rec");
  assert.equal(reply?.records?.length, 2);
  const first = reply.records.find((c) => c.name === "first");
  const second = reply.records.find((c) => c.name === "second");
  assert.equal(first?.latest?.result, "pass");
  assert.ok(first?.latest?.snapshot?.artifacts?.some((a) => a.rel === "output/shot.png"));
  assert.equal(second?.latest, null);
  assert.equal(second?.suite, "S1");
  assert.deepEqual(second?.dependsOn, ["first"]);
});

test("e2e.clean.stats / e2e.clean：运行中拒绝、写闸生效，清空记录与产物且不动用例", async () => {
  const { case: pass } = await save({ group: "cleang", name: "pass", bundle: passBundle });
  await run("cleang", "pass", pass.command);
  const { case: slow } = await save({
    group: "cleang",
    name: "slow",
    bundle: { engine: "node", entry: "slow.cjs", files: { "slow.cjs": "setTimeout(() => {}, 500);" } },
  });

  let statsReply = null;
  await handleE2eFrame({ type: "e2e.clean.stats" }, { send: (x) => (statsReply = x) });
  assert.equal(statsReply?.type, "e2e.clean.stats");
  const current = cleanStats();
  assert.equal(statsReply?.stats?.artifactBytes, current.artifactBytes);
  assert.equal(statsReply?.stats?.artifactDirs, current.artifactDirs);
  assert.ok(current.artifactDirs >= 1 && current.artifactBytes > 0);

  const pending = handleE2eFrame(
    { type: "e2e.run", group: "cleang", name: "slow", confirmedBundle: slow.command },
    { send: () => {} },
  );
  let busy = null;
  await handleE2eFrame({ type: "e2e.clean" }, { send: (x) => (busy = x) });
  assert.equal(busy?.type, "e2e.error");
  assert.match(busy?.message ?? "", /正在运行/);
  await pending;

  let pub = null;
  await handleE2eFrame({ type: "e2e.clean" }, { send: (x) => (pub = x), conn: { publicReq: true } });
  assert.match(pub?.message ?? "", /公网/);

  const framesBlocked = [];
  await handleE2eFrame({ type: "e2e.clean" }, { send: (x) => framesBlocked.push(x), requireStepUp: async () => false });
  assert.equal(framesBlocked.length, 0, "口令窗口未过时不执行也不回包");

  const expected = cleanStats();
  let cleaned = null;
  await handleE2eFrame({ type: "e2e.clean" }, { send: (x) => (cleaned = x) });
  assert.equal(cleaned?.type, "e2e.cleaned");
  assert.equal(cleaned?.stats?.artifactBytes, expected.artifactBytes);
  assert.equal(cleaned?.stats?.artifactDirs, expected.artifactDirs);
  assert.equal(cleaned?.stats?.runs, expected.runs);
  assert.equal(cleaned?.stats?.batches, expected.batches);
  assert.equal(readCase("cleang", "pass").runs.length, 0);
  assert.equal(readBatches("batchrec").length, 0);
  assert.deepEqual(fs.readdirSync(artifactsRoot()), []);
  assert.ok(fs.existsSync(path.join(root, "e2e", "cleang", "pass", "CASE.md")), "用例文件不动");
  const after = cleanStats();
  assert.equal(after.runs, 0);
  assert.equal(after.batches, 0);
  assert.equal(after.artifactDirs, 0);
  assert.equal(after.artifactBytes, 0);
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
