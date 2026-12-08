/**
 * 表情回应的「最近用过的」记录（D549）—— 展开面板里「常用」那一组读的就是它。
 *
 * 只测纯函数：真实菜单里点「更多」、选一个冷门表情、回应落到气泡上再取消，
 * 由 `probes/peer-chat-extras.mjs` 用两份测试实例把关。
 *
 * Run: node --experimental-strip-types --test web/tests/react-recent-unit.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeReactRecent,
  pushReactRecent,
  REACT_RECENT_KEY,
  REACT_RECENT_MAX,
  readReactRecent,
} from "../src/peer/react-recent.ts";

/** 假的 localStorage：只实现用到的那两个方法，外加一个「写就炸」用来验隐私模式。 */
function fakeStore(initial, opts = {}) {
  const map = new Map();
  if (initial !== undefined) map.set(REACT_RECENT_KEY, JSON.stringify(initial));
  return {
    raw: map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => {
      if (opts.readonly) throw new Error("QuotaExceededError");
      map.set(k, v);
    },
  };
}

// ---------------------------------------------------------------- 读

test("没写过 / 坏 JSON / 不是数组，都退化成空数组而不是抛", () => {
  assert.deepEqual(readReactRecent(fakeStore()), []);
  const broken = { getItem: () => "{oops", setItem: () => {} };
  assert.deepEqual(readReactRecent(broken), []);
  const notArray = { getItem: () => '{"a":1}', setItem: () => {} };
  assert.deepEqual(readReactRecent(notArray), []);
});

test("收拾读到的东西：丢掉非字符串与空串、保留顺序、去掉重复", () => {
  assert.deepEqual(normalizeReactRecent(["🦄", 42, "", "🦄", null, "🍕"]), ["🦄", "🍕"]);
});

test("存的条数超过上限只留前 24 条", () => {
  const many = Array.from({ length: 40 }, (_, i) => `e${i}`);
  assert.equal(normalizeReactRecent(many).length, REACT_RECENT_MAX);
  assert.equal(normalizeReactRecent(many)[0], "e0");
});

// ---------------------------------------------------------------- 写

test("新用的排到最前，重复用的顶上来而不是出现两次", () => {
  const store = fakeStore(["🍕", "🦄"]);
  assert.deepEqual(pushReactRecent("🦄", store), ["🦄", "🍕"]);
  assert.deepEqual(readReactRecent(store), ["🦄", "🍕"]);
});

test("写不进去（隐私模式）不抛，回应照样发得出去", () => {
  const store = fakeStore(undefined, { readonly: true });
  assert.deepEqual(pushReactRecent("🦄", store), ["🦄"]);
});

test("连 localStorage 都拿不到（沙箱 / 禁站点数据）也不抛，读到空、写不进去", () => {
  assert.deepEqual(readReactRecent(null), []);
  assert.deepEqual(pushReactRecent("🦄", null), ["🦄"]);
});

test("一直加也不会超过上限，最老的被挤掉", () => {
  const store = fakeStore();
  for (let i = 0; i < REACT_RECENT_MAX + 5; i++) pushReactRecent(`e${i}`, store);
  const list = readReactRecent(store);
  assert.equal(list.length, REACT_RECENT_MAX);
  assert.equal(list[0], `e${REACT_RECENT_MAX + 4}`);
  assert.equal(list.includes("e0"), false);
});
