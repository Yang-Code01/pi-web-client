/**
 * 切会话时正文只同步画最后一段；更早的内容留在本地，用户往上滚时再按页插进来。
 *
 * 本机 / 内网连接是**整段**下发历史的（D215），一份跑了几十兆的会话能有一千多条：全部同步建 DOM
 * 实测 0.7–1.6 秒，用户看到的就是「点一下卡一秒」。数据其实早就在手上，所以这里不走网络 ——
 * 把尾部之外的部分留在 `pending` 里，用户滚到顶时按块喂给 `chat.prepend(…, local)`，和
 * 「载入更早」共用同一条插入路径：锚点钉住、轮次分组、刻度带 ghost 都由它负责。
 *
 * **不要**在后台把 `pending` 自动补完：每补一块都要把滚动条重新贴到底部，125% 缩放下
 * `scrollTop` 会被取整到设备像素，最后一张卡片会随着补页节奏上下跳约 1px，看起来就是
 * 「切到长会话后连续快速颤 5 秒」（D582）。宁可让顶上那行「载入更早」多留一会儿。
 */
import type { ChatView } from "./chat.ts";
import type { Item, SessionHistory } from "./types.ts";

/** 首帧同步画多少条：一屏 6–8 条，留足余量，滚一下也不用等补页。 */
export const TAIL_ITEMS = 60;
/** 用户滚到顶时一次补多少条（约一屏）。 */
export const LOAD_OLDER_ITEMS = 60;
/** 首帧同步补到溢出时，一块补多少条。 */
export const CHUNK_ITEMS = 24;
/**
 * 首帧同步补到溢出最多花多久（ms，见 `hydratedReset`）。预算是给「别把整份同步画掉」设的（D553 省下来的那一秒）；
 * 不按块数截断，是因为跑着的会话往回几十条可能仍是折叠 / 隐藏行，写死块数会让高窗口照样补不满一屏（D569）。
 */
const FILL_MS = 16;

/** 还没补上去的更早内容（时间顺序，末尾最靠近已载入段）。 */
let pending: Item[] = [];
/** 桥说的「文件里还有更早的」：本地这些插完之后要交回它。 */
let hasMoreAtEnd = false;
/** `onLoadOlder` 每个视图只包一次（页面里只有一个 ChatView，但别让换实例时静默不包）。 */
let wrappedView: ChatView | null = null;
/** 交给 `chat.reset` 的那份历史（ChatView 存的是这个引用）；本地补完后要把 `hasMore` 改回真值。 */
let liveHistory: SessionHistory | null = null;

/**
 * 从后往前取 `n` 条当尾部，并尽量退到一条用户消息上 —— 不把一轮切成两半，
 * 尾部从「用户发话」开始，操作卡与计划卡的分组才完整。
 */
export function splitTail(items: Item[], n = TAIL_ITEMS): { tail: Item[]; head: Item[] } {
  if (items.length <= n) return { tail: items, head: [] };
  const raw = items.length - n;
  // 只往前退这么远：退不到就按条数切，别为了一个轮次边界把首帧又撑回几百条。
  for (let i = raw; i > 0 && i > raw - n; i--) {
    if (items[i].kind === "user") return { tail: items.slice(i), head: items.slice(0, i) };
  }
  return { tail: items.slice(raw), head: items.slice(0, raw) };
}

/**
 * `chat.reset()` 的替身：尾部同步画，其余留在本地等用户往回滚。
 * 没有更早的内容时它和 `reset` 完全一样（小会话一点不多做）。
 */
export function hydratedReset(chat: ChatView, items: Item[], history?: SessionHistory): void {
  wrapLoadOlder(chat);
  const { tail, head } = splitTail(items);
  pending = head;
  hasMoreAtEnd = history?.hasMore === true;
  liveHistory = null;
  if (!head.length) {
    chat.reset(items, history);
    return;
  }
  // 尾部之外还有内容：顶上那一行先按「还有更早的」亮着，本地块插完再交回桥说的值。
  // 这份对象会被 ChatView 存进 `this.history`（`redraw()` 会拿它再 reset 一次），所以补完必须把它改回真值，
  // 否则改个渲染设置或一轮收尾就会把「载入更早」复活，`hasOlderHistory()` 也一直说还有。
  const live: SessionHistory = { ...(history ?? { total: items.length }), hasMore: true };
  liveHistory = live;
  chat.reset(tail, live);
  // 用户 2026-12-10「正在执行的会话还是会抖」：跑着的会话最后几十条多半是工具调用，全折进「N 个操作」一行，
  // 尾部画出来不满一屏 —— 内容先贴在顶上，第一块补页一到整体跳到底部（实测 99–443px，窗口越高越大）。
  // 所以首帧就把它补到溢出：只同步插几块，第一次画出来就已经贴底；之后不再自动补。
  // 面板没有可见高度时一块都不补：量不出「满没满」，补下去只会把整份同步画掉。
  if (chat.root.clientHeight > 0) {
    const until = performance.now() + FILL_MS;
    while (pending.length && !chat.hasRoomBelow() && performance.now() < until)
      chat.prepend("", takeChunk(CHUNK_ITEMS), pending.length > 0 || hasMoreAtEnd, true);
    // 首帧补页也可能把 pending 吃空：这时 `live` 还挂着「先亮着」的 hasMore，必须交回真值，
    // 否则下次 redraw / setRunning(false) 会把「载入更早」又亮出来。
    if (!pending.length && liveHistory) liveHistory.hasMore = hasMoreAtEnd;
  }
}

/** 从待补的头部末尾取一块（保持时间顺序），尽量停在一轮的开头。 */
function takeChunk(n: number): Item[] {
  const raw = Math.max(0, pending.length - n);
  const until = Math.min(pending.length, raw + n);
  for (let i = raw; i < until; i++) {
    if (pending[i].kind === "user") return pending.splice(i);
  }
  return pending.splice(raw);
}

/**
 * 补页期间「载入更早」拿本地块：桥的游标是「已载入段的头」，直接问桥会把还没插的
 * 那一段再取一遍（插两遍）。本地块插完再把请求交回桥。
 */
function wrapLoadOlder(chat: ChatView): void {
  if (wrappedView === chat) return;
  wrappedView = chat;
  const net = chat.onLoadOlder;
  // 用户往上滚到顶即取一页（D582）。只在真的 wheel 过之后认 scroll，避免 reset 的编程滚动
  // 在顶部时自己触发补页；每滚到一次顶只取一页，插完锚点把视口推离顶部，要再滚才取下一页。
  let armed = false;
  chat.root.addEventListener(
    "wheel",
    () => {
      armed = true;
    },
    { passive: true },
  );
  chat.root.addEventListener("scroll", () => {
    if (!armed || !pending.length || chat.root.scrollTop > 1 || chat.root.clientHeight === 0) return;
    armed = false;
    chat.loadOlder();
  });
  chat.onLoadOlder = (before: string) => {
    if (!pending.length) {
      net?.(before);
      return;
    }
    const chunk = takeChunk(LOAD_OLDER_ITEMS);
    const more = pending.length > 0 || hasMoreAtEnd;
    chat.prepend("", chunk, more, true);
    if (!pending.length && liveHistory) liveHistory.hasMore = hasMoreAtEnd;
  };
}
