/**
 * 用例的便携写法（D574）：发布出去的包不夹带发布者机器上的绝对路径。
 *
 * 现场（2026-12，用户报）：AI 把一条用例发到局域网市场，同事装了之后点「自动执行」
 * → 红条「开会话失败：工作目录不存在：C:/api/.scratch/e2e-plan-create-3001/e2e」。
 * 那条用例的 `cwd` 与命令都写着发布者的本机路径，而发布 → 安装这条链逐字照搬。
 *
 * 钉住的四件事：
 * - **发布便携化**：`cwd` 与命令里 cwd 的三种写法（`D:/a`、`D:\a`、`/d/a`）都换成 `<cwd>`，
 *   包里的 `cwd` 落成空串；用例自己目录的绝对路径换成 `<case>`（脚本随包发时用得上）。
 * - **发布拦截**：命令里残留「不在 cwd 之下」的本机绝对路径（`/c/api/.agents/...`）直接拒绝，
 *   并把它指出来 —— 这种路径换不成便携值，发出去就是别人跑不了。
 * - **运行时还原**：`<cwd>` / `<case>` 换成这台机器上的真实目录。
 * - **老包不再硬失败**：包里夹着发布者的绝对 cwd（已经发出去的那些）时，落到当前会话目录并
 *   在第一句里说明，而不是抛「工作目录不存在」。
 *
 * 跑法：`node --experimental-strip-types --test bridge/tests/e2e-portable-unit.mjs`
 */
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const stateRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-e2e-portable-"));
process.env.PI_WEB_STATE = stateRoot;

process.on("exit", () => {
  for (const dir of [stateRoot, ...locals]) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* 删不掉就留着，别在退出时抛 */
    }
  }
});

const { saveCase, e2eRoot } = await import("../src/e2e/store.ts");
const { installE2eCase, packE2eCase } = await import("../src/market-e2e.ts");
const { extractPayload } = await import("../src/market-zip.ts");
const { handleE2eFrame } = await import("../src/e2e/frames.ts");
const { foreignPaths, portableReport, scriptRefs } = await import("../src/e2e/portable.ts");

/** 发布者机器上的工作目录：本机一定没有（别换成 `C:/api` —— 那台机器上真有）。 */
const PUB = "D:/work/api/.scratch/e2e-plan-create-3001/e2e";
/** 发布者的技能目录怎么写的都有：git-bash 的 `/c/...` 与盘符两种。 */
const SKILL = "/c/api/.agents/skills/cas3-plan-e2e/scripts/e2e.sh";

const locals = [];

beforeEach(() => {
  fs.rmSync(e2eRoot(), { recursive: true, force: true });
});

/** 一台「本机」的目录：`sessions.create` 的目标。 */
function localDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-e2e-local-"));
  locals.push(dir);
  return dir;
}

/** 按发布者那台机器的样子摆一条用例（`command` 可以是 `(abs) => string`，方便引用用例自己目录）。 */
function putCase(one) {
  const group = one.group ?? "メディアプラン";
  const name = one.name ?? "TC-01";
  const abs = path.join(e2eRoot(), group, name);
  fs.mkdirSync(abs, { recursive: true });
  fs.writeFileSync(path.join(abs, "CASE.md"), "# 用例\n");
  const command = typeof one.command === "function" ? one.command(abs) : one.command;
  const cwd = typeof one.cwd === "function" ? one.cwd(abs) : (one.cwd ?? "");
  fs.writeFileSync(
    path.join(abs, "case.json"),
    JSON.stringify({ group, name, command, cwd, repoScripts: one.repoScripts === true }),
  );
  return abs;
}

/** 打出来的包里那份 case.json。 */
function packedMeta(zip, name) {
  const raw = extractPayload(zip).get(`${name}/case.json`);
  assert.ok(raw, "包里没有 case.json");
  return JSON.parse(Buffer.from(raw).toString("utf8"));
}

