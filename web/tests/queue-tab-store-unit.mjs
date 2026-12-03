/**
 * 右栏页签的每会话记忆（D505）：`web/src/queue-tab-store.ts` 的读写与归一。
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
  queueTabSessionKey,
  readGlobalQueueTab,
  readQueueTabState,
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
