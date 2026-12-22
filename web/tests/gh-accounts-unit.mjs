/**
 * gh 多账号前端纯函数单测（D613）。
 *
 *   node --experimental-strip-types web/tests/gh-accounts-unit.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { ghAccountPair, ghSourceLabel } from "../src/github-shared.ts";
import { GhSetupStore } from "../src/gh-setup.ts";

test("ghSourceLabel：覆盖所有来源值并给出非空文案", () => {
  for (const s of ["session", "workspace", "project", "global", "active", "pat-only", "none"]) {
    const label = ghSourceLabel(s);
    assert.equal(typeof label, "string");
    assert.ok(label.length > 0, `source ${s} 应返回非空标签`);
  }
  assert.notEqual(ghSourceLabel("workspace"), ghSourceLabel("project"));
  assert.notEqual(ghSourceLabel("workspace"), ghSourceLabel("session"));
});

test("ghAccountPair：workspace 来源时 account 仍为空串（跟随工作区）", () => {
  assert.deepEqual(ghAccountPair({ login: "alice", source: "workspace" }), {
    account: "",
    accountUsed: "alice",
  });
  assert.deepEqual(ghAccountPair({ login: "bob", source: "session" }), {
    account: "bob",
    accountUsed: "bob",
  });
});

test("GhSetupStore.card：曾经「不再提示」后，活跃登录流程与设备码仍需返回卡片", () => {
  const mem = new Map();
  globalThis.localStorage = {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: (k) => mem.delete(k),
  };
  const store = new GhSetupStore(
    () => {},
    () => {},
    () => {},
  );
  store.handle({
    type: "gh.setup.status",
    ok: true,
    setup: {
      installed: true,
      path: "/usr/bin/gh",
      version: "2.102.0",
      loggedIn: true,
      accounts: [{ login: "alice", active: true }],
      error: "",
      platform: "win32",
      plan: { manager: "", text: "", run: null, elevated: false, url: "" },
    },
  });
  store.dismiss();
  assert.equal(store.card(false), null);
  store.login();
  assert.ok(store.card(false), "正在登录新账号时不能被 dismissed 吞掉");
  store.handle({ type: "gh.setup.event", op: "login", kind: "code", code: "1234-ABCD" });
  assert.equal(store.card(false)?.code, "1234-ABCD");
});
