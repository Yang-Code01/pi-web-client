import assert from "node:assert/strict";
import { progressRow } from "../src/hotdeploy-progress.ts";

const start = Date.parse("2026-12-12T05:24:43.914Z");
const stamps = [36, 17930, 26923].map((ms, step) => ({ step, at: start + ms }));
const run = { phase: "running", stage: "running", step: 2, stamps };
const rows = (r) => Array.from({ length: 6 }, (_, i) => progressRow(r, r.phase, i, start + 81000));
const status = (r) => rows(r).map((row) => row.status);
assert.deepEqual(status(run), ["ok", "ok", "run", "", "", ""]);
assert.deepEqual(
  rows(run)
    .slice(0, 3)
    .map((r) => r.seconds),
  ["17.9", "9.0", "54.1"],
);
const watch = {
  ...run,
  step: 5,
  stage: "observing",
  stamps: [...stamps, { step: 4, at: start + 60000 }, { step: 5, at: start + 80000 }],
};
assert.deepEqual(status(watch), ["ok", "ok", "ok", "skip", "ok", "run"]);
assert.equal(rows(watch)[2].seconds, "33.1", "无暂存时编译时间止于换进程");
assert.equal(rows(watch)[5].seconds, "1.0");
assert.deepEqual(status({ ...run, phase: "fail", stage: "failed", stashRestored: true }), [
  "ok",
  "ok",
  "fail",
  "ok",
  "skip",
  "skip",
]);
assert.deepEqual(status({ ...run, step: 1, phase: "ok", result: "nochange" }), [
  "ok",
  "ok",
  "skip",
  "skip",
  "skip",
  "skip",
]);
assert.deepEqual(status({ ...run, step: 3, phase: "ok", docsOnly: true, stashRestored: true }), [
  "ok",
  "ok",
  "skip",
  "ok",
  "skip",
  "skip",
]);
console.log("hotdeploy-progress-unit: ok");
