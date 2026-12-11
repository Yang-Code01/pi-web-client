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
  fs.writeFileSync(path.join(abs, "case.json"), JSON.stringify({ group, name, command, cwd: one.cwd ?? "" }));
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

test("发布：不带本机路径的用例照旧能发（<cwd> 原样留着）", () => {
  putCase({ command: "bash scripts/run.sh --video <cwd>/videos", cwd: "" });
  const { zip } = packE2eCase("メディアプラン", "TC-01");
  assert.equal(packedMeta(zip, "TC-01").command, "bash scripts/run.sh --video <cwd>/videos");
  assert.equal(packedMeta(zip, "TC-01").cwd, "");
});

// ---------------------------------------------------------------- 安装：原样落盘

test("安装：便携值原样落盘（不在这里二次改写）", () => {
  putCase({ command: `bash ${PUB}/run.sh --video ${PUB}`, cwd: PUB });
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
