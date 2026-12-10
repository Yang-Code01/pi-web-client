/**
 * 切会话时尾部渲染 + 空闲补页（`web/src/chat-hydrate.ts`，D553）。
 *
 * 钉三件事：
 *   1. `requestIdleCallback` 走「超时那条路」时 `timeRemaining()` 是 0（规范如此，真机上流式输出时
 *      就是这条路）—— 补页仍然要往前挪一块。只看预算的实现在这里一个块都补不上，长会话永远缺前面。
 *   2. 补完之后交给 ChatView 的那份历史要改回真值：`redraw()`（改渲染设置）与 `setRunning(false)`
 *      都会拿它再 reset 一次，留着假的 `hasMore: true` 就会把「载入更早」复活、`hasOlderHistory()` 一直说还有。
 *   3. 补页期间「载入更早」喂本地块，补完才把请求交回桥（否则桥按已载入段的头再取一遍，插两遍）。
 *
 * 用假 ChatView（只记 reset / prepend 的入参），不碰 DOM。
 *
 * Run: node --experimental-strip-types --test web/tests/chat-hydrate-unit.mjs
 */

// 必须在 import 之前装：模块在加载时就把 requestIdleCallback 抓走了。
globalThis.requestIdleCallback = (cb) => setTimeout(() => cb({ timeRemaining: () => 0, didTimeout: true }), 0);
globalThis.cancelIdleCallback = (id) => clearTimeout(id);

const { hydratedReset, splitTail, TAIL_ITEMS, CHUNK_ITEMS } = await import("../src/chat-hydrate.ts");

import test from "node:test";
import assert from "node:assert/strict";

const ITEMS = Array.from({ length: 600 }, (_, i) => ({
  id: `i${i}`,
  kind: i % 2 === 0 ? "user" : "assistant",
  text: String(i),
}));

/**
 * 只记入参的 ChatView：reset / prepend 的语义与 `web/src/chat.ts` 同形。
 * `fill`：画出来的条数达到它才算「溢出一屏」（`hasRoomBelow()`）；默认 0 = 尾部一画就满屏。
 * `height`：面板的可见高度（`clientHeight`）；0 = 面板藏着。
 */
function fakeChat(fill = 0, height = 700) {
  return {
    items: [],
    root: { clientHeight: height },
    hasRoomBelow() {
      return this.items.length >= fill;
    },
    history: undefined,
    hasMore: null,
    onLoadOlder: null,
    reset(items, history) {
      this.items = [...items];
      this.history = history;
    },
    prepend(_before, items, hasMore) {
      this.items = [...items, ...this.items];
      this.hasMore = hasMore;
    },
  };
}

/** 等到补页收工（每个空闲回调补一块，0ms 定时器连发）。 */
async function settle(chat, total) {
  for (let i = 0; i < 500 && chat.items.length < total; i++) {
    await new Promise((r) => setTimeout(r, 2));
  }
}

test("首帧只画尾部，其余在空闲时段补上来（剩余时间为 0 的超时回调也一样）", async () => {
  const chat = fakeChat();
  hydratedReset(chat, ITEMS, { hasMore: false, total: ITEMS.length });
  assert.ok(chat.items.length <= TAIL_ITEMS, `首帧 ${chat.items.length} 条`);
  assert.ok(chat.items.length < ITEMS.length / 3);
  await settle(chat, ITEMS.length);
  assert.deepEqual(
    chat.items.map((i) => i.id),
    ITEMS.map((i) => i.id),
    "补完之后一条不少、顺序正确、不重复",
  );
});

test("尾部不满一屏：首帧同步补到溢出，且不按固定块数截断（用户 2026-12-10「正在执行的会话还是会抖」）", () => {
  // 要补的比「4 块」多：跑着的会话往回几十条可能仍是折叠 / 隐藏行，块数上限会让高窗口只补一半。
  const tall = TAIL_ITEMS + 8 * CHUNK_ITEMS;
  const short = fakeChat(tall);
  hydratedReset(short, ITEMS, { hasMore: false, total: ITEMS.length });
  assert.ok(short.items.length >= tall, `首帧就补到满屏：${short.items.length} 条（需要 ${tall}）`);
  assert.ok(short.items.length < ITEMS.length / 2, "补到满屏就停，不把整份同步画掉");
  const hidden = fakeChat(Infinity, 0); // 面板藏着：量不出「满没满」，补多少都不算数
  hydratedReset(hidden, ITEMS, { hasMore: false, total: ITEMS.length });
  assert.ok(hidden.items.length <= TAIL_ITEMS, `藏着的面板一块都不补：${hidden.items.length} 条`);
});

test("补完之后交给 ChatView 的历史改回真值（桥说没有了）", async () => {
  const chat = fakeChat();
  hydratedReset(chat, ITEMS, { hasMore: false, total: ITEMS.length });
  await settle(chat, ITEMS.length);
  assert.equal(chat.hasMore, false, "「载入更早」这一行收起来");
  assert.equal(chat.history.hasMore, false, "redraw 时不会把假 history 再 reset 一遍");
  assert.equal(chat.history.total, ITEMS.length);
});

test("桥说还有更早的：补完本地之后 hasMore 仍然是 true", async () => {
  const chat = fakeChat();
  hydratedReset(chat, ITEMS, { hasMore: true, total: ITEMS.length + 40 });
  await settle(chat, ITEMS.length);
  assert.equal(chat.hasMore, true);
  assert.equal(chat.history.hasMore, true);
  assert.equal(chat.history.total, ITEMS.length + 40);
});

test("补页期间「载入更早」喂本地块，补完才交回桥", async () => {
  const chat = fakeChat();
  let asked = 0;
  chat.onLoadOlder = () => {
    asked += 1;
  };
  hydratedReset(chat, ITEMS, { hasMore: false, total: ITEMS.length });
  const before = chat.items.length;
  chat.onLoadOlder("i0");
  assert.ok(chat.items.length > before, "点「更早」立刻多出一块本地内容");
  assert.equal(asked, 0, "补页期间不问桥");
  await settle(chat, ITEMS.length);
  chat.onLoadOlder("i0");
  assert.equal(asked, 1, "补完之后交回桥");
});

test("小会话不切：一次 reset 就画完", () => {
  const chat = fakeChat();
  const small = ITEMS.slice(0, 10);
  hydratedReset(chat, small, { hasMore: false, total: 10 });
  assert.deepEqual(
    chat.items.map((i) => i.id),
    small.map((i) => i.id),
  );
  assert.equal(chat.history.hasMore, false);
});

test("尾部退到一条用户消息上，不把一轮切成两半", () => {
  const { tail, head } = splitTail(ITEMS, 60);
  assert.equal(tail.length + head.length, ITEMS.length);
  assert.equal(tail[0].kind, "user");
  assert.ok(tail.length <= 60);
  // 切点之后不许再退（退到 0 就等于整份同步画了）
  assert.ok(head.length >= ITEMS.length - 60);
});
