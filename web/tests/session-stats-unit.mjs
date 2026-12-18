/**
 * 会话时间统计的纯逻辑：过滤 / 排序 / 聚合 / 重复标记 / 跨度 / 预填提示词。
 *
 * Run: node --experimental-strip-types --test web/tests/session-stats-unit.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  buildSessionStatsPrompt,
  computeSessionStatsView,
  fmtStatDuration,
  formatClock,
  statPct,
  statToolType,
} from "../src/session-stats.ts";

const call = (over) => ({
  id: "c1",
  key: "bash\u0000pnpm test",
  name: "bash",
  program: "pnpm",
  label: "pnpm test",
  durationMs: 1000,
  status: "ok",
  ts: 1_000_000,
  turn: 1,
  ...over,
});

const model = (over) => ({
  id: "m1",
  model: "m",
  durationMs: 2000,
  waitMs: null,
  ts: 1_000_000,
  turn: 1,
  outputTokens: 100,
  ...over,
});

const payload = (over = {}) => ({
  sessionId: "s1",
  file: "C:\\sessions\\s1.jsonl",
  running: false,
  now: 2_000_000,
  turnStarts: [1_000_000, 1_500_000],
  calls: [],
  models: [],
  ...over,
});

test("耗时与占比格式化", () => {
  assert.equal(fmtStatDuration(null), "—");
  assert.equal(fmtStatDuration(0), "0s");
  assert.equal(fmtStatDuration(380), "0.4s");
  assert.equal(fmtStatDuration(42_000), "42s");
  assert.equal(fmtStatDuration(167_000), "2m 47s");
  assert.equal(fmtStatDuration(3_720_000), "1h 2m");
  assert.equal(statPct(50, 200), "25%");
  assert.equal(statPct(5, 200), "2.5%");
  assert.equal(statPct(1, 0), "0%");
  assert.equal(formatClock(new Date(2026, 0, 1, 9, 5).getTime()), "09:05");
  assert.equal(statToolType({ name: "bash", program: "node" }), "bash · node");
  assert.equal(statToolType({ name: "read" }), "read");
});

test("按单次耗时降序，缺耗时的排最后；聚合按工具名与 bash 程序", () => {
  const p = payload({
    calls: [
      call({ id: "c1", durationMs: 500, key: "k1", label: "grep a", program: "grep" }),
      call({ id: "c2", durationMs: 9000, key: "k2", label: "pnpm test", program: "pnpm" }),
      call({ id: "c3", durationMs: null, key: "k3", label: "ls", program: "ls", ts: 1_000_100 }),
      call({ id: "c4", durationMs: 3000, key: "k4", name: "read", program: undefined, label: "a.ts" }),
    ],
  });
  const v = computeSessionStatsView(p, "all");
  assert.deepEqual(
    v.calls.map((c) => c.id),
    ["c2", "c4", "c1", "c3"],
  );
  assert.equal(v.toolMs, 12_500);
  assert.equal(v.modelMs, 0);
  assert.equal(v.activeMs, 12_500);
  assert.deepEqual(
    v.byTool.map((g) => [g.name, g.n, g.ms]),
    [
      ["bash", 3, 9500],
      ["read", 1, 3000],
    ],
  );
  assert.deepEqual(
    v.bashProgs.map((g) => [g.name, g.n, g.ms]),
    [
      ["pnpm", 1, 9000],
      ["grep", 1, 500],
      ["ls", 1, 0],
    ],
  );
});

test("重复只标记不合并：同键第 2 次起挂 repeat，第 1 次不挂", () => {
  const p = payload({
    calls: [
      call({ id: "c1", key: "k1", durationMs: 43_000 }),
      call({ id: "c2", key: "k2", label: "other", durationMs: 1000 }),
      call({ id: "c3", key: "k1", durationMs: 44_000 }),
      call({ id: "c4", key: "k1", durationMs: 42_000 }),
    ],
  });
  const v = computeSessionStatsView(p, "all");
  const byId = Object.fromEntries(v.calls.map((c) => [c.id, c]));
  assert.equal(byId.c1.repeat, false);
  assert.equal(byId.c1.total, 3);
  assert.equal(byId.c2.repeat, false);
  assert.equal(byId.c3.repeat, true);
  assert.equal(byId.c3.ord, 2);
  assert.equal(byId.c4.repeat, true);
  assert.equal(byId.c4.ord, 3);
  assert.equal(v.calls.length, 4);
  assert.equal(v.repeated.length, 2);
  assert.equal(v.repeatGroups.length, 1);
  assert.equal(v.repeatGroups[0].n, 3);
  assert.deepEqual(
    v.repeatGroups[0].calls.map((c) => c.id),
    ["c1", "c3", "c4"],
  );
});

test("仅最近一轮按最后一个用户轮次过滤（工具、模型与跨度一起收窄）", () => {
  const p = payload({
    turnStarts: [1_000_000, 1_500_000],
    calls: [
      call({ id: "old", turn: 1, durationMs: 100_000, ts: 1_000_000 }),
      call({ id: "new", turn: 2, durationMs: 5000, ts: 1_500_000 }),
    ],
    models: [
      model({ id: "m1", turn: 1, durationMs: 60_000 }),
      model({ id: "m2", turn: 2, durationMs: 2000, ts: 1_505_000 }),
    ],
    running: false,
    now: 9_000_000,
  });
  const all = computeSessionStatsView(p, "all");
  assert.equal(all.calls.length, 2);
  assert.equal(all.models.length, 2);
  assert.equal(all.toolMs, 105_000);
  assert.equal(all.modelMs, 62_000);

  const recent = computeSessionStatsView(p, "recent");
  assert.deepEqual(
    recent.calls.map((c) => c.id),
    ["new"],
  );
  assert.deepEqual(
    recent.models.map((m) => m.id),
    ["m2"],
  );
  assert.equal(recent.toolMs, 5000);
  assert.equal(recent.modelMs, 2000);
  assert.equal(recent.activeMs, 7000);
  assert.equal(recent.spanMs, 7000);
});

test("运行中：跨度截至 now；失败的进 failed 列表", () => {
  const p = payload({
    turnStarts: [1_000_000],
    calls: [call({ id: "c1", status: "error", durationMs: 3000, ts: 1_000_000 })],
    models: [model({ id: "m1", durationMs: 2000, ts: 1_001_000 })],
    running: true,
    now: 1_010_000,
  });
  const v = computeSessionStatsView(p, "all");
  assert.equal(v.spanMs, 10_000);
  assert.equal(v.failed.length, 1);
  assert.equal(v.failed[0].id, "c1");
});

test("模型耗时 = 首字等待 + 生成；排序与模型合计都含等待", () => {
  const p = payload({
    calls: [],
    models: [
      model({ id: "m1", durationMs: 2000, waitMs: 8000, ts: 1_000_000 }),
      model({ id: "m2", durationMs: 9000, waitMs: 500, ts: 1_001_000 }),
      model({ id: "m3", durationMs: null, waitMs: null, ts: 1_002_000 }),
    ],
  });
  const v = computeSessionStatsView(p, "all");
  assert.deepEqual(
    v.models.map((m) => m.id),
    ["m1", "m2", "m3"],
  );
  assert.equal(v.modelMs, 19_500);
  assert.equal(v.activeMs, 19_500);
});

test("预填提示词含转录路径、top、聚合、重复/失败线索与改动范围", () => {
  const p = payload({
    calls: [
      call({ id: "c1", key: "k1", durationMs: 43_000, label: "pnpm --prefix web run typecheck" }),
      call({ id: "c2", key: "k1", durationMs: 44_000, label: "pnpm --prefix web run typecheck", turn: 2 }),
      call({
        id: "c3",
        key: "k2",
        durationMs: 18_400,
        status: "error",
        program: "git",
        label: "git push origin fix/x",
      }),
    ],
    models: [model({ id: "m1", durationMs: 8200 })],
  });
  const v = computeSessionStatsView(p, "all");
  const text = buildSessionStatsPrompt(p, v, "修会话统计弹窗");
  assert.match(text, /转录：C:\\sessions\\s1\.jsonl/);
  assert.match(text, /会话：修会话统计弹窗/);
  assert.match(text, /范围：整条会话，共 3 次工具调用 \/ 1 次模型请求/);
  assert.match(text, /1\. 44s {2}bash · pnpm {2}pnpm --prefix web run typecheck {2}\[重复 ×2\]/);
  assert.match(text, /- 重复：pnpm --prefix web run typecheck 出现 2 次/);
  assert.match(text, /- 失败：bash · git · git push origin fix\/x（18s）/);
  assert.match(text, /不要改 pi 本体/);

  const recent = computeSessionStatsView(p, "recent");
  const recentText = buildSessionStatsPrompt(p, recent, "修会话统计弹窗");
  assert.match(recentText, /范围：仅最近一轮，共 1 次工具调用 \/ 0 次模型请求/);
});