/** 帧的回复 + 会话表：`create` 与真桥同口径（目录不存在就抛），并记下每次尝试。 */
function fakeCtx(base) {
  const frames = [];
  const created = [];
  const ctx = {
    send: (p) => frames.push(p),
    log: () => {},
    requireStepUp: async () => true,
    conn: { watching: "cur" },
    sessions: {
      list: () => [{ id: "cur", name: "当前会话", running: true, cwd: base }],
      create: async (cwd, name) => {
        created.push({ cwd, name });
        // 与真桥同口径（`bridge/src/sessions.ts` 那条 stat 判据）：目录不存在就直接撂。
        let ok = true;
        try {
          fs.statSync(cwd);
        } catch {
          ok = false;
        }
        if (!ok) throw new Error(`工作目录不存在：${cwd}`);
        return { state: { id: "s-new" }, prompt: async () => {} };
      },
    },
  };
  return { frames, created, ctx };
}

/** 跑一次「自动执行」，回帧面与开会话时用的 cwd。 */
async function run(group, name, base) {
  const { frames, created, ctx } = fakeCtx(base);
  await handleE2eFrame({ type: "e2e.run", group, name, cwd: base }, ctx);
  return {
    frames,
    created,
    ran: frames.find((f) => f.type === "e2e.ran"),
    err: frames.find((f) => f.type === "e2e.error"),
  };
}

// ---------------------------------------------------------------- 发布：便携化

test("发布：cwd 的三种写法都换成 <cwd>，包里的 cwd 落成空串", () => {
  putCase({
    command: `bash ${PUB}/run.sh --video ${PUB.replace(/\//g, "\\")} --log /d/work/api/.scratch/e2e-plan-create-3001/e2e/log.txt`,
    cwd: PUB,
    // `<cwd>/run.sh` 是包外脚本（要执行者自己的工作区自带）：D582 之后得声明。
    repoScripts: true,
  });
  const { zip, supplied } = packE2eCase("メディアプラン", "TC-01");
  const want = "bash <cwd>/run.sh --video <cwd> --log <cwd>/log.txt";
  assert.equal(packedMeta(zip, "TC-01").command, want);
  assert.equal(packedMeta(zip, "TC-01").cwd, "", "包里的 cwd 不该带发布者的绝对路径");
  // 公告里那份也不能带（市场页「没装也能看」读的就是它）。
  assert.equal(supplied.e2e.command, want);
  assert.equal(supplied.e2e.cwd, "");
});

test("发布：用例自己目录的绝对路径换成 <case>", () => {
  putCase({ command: (abs) => `python ${abs}/cases/01_TC-01.py --video <cwd>`, cwd: "" });
  const { zip, supplied } = packE2eCase("メディアプラン", "TC-01");
  assert.match(packedMeta(zip, "TC-01").command, /^python <case>\/cases\/01_TC-01\.py /);
  assert.match(supplied.e2e.command, /<case>\/cases\/01_TC-01\.py/);
});

test("发布：命令里残留别的本机绝对路径就拦下，并指出来", () => {
  putCase({ command: `bash ${SKILL} --video ${PUB}`, cwd: PUB });
  assert.throws(
    () => packE2eCase("メディアプラン", "TC-01"),
    (err) => {
      assert.match(err.message, /本机绝对路径/);
      assert.ok(err.message.includes(SKILL), `报错里要指到那一处：${err.message}`);
      return true;
    },
  );
});

test("发布：不带本机路径、脚本随包发的用例照旧能发", () => {
  putCase({ command: "bash <case>/scripts/run.sh --video <cwd>/videos", cwd: "" });
  const { zip } = packE2eCase("メディアプラン", "TC-01");
  assert.equal(packedMeta(zip, "TC-01").command, "bash <case>/scripts/run.sh --video <cwd>/videos");
  assert.equal(packedMeta(zip, "TC-01").cwd, "");
});

// ------------------------------------------------ 发布：命令点名的脚本要在包里（D582）

test("发布：相对路径指向发布者工作区里的脚本 → 拒，理由指到那一处（D582 的现场）", () => {
  // 用户现场：`bash .agents/skills/cas3-plan-e2e/scripts/e2e.sh …` 发出去了，`foreignPaths` 一个字
  // 没报（它是相对路径），同事装上后按他自己的目录解析 → exit 127。
  putCase({
    command:
      'bash .agents/skills/cas3-plan-e2e/scripts/e2e.sh --video .scratch/e2e-plan-trades-3001/e2e "<case>/00_TC-00_plan.py"',
    cwd: PUB,
  });
  assert.throws(
    () => packE2eCase("メディアプラン", "TC-01"),
    (err) => {
      assert.match(err.message, /不在用例包里/);
      assert.ok(
        err.message.includes(".agents/skills/cas3-plan-e2e/scripts/e2e.sh"),
        `理由里要指到那个脚本：${err.message}`,
      );
      return true;
    },
  );
});

