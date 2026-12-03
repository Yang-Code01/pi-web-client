/**
 * 右栏页签的「每会话记忆」（D506）。
 *
 * 两颗键，语义不同，别混：
 * - `pi.queueTab`（全局）只记**用户点过**的那颗页签（D231 的口径）。没有会话记忆的会话（新会话、
 *   升级前就存在的会话）与没开会话时的右栏都从它起步，所以它同时也是「最近一次的选择」。
 * - `pi.queueTab.<会话id>`（每会话一个，照 `pi.workflow.<id>` 的样子）记这个会话右栏的**现场**：
 *   当前页签 + 自动跳转留下的临时切换（`recall`）。问卷到达切到「需要你」、答完还原，两者都会
 *   落到这里，所以切走再切回来，没答完的问卷还在眼前。
 *
 * 这里只有读写与归一，碰不到 DOM 与 App：坏 JSON、未知页签 id、存不了（隐私模式）一律当「没有记忆」，
 * 调用方回落到全局键。单测在 `web/tests/queue-tab-store-unit.mjs`。
 */
import { PANEL_TAB_IDS, type PanelTabId } from "./panel-tabs.ts";

/** 这个会话右栏的现场。`recall` 非空 = 「因为问卷临时切到了需要你，答完要回到这颗」。 */
export interface QueueTabState {
  tab: PanelTabId;
  recall: PanelTabId | null;
}

/** 只用到取 / 存两件事：`localStorage` 够用，单测里塞一个 Map 也就够了。 */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** 全局键：用户点过的那颗页签，也是「最近一次的选择」。 */
export const QUEUE_TAB_KEY = "pi.queueTab";

/** 会话键的前缀。键名与 `pi.workflow.<id>` 同形，方便 grep 也被同一套守卫看着。 */
export const QUEUE_TAB_SESSION_PREFIX = "pi.queueTab.";

/** 会话的键名。`sessionId` 为空时没有可记的位置，调用方应当先判。 */
export function queueTabSessionKey(sessionId: string): string {
  return `${QUEUE_TAB_SESSION_PREFIX}${sessionId}`;
}

/** 已知页签 id 才算数：桥可能带来更新版本的页签，旧页面读到时按「没记过」处理，而不是画一颗点不动的。 */
export function isQueueTab(value: unknown): value is PanelTabId {
  return typeof value === "string" && (PANEL_TAB_IDS as readonly string[]).includes(value);
}

/**
 * 归一一份会话现场。`tab` 不认识就整份作废（返回 null）；`recall` 不认识、或者与 `tab` 相同
 * （没有可还原的目标）都收成 null —— 那份「临时切换」本来也就无事可做。
 */
export function parseQueueTabState(value: unknown): QueueTabState | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as { tab?: unknown; recall?: unknown };
  if (!isQueueTab(raw.tab)) return null;
  const recall = isQueueTab(raw.recall) && raw.recall !== raw.tab ? raw.recall : null;
  return { tab: raw.tab, recall };
}

/** 页面里的 `localStorage`；隐私模式连取都可能抛，所以这里也收口成 null。 */
export function browserQueueTabStorage(): StorageLike | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** 读全局键。没值 / 坏值 / 读不了都按常驻的第一颗（「需要你」）。 */
export function readGlobalQueueTab(storage: StorageLike | null | undefined): PanelTabId {
  try {
    const saved = storage?.getItem(QUEUE_TAB_KEY);
    return isQueueTab(saved) ? saved : "needs";
  } catch {
    return "needs";
  }
}

/** 写全局键。只在用户真的点了页签时调用（见 `App.selectQueueTab()`）。 */
export function writeGlobalQueueTab(storage: StorageLike | null | undefined, tab: PanelTabId): void {
  try {
    storage?.setItem(QUEUE_TAB_KEY, tab);
  } catch {
    // 存不了就只活在这次页面里，行为与改造前一样。
  }
}

/** 读某个会话的现场；没有会话、没有键、坏 JSON、读不了都是 null（= 这个会话没有记忆）。 */
export function readQueueTabState(
  storage: StorageLike | null | undefined,
  sessionId: string | null | undefined,
): QueueTabState | null {
  if (!sessionId) return null;
  try {
    const raw = storage?.getItem(queueTabSessionKey(sessionId));
    if (!raw) return null;
    return parseQueueTabState(JSON.parse(raw) as unknown);
  } catch {
    return null;
  }
}

/** 写某个会话的现场。没开会话就什么也不写（不拿「没有会话」的现场去覆盖谁的记忆）。 */
export function writeQueueTabState(
  storage: StorageLike | null | undefined,
  sessionId: string | null | undefined,
  state: QueueTabState,
): void {
  if (!sessionId) return;
  try {
    storage?.setItem(queueTabSessionKey(sessionId), JSON.stringify({ tab: state.tab, recall: state.recall }));
  } catch {
    // 同上：存不了不影响这一屏。
  }
}

/**
 * 换会话时该显示什么（D506）：先读这个会话的现场，没有记忆就用全局键（= 「最近一次的选择」，
 * 也是升级前就有的会话与新建会话的起点），最后按可见性收口 —— 设置里关掉的那颗页签不显示，
 * 它的临时切换目标也就无从还原。收口**不写盘**：那颗页签重新打开时记忆自己回来。
 */
export function resolveQueueTab(
  storage: StorageLike | null | undefined,
  sessionId: string | null | undefined,
  visible: (tab: PanelTabId) => boolean,
): QueueTabState {
  const saved = readQueueTabState(storage, sessionId) ?? { tab: readGlobalQueueTab(storage), recall: null };
  if (!visible(saved.tab)) return { tab: "needs", recall: null };
  return saved.recall !== null && !visible(saved.recall) ? { tab: saved.tab, recall: null } : saved;
}

/** 一次状态变化该落到哪颗键（D506）。三种来源写法不同，别合并成一句：
 * - `user`：用户点页签 / 链接卡跳转 —— 会话现场与全局键都写，全局键的意义就是「最近一次的选择」。
 * - `auto`：自动跳转（问卷到达切过去、答完还原）—— 只写会话现场，切回来才能接着停在同一处。
 * - `fallback`：记忆或自动跳转落到设置里关掉的页签，被收口回「需要你」—— 谁都不写，那是回落、不是选择。
 */
export type QueueTabWriteMode = "user" | "auto" | "fallback";

export function persistQueueTab(
  storage: StorageLike | null | undefined,
  sessionId: string | null | undefined,
  before: QueueTabState,
  after: QueueTabState,
  mode: QueueTabWriteMode,
): void {
  if (mode === "fallback") return;
  const unchanged = before.tab === after.tab && before.recall === after.recall;
  if (mode === "auto" && unchanged) return;
  writeQueueTabState(storage, sessionId, after);
  if (mode === "user") writeGlobalQueueTab(storage, after.tab);
}
