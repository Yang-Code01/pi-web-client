/**
 * 切会话时正文只同步画最后一段，剩下的在空闲时段补上去。
 *
 * 本机 / 内网连接是**整段**下发历史的（D215），一份跑了几十兆的会话能有一千多条：全部同步建 DOM
 * 实测 0.7–1.6 秒，用户看到的就是「点一下卡一秒」。数据其实早就在手上，所以这里不走网络 ——
 * 把尾部之外的部分按块喂给 `chat.prepend(…, local)`，和「载入更早」共用同一条插入路径：
 * 锚点钉住、轮次分组、刻度带 ghost 都由它负责。切会话的第一帧因此只付尾部那几十条的钱。
 *
 * 补页在空闲时段做（`requestIdleCallback`，没有就退回 0ms 定时器），每段还给自己一个时间预算；
 * 用户滚上来的时候通常已经补齐，没补齐也不算空洞 —— 顶上那一行照旧写着「载入更早」，
 * 点它拿到的是本机数据（`onLoadOlder` 在补页期间先喂本地块，补完才交回桥）。
 */
import type { ChatView } from "./chat.ts";
import type { Item, SessionHistory } from "./types.ts";

/** 首帧同步画多少条：一屏 6–8 条，留足余量，滚一下也不用等补页。 */
export const TAIL_ITEMS = 60;
/** 一块补多少条。 */
export const CHUNK_ITEMS = 24;
/** 一段空闲最多干多久（ms），剩下的留给下一段。 */
const SLICE_MS = 12;
/**
 * 首帧同步补到溢出最多花多久（ms，见 `hydratedReset`）。预算是给「别把整份同步画掉」设的（D553 省下来的那一秒）；
 * 不按块数截断，是因为跑着的会话往回几十条可能仍是折叠 / 隐藏行，写死块数会让高窗口照样补不满一屏（D569）。
 */
const FILL_MS = 16;

interface Deadline {
  timeRemaining(): number;
  didTimeout: boolean;
}

type IdleFn = (cb: (d: Deadline) => void, opts?: { timeout: number }) => number;
type CancelFn = (id: number) => void;

const idleFn = (globalThis as { requestIdleCallback?: IdleFn }).requestIdleCallback;
const cancelFn = (globalThis as { cancelIdleCallback?: CancelFn }).cancelIdleCallback;

function idle(cb: (d: Deadline) => void): number {
  if (idleFn) return idleFn(cb, { timeout: 300 });
  // SAFETY: browsers' setTimeout returns number; Node types it as Timeout and this file is shared by both, so the value is always a timer id usable as number.
  return setTimeout(() => cb({ timeRemaining: () => SLICE_MS, didTimeout: true }), 0) as unknown as number;
}

function cancel(id: number): void {
  if (!id) return;
  if (cancelFn) cancelFn(id);
  else clearTimeout(id);
}

/** 正在补页的会话视图；换会话时连同 `pending` 一起换掉。 */
let view: ChatView | null = null;
/** 还没补上去的更早内容（时间顺序，末尾最靠近已载入段）。 */
let pending: Item[] = [];
/** 桥说的「文件里还有更早的」：补完本地这些之后要交回它。 */
let hasMoreAtEnd = false;
/** 每次 reset 自增：晚到的空闲回调发现代数变了就不再动 DOM。 */
let generation = 0;
let scheduled = 0;
/** `onLoadOlder` 每个视图只包一次（页面里只有一个 ChatView，但别让换实例时静默不包）。 */
let wrappedView: ChatView | null = null;
/** 交给 `chat.reset` 的那份历史（ChatView 存的是这个引用）；补完要把 `hasMore` 改回真值。 */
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
 * `chat.reset()` 的替身：尾部同步画，其余排队补。
 * 没有更早的内容时它和 `reset` 完全一样（小会话一点不多做）。
 */
export function hydratedReset(chat: ChatView, items: Item[], history?: SessionHistory): void {
  cancel(scheduled);
  scheduled = 0;
  generation += 1;
  view = chat;
  wrapLoadOlder(chat);
  const { tail, head } = splitTail(items);
  pending = head;
  hasMoreAtEnd = history?.hasMore === true;
  liveHistory = null;
  if (!head.length) {
    chat.reset(items, history);
    return;
  }
  // 尾部之外还有内容：顶上那一行先按「还有更早的」亮着，补完再交回桥说的值。
  // 这份对象会被 ChatView 存进 `this.history`（`redraw()` 会拿它再 reset 一次），所以补完必须把它改回真值，
  // 否则改个渲染设置或一轮收尾就会把「载入更早」复活，`hasOlderHistory()` 也一直说还有。
  const live: SessionHistory = { ...(history ?? { total: items.length }), hasMore: true };
  liveHistory = live;
  chat.reset(tail, live);
  // 用户 2026-12-10「正在执行的会话还是会抖」：跑着的会话最后几十条多半是工具调用，全折进「N 个操作」一行，
  // 尾部画出来不满一屏 —— 内容先贴在顶上，补页第一块一到整体跳到底部（实测 99–443px，窗口越高越大）。
  // 所以首帧就把它补到溢出：同步再插几块，第一次画出来就已经贴底。
  // 面板没有可见高度时一块都不补：量不出「满没满」，补下去只会把整份同步画掉。
  if (chat.root.clientHeight > 0) {
    const until = performance.now() + FILL_MS;
    while (pending.length && !chat.hasRoomBelow() && performance.now() < until)
      chat.prepend("", takeChunk(), pending.length > 0 || hasMoreAtEnd, true);
  }
  scheduled = idle(pump);
}

/** 从待补的头部末尾取一块（保持时间顺序），尽量停在一轮的开头。 */
function takeChunk(): Item[] {
  const raw = Math.max(0, pending.length - CHUNK_ITEMS);
  const until = Math.min(pending.length, raw + CHUNK_ITEMS);
  for (let i = raw; i < until; i++) {
    if (pending[i].kind === "user") return pending.splice(i);
  }
  return pending.splice(raw);
}

function pump(deadline: Deadline): void {
  scheduled = 0;
  const chat = view;
  if (!chat) return;
  const gen = generation;
  const until = performance.now() + Math.min(SLICE_MS, deadline.timeRemaining());
  // 至少补一块：`requestIdleCallback` 走 timeout 那条路时 `timeRemaining()` 是 0（规范如此），
  // 光看预算的话这里一次都进不去，于是每 300ms 排一个空回调、更早的内容永远补不上。
  do {
    if (gen !== generation) return;
    if (pending.length) chat.prepend("", takeChunk(), pending.length > 0 || hasMoreAtEnd, true);
  } while (pending.length && performance.now() < until);
  if (pending.length) {
    scheduled = idle(pump);
    return;
  }
  // 补完了：把那份历史改回桥说的真值（见 `hydratedReset` 里的注释）。
  if (liveHistory) liveHistory.hasMore = hasMoreAtEnd;
}

/**
 * 补页期间「载入更早」拿本地块：桥的游标是「已载入段的头」，直接问桥会把正在排队补的
 * 那一段再取一遍（插两遍）。补完了再把请求交回桥。
 */
function wrapLoadOlder(chat: ChatView): void {
  if (wrappedView === chat) return;
  wrappedView = chat;
  const net = chat.onLoadOlder;
  chat.onLoadOlder = (before: string) => {
    if (!pending.length) {
      net?.(before);
      return;
    }
    chat.prepend("", takeChunk(), pending.length > 0 || hasMoreAtEnd, true);
  };
}
