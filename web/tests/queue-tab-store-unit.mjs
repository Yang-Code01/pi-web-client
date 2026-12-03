/**
 * 右栏页签的每会话记忆（D508）：`web/src/queue-tab-store.ts` 的读写与归一。
 *
 * Run: node --experimental-strip-types --test web/tests/queue-tab-store-unit.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  QUEUE_TAB_KEY,
  QUEUE_TAB_SESSION_PREFIX,
  isQueueTab,
  parseQueueTabState,
  persistQueueTab,
  queueTabSessionKey,
  readGlobalQueueTab,
  readQueueTabState,
  resolveQueueTab,
  writeGlobalQueueTab,
  writeQueueTabState,
} from "../src/queue-tab-store.ts";

function fakeStorage(seed = {}) {
  const map = new Map(Object.entries(seed));
  return {
    map,
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => void map.set(key, String(value)),
  };
}

function brokenStorage() {
  return {
    getItem: () => {
      throw new Error("privacy mode");
    },
    setItem: () => {
      throw new Error("privacy mode");
    },
  };
}

test("会话键名带前缀，与全局键不是同一颗", () => {
  assert.equal(queueTabSessionKey("abc"), `${QUEUE_TAB_SESSION_PREFIX}abc`);
  assert.notEqual(queueTabSessionKey("abc"), QUEUE_TAB_KEY);
});

test("已知页签 id 才算数，未知 id 与旧版本的页签表都不收", () => {
  for (const id of ["needs", "exec", "browser", "review", "workflow"]) assert.equal(isQueueTab(id), true);
  for (const bad of ["", "needs ", "Needs", "mail", null, undefined, 1, {}]) assert.equal(isQueueTab(bad), false);
});

test("归一：tab 不认识整份作废，recall 等于 tab 或未知都收成 null", () => {
  assert.deepEqual(parseQueueTabState({ tab: "exec", recall: "needs" }), { tab: "exec", recall: "needs" });
  assert.deepEqual(parseQueueTabState({ tab: "needs", recall: null }), { tab: "needs", recall: null });
  assert.deepEqual(parseQueueTabState({ tab: "exec", recall: "exec" }), { tab: "exec", recall: null });
  assert.deepEqual(parseQueueTabState({ tab: "exec", recall: "mail" }), { tab: "exec", recall: null });
  assert.deepEqual(parseQueueTabState({ tab: "exec" }), { tab: "exec", recall: null });
  for (const bad of [{ tab: "mail" }, { tab: 3 }, {}, null, undefined, "exec", [], 7]) {
    assert.equal(parseQueueTabState(bad), null);
  }
});

test("全局键：没值 / 坏值 / 读不了都落到「需要你」", () => {
  assert.equal(readGlobalQueueTab(fakeStorage()), "needs");
  assert.equal(readGlobalQueueTab(fakeStorage({ [QUEUE_TAB_KEY]: "review" })), "review");
  assert.equal(readGlobalQueueTab(fakeStorage({ [QUEUE_TAB_KEY]: "mail" })), "needs");
  assert.equal(readGlobalQueueTab(fakeStorage({ [QUEUE_TAB_KEY]: "" })), "needs");
  assert.equal(readGlobalQueueTab(brokenStorage()), "needs");
  assert.equal(readGlobalQueueTab(null), "needs");
  assert.equal(readGlobalQueueTab(undefined), "needs");
});

test("全局键：写进去能读回，写不了也不炸", () => {
  const storage = fakeStorage();
  writeGlobalQueueTab(storage, "workflow");
  assert.equal(storage.map.get(QUEUE_TAB_KEY), "workflow");
  assert.equal(readGlobalQueueTab(storage), "workflow");
  assert.doesNotThrow(() => writeGlobalQueueTab(brokenStorage(), "exec"));
  assert.doesNotThrow(() => writeGlobalQueueTab(null, "exec"));
});

test("会话键：写进去能读回整份现场（含临时切换）", () => {
  const storage = fakeStorage();
  writeQueueTabState(storage, "s1", { tab: "needs", recall: "exec" });
  assert.deepEqual(readQueueTabState(storage, "s1"), { tab: "needs", recall: "exec" });
  // 两个会话各记各的，互不覆盖。
  writeQueueTabState(storage, "s2", { tab: "review", recall: null });
  assert.deepEqual(readQueueTabState(storage, "s1"), { tab: "needs", recall: "exec" });
  assert.deepEqual(readQueueTabState(storage, "s2"), { tab: "review", recall: null });
  // 全局键始终没被这两次写入动过。
  assert.equal(storage.map.get(QUEUE_TAB_KEY), undefined);
});

test("会话键：没有会话 / 没有键 / 坏 JSON / 读不了都当没记忆", () => {
  const storage = fakeStorage();
  assert.equal(readQueueTabState(storage, null), null);
  assert.equal(readQueueTabState(storage, ""), null);
  assert.equal(readQueueTabState(storage, "nope"), null);
  assert.doesNotThrow(() => writeQueueTabState(storage, null, { tab: "exec", recall: null }));
  assert.doesNotThrow(() => writeQueueTabState(storage, "", { tab: "exec", recall: null }));
  assert.equal(storage.map.size, 0);

  storage.setItem(queueTabSessionKey("broken"), "{not json");
  assert.equal(readQueueTabState(storage, "broken"), null);
  storage.setItem(queueTabSessionKey("unknown"), JSON.stringify({ tab: "mail", recall: null }));
  assert.equal(readQueueTabState(storage, "unknown"), null);
  storage.setItem(queueTabSessionKey("bare"), JSON.stringify("exec"));
  assert.equal(readQueueTabState(storage, "bare"), null);

  assert.equal(readQueueTabState(brokenStorage(), "s1"), null);
  assert.doesNotThrow(() => writeQueueTabState(brokenStorage(), "s1", { tab: "exec", recall: null }));
});

test("读全局键不把会话键当自己的", () => {
  const storage = fakeStorage({ [queueTabSessionKey("s1")]: JSON.stringify({ tab: "exec", recall: null }) });
  assert.equal(readGlobalQueueTab(storage), "needs");
});

const allVisible = () => true;

test("换会话：有记忆就用它，没有就用全局键，都没有就落到需要你", () => {
  const storage = fakeStorage({ [QUEUE_TAB_KEY]: "review" });
  assert.deepEqual(resolveQueueTab(storage, "s1", allVisible), { tab: "review", recall: null });

  writeQueueTabState(storage, "s1", { tab: "needs", recall: "exec" });
  writeQueueTabState(storage, "s2", { tab: "workflow", recall: null });
  assert.deepEqual(resolveQueueTab(storage, "s1", allVisible), { tab: "needs", recall: "exec" });
  assert.deepEqual(resolveQueueTab(storage, "s2", allVisible), { tab: "workflow", recall: null });
  // 没有记忆的会话不被别人的记忆影响，只看全局键。
  assert.deepEqual(resolveQueueTab(storage, "s3", allVisible), { tab: "review", recall: null });

  // 没开会话同理（全局键仍是指路的那个）。
  assert.deepEqual(resolveQueueTab(storage, null, allVisible), { tab: "review", recall: null });
  assert.deepEqual(resolveQueueTab(fakeStorage(), "s1", allVisible), { tab: "needs", recall: null });
});

test("换会话：记忆指着关掉的页签时收口，但一个字节都不写盘", () => {
  const storage = fakeStorage();
  const hide = (tab) => tab !== "browser" && tab !== "workflow";

  writeQueueTabState(storage, "s1", { tab: "browser", recall: "exec" });
  const before = new Map(storage.map);
  // tab 被关掉：整份塌回需要你，临时切换也无从还原。
  assert.deepEqual(resolveQueueTab(storage, "s1", hide), { tab: "needs", recall: null });
  // recall 被关掉：当前页签留着，只把临时切换丢掉。
  writeQueueTabState(storage, "s2", { tab: "exec", recall: "workflow" });
  assert.deepEqual(resolveQueueTab(storage, "s2", hide), { tab: "exec", recall: null });
  assert.deepEqual([...storage.map], [...before.entries()].concat([[...storage.map].at(-1)]), "收口不写盘");
  // 更直接的判据：收口前后那份 s2 的键仍是写进去的原值。
  assert.deepEqual(readQueueTabState(storage, "s2"), { tab: "exec", recall: "workflow" });
  assert.deepEqual(readQueueTabState(storage, "s1"), { tab: "browser", recall: "exec" });
});

test("写盘策略 user：会话现场与全局键都写，状态没变也写", () => {
  const storage = fakeStorage({ [QUEUE_TAB_KEY]: "needs" });
  const state = { tab: "exec", recall: null };
  persistQueueTab(storage, "s1", { tab: "exec", recall: null }, state, "user");
  assert.deepEqual(readQueueTabState(storage, "s1"), { tab: "exec", recall: null });
  assert.equal(readGlobalQueueTab(storage), "exec");

  // 同一个状态再点一次：全局键仍然跟着走（它就是「最近一次的选择」）。
  persistQueueTab(storage, "s2", state, { tab: "exec", recall: null }, "user");
  assert.equal(readGlobalQueueTab(storage), "exec");
  assert.deepEqual(readQueueTabState(storage, "s2"), { tab: "exec", recall: null });
});

test("写盘策略 user：没开会话时只写全局键", () => {
  const storage = fakeStorage();
  persistQueueTab(storage, null, { tab: "exec", recall: null }, { tab: "review", recall: null }, "user");
  assert.equal(readGlobalQueueTab(storage), "review");
  assert.equal(storage.map.size, 1);
});

test("写盘策略 auto：只写会话现场，全局键一动不动", () => {
  const storage = fakeStorage({ [QUEUE_TAB_KEY]: "exec" });
  // 问卷到达：切到需要你，把原页签记进 recall。
  persistQueueTab(storage, "s1", { tab: "exec", recall: null }, { tab: "needs", recall: "exec" }, "auto");
  assert.deepEqual(readQueueTabState(storage, "s1"), { tab: "needs", recall: "exec" });
  assert.equal(readGlobalQueueTab(storage), "exec", "自动跳转不许污染全局键");

  // 答完还原：回到 exec。
  persistQueueTab(storage, "s1", { tab: "needs", recall: "exec" }, { tab: "exec", recall: null }, "auto");
  assert.deepEqual(readQueueTabState(storage, "s1"), { tab: "exec", recall: null });
  assert.equal(readGlobalQueueTab(storage), "exec");
});

test("写盘策略 auto：状态没变就一次都不写", () => {
  const storage = fakeStorage();
  // 只改计数（askingCount / approvalsCount 变了但 tab 与 recall 没动）不该落盘。
  persistQueueTab(storage, "s1", { tab: "exec", recall: null }, { tab: "exec", recall: null }, "auto");
  assert.equal(storage.map.size, 0);
});

test("写盘策略 fallback：两处都不写（回落不是选择）", () => {
  const storage = fakeStorage({ [QUEUE_TAB_KEY]: "exec" });
  writeQueueTabState(storage, "s1", { tab: "browser", recall: null });
  const before = new Map(storage.map);
  persistQueueTab(storage, "s1", { tab: "browser", recall: null }, { tab: "needs", recall: null }, "fallback");
  assert.deepEqual([...storage.map], [...before]);
  assert.deepEqual(readQueueTabState(storage, "s1"), { tab: "browser", recall: null });
  assert.equal(readGlobalQueueTab(storage), "exec");
});
