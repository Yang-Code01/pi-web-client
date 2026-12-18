/**
 * SSH 监视日志的中文翻译（`web/src/ssh-log.ts`，照 ai-study/gpu_monitor/index.html 的 humanize / pushLog 写法）。
 * Run: node --experimental-strip-types web/tests/ssh-log-unit.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";

const L = await import("../src/ssh-log.ts");

test("ninfer：throughput 进度行译成中文（kind=tp，grey）", () => {
  const h = L.humanize(
    "2026-12-17 15:46:56.931  INFO  throughput | 5.0s | prefill 530.6 tok/s (2,653 tok) | decode 389.4 tok/s (1,947 tok) | running 0 | batch 1.00 | draft accepted 1003/3127 (32.1%), bypass 23 | host 50.3% (2.5s)",
  );
  assert.equal(h.cls, "dim");
  assert.equal(h.kind, "tp");
  assert.match(h.txt, /^📊 最近 5\.0 秒：/);
  assert.match(h.txt, /读入 2,653 token（530\.6 tok\/s）/);
  assert.match(h.txt, /生成 1,947 token（389\.4 tok\/s）/);
  assert.match(h.txt, /当前无请求在跑/);
  assert.match(h.txt, /预测命中 32\.1%/);
});

test("ninfer：req started / done 的黄蓝绿与单位换算", () => {
  const started = L.humanize(
    "2026-12-17 15:46:57.798  INFO  req#2705 started | openai-chat stream | 5 messages | max output 64,000 | thinking high | tools 26",
  );
  assert.equal(started.cls, "go");
  assert.match(started.txt, /^▶ 收到请求 #2705：5 条对话消息/);
  assert.match(started.txt, /带 26 个工具/);
  assert.match(started.txt, /最多输出 64,000 token/);

  const done = L.humanize(
    "2026-12-17 15:47:00.717  INFO  req#2705 done | openai-chat | tool calls 1 | prompt 42,400 | output 764 | cache 0 (0.0%) | TTFT 1.3s | total 2.9s | queue 18.7 ms | prefill 35.3k tok/s | decode 454.3 tok/s | dflash2 accepted 410/1,227 (33.4%), bypass 4",
  );
  assert.equal(done.cls, "ok");
  assert.match(done.txt, /^✓ 请求 #2705 完成（要调用工具）：/);
  assert.match(done.txt, /读入 42,400 token/);
  assert.match(done.txt, /写出 764 token/);
  assert.match(done.txt, /首字等待 1\.3 秒/);
  assert.match(done.txt, /共 2\.9 秒/);
  assert.match(done.txt, /生成速度 454\.3 tok\/s/);
  assert.equal(done.txt.includes("缓存复用"), false, "cache 0 不写缓存复用");
});

test("ninfer：失败请求把 HTTP 原因中文化并带重试提示", () => {
  const h = L.humanize(
    "2026-12-17 15:47:00.000  ERROR  req#2812 failed during generation | messages 3 | tools 26 | HTTP 503 | service unavailable",
  );
  assert.equal(h.cls, "err");
  assert.match(h.txt, /^✗ 请求 #2812 在生成过程中失败：/);
  assert.match(h.txt, /服务正忙\/暂不可用/);
  assert.match(h.txt, /HTTP 503/);
  assert.match(h.txt, /客户端会自动重试/);
});

test("strata：thinking 进度行与 done 行", () => {
  const think = L.humanize("[strata] thinking: 850 of budget 1584 (max 2112) tokens, 128.5 tok/s, 10 s");
  assert.equal(think.cls, "dim");
  assert.equal(think.kind, "think");
  assert.match(think.txt, /^💭 思考中：已写 850 token（思考上限 1,584），128\.5 tok\/s，已用 10 秒/);

  const done = L.humanize(
    "[strata] done: 877 tokens in 11 s (128.7 tok/s) (stop, cancel=False), expert cache 99.3% hit",
  );
  assert.equal(done.cls, "ok");
  assert.match(done.txt, /^✓ 请求完成（正常答完）：写出 877 token，用时 11 秒（128\.7 tok\/s），专家缓存命中 99\.3%/);
});

test("buildLogLines：连续同类进度行原地合并；原行保留", () => {
  const entries = [
    [100, "[strata] thinking: 330 of budget 1584 (max 2112) tokens, 128.2 tok/s, 6 s"],
    [101, "[strata] thinking: 456 of budget 1584 (max 2112) tokens, 127.5 tok/s, 7 s"],
    [102, "[strata] thinking: 850 of budget 1584 (max 2112) tokens, 128.5 tok/s, 10 s"],
    [103, "[strata] done: 877 tokens in 11 s (128.7 tok/s) (stop, cancel=False)"],
  ];
  const lines = L.buildLogLines(entries);
  assert.equal(lines.length, 2);
  assert.equal(lines[0].t, 102);
  assert.match(lines[0].h.txt, /已写 850 token/);
  assert.equal(lines[0].raw, entries[2][1]);
  assert.equal(lines[1].t, 103);
  assert.equal(lines[1].kind, null);
});

test("未识别的日志行原样保留、按 error/warn 上色", () => {
  const h = L.humanize("something ERROR broke");
  assert.equal(h.txt, "something ERROR broke");
  assert.equal(h.cls, "err");
  assert.equal(L.humanize("plain line").cls, "dim");
});
