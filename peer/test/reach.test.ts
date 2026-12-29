import assert from "node:assert/strict";
import { test } from "node:test";
import { reachVerdict } from "../src/reach-verdict.ts";

const rules = (over = {}) => ({ allowed: false, locked: false, publicNet: false, ...over });

test("有一个同事连得回来就是通的，规则说什么都不算", () => {
  assert.equal(reachVerdict([false, true], rules()).state, "ok");
});

test("都连不回来：规则缺放行 → 可一键开；规则放行 / 组策略 / 公用网络 → 点了没用", () => {
  assert.deepEqual(reachVerdict([false], rules()), { state: "blocked", evidence: "probe", fixable: true });
  assert.equal(reachVerdict([false], rules({ allowed: true })).reason, "allowed");
  assert.equal(reachVerdict([false], rules({ locked: true })).reason, "policy");
  assert.equal(reachVerdict([false], rules({ publicNet: true })).reason, "public");
  assert.equal(reachVerdict([false], null).reason, "unsupported");
});

test("没人能帮忙：退回规则；规则也读不到就是不知道", () => {
  assert.equal(reachVerdict([], rules()).state, "blocked");
  assert.equal(reachVerdict([], rules({ allowed: true })).state, "ok");
  assert.equal(reachVerdict([], null).state, "unknown");
});
