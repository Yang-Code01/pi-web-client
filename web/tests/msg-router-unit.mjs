/**
 * `web/src/msg-router.ts`：App.onMessage 前面那张模块认领表。
 *
 * Run: node --experimental-strip-types --test web/tests/msg-router-unit.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import { MsgRouter } from "../src/msg-router.ts";

test("没人认领返回 false，交回 App 的 switch", () => {
  const r = new MsgRouter();
  r.add(() => false);
  assert.equal(r.dispatch({ type: "x" }), false);
});

test("按登记顺序问，第一个认领的截住，后面的不再看", () => {
  const r = new MsgRouter();
  const seen = [];
  r.add((m) => (seen.push("a"), m.type === "a"));
  r.add((m) => (seen.push("b"), m.type === "b"));
  r.add(() => (seen.push("c"), true));
  assert.equal(r.dispatch({ type: "b" }), true);
  assert.deepEqual(seen, ["a", "b"]);
});

test("摘掉的处理器不再收帧", () => {
  const r = new MsgRouter();
  let n = 0;
  const off = r.add(() => (n++, true));
  r.dispatch({});
  off();
  assert.equal(r.dispatch({}), false);
  assert.equal(n, 1);
});

test("处理器在分发途中摘掉自己，不会跳过下一个", () => {
  const r = new MsgRouter();
  const seen = [];
  const off = r.add(() => (seen.push("once"), off(), false));
  r.add(() => (seen.push("next"), true));
  assert.equal(r.dispatch({}), true);
  assert.deepEqual(seen, ["once", "next"]);
  r.dispatch({});
  assert.deepEqual(seen, ["once", "next", "next"]);
});
