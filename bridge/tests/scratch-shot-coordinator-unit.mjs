/**
 * 截屏问协调器（`bridge/src/scratch-shot.ts` 的 `ScratchShot` 类）的单元测试（#1111，跨平台）。
 *
 * 用 mock `ScratchShotHost` + 内存 HTTP req/res 直接驱动类接口，不起真桥、不连真 pi、不碰真热键：
 * - 公网 WS（`ctx.publicReq`）：`get` 脱敏快照、`set`/`test` 拒绝且不触发 stepup；
 * - 回环 HTTP 三闸 + 非回环 peer（`x-pi-peer` 仅在 `PI_HOST_LINK` 下生效，这里直接给非回环 socket）+ 16MB 上限不掐断 socket；
 * - `flushPending` 中途失败保留剩余、落盘同步、暂停即停；
 * - 深链 `?scratch=1` 与 `/focus-miss`、关开关后 HTTP 回 409 disabled。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const FAKE_HELPER = path.join(ROOT, "bridge", "tests", "fixtures", "fake-shot-helper.mjs");
const TINY_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

const { ScratchShot } = await import(pathToFileURL(path.join(ROOT, "bridge", "src", "scratch-shot.ts")).href);
const { DEFAULT_PROMPT } = await import(
  pathToFileURL(path.join(ROOT, "bridge", "src", "scratch-shot-protocol.ts")).href
);

function makeEnv(token = "unit-test-token-default") {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-shot-unit-"));
  process.env.PI_WEB_SCRATCH_SHOT_TOKEN = token;
  const opened = [];
  const logs = [];
  const clientLocal = {
    readyState: 1,
    publicReq: false,
    inbox: [],
    send(d) {
      this.inbox.push(JSON.parse(d));
    },
  };
  const clientPub = {
    readyState: 1,
    publicReq: true,
    inbox: [],
    send(d) {
      this.inbox.push(JSON.parse(d));
    },
  };
  const calls = { prompt: [] };
  let promptImpl = async () => {};
  const session = {
    state: { id: "s-unit", paused: false, running: false },
    prompt: async (...args) => {
      calls.prompt.push(args);
      return promptImpl(...args);
    },
  };
  process.env.PI_WEB_SCRATCH_SHOT_HELPER = FAKE_HELPER;
  process.env.PI_WEB_SCRATCH_SHOT_PLATFORM = "win32";
  process.env.PI_WEB_SCRATCH_SHOT_OPEN = "0";
  delete process.env.PI_HOST_LINK;
  const host = {
    platform: "win32",
    configFile: path.join(tmp, "scratch-shot.json"),
    clients: () => [clientLocal, clientPub],
    log: (l) => logs.push(l),
    openPage: (u) => opened.push(u),
    scratchSession: async () => session,
    isPaused: (id) => session.state.paused && id === session.state.id,
    port: () => 17864,
    pagePort: () => 17865,
  };
  const shot = new ScratchShot(host);
  shot.init();
  const ctxFor = (publicReq, stepUp = async () => true) => {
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
          return stepUp();
        },
      },
    };
  };
  return {
    tmp,
    shot,
    host,
    session,
    opened,
    logs,
    calls,
    clientLocal,
    clientPub,
    ctxFor,
    setPromptImpl: (fn) => {
      promptImpl = fn;
    },
    async cleanup() {
      await shot.stop();
      delete process.env.PI_WEB_SCRATCH_SHOT_TOKEN;
      fs.rmSync(tmp, { recursive: true, force: true });
    },
  };
}

function fakeReq({
  method = "POST",
  url = "/api/scratch-shot/capture",
  headers = {},
  remoteAddress = "127.0.0.1",
} = {}) {
  const req = new EventEmitter();
  req.method = method;
  req.url = url;
  req.headers = { "x-pwc-shot-token": process.env.PI_WEB_SCRATCH_SHOT_TOKEN || "", ...headers };
  req.socket = { remoteAddress };
  req.resumed = false;
  req.resume = () => {
    req.resumed = true;
  };
  return req;
}

function fakeRes() {
  return {
    statusCode: 0,
    headers: null,
    text: "",
    writableEnded: false,
    writeHead(code, headers) {
      this.statusCode = code;
      this.headers = headers;
    },
    end(body) {
      this.text = String(body ?? "");
      this.writableEnded = true;
    },
  };
}

async function callHttp(
  shot,
  req,
  chunks = [Buffer.from(JSON.stringify({ image: { data: TINY_PNG, mimeType: "image/png" } }))],
) {
  const res = fakeRes();
  const pending = shot.handleHttp(req, res);
  // readJsonBody 在下一个微任务里同步挂完 data/end 监听后再发数据。
  await Promise.resolve();
  for (const c of chunks) req.emit("data", c);
  req.emit("end");
  await pending;
  return { status: res.statusCode, body: res.text ? JSON.parse(res.text) : {}, res };
}

test("公网 WS：get 脱敏、set/test 即便 stepup 通过也拒绝；本机 WS 正常 set", async () => {
  const env = makeEnv();
  try {
    const pubGet = env.ctxFor(true);
    assert.equal(await env.shot.handleFrame({ type: "scratch.shot.get" }, pubGet.ctx), true);
    assert.equal(pubGet.out.length, 1);
    assert.equal(pubGet.out[0].type, "scratch.shot");
    assert.deepEqual(pubGet.out[0].pending, []);

    const pubSet = env.ctxFor(true);
    assert.equal(
      await env.shot.handleFrame(
        { type: "scratch.shot.set", patch: { enabled: true, hotkey: "Ctrl+Alt+P", prompt: "公网改的" } },
        pubSet.ctx,
      ),
      true,
    );
    assert.equal(pubSet.stepUpCalls(), 0, "公网 set 在 requireStepUp 之前就被拦下");
    assert.equal(pubSet.out[0]?.type, "notice");
    assert.equal(pubSet.out[0]?.level, "warn");

    const pubTest = env.ctxFor(true);
    await env.shot.handleFrame({ type: "scratch.shot.test" }, pubTest.ctx);
    assert.equal(pubTest.stepUpCalls(), 0, "公网 test 同样不调 requireStepUp");
    assert.equal(pubTest.out[0]?.type, "notice");

    const snap = env.shot.snapshot(false);
    assert.equal(snap.config.enabled, false, "配置未被公网改动");
    assert.equal(snap.config.hotkey, "Ctrl+Shift+U");

    // 本机 WS：第一次 stepup 未过 → 不改；第二次过 → 改
    const localFail = env.ctxFor(false, async () => false);
    await env.shot.handleFrame({ type: "scratch.shot.set", patch: { prompt: "本机第一次" } }, localFail.ctx);
    assert.equal(localFail.stepUpCalls(), 1);
    assert.equal(env.shot.snapshot(false).config.prompt, DEFAULT_PROMPT);

    const localOk = env.ctxFor(false, async () => true);
    await env.shot.handleFrame({ type: "scratch.shot.set", patch: { prompt: "本机改成功" } }, localOk.ctx);
    assert.equal(env.shot.snapshot(false).config.prompt, "本机改成功");
    assert.equal(await env.shot.handleFrame({ type: "other.frame" }, localOk.ctx), false);
  } finally {
    await env.cleanup();
  }
});

test("公网广播隔离：截图只推给本机页面，公网连接一条 scratch.shot / ask 都收不到", async () => {
  const env = makeEnv();
  try {
    await env.shot.handleFrame({ type: "scratch.shot.set", patch: { enabled: true } }, env.ctxFor(false).ctx);
    await new Promise((r) => setTimeout(r, 300)); // 等替身常驻就绪
    env.clientLocal.inbox.length = 0;
    env.clientPub.inbox.length = 0;

    const localRes = await callHttp(env.shot, fakeReq());
    assert.equal(localRes.status, 200);
    assert.equal(localRes.body.focus, true);
    assert.ok(env.clientLocal.inbox.some((m) => m.type === "scratch.shot.ask"));
    env.session.state.paused = true;
    await callHttp(env.shot, fakeReq());
    assert.ok(
      env.clientLocal.inbox.some((m) => m.type === "scratch.shot"),
      "本机收到待发区广播快照",
    );
    assert.equal(env.shot.snapshot(false).pending.length, 1);
    assert.deepEqual(env.clientPub.inbox, [], "公网客户端 inbox 完全干净");
    env.session.state.paused = false;

    // 只有公网页面连着时，本机没有页面 → focus=false 且深链动作发生（OPEN=0 时只记日志）
    env.clientLocal.readyState = 3;
    const pubOnly = await callHttp(env.shot, fakeReq());
    assert.equal(pubOnly.status, 200);
    assert.equal(pubOnly.body.focus, false, "只有公网页面时不算本机已聚焦");
    assert.deepEqual(env.clientPub.inbox, []);
    assert.ok(env.logs.some((l) => l.includes("?scratch=1")));
  } finally {
    await env.cleanup();
  }
});

test("HTTP 三闸与边界：隧道 / 非回环 / 错 token / 非 POST / disabled / 16MB 回 413 不 destroy", async () => {
  const env = makeEnv();
  try {
    const tun = await callHttp(
      env.shot,
      fakeReq({ headers: { "x-pwc-shot-token": "unit-test-token-default", "cf-connecting-ip": "1.2.3.4" } }),
    );
    assert.equal(tun.status, 403);
    assert.equal(tun.body.reason, "tunnel");

    // 非回环 socket（即便 x-pi-peer 伪造 127.0.0.1，未设 PI_HOST_LINK 时也不信）；token 给对确保拒因真是 non-loopback
    const nonLoop = await callHttp(
      env.shot,
      fakeReq({ remoteAddress: "192.0.2.55", headers: { "x-pi-peer": "127.0.0.1" } }),
    );
    assert.equal(nonLoop.status, 403);
    assert.equal(nonLoop.body.reason, "non-loopback");

    // 设了 PI_HOST_LINK 时以 x-pi-peer 为准
    process.env.PI_HOST_LINK = "1";
    const nonLoopHeader = await callHttp(
      env.shot,
      fakeReq({ remoteAddress: "127.0.0.1", headers: { "x-pi-peer": "10.0.0.9" } }),
    );
    assert.equal(nonLoopHeader.status, 403);
    assert.equal(nonLoopHeader.body.reason, "non-loopback");
    delete process.env.PI_HOST_LINK;

    await env.shot.handleFrame({ type: "scratch.shot.set", patch: { enabled: true } }, env.ctxFor(false).ctx);
    const badTok = await callHttp(env.shot, fakeReq({ headers: { "x-pwc-shot-token": "wrong" } }));
    assert.equal(badTok.status, 403);
    assert.equal(badTok.body.reason, "bad-token");

    await env.shot.handleFrame({ type: "scratch.shot.set", patch: { enabled: false } }, env.ctxFor(false).ctx);
    assert.equal(env.shot.snapshot(false).config.enabled, false);

    const env2 = makeEnv("unit-fixed-token-123456");
    try {
      await env2.shot.handleFrame({ type: "scratch.shot.set", patch: { enabled: false } }, env2.ctxFor(false).ctx);
      const dis = await callHttp(env2.shot, fakeReq({ headers: { "x-pwc-shot-token": "unit-fixed-token-123456" } }));
      assert.equal(dis.status, 409);
      assert.equal(dis.body.reason, "disabled");

      await env2.shot.handleFrame({ type: "scratch.shot.set", patch: { enabled: true } }, env2.ctxFor(false).ctx);
      const getRes = await callHttp(
        env2.shot,
        fakeReq({ method: "GET", headers: { "x-pwc-shot-token": "unit-fixed-token-123456" } }),
        [],
      );
      assert.equal(getRes.status, 405);

      const bigChunk = Buffer.alloc(16 * 1024 * 1024 + 16, 0x61);
      const bigReq = fakeReq({ headers: { "x-pwc-shot-token": "unit-fixed-token-123456" } });
      const big = await callHttp(env2.shot, bigReq, [bigChunk]);
      assert.equal(big.status, 413);
      assert.equal(big.body.reason, "too-large");
      assert.equal(bigReq.resumed, true, "超限后 drain 请求体而不是直接掐断连接");
    } finally {
      await env2.cleanup();
      delete process.env.PI_WEB_SCRATCH_SHOT_TOKEN;
    }
  } finally {
    await env.cleanup();
    delete process.env.PI_WEB_SCRATCH_SHOT_TOKEN;
  }
});

test("暂停待发 + flushPending：第一条失败保留剩余并落盘，下次补发清空；暂停中途打断即停", async () => {
  const env = makeEnv("unit-pending-token");
  try {
    await env.shot.handleFrame({ type: "scratch.shot.set", patch: { enabled: true } }, env.ctxFor(false).ctx);
    env.session.state.paused = true;
    const headers = { "content-type": "application/json" };
    for (let i = 1; i <= 3; i += 1) {
      const r = await callHttp(env.shot, fakeReq({ headers }));
      assert.equal(r.status, 200);
    }
    assert.equal(env.shot.snapshot(false).pending.length, 3);
    const pendingFile = path.join(env.tmp, "scratch-shot-pending.json");
    assert.equal(JSON.parse(fs.readFileSync(pendingFile, "utf8")).length, 3, "待发区落盘");

    env.session.state.paused = false;
    let attempt = 0;
    env.setPromptImpl(async () => {
      attempt += 1;
      if (attempt === 1) throw new Error("pi 拒绝了第一次补发");
    });
    await env.shot.flushPending();
    assert.equal(env.shot.snapshot(false).pending.length, 3, "第一条失败时剩余 3 条全保留（不丢后续）");
    assert.equal(JSON.parse(fs.readFileSync(pendingFile, "utf8")).length, 3, "落盘文件也仍是 3 条");

    // 第二次：第 1 条成功、第 2 条失败 → 只剩 2 条
    attempt = 0;
    env.setPromptImpl(async () => {
      attempt += 1;
      if (attempt === 2) throw new Error("第二条失败");
    });
    await env.shot.flushPending();
    assert.equal(env.shot.snapshot(false).pending.length, 2, "成功的已移除，失败的与后续保留");
    assert.equal(JSON.parse(fs.readFileSync(pendingFile, "utf8")).length, 2);

    // 第三次：补发第 1 条时用户又按了暂停 → 立即停止，不再发后面的
    attempt = 0;
    env.setPromptImpl(async () => {
      env.session.state.paused = true;
    });
    await env.shot.flushPending();
    assert.equal(env.shot.snapshot(false).pending.length, 1, "补发途中重新暂停后不再继续塞图");

    env.session.state.paused = false;
    env.setPromptImpl(async () => {});
    await env.shot.flushPending();
    assert.equal(env.shot.snapshot(false).pending.length, 0);
    assert.equal(JSON.parse(fs.readFileSync(pendingFile, "utf8")).length, 0);

    // 清空：待发落盘同步清掉
    env.session.state.paused = true;
    await callHttp(env.shot, fakeReq({ headers }));
    assert.equal(env.shot.snapshot(false).pending.length, 1);
    env.shot.clearPending();
    assert.equal(env.shot.snapshot(false).pending.length, 0);
    assert.equal(JSON.parse(fs.readFileSync(pendingFile, "utf8")).length, 0);
  } finally {
    await env.cleanup();
  }
});

test("深链：无本机页面走 pagePort 拼 ?scratch=1；/focus-miss 同样触发；OPEN=0 时只记日志", async () => {
  const env = makeEnv("unit-deeplink-token");
  try {
    await env.shot.handleFrame({ type: "scratch.shot.set", patch: { enabled: true } }, env.ctxFor(false).ctx);
    env.clientLocal.readyState = 3; // 没有本机页面
    delete process.env.PI_WEB_SCRATCH_SHOT_OPEN;
    const r = await callHttp(env.shot, fakeReq());
    assert.equal(r.status, 200);
    assert.equal(r.body.focus, false);
    assert.deepEqual(env.opened, ["http://127.0.0.1:17865/?scratch=1"], "深链用 pagePort 而不是内部 port");

    env.opened.length = 0;
    const fm = await callHttp(env.shot, fakeReq({ url: "/api/scratch-shot/focus-miss" }), []);
    assert.equal(fm.status, 200);
    assert.deepEqual(env.opened, ["http://127.0.0.1:17865/?scratch=1"], "focus-miss 触发 openPage");

    env.opened.length = 0;
    process.env.PI_WEB_SCRATCH_SHOT_OPEN = "0";
    await callHttp(env.shot, fakeReq({ url: "/api/scratch-shot/focus-miss" }), []);
    assert.deepEqual(env.opened, [], "OPEN=0 时不弹浏览器");
  } finally {
    await env.cleanup();
    delete process.env.PI_WEB_SCRATCH_SHOT_OPEN;
  }
});

test("截屏失败事件：PWC_SHOT_EVENT 经桥转给本机页面的 scratch.shot.error(field=capture)，公网收不到", async () => {
  const env = makeEnv("unit-capture-err-token");
  const ctrlFile = path.join(env.tmp, "ctrl.json");
  process.env.FAKE_SHOT_CONTROL = ctrlFile;
  try {
    await env.shot.handleFrame({ type: "scratch.shot.set", patch: { enabled: true } }, env.ctxFor(false).ctx);
    await new Promise((r) => setTimeout(r, 400));
    env.clientLocal.inbox.length = 0;
    env.clientPub.inbox.length = 0;

    fs.writeFileSync(ctrlFile, JSON.stringify({ captureFailMessage: "上传被拒绝（HTTP 403）：测试原因" }));
    // 触发一次 capture-now（替身不监听 pipe 时走一次性）
    await env.shot.handleFrame({ type: "scratch.shot.test" }, env.ctxFor(false).ctx);
    await new Promise((r) => setTimeout(r, 800));
    const errs = env.clientLocal.inbox.filter((m) => m.type === "scratch.shot.error" && m.field === "capture");
    assert.ok(errs.length >= 1, "本机页面收到 capture 失败帧");
    assert.ok(
      errs.some((m) => String(m.code).includes("HTTP 403")),
      "失败帧带助手给的原因",
    );
    assert.deepEqual(env.clientPub.inbox, [], "公网客户端收不到 capture 失败帧");
  } finally {
    delete process.env.FAKE_SHOT_CONTROL;
    await env.cleanup();
    delete process.env.PI_WEB_SCRATCH_SHOT_TOKEN;
  }
});

test("重启助手顺序：改热键重启时先等旧助手退出（exit）再拉起新助手（start），不并存抢热键", async () => {
  const env = makeEnv("unit-restart-order-token");
  const logFile = path.join(env.tmp, "helper.jsonl");
  process.env.FAKE_SHOT_LOG = logFile;
  const readLog = () =>
    (fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8") : "")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  const pidAlive = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  try {
    await env.shot.handleFrame({ type: "scratch.shot.set", patch: { enabled: true } }, env.ctxFor(false).ctx);
    await new Promise((r) => setTimeout(r, 300));
    const oldPid = readLog().find((e) => e.t === "start")?.pid;
    assert.ok(oldPid && pidAlive(oldPid), `改热键前旧助手 ${oldPid} 在跑`);
    fs.writeFileSync(logFile, "");

    let oldGoneAt = null;
    const poller = setInterval(() => {
      if (oldGoneAt === null && !pidAlive(oldPid)) oldGoneAt = Date.now();
    }, 10);
    await env.shot.handleFrame({ type: "scratch.shot.set", patch: { hotkey: "Ctrl+Alt+P" } }, env.ctxFor(false).ctx);
    await new Promise((r) => setTimeout(r, 1500));
    clearInterval(poller);
    if (oldGoneAt === null && !pidAlive(oldPid)) oldGoneAt = Date.now();

    const starts = readLog().filter((e) => e.t === "start");
    const newStart = starts.find((e) => e.hotkey === "Ctrl+Alt+P");
    assert.ok(oldGoneAt !== null, "旧助手进程确实退出了");
    assert.ok(newStart, "新助手已拉起（拿新热键 Ctrl+Alt+P）");
    assert.equal(starts.length, 1, "重启过程只起了 1 个新助手（没有并存叠进程）");
    assert.ok(oldGoneAt <= newStart.at, `旧进程消失时间 ${oldGoneAt} 必须早于新进程启动记录时间 ${newStart.at}`);
    assert.ok(!pidAlive(oldPid), "断言结束时旧助手也不在跑");
  } finally {
    delete process.env.FAKE_SHOT_LOG;
    await env.cleanup();
    delete process.env.PI_WEB_SCRATCH_SHOT_TOKEN;
  }
});

test("功能1：pickPrompt 开关、可选提示词列表 CRUD 与持久化（公网只读拒绝）", async () => {
  const env = makeEnv("unit-pick-token-1");
  try {
    assert.equal(env.shot.snapshot().config.pickPrompt, false, "截图后选择提示词默认关闭");
    assert.ok(env.shot.snapshot().config.prompts.length >= 5, "默认带翻译等附加提示词");

    // 公网连接改 pickPrompt / prompts 一律拒绝，不走 stepup
    const pub = env.ctxFor(true);
    const handled = await env.shot.handleFrame({ type: "scratch.shot.set", patch: { pickPrompt: true } }, pub.ctx);
    assert.equal(handled, true);
    assert.equal(pub.stepUpCalls(), 0);
    assert.equal(env.shot.snapshot().config.pickPrompt, false);

    // 本机开启 pickPrompt + 增删可选提示词
    await env.shot.handleFrame(
      { type: "scratch.shot.set", patch: { enabled: true, pickPrompt: true, prompts: ["翻译截图", "识别报错"] } },
      env.ctxFor(false).ctx,
    );
    assert.equal(env.shot.snapshot().config.pickPrompt, true);
    assert.deepEqual(env.shot.snapshot().config.prompts, ["翻译截图", "识别报错"]);

    // 坏列表（空字符串 / 超长 / 非数组）拒绝且广播回滚快照
    const badCtx = env.ctxFor(false);
    await env.shot.handleFrame({ type: "scratch.shot.set", patch: { prompts: ["ok", "   "] } }, badCtx.ctx);
    assert.ok(badCtx.out.some((m) => m.type === "scratch.shot.error" && m.field === "prompts"));
    assert.deepEqual(env.shot.snapshot().config.prompts, ["翻译截图", "识别报错"]);

    // 落盘重开仍保留
    const saved = JSON.parse(fs.readFileSync(path.join(env.tmp, "scratch-shot.json"), "utf8"));
    assert.equal(saved.pickPrompt, true);
    assert.deepEqual(saved.prompts, ["翻译截图", "识别报错"]);
  } finally {
    await env.cleanup();
    delete process.env.PI_WEB_SCRATCH_SHOT_TOKEN;
  }
});

test("功能1：助手回环 /prompts 拉列表、/prompts/add 追加、上传自定义 prompt 与待发区使用同一提示词", async () => {
  const env = makeEnv("unit-pick-http-tok");
  try {
    await env.shot.handleFrame(
      { type: "scratch.shot.set", patch: { enabled: true, pickPrompt: true, prompt: "默认词", prompts: ["附加甲"] } },
      env.ctxFor(false).ctx,
    );
    const hdr = { "x-pwc-shot-token": "unit-pick-http-tok" };

    // 拉列表：默认词置顶 + 附加词
    const lp = await callHttp(env.shot, fakeReq({ method: "GET", url: "/api/scratch-shot/prompts", headers: hdr }), []);
    assert.equal(lp.status, 200);
    assert.equal(lp.body.ok, true);
    assert.equal(lp.body.pickPrompt, true);
    assert.deepEqual(lp.body.prompts, ["默认词", "附加甲"]);

    // 助手新追加：立即写进配置附加列表并落盘、广播快照
    const add = await callHttp(env.shot, fakeReq({ url: "/api/scratch-shot/prompts/add", headers: hdr }), [
      Buffer.from(JSON.stringify({ text: "  新追加的词  " })),
    ]);
    assert.equal(add.status, 200);
    assert.deepEqual(env.shot.snapshot().config.prompts, ["附加甲", "新追加的词"]);

    // 上传带自定义 prompt 的截图：发进随手问的是选中词而不是 config.prompt
    const cap = await callHttp(env.shot, fakeReq({ headers: hdr }), [
      Buffer.from(JSON.stringify({ image: { data: TINY_PNG, mimeType: "image/png" }, prompt: "新追加的词" })),
    ]);
    assert.equal(cap.status, 200);
    assert.ok(env.calls.prompt.some((args) => args[0] === "新追加的词"));

    // 暂停时上传自定义 prompt 进待发区，文本也用选中词
    env.session.state.paused = true;
    const capPaused = await callHttp(env.shot, fakeReq({ headers: hdr }), [
      Buffer.from(JSON.stringify({ image: { data: TINY_PNG, mimeType: "image/png" }, prompt: "附加甲" })),
    ]);
    assert.equal(capPaused.status, 200);
    assert.ok(env.shot.snapshot().pending.some((p) => p.text === "附加甲"));
    env.session.state.paused = false;

    // 非法 prompt（空 / 非字符串）回 400 不发送
    const badPrompt = await callHttp(env.shot, fakeReq({ headers: hdr }), [
      Buffer.from(JSON.stringify({ image: { data: TINY_PNG, mimeType: "image/png" }, prompt: "   " })),
    ]);
    assert.equal(badPrompt.status, 400);
  } finally {
    await env.cleanup();
    delete process.env.PI_WEB_SCRATCH_SHOT_TOKEN;
  }
});

test("功能2：提示词模板 scratch.prompts.* 默认 10 条、增删/恢复、持久化与公网只读", async () => {
  const env = makeEnv("unit-tpl-token-123");
  try {
    const g = env.ctxFor(false);
    await env.shot.handleFrame({ type: "scratch.prompts.get" }, g.ctx);
    const snap = g.out.find((m) => m.type === "scratch.prompts");
    assert.ok(snap, "收到 scratch.prompts 快照");
    assert.equal(snap.items.length, 10, "默认 10 条模板（含 ELI5 / ELI15 / 日语敬语）");
    assert.ok(snap.items.some((t) => t.title === "详细讲讲"));
    assert.ok(snap.items.some((t) => t.title === "日语敬语翻译校对"));

    // 公网只能 get，增删恢复一律拒绝且不过 stepup
    const pubAdd = env.ctxFor(true);
    await env.shot.handleFrame({ type: "scratch.prompts.add", text: "公网加的" }, pubAdd.ctx);
    assert.equal(pubAdd.stepUpCalls(), 0);
    assert.ok(pubAdd.out.some((m) => m.type === "scratch.prompts.error" && m.code === "public-forbidden"));
    const pubDel = env.ctxFor(true);
    await env.shot.handleFrame({ type: "scratch.prompts.delete", id: snap.items[0].id }, pubDel.ctx);
    assert.equal(pubDel.stepUpCalls(), 0);

    // 添加：名称留空自动取正文前 12 字；落盘重开仍在
    const addCtx = env.ctxFor(false);
    await env.shot.handleFrame(
      { type: "scratch.prompts.add", title: "  ", text: "这是一段很长的新自定义模板正文超过十二个字的部分" },
      addCtx.ctx,
    );
    assert.equal(env.clientLocal.inbox.filter((m) => m.type === "scratch.prompts").at(-1).items.length, 11);
    const afterAdd = JSON.parse(fs.readFileSync(path.join(env.tmp, "scratch-prompts.json"), "utf8"));
    assert.equal(afterAdd.length, 11);
    assert.equal(afterAdd[10].title, "这是一段很长的新自定义模");

    // 空正文拒绝
    const badAdd = env.ctxFor(false);
    await env.shot.handleFrame({ type: "scratch.prompts.add", title: "空", text: "  " }, badAdd.ctx);
    assert.ok(badAdd.out.some((m) => m.type === "scratch.prompts.error" && m.code === "empty"));

    // 删一条再恢复默认
    await env.shot.handleFrame({ type: "scratch.prompts.delete", id: afterAdd[0].id }, env.ctxFor(false).ctx);
    assert.equal(JSON.parse(fs.readFileSync(path.join(env.tmp, "scratch-prompts.json"), "utf8")).length, 10);
    const resetCtx = env.ctxFor(false);
    await env.shot.handleFrame({ type: "scratch.prompts.reset" }, resetCtx.ctx);
    const resetSnap = resetCtx.out.find((m) => m.type === "scratch.prompts");
    assert.equal(resetSnap.items.length, 10);
    assert.equal(resetSnap.items[0].title, "详细讲讲");
  } finally {
    await env.cleanup();
    delete process.env.PI_WEB_SCRATCH_SHOT_TOKEN;
  }
});

test("功能2b：提示词模板 scratch.prompts.update 原地编辑、校验拒绝、公网只读、未知 id no-op", async () => {
  const env = makeEnv("unit-tpl-update-123");
  try {
    const g = env.ctxFor(false);
    await env.shot.handleFrame({ type: "scratch.prompts.get" }, g.ctx);
    const snap = g.out.find((m) => m.type === "scratch.prompts");
    const first = snap.items[0];

    // 编辑成功：名称 / 正文去空白后落盘，回包与本机广播都带新内容
    const upCtx = env.ctxFor(false);
    await env.shot.handleFrame(
      { type: "scratch.prompts.update", id: first.id, title: "  详细讲讲（改）  ", text: " 新正文。 " },
      upCtx.ctx,
    );
    const afterUp = JSON.parse(fs.readFileSync(path.join(env.tmp, "scratch-prompts.json"), "utf8"));
    assert.equal(afterUp[0].title, "详细讲讲（改）");
    assert.equal(afterUp[0].text, "新正文。");
    assert.equal(upCtx.out.filter((m) => m.type === "scratch.prompts").at(-1).items[0].text, "新正文。");
    assert.equal(env.clientLocal.inbox.filter((m) => m.type === "scratch.prompts").at(-1).items[0].text, "新正文。");

    // 空正文拒绝，原内容不动
    const badCtx = env.ctxFor(false);
    await env.shot.handleFrame({ type: "scratch.prompts.update", id: first.id, title: "x", text: "  " }, badCtx.ctx);
    assert.ok(badCtx.out.some((m) => m.type === "scratch.prompts.error" && m.code === "empty"));
    assert.equal(JSON.parse(fs.readFileSync(path.join(env.tmp, "scratch-prompts.json"), "utf8"))[0].text, "新正文。");

    // 超长正文拒绝（too-long）
    const longCtx = env.ctxFor(false);
    await env.shot.handleFrame(
      { type: "scratch.prompts.update", id: first.id, title: "x", text: "a".repeat(4001) },
      longCtx.ctx,
    );
    assert.ok(longCtx.out.some((m) => m.type === "scratch.prompts.error" && m.code === "too-long"));

    // 名称留空：沿用「取正文前 12 字」兜底
    const noTitle = env.ctxFor(false);
    await env.shot.handleFrame(
      { type: "scratch.prompts.update", id: first.id, title: "", text: "一二三四五六七八九十甲乙丙丁戊" },
      noTitle.ctx,
    );
    const afterNoTitle = JSON.parse(fs.readFileSync(path.join(env.tmp, "scratch-prompts.json"), "utf8"));
    assert.equal(afterNoTitle[0].title, "一二三四五六七八九十甲乙");

    // 未知 id 静默 no-op：不落盘、不报错、不广播
    const ghost = env.ctxFor(false);
    await env.shot.handleFrame({ type: "scratch.prompts.update", id: "no-such-id", title: "t", text: "b" }, ghost.ctx);
    assert.ok(!ghost.out.some((m) => m.type === "scratch.prompts.error"));
    assert.ok(!ghost.out.some((m) => m.type === "scratch.prompts"));

    // 公网连接拒绝 update 且不触发 stepup
    const pub = env.ctxFor(true);
    await env.shot.handleFrame({ type: "scratch.prompts.update", id: first.id, title: "t", text: "b" }, pub.ctx);
    assert.equal(pub.stepUpCalls(), 0);
    assert.ok(pub.out.some((m) => m.type === "scratch.prompts.error" && m.code === "public-forbidden"));
  } finally {
    await env.cleanup();
    delete process.env.PI_WEB_SCRATCH_SHOT_TOKEN;
  }
});

test("评审回归：未知 scratch.prompts.* 不触发 step-up；大小写不重复追加", async () => {
  const env = makeEnv("unit-regress-token-99");
  try {
    const unknown = env.ctxFor(false);
    const handled = await env.shot.handleFrame({ type: "scratch.prompts.unknown" }, unknown.ctx);
    assert.equal(handled, false, "未知模板帧不认领");
    assert.equal(unknown.stepUpCalls(), 0, "未知帧不弹二次确认");

    await env.shot.handleFrame(
      { type: "scratch.shot.set", patch: { enabled: true, pickPrompt: true, prompts: ["OCR 提取", "翻译"] } },
      env.ctxFor(false).ctx,
    );
    // 桌面助手追加大小写不同的重复词：不再产生第二条
    const res = await env.shot.appendPromptFromHelper("ocr 提取");
    assert.equal(res.ok, true);
    assert.deepEqual(env.shot.snapshot().config.prompts, ["OCR 提取", "翻译"]);

    // 追加与默认提示词忽略大小写相同的词也不入附加列表
    await env.shot.handleFrame({ type: "scratch.shot.set", patch: { prompt: "Hello Shot" } }, env.ctxFor(false).ctx);
    env.shot.appendPromptFromHelper("hello shot");
    assert.deepEqual(env.shot.snapshot().config.prompts, ["OCR 提取", "翻译"]);

    // 未知 prompts 白名单校验忽略大小写去重
    await env.shot.handleFrame({ type: "scratch.shot.set", patch: { prompts: ["Foo", "foo"] } }, env.ctxFor(false).ctx);
    assert.deepEqual(env.shot.snapshot().config.prompts, ["Foo"]);
  } finally {
    await env.cleanup();
    delete process.env.PI_WEB_SCRATCH_SHOT_TOKEN;
  }
});
