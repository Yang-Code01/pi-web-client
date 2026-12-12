/**
 * 切会话时尾部渲染 + 按需往前翻页（`web/src/chat-hydrate.ts`，D553/D582）。
 *
 * 钉四件事：
 *   1. 首帧只画尾部；**没有**后台自动补页。每补一块都要把滚动条重新贴底，125% 缩放下
 *      `scrollTop` 取整到设备像素，最后一张卡片会随补页节奏上下跳约 1px —— 用户看到的
 *      「切到已接管的长会话后连续快速颤 5 秒」就是这么来的。
 *   2. 尾部不满一屏时首帧同步补到溢出就停（用户 2026-12-10「正在执行的会话还是会抖」）。
 *   3. 用户滚到顶时「载入更早」一次吃一页本地块；本地块吃完才把请求交回桥。
 *   4. 交给 ChatView 的那份历史在本地块吃完后改回真值：`redraw()`（改渲染设置）与
 *      `setRunning(false)` 都会拿它再 reset 一次。
 *
 * 用假 ChatView（只记 reset / prepend 的入参），不碰 DOM。
 *
 * Run: node --experimental-strip-types --test web/tests/chat-hydrate-unit.mjs
 */

const { hydratedReset, splitTail, TAIL_ITEMS, LOAD_OLDER_ITEMS, CHUNK_ITEMS } = await import("../src/chat-hydrate.ts");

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
    root: { clientHeight: height, scrollTop: 0, addEventListener() {} },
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("首帧只画尾部，之后不再自动补页（抖动回归）", async () => {
  const chat = fakeChat();
  hydratedReset(chat, ITEMS, { hasMore: false, total: ITEMS.length });
  const first = chat.items.length;
  assert.ok(first <= TAIL_ITEMS, `首帧 ${first} 条`);
  assert.ok(first < ITEMS.length / 3);
  await sleep(80);
  assert.equal(chat.items.length, first, "空闲时段不许再往聊天区插块");
});

test("尾部不满一屏：首帧同步补到溢出就停，且不按固定块数截断", () => {
  // 要补的比「4 块」多：跑着的会话往回几十条可能仍是折叠 / 隐藏行，块数上限会让高窗口只补一半。
  const tall = TAIL_ITEMS + 8 * CHUNK_ITEMS;
  const short = fakeChat(tall);
  hydratedReset(short, ITEMS, { hasMore: false, total: ITEMS.length });
  const filled = short.items.length;
  assert.ok(filled >= tall, `首帧就补到满屏：${filled} 条（需要 ${tall}）`);
  assert.ok(filled < ITEMS.length / 2, "补到满屏就停，不把整份同步画掉");
  const hidden = fakeChat(Infinity, 0); // 面板藏着：量不出「满没满」，补多少都不算数
  hydratedReset(hidden, ITEMS, { hasMore: false, total: ITEMS.length });
  assert.ok(hidden.items.length <= TAIL_ITEMS, `藏着的面板一块都不补：${hidden.items.length} 条`);
});

test("首帧补页把 pending 吃空：history.hasMore 要交回真值", () => {
  // 会话略多于 60 条、尾部不满一屏：首帧同步补页会把 pending 全部插完，
  // 不能把「先亮着」的 hasMore=true 留在 ChatView 的 history 里。
  const chat = fakeChat(Infinity);
  hydratedReset(chat, ITEMS, { hasMore: false, total: ITEMS.length });
  assert.equal(chat.items.length, ITEMS.length, "首帧补完了整份");
  assert.equal(chat.history.hasMore, false, "redraw 时不能复活「载入更早」");
  assert.equal(chat.hasMore, false, "最后一块 prepend 的 hasMore 也是真值");
});

test("滚到顶一次吃一页本地块；本地吃完后才问桥", () => {
  const chat = fakeChat();
  let asked = 0;
  chat.onLoadOlder = () => {
    asked += 1;
  };
  hydratedReset(chat, ITEMS, { hasMore: false, total: ITEMS.length });
  const tail = chat.items.length;
  assert.ok(tail < ITEMS.length);
  chat.onLoadOlder("i0");
  assert.equal(chat.items.length, tail + LOAD_OLDER_ITEMS, "一次一页本地块");
  assert.equal(asked, 0, "本地还有就不问桥");
  // 一直翻到本地吃完：每一页都只从 pending 里拿，不问桥。
  while (chat.items.length < ITEMS.length) {
    const before = chat.items.length;
    chat.onLoadOlder("i0");
    assert.ok(chat.items.length > before, "每一页都得有进展");
    assert.equal(asked, 0, "本地还有就不问桥");
    if (chat.items.length === before) break;
  }
  assert.equal(chat.items.length, ITEMS.length, "本地块一条不少、顺序正确");
  assert.equal(chat.hasMore, false, "「载入更早」这一行收起来");
  assert.equal(chat.history.hasMore, false, "redraw 时不会把假 history 再 reset 一遍");
  assert.equal(chat.history.total, ITEMS.length);
  chat.onLoadOlder("i0");
  assert.equal(asked, 1, "本地吃完才交回桥");
});

test("桥说还有更早的：本地吃完之后 hasMore 仍然是 true", () => {
  const chat = fakeChat();
  let asked = 0;
  chat.onLoadOlder = () => {
    asked += 1;
  };
  hydratedReset(chat, ITEMS, { hasMore: true, total: ITEMS.length + 40 });
  while (chat.items.length < ITEMS.length) chat.onLoadOlder("i0");
  assert.equal(chat.hasMore, true);
  assert.equal(chat.history.hasMore, true);
  assert.equal(chat.history.total, ITEMS.length + 40);
  chat.onLoadOlder("i0");
  assert.equal(asked, 1, "本地吃完后把游标交回桥");
});

test("切点落在 assistant 上：往前退到 user，最多 2n-1 条", () => {
  const one = ITEMS.map((it, i) => (i === 540 ? { ...it, kind: "assistant" } : it));
  const a = splitTail(one, 60);
  assert.equal(a.tail[0].kind, "user", "退到最近一条 user");
  assert.ok(a.tail.length > 60 && a.tail.length <= 119, `尾部 ${a.tail.length} 条`);
  assert.equal(a.tail.length + a.head.length, one.length);

  // 最远只退 n-1 条：481 是最后一条 user，尾部 119 条；再往前不找了。
  const far = ITEMS.map((it, i) => ({ ...it, kind: i === 481 ? "user" : "assistant" }));
  const b = splitTail(far, 60);
  assert.equal(b.tail.length, 119, "上限 2n-1，不会为了轮次边界撑回几百条");
  assert.equal(b.tail[0].kind, "user");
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
