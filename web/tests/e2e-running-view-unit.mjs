/**
 * 回归守卫：
 * 1) 确认框 `.choose` 与 `.choose-note` 防止长 hash 穿模（`grid-template-columns: minmax(0, 1fr)`、
 *    `overflow-wrap: anywhere`、`white-space: pre-wrap`）以及 `.btn.primary.danger` 对比度；
 * 2) `web/src/e2e/running-view.ts` 的 `formatElapsed` / `RunTracker` 状态流转。
 *
 *   node --experimental-strip-types web/tests/e2e-running-view-unit.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));

test(".choose CSS constrains grid column and wraps long tokens", () => {
  const css = fs.readFileSync(here("../src/styles.css"), "utf8");
  const chooseBlock = css.match(/\.choose\s*\{[^}]*\}/)?.[0] ?? "";
  assert.match(chooseBlock, /grid-template-columns:\s*minmax\(0,\s*1fr\)/, ".choose must set minmax(0, 1fr)");
  const noteBlock = css.match(/\n\.choose-note\s*\{[^}]*\}/)?.[0] ?? "";
  assert.match(noteBlock, /overflow-wrap:\s*anywhere/, ".choose-note must wrap long tokens");
  assert.match(noteBlock, /white-space:\s*pre-wrap/, ".choose-note must preserve line breaks");
  assert.match(
    css,
    /\.btn\.primary\.danger\s*\{[^}]*background:\s*var\(--danger\)/,
    ".btn.primary.danger must use danger bg",
  );
  const macCss = fs.readFileSync(here("../src/mac.css"), "utf8");
  assert.match(
    macCss,
    /html\[data-ui="mac"\]\s+\.btn\.primary\.danger\s*\{[^}]*var\(--danger\)/,
    "mac.css must style .btn.primary.danger with danger bg",
  );
  const e2eCss = fs.readFileSync(here("../src/e2e/e2e.css"), "utf8");
  const runBack = e2eCss.match(/\.e2e-run-back\s*\{[^}]*\}/)?.[0] ?? "";
  assert.match(runBack, /z-index:\s*82\b/, ".e2e-run-back must sit below .viewer.hi (83) so preview stays on top");
});

test("RunTracker tracks optimistic, progress, list sync, and clear transitions", async () => {
  globalThis.window = {
    setInterval: () => 1,
    clearInterval: () => {},
  };
  const { executorLabel, formatBytes, formatElapsed, RunTracker, runKey, snapshotFromRun } =
    await import("../src/e2e/running-view.ts");
  assert.equal(formatElapsed(1000, 1000), "0s");
  assert.equal(formatElapsed(1000, 16000), "15s");
  assert.equal(formatElapsed(0, 125000), "2m 5s");
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(2048), "2.0 KB");
  assert.match(executorLabel({ kind: "script", engine: "python" }), /无 AI/);
  assert.match(executorLabel({ kind: "ai", model: "claude-sonnet" }), /claude-sonnet/);
  const fallback = snapshotFromRun("g", "c", {
    at: 1000,
    result: "fail",
    note: "exit 1 · C:\\tmp\\run-1\\run.log",
  });
  assert.equal(fallback.status, "fail");
  assert.equal(fallback.log, "C:\\tmp\\run-1\\run.log");
  assert.equal(fallback.artifacts?.[0]?.path, "C:\\tmp\\run-1\\run.log");

  const tracker = new RunTracker(() => null);
  tracker.startOptimistic("g1", "c1");
  assert.equal(tracker.get("g1", "c1")?.stage, "prepare");
  assert.ok(tracker.keys().has(runKey("g1", "c1")));

  tracker.set({ group: "g1", name: "c1", stage: "install", startedAt: 100, log: "run.log", tail: "downloading..." });
  assert.equal(tracker.get("g1", "c1")?.stage, "install");
  assert.equal(tracker.get("g1", "c1")?.tail, "downloading...");

  tracker.syncOne("g1", "c1", null);
  assert.equal(tracker.get("g1", "c1"), undefined);

  tracker.syncList([{ group: "g2", name: "c2", stage: "run", startedAt: 200, log: "a.log", tail: "ok" }]);
  assert.equal(tracker.get("g2", "c2")?.stage, "run");
  tracker.clear("g2", "c2");
  assert.equal(tracker.keys().size, 0);
});

test("topoSortCases orders prerequisites first and handles cycles; groupSuites splits sub-suites", async () => {
  const { dependentsMap, groupSuites, topoSortCases } = await import("../src/e2e/order.ts");
  const sorted = topoSortCases([
    { name: "TC-10", dependsOn: ["TC-00"] },
    { name: "TC-02", dependsOn: ["TC-00"] },
    { name: "TC-00", dependsOn: [] },
  ]);
  assert.deepEqual(
    sorted.map((c) => c.name),
    ["TC-00", "TC-02", "TC-10"],
  );
  assert.equal(dependentsMap(sorted).get("TC-00"), 2);

  // 环路不死循环、不丢用例
  const cyclic = topoSortCases([
    { name: "B", dependsOn: ["A"] },
    { name: "A", dependsOn: ["B"] },
  ]);
  assert.equal(cyclic.length, 2);

  const suites = groupSuites(
    [
      { group: "G", suite: "媒体明細" },
      { group: "G", suite: "プラン新規" },
      { group: "G", suite: "媒体明細" },
    ],
    "G",
  );
  assert.deepEqual(
    suites.map((s) => `${s.suite}:${s.count}`),
    ["プラン新規:1", "媒体明細:2"],
  );
});

test("Issue #1021：.ext-host 取消 max-width 锁死；批量按钮三态（idle / active / blocked）", async () => {
  const css = fs.readFileSync(here("../src/styles.css"), "utf8");
  const extHostBlock = css.match(/\.ext-host\s*\{[^}]*\}/)?.[0] ?? "";
  assert.ok(extHostBlock.length > 0, ".ext-host 样式块应存在");
  assert.doesNotMatch(extHostBlock, /max-width:\s*960px/, ".ext-host 不应再写死 max-width: 960px");

  const { batchButtonState } = await import("../src/e2e/order.ts");
  assert.equal(batchButtonState(null, "G1", null).kind, "idle");
  const running = {
    id: "b1",
    group: "G1",
    suite: "S1",
    status: "running",
    items: [
      { name: "a", status: "pass" },
      { name: "b", status: "running" },
      { name: "c", status: "pending" },
    ],
  };
  assert.deepEqual(batchButtonState(running, "G1", "S1"), { kind: "active", done: 1, total: 3 });
  assert.equal(batchButtonState(running, "G1", null).kind, "blocked");
  assert.equal(batchButtonState(running, "G2", null).kind, "blocked");
  assert.equal(batchButtonState({ ...running, status: "done" }, "G1", "S1").kind, "idle");
});
