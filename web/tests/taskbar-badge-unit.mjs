/**
 * D603：任务栏数字（App Badge）+ 标题前缀 `(n) `。
 *
 *   node --experimental-strip-types --test web/tests/taskbar-badge-unit.mjs
 */
import assert from "node:assert/strict";
import test from "node:test";
import { AppBadgeWriter, paintTaskbarTitle, syncTaskbarBadge } from "../src/taskbar-badge.ts";

const session = (id, over = {}) => ({
  id,
  name: id,
  cwd: "f:/x",
  file: null,
  owned: false,
  running: false,
  done: false,
  updatedAt: 0,
  approvals: 0,
  asks: 0,
  ...over,
});

function host(over = {}) {
  return {
    sessions: [session("a", { asks: 1, approvals: 2 }), session("b", { asks: 3, approvals: 1 })],
    currentId: "b",
    approvals: [],
    asks: [],
    pendingFresh: true,
    ext: { title: "会话甲" },
    ...over,
  };
}

test("AppBadgeWriter：n>0 调 setAppBadge(n)，0 调 clearAppBadge()，同值不重复调", () => {
  const calls = [];
  const nav = {
    setAppBadge: (n) => {
      calls.push(["set", n]);
      return Promise.resolve();
    },
    clearAppBadge: () => {
      calls.push(["clear"]);
      return Promise.resolve();
    },
  };
  const w = new AppBadgeWriter(nav);
  w.set(2);
  w.set(2);
  w.set(0);
  w.set(0);
  w.set(3);
  assert.deepEqual(calls, [["set", 2], ["clear"], ["set", 3]]);
});

test("AppBadgeWriter：只有 setAppBadge 时 0 件走 setAppBadge(0)；不支持 / 没 nav 不抛", () => {
  const calls = [];
  const nav = {
    setAppBadge: (n) => {
      calls.push(n);
      return Promise.resolve();
    },
  };
  new AppBadgeWriter(nav).set(0);
  assert.deepEqual(calls, [0]);

  assert.doesNotThrow(() => new AppBadgeWriter(null).set(4));
  assert.doesNotThrow(() => new AppBadgeWriter({}).set(4));
});

test("AppBadgeWriter：同步抛错 / Promise 拒绝都不冒出去", async () => {
  const thrower = {
    setAppBadge: () => {
      throw new Error("boom");
    },
  };
  assert.doesNotThrow(() => new AppBadgeWriter(thrower).set(1));

  let rejected;
  const rejecting = {
    setAppBadge: () => {
      rejected = Promise.reject(new Error("denied"));
      return rejected;
    },
  };
  new AppBadgeWriter(rejecting).set(1);
  await rejected.catch(() => {});
});

test("paintTaskbarTitle / syncTaskbarBadge：标题带 (n) 前缀，0 件还原，本地队列覆盖当前会话", () => {
  const prev = globalThis.document;
  globalThis.document = { title: "" };
  try {
    // fresh=true：a = 1+2 = 3，b 用本地队列 = 0+0，合计 3；没有测试实例前缀。
    delete globalThis.__piWindowTitle;
    syncTaskbarBadge(host({ approvals: [], asks: [] }));
    assert.equal(globalThis.document.title, "(3) 会话甲 · pi");

    // fresh=false：b 退回列表里的 3+1=4，a 3，合计 7。
    syncTaskbarBadge(host({ pendingFresh: false, approvals: [], asks: [] }));
    assert.equal(globalThis.document.title, "(7) 会话甲 · pi");

    // 本地队列把 b 的两件答掉只剩 1 件：总数 = a 的 3 件 + b 本地 1 件 = 4。
    syncTaskbarBadge(host({ pendingFresh: true, approvals: [1], asks: [] }));
    assert.equal(globalThis.document.title, "(4) 会话甲 · pi");

    // 0 件：还原成不带数字的标题。
    syncTaskbarBadge(host({ sessions: [], currentId: null, approvals: [], asks: [] }));
    assert.equal(globalThis.document.title, "pi");

    // fillExt 那条路：只重画标题，用同一份口径。
    paintTaskbarTitle(host({ approvals: [], asks: [] }));
    assert.equal(globalThis.document.title, "(3) 会话甲 · pi");

    // 测试实例前缀排在数字后面。
    globalThis.__piWindowTitle = "测试 t1";
    paintTaskbarTitle(host({ approvals: [], asks: [] }));
    assert.equal(globalThis.document.title, "(3) 测试 t1 · 会话甲");
  } finally {
    delete globalThis.__piWindowTitle;
    if (prev === undefined) delete globalThis.document;
    else globalThis.document = prev;
  }
});
