/**
 * gh 多账号前端纯函数单测（D613）。
 *
 *   node --experimental-strip-types web/tests/gh-accounts-unit.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { ghAccountPair, ghSourceLabel } from "../src/github-shared.ts";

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
