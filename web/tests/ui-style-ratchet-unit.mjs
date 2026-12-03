/**
 * 守卫的棘轮逻辑单测（`node --experimental-strip-types --test web/tests/ui-style-ratchet-unit.mjs`）。
 *
 * 为什么单独测这一小块：`ui-style-unit.mjs` 里只有两处能**放宽**基线 —— `--tighten` 的
 * `tightenRefusal()` 和普通的 `ruleStatus()`。它们改坏了，CI 只会在别的 PR 上悄悄通过
 * （「只许变少」变成「随便变」），而守卫自己那一跑永远是绿的，发现不了。
 *
 * 这里不碰文件系统，只喂纯函数：counts / baseline。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { RULES, ruleStatus, tightenRefusal } from "./ui-style-unit.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const BUDGET = path.join(REPO, "web", "ui-style-budget.json");

test("ruleStatus：基线里没有这一项", () => {
  assert.equal(ruleStatus(0, undefined), "missing-clean", "0 处 + 缺项 = 补登记即可");
  assert.equal(ruleStatus(3, undefined), "missing-dirty", "有存量 + 缺项 = 靠删 key 绕过，必须失败");
});

test("ruleStatus：有基线时的三种方向", () => {
  assert.equal(ruleStatus(3, 2), "relaxed", "比基线多 = 新增违规");
  assert.equal(ruleStatus(1, 2), "tighter", "比基线少 = 该收紧");
  assert.equal(ruleStatus(2, 2), "same");
});

test("ruleStatus：下降不算违规，哪怕降很多", () => {
  assert.equal(ruleStatus(0, 99), "tighter");
});

test("tightenRefusal：基线里有的项涨上去要拒绝", () => {
  assert.deepEqual(tightenRefusal({ radius: 3 }, { radius: 2 }), ["radius"]);
});

test("tightenRefusal：缺 key 但有存量也要拒绝（删 key / 删整个文件都走这条）", () => {
  assert.deepEqual(tightenRefusal({ radius: 1 }, {}), ["radius"], "清空 json 不是万能放行条");
  assert.deepEqual(tightenRefusal({ radius: 1 }, { radius: undefined }), ["radius"]);
});

test("tightenRefusal：缺 key 且为 0 —— 允许补登记", () => {
  assert.deepEqual(tightenRefusal({ radius: 0 }, {}), []);
});

test("tightenRefusal：减少 / 持平都不拒绝", () => {
  assert.deepEqual(tightenRefusal({ radius: 1, shadow: 0 }, { radius: 5, shadow: 0 }), []);
});

test("tightenRefusal：只看传入的 counts，不认识的 key 不误报", () => {
  assert.deepEqual(
    tightenRefusal({ radius: 0 }, { radius: 0, ghost: 7 }),
    [],
    "baseline 里多出来的旧 key 不该导致拒绝",
  );
});

test("budget 文件登记了 RULES 里的每一条规则", () => {
  const budget = JSON.parse(fs.readFileSync(BUDGET, "utf8"));
  const missing = Object.keys(RULES).filter((k) => typeof budget.counts[k] !== "number");
  assert.deepEqual(missing, [], `ui-style-budget.json 缺这些规则（跑 --tighten 补上）：${missing.join(", ")}`);
});