test("发布：脚本在用例目录里（<case>/…）就不算包外引用", () => {
  const abs = putCase({ command: 'bash <case>/scripts/e2e.sh "<case>/00_TC-00_plan.py"', cwd: "" });
  fs.mkdirSync(path.join(abs, "scripts"), { recursive: true });
  fs.writeFileSync(path.join(abs, "scripts", "e2e.sh"), "#!/bin/bash\necho ok\n");
  const { zip } = packE2eCase("メディアプラン", "TC-01");
  assert.match(packedMeta(zip, "TC-01").command, /^bash <case>\/scripts\/e2e\.sh/);
});

test("发布：声明了 repoScripts 就发得出去，包里那份也带上这个声明", () => {
  putCase({ command: "node probes/selection-visible.mjs <cwd>", cwd: PUB, repoScripts: true });
  const { zip, supplied } = packE2eCase("メディアプラン", "TC-01");
  assert.equal(packedMeta(zip, "TC-01").repoScripts, true, "装到别人机器上要认得这条是声明过的");
  assert.equal(supplied.e2e.repoScripts, true);
});

test("存：体检报告里 refs 指到包外脚本；声明过就 ok，hint 说两条出路", () => {
  const abs = putCase({ command: "", cwd: PUB });
  const meta = { command: 'bash .agents/skills/cas3-plan-e2e/scripts/e2e.sh "<case>/x.py"', cwd: PUB };
  const bad = portableReport(meta, abs);
  assert.equal(bad.ok, false);
  assert.deepEqual(
    bad.refs.map((r) => r.text),
    [".agents/skills/cas3-plan-e2e/scripts/e2e.sh"],
  );
  assert.match(bad.hint, /repoScripts/);
  assert.match(bad.hint, /<case>/);
  const declared = portableReport({ ...meta, repoScripts: true }, abs);
  assert.equal(declared.ok, true);
  assert.equal(declared.declared, true);
});

test("体检：参数里的文件名、sed 的 a/b/g、非脚本文件都不算点名", () => {
  const abs = putCase({ command: "", cwd: "" });
  for (const cmd of [
    "sed -i s/a/b/g notes.txt && git log origin/feature/a/b",
    'python -c "print(1)" # 改 msg.py 的事另说',
    'git commit -m "顺手修了 msg.py"',
  ]) {
    assert.deepEqual(scriptRefs(cmd, abs, ""), [], `不该点名：${cmd}`);
  }
});

test("体检：解释器后面的裸脚本名也算点名（python run.py / bash run.sh）", () => {
  const abs = putCase({ command: "", cwd: "" });
  assert.deepEqual(
    scriptRefs("python run.py <cwd>", abs, "").map((r) => r.text),
    ["run.py"],
  );
  assert.deepEqual(
    scriptRefs("bash run.sh --report results.xlsx", abs, "").map((r) => r.text),
    ["run.sh"],
  );
});

// ---------------------------------------------------------------- 安装：原样落盘

test("安装：便携值原样落盘（不在这里二次改写）", () => {
  putCase({ command: `bash ${PUB}/run.sh --video ${PUB}`, cwd: PUB, repoScripts: true });
  const { zip } = packE2eCase("メディアプラン", "TC-01");
  fs.rmSync(e2eRoot(), { recursive: true, force: true });
  installE2eCase(
    { id: "e2e-TC-01-deadbeef", publisher: "p1", name: "TC-01", e2e: { group: "メディアプラン", name: "TC-01" } },
    zip,
  );
  const one = JSON.parse(fs.readFileSync(path.join(e2eRoot(), "メディアプラン", "TC-01", "case.json"), "utf8"));
  assert.equal(one.cwd, "");
  assert.equal(one.command, "bash <cwd>/run.sh --video <cwd>");
});

// ---------------------------------------------------------------- 发布：误报与 <case>

test("发布：`s/a/b/g`、`feature/a/b` 这类相对路径不算本机绝对路径（不挡发布）", () => {
  putCase({ command: "sed -i s/a/b/g notes.txt && git log origin/feature/a/b", cwd: "" });
  const { zip } = packE2eCase("メディアプラン", "TC-01");
  assert.equal(packedMeta(zip, "TC-01").command, "sed -i s/a/b/g notes.txt && git log origin/feature/a/b");
});

