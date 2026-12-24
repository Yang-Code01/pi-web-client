/**
 * presence 本机维度单测（#1117 / M-AO3）：
 * - `reportPresence(client, active, isLocal = true)` 第三个参数区分本机与公网隧道客户端；
 * - `anyLocalPresent()` 只认本机 present，隧道 active 只进原 `anyPresent()`；
 * - `dropClient` 同时清理两个集合；
 * - 原 `anyPresent()` 口径完全不变。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import path from "node:path";

const { reportPresence, dropClient, anyPresent, anyLocalPresent, lastPresentAt } = await import(
  pathToFileURL(path.resolve(import.meta.dirname, "../src/presence.ts")).href
);

function cleanAll(clients) {
  for (const c of clients) dropClient(c);
}

test("隧道 active 只计入 anyPresent，不计入 anyLocalPresent", () => {
  const local = {};
  const tunnel = {};
  try {
    cleanAll([local, tunnel]);
    reportPresence(tunnel, true, false);
    assert.equal(anyPresent(), true);
    assert.equal(anyLocalPresent(), false);

    reportPresence(local, true); // 默认 isLocal = true
    assert.equal(anyPresent(), true);
    assert.equal(anyLocalPresent(), true);
  } finally {
    cleanAll([local, tunnel]);
  }
  assert.equal(anyPresent(), false);
  assert.equal(anyLocalPresent(), false);
});

test("本机 present 断开后即使隧道仍 present，anyLocalPresent 也变 false", () => {
  const local = {};
  const tunnel = {};
  try {
    reportPresence(local, true, true);
    reportPresence(tunnel, true, false);
    reportPresence(local, false, true);
    assert.equal(anyLocalPresent(), false);
    assert.equal(anyPresent(), true);
  } finally {
    cleanAll([local, tunnel]);
  }
});

test("dropClient 同步清理 localPresent；lastPresentAt 供优先选最近活跃客户端", async () => {
  const a = {};
  const b = {};
  try {
    reportPresence(a, true, true);
    await new Promise((r) => setTimeout(r, 15));
    reportPresence(b, true, true);
    assert.ok(lastPresentAt(b) >= lastPresentAt(a));
    dropClient(b);
    assert.equal(lastPresentAt(b), 0);
    assert.equal(anyLocalPresent(), true);
    dropClient(a);
    assert.equal(anyLocalPresent(), false);
    assert.equal(anyPresent(), false);
  } finally {
    cleanAll([a, b]);
  }
});

test("already absent 时重复 reportPresence(false) 不重置 absentFor 时钟", async () => {
  const mod = await import(pathToFileURL(path.resolve(import.meta.dirname, "../src/presence.ts")).href);
  const a = {};
  cleanAll([a]);
  reportPresence(a, false);
  await new Promise((r) => setTimeout(r, 30));
  const before = mod.absentFor();
  reportPresence(a, false);
  assert.ok(mod.absentFor() >= before, `absentFor 不应回退（${before} → ${mod.absentFor()}）`);
});
