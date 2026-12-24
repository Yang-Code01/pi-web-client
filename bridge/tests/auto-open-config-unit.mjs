/**
 * 自动呼出配置 / 两层开关 / WS 快照与 set 单测（#1117 T1，切片 A）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const SRC = path.resolve(import.meta.dirname, "../src");
const { AutoOpen } = await import(pathToFileURL(path.join(SRC, "auto-open.ts")).href);
const { DEFAULT_AUTO_OPEN_CONFIG, localDay } = await import(
  pathToFileURL(path.join(SRC, "auto-open-protocol.ts")).href
);

function makeEnv(overrides = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-ao-unit-"));
  const configFile = path.join(tmp, "auto-open.json");
  const opened = [];
  const sent = [];
  const broadcast = [];
  let nowMs = new Date("2026-12-10T10:00:00").getTime(); // 本地 2026-12-10
  const localClient = { id: "local-1", readyState: 1, publicReq: false, send() {} };
  const host = {
    configFile,
    pagePort: () => 17864,
    now: () => nowMs,
    openPage: (u) => opened.push(u),
    isMuted: () => false,
    clients: () => [localClient],
    isLocalClient: (c) => !c.publicReq,
    anyLocalPresent: () => false,
    send: (c, f) => sent.push({ c, f }),
    broadcast: (f) => broadcast.push(f),
    isItemStillPending: () => true,
    ...overrides,
  };
  const ao = new AutoOpen(host);
  return {
    tmp,
    configFile,
    opened,
    sent,
    broadcast,
    host,
    ao,
    setNow: (ms) => {
      nowMs = ms;
    },
    localDayNow: () => localDay(nowMs),
    cleanup: () => {
      ao.stop();
      fs.rmSync(tmp, { recursive: true, force: true });
    },
  };
}

function frameCtx(publicReq = false, stepUpOk = true) {
  const out = [];
  let stepUpCalls = 0;
  return {
    out,
    stepUpCalls: () => stepUpCalls,
    ctx: {
      publicReq,
      send: (p) => out.push(p),
      requireStepUp: async () => {
        stepUpCalls += 1;
        return stepUpOk;
      },
    },
  };
}

test("默认配置与坏 JSON / 非法字段逐个回退默认", () => {
  const env = makeEnv();
  try {
    assert.deepEqual(env.ao.stateSnapshot().enabled, false);
    assert.deepEqual(env.ao.stateSnapshot().explainNever, false);
    assert.deepEqual(env.ao.stateSnapshot().mutedDay, null);
    assert.deepEqual(env.ao.stateSnapshot().explainMutedDay, null);
    assert.equal(env.ao.stateSnapshot().effectiveEnabled, false);
    assert.equal(env.ao.stateSnapshot().effectiveExplain, true);
  } finally {
    env.cleanup();
  }

  const env2 = makeEnv();
  try {
    fs.writeFileSync(env2.configFile, "{bad json");
    const aoBad = new AutoOpen(env2.host);
    assert.equal(aoBad.stateSnapshot().enabled, false);
    assert.ok(
      fs.readdirSync(env2.tmp).some((f) => f.startsWith("auto-open.json.corrupt-")),
      "损坏的持久配置应留档为 .corrupt-* 副本再回退默认",
    );
    aoBad.stop();

    fs.writeFileSync(
      env2.configFile,
      JSON.stringify({ enabled: "yes", mutedDay: 123, explainNever: true, explainMutedDay: "2026-12-10" }),
    );
    const aoMixed = new AutoOpen(env2.host);
    assert.deepEqual(aoMixed.stateSnapshot(), {
      enabled: false,
      mutedDay: null,
      explainNever: true,
      explainMutedDay: "2026-12-10",
      effectiveEnabled: false,
      effectiveExplain: false,
      today: env2.localDayNow(),
    });
    aoMixed.stop();
  } finally {
    env2.cleanup();
  }
});

test("auto.open.get / set：原子落盘、重启保留、action 语义、开关与今日临时关闭互不覆盖", async () => {
  const env = makeEnv();
  try {
    const get = frameCtx();
    assert.equal(await env.ao.handleFrame({ type: "auto.open.get" }, get.ctx), true);
    assert.equal(get.out.length, 1);
    assert.equal(get.out[0].type, "auto.open.state");
    assert.equal(get.out[0].today, env.localDayNow());
    assert.equal(DEFAULT_AUTO_OPEN_CONFIG.enabled, false);

    const set1 = frameCtx(false, true);
    assert.equal(await env.ao.handleFrame({ type: "auto.open.set", action: "mute-today" }, set1.ctx), true);
    assert.equal(set1.stepUpCalls(), 1);
    assert.equal(env.ao.stateSnapshot().enabled, false);
    assert.equal(env.ao.stateSnapshot().mutedDay, env.localDayNow());
    assert.equal(env.ao.stateSnapshot().effectiveEnabled, false);
    assert.ok(env.broadcast.some((f) => f.type === "auto.open.state" && f.effectiveEnabled === false));
    const onDisk = JSON.parse(fs.readFileSync(env.configFile, "utf8"));
    assert.equal(onDisk.mutedDay, env.localDayNow());

    // 跨实例保留
    const ao2 = new AutoOpen(env.host);
    assert.equal(ao2.stateSnapshot().mutedDay, env.localDayNow());
    assert.equal(ao2.stateSnapshot().effectiveEnabled, false);
    ao2.stop();

    // enabled 开关与 mutedDay 互不覆盖
    await env.ao.handleFrame({ type: "auto.open.set", enabled: true }, frameCtx().ctx);
    assert.equal(env.ao.stateSnapshot().enabled, true);
    assert.equal(env.ao.stateSnapshot().mutedDay, env.localDayNow());
    assert.equal(env.ao.stateSnapshot().effectiveEnabled, false); // mutedDay 仍压着
    await env.ao.handleFrame({ type: "auto.open.set", enabled: false }, frameCtx().ctx);
    assert.equal(env.ao.stateSnapshot().enabled, false);
    assert.equal(env.ao.stateSnapshot().mutedDay, env.localDayNow());
    await env.ao.handleFrame({ type: "auto.open.set", enabled: true }, frameCtx().ctx);
    await env.ao.handleFrame({ type: "auto.open.set", action: "resume-today" }, frameCtx().ctx);
    assert.equal(env.ao.stateSnapshot().effectiveEnabled, true);

    // 解释层独立：explain-never / explain-mute-today / explain-resume-today / explain-reset
    await env.ao.handleFrame({ type: "auto.open.set", action: "explain-never" }, frameCtx().ctx);
    assert.equal(env.ao.stateSnapshot().effectiveExplain, false);
    assert.equal(env.ao.stateSnapshot().effectiveEnabled, true);
    await env.ao.handleFrame({ type: "auto.open.set", action: "explain-mute-today" }, frameCtx().ctx);
    assert.equal(env.ao.stateSnapshot().explainMutedDay, env.localDayNow());
    await env.ao.handleFrame({ type: "auto.open.set", action: "explain-never" }, frameCtx().ctx);
    await env.ao.handleFrame({ type: "auto.open.set", action: "explain-reset" }, frameCtx().ctx);
    assert.equal(env.ao.stateSnapshot().explainNever, false);
    assert.equal(env.ao.stateSnapshot().explainMutedDay, null);
    assert.equal(env.ao.stateSnapshot().effectiveExplain, true);

    await env.ao.handleFrame({ type: "auto.open.set", action: "explain-mute-today" }, frameCtx().ctx);
    await env.ao.handleFrame({ type: "auto.open.set", action: "explain-resume-today" }, frameCtx().ctx);
    assert.equal(env.ao.stateSnapshot().explainMutedDay, null);
  } finally {
    env.cleanup();
  }
});

test("跨午夜 mutedDay / explainMutedDay 自动恢复；stepUp 失败不写；publicReq 写拒绝并回 warn notice", async () => {
  const env = makeEnv();
  try {
    await env.ao.handleFrame({ type: "auto.open.set", enabled: true }, frameCtx().ctx);
    await env.ao.handleFrame({ type: "auto.open.set", action: "mute-today" }, frameCtx().ctx);
    await env.ao.handleFrame({ type: "auto.open.set", action: "explain-mute-today" }, frameCtx().ctx);
    assert.equal(env.ao.stateSnapshot().effectiveEnabled, false);
    assert.equal(env.ao.stateSnapshot().effectiveExplain, false);
    const tomorrow = new Date(env.ao.stateSnapshot().today + "T00:00:00").getTime() + 24 * 3600 * 1000;
    env.setNow(tomorrow);
    assert.equal(env.ao.stateSnapshot().effectiveEnabled, true);
    assert.equal(env.ao.stateSnapshot().effectiveExplain, true);

    // stepUp false 不落盘
    await env.ao.handleFrame({ type: "auto.open.set", enabled: false }, frameCtx(false, false).ctx);
    assert.equal(env.ao.stateSnapshot().enabled, true);

    // publicReq：get 允许，set 拒绝且不调用 requireStepUp
    const pubGet = frameCtx(true);
    await env.ao.handleFrame({ type: "auto.open.get" }, pubGet.ctx);
    assert.equal(pubGet.out[0].type, "auto.open.state");
    const pubSet = frameCtx(true);
    await env.ao.handleFrame({ type: "auto.open.set", enabled: false }, pubSet.ctx);
    assert.equal(pubSet.stepUpCalls(), 0);
    assert.equal(pubSet.out.length, 1);
    assert.equal(pubSet.out[0].type, "notice");
    assert.equal(pubSet.out[0].level, "warn");
    assert.equal(env.ao.stateSnapshot().enabled, true);
  } finally {
    env.cleanup();
  }
});