test("发布：带空格且加了引号的路径，拒发理由里是完整的一条（不被空白截短）", () => {
  putCase({ command: 'bash "D:/my work/api/e2e.sh" --video x', cwd: "" });
  assert.throws(
    () => packE2eCase("メディアプラン", "TC-01"),
    (err) => {
      assert.ok(err.message.includes("D:/my work/api/e2e.sh"), `理由里要给出完整路径：${err.message}`);
      return true;
    },
  );
});

test("发布：bash -lc '…' 里是一整条命令，逐个报出里面的本机路径，不把整段当一个路径（D577）", () => {
  const cmd =
    "bash -lc 'cd /c/api/.agents/skills/cas3-plan-e2e/scripts && E2E_VIDEO=1 " +
    '"C:/Users/me/Python/python.exe" run.py "<cwd>" "<cwd>/cases/TC-05.py"\'';
  assert.deepEqual(foreignPaths(cmd), ["/c/api/.agents/skills/cas3-plan-e2e/scripts", "C:/Users/me/Python/python.exe"]);
});

test("发布：bash -c 里带空格的引号路径仍整截报（嵌套也不截短）", () => {
  assert.deepEqual(foreignPaths(`bash -c "cd 'D:/my work/a' && ./x.sh"`), ["D:/my work/a"]);
});

test("存：portableReport 当场指出命令与随包脚本里的本机路径（D577）", () => {
  const abs = putCase({ command: "", cwd: PUB });
  fs.mkdirSync(path.join(abs, "cases"), { recursive: true });
  fs.writeFileSync(path.join(abs, "cases", "TC-05.py"), "import sys\nsys.path.insert(0, 'C:/api/.scratch/x/e2e')\n");
  const bad = portableReport({ command: `bash ${SKILL} --video "${PUB}"`, cwd: PUB }, abs);
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.foreign, [SKILL]);
  assert.deepEqual(bad.scripts, [{ file: "cases/TC-05.py", paths: ["C:/api/.scratch/x/e2e"] }]);
  assert.match(bad.hint, /<case>/);
});

test("存：脚本随包 + 占位符的用例体检通过", () => {
  const abs = putCase({ command: "", cwd: "" });
  fs.writeFileSync(path.join(abs, "run.sh"), 'cd "$(dirname "$0")" && python t.py\n');
  const good = portableReport({ command: `bash "${abs}/run.sh" "<cwd>"`, cwd: "" }, abs);
  assert.deepEqual(good, { ok: true, foreign: [], scripts: [], refs: [], declared: false });
});

test("发布：`--dir=/c/api/x`（盘符跟在 = 后面）照样拦下", () => {
  putCase({ command: "bash run.sh --dir=/c/api/only-here", cwd: "" });
  assert.throws(() => packE2eCase("メディアプラン", "TC-01"), /\/c\/api\/only-here/);
});

test("发布：cwd 就是用例自己的目录时发 <case>，装完照旧开在用例目录里", async () => {
  putCase({ command: (abs) => `bash ${abs}/e2e.sh`, cwd: (abs) => abs });
  const packed = packE2eCase("メディアプラン", "TC-01");
  assert.equal(packed.supplied.e2e.cwd, "<case>");
  assert.equal(packed.supplied.e2e.command, "bash <cwd>/e2e.sh");

  // 同事那边：清空库、装下来，再跑一次
  fs.rmSync(e2eRoot(), { recursive: true, force: true });
  const abs = installE2eCase(
    { id: packed.supplied.id, publisher: "p1", name: "TC-01", e2e: packed.supplied.e2e },
    packed.zip,
  );
  const base = localDir();
  const { ran, err, created } = await run("メディアプラン", "TC-01", base);
  assert.equal(err, undefined, `不该报错：${err?.message ?? ""}`);
  assert.ok(ran);
  assert.equal(created[0].cwd, abs.replace(/\\/g, "/"), "cwd 是 <case> 时要开在用例自己的目录里");
});

// ---------------------------------------------------------------- 运行：还原本机目录

test("运行：cwd 留空的用例开在当前会话目录里", async () => {
  const base = localDir();
  saveCase({ group: "G", name: "C1", meta: { command: "bash <cwd>/run.sh --video <cwd>/videos", cwd: "" } });
  const { ran, err, created } = await run("G", "C1", base);
  assert.equal(err, undefined, `不该报错：${err?.message ?? ""}`);
  assert.ok(ran);
  assert.equal(created[0].cwd, base);
});

test("运行：第一句里的命令已经还原成本机路径", async () => {
  const base = localDir();
  fs.writeFileSync(path.join(base, "run.sh"), "#!/bin/bash\necho ok\n");
  saveCase({ group: "G", name: "C1", meta: { command: "bash <cwd>/run.sh --video <cwd>/videos", cwd: "" } });
  const { ctx } = fakeCtx(base);
  const sent = [];
  ctx.sessions.create = async (cwd) => ({ state: { id: "s-new" }, prompt: async (text) => sent.push({ cwd, text }) });
  await handleE2eFrame({ type: "e2e.run", group: "G", name: "C1", cwd: base }, ctx);
  assert.equal(sent.length, 1);
  const fwd = base.replace(/\\/g, "/");
  assert.ok(sent[0].text.includes(`bash ${fwd}/run.sh`), sent[0].text);
  assert.ok(!sent[0].text.includes("<cwd>/run.sh"), "发出去之前要换掉占位符");
});

test("运行：cwd 能写成 <case>（脚本随包发时，会话开在用例目录里）", async () => {
  const base = localDir();
  const abs = putCase({ group: "G", name: "C1", command: "bash <case>/scripts/run.sh", cwd: "<case>" });
  const { ran, err, created } = await run("G", "C1", base);
  assert.equal(err, undefined, `不该报错：${err?.message ?? ""}`);
  assert.ok(ran);
  assert.equal(created[0].cwd, abs.replace(/\\/g, "/"), "<case> 要换成用例自己的目录（统一正斜杠）");
});

// ---------------------------------------------------------------- 运行：老包不再硬失败

test("运行：老包里夹着发布者的绝对 cwd（本机没有）→ 落到当前会话目录，不抛开会话失败", async () => {
  const base = localDir();
  saveCase({ group: "G", name: "C1", meta: { command: "bash e2e.sh", cwd: PUB } });
  const { ran, err, created } = await run("G", "C1", base);
  assert.equal(err, undefined, `用户报的就是这条：${err?.message ?? ""}`);
  assert.ok(ran);
  assert.equal(created[0].cwd, base, "要在当前会话目录里跑，而不是拿发布者的路径去 stat");
});

test("运行：页面没开会话（base 为空）时也降级到用例目录，不抛开会话失败", async () => {
  const abs = putCase({ group: "G", name: "C1", command: "bash e2e.sh", cwd: PUB });
  // 市场页那一行的「执行」不发 cwd，`sessions.list()` 里也没有「看着的那条」：base 为空串。
  const frames = [];
  const created = [];
  const ctx = {
    send: (p) => frames.push(p),
    log: () => {},
    requireStepUp: async () => true,
    conn: {},
    sessions: {
      list: () => [],
      create: async (cwd) => {
        created.push(cwd);
        let ok = false;
        try {
          fs.statSync(cwd);
          ok = true;
        } catch {
          /* 不存在 */
        }
        if (!ok) throw new Error(`工作目录不存在：${cwd}`);
        return { state: { id: "s-new" }, prompt: async () => {} };
      },
    },
  };
  await handleE2eFrame({ type: "e2e.run", group: "G", name: "C1" }, ctx);
  const err = frames.find((f) => f.type === "e2e.error");
  assert.equal(err, undefined, `没开会话时也不该死在开会话上：${err?.message ?? ""}`);
  assert.ok(frames.find((f) => f.type === "e2e.ran"));
  assert.equal(created[0], abs, "没有会话时落到用例自己的目录（原生分隔符）");
});

test("运行：降级时第一句要说清楚原路径是发布者的", async () => {
  const base = localDir();
  saveCase({ group: "G", name: "C1", meta: { command: "bash e2e.sh", cwd: PUB } });
  const { ctx } = fakeCtx(base);
  const sent = [];
  ctx.sessions.create = async (cwd) => ({ state: { id: "s-new" }, prompt: async (text) => sent.push({ cwd, text }) });
  await handleE2eFrame({ type: "e2e.run", group: "G", name: "C1", cwd: base }, ctx);
  assert.equal(sent.length, 1);
  assert.ok(sent[0].text.includes(PUB), `要带上原路径：${sent[0].text}`);
  assert.match(sent[0].text, /不存在/);
});

test("运行：cwd 是本机真实存在的绝对路径时照旧在它里面跑（发布者自己那边不受影响）", async () => {
  const base = localDir();
  const own = localDir();
  saveCase({ group: "G", name: "C1", meta: { command: "bash e2e.sh", cwd: own } });
  const { ran, created } = await run("G", "C1", base);
  assert.ok(ran);
  assert.equal(created[0].cwd, own);
});

// ---------------------------------------------------------------- 面板：标出本机没有的目录

test("读一条：cwd 在本机不存在时回 cwdMissing", async () => {
  saveCase({ group: "G", name: "C1", meta: { command: "bash e2e.sh", cwd: PUB } });
  const { frames, ctx } = fakeCtx(localDir());
  await handleE2eFrame({ type: "e2e.read", group: "G", name: "C1" }, ctx);
  const one = frames.find((f) => f.type === "e2e.case");
  assert.equal(one.cwdMissing, true);
});

test("读一条：便携写法与存在的目录都不算 cwdMissing", async () => {
  const here = localDir();
  const { ctx } = fakeCtx(here);
  for (const [name, cwd] of [
    ["便携", ""],
    ["存在的绝对路径", here],
    ["相对路径", "."],
  ]) {
    saveCase({ group: "G", name, meta: { command: "bash e2e.sh", cwd } });
    const frames = [];
    await handleE2eFrame({ type: "e2e.read", group: "G", name }, { ...ctx, send: (p) => frames.push(p) });
    assert.equal(frames.find((f) => f.type === "e2e.case").cwdMissing, false, `${name} 不该报缺失`);
  }
});

// ---------------------------------------------------------------- 运行：脚本没随包发（D582）

/** 跑一次自动执行，把第一句的文本也拿回来。 */
async function runPromptOf(group, name, base) {
  const { ctx, frames } = fakeCtx(base);
  const sent = [];
  ctx.sessions.create = async (cwd) => ({ state: { id: "s-new" }, prompt: async (text) => sent.push({ cwd, text }) });
  await handleE2eFrame({ type: "e2e.run", group, name, cwd: base }, { ...ctx, send: (p) => frames.push(p) });
  return { text: sent[0]?.text ?? "", frames };
}

test("运行：命令点名的脚本在当前目录里找不到 → 第一句说清楚，并补一条 warn notice", async () => {
  const base = localDir();
  // 存与发都拦不住的老用例（存的时候没查），到执行这一步要说清楚，别让它默默跑成 exit 127。
  const abs = putCase({
    group: "G",
    name: "C1",
    command: 'bash .agents/skills/cas3-plan-e2e/scripts/e2e.sh "<case>/x.py"',
    cwd: "",
    repoScripts: true,
  });
  fs.writeFileSync(path.join(abs, "x.py"), "print(1)\n");
  const { text, frames } = await runPromptOf("G", "C1", base);
  assert.ok(text.includes(".agents/skills/cas3-plan-e2e/scripts/e2e.sh"), `第一句要点名那个脚本：${text}`);
  assert.match(text, /不存在/);
  assert.match(text, /不要改用命令/);
  const note = frames.find((f) => f.type === "notice" && f.level === "warn");
  assert.ok(note, `面板上也要有一条 warn：${JSON.stringify(frames)}`);
});

test("运行：脚本随包发的用例不多嘴（没有 notice，第一句不提缺文件）", async () => {
  const base = localDir();
  const abs = putCase({ group: "G", name: "C1", command: 'bash "<case>/scripts/e2e.sh"', cwd: "" });
  fs.mkdirSync(path.join(abs, "scripts"), { recursive: true });
  fs.writeFileSync(path.join(abs, "scripts", "e2e.sh"), "#!/bin/bash\necho ok\n");
  const { text, frames } = await runPromptOf("G", "C1", base);
  assert.equal(
    frames.find((f) => f.type === "notice" && f.level === "warn"),
    undefined,
  );
  assert.ok(!/不存在/.test(text), text);
});
