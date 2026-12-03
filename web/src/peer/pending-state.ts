/**
 * 「发给离线的人」在页面这一侧的文案与判据（#882 / D521）。
 *
 * 为什么单独成模块：`main.ts` 正顶着 D498 的行数预算（`size-budget.json`），而这几句文案
 * 要同时出现在气泡、输入框上方、会话行与右键菜单里 —— 各写一份迟早说法不一致。
 *
 * 判据只有一条：**1:1 会话且对方不在 `online` 里**（`/threads` 的 `online` 读的是 30 秒窗口，
 * 与后端的 `OFFLINE_MS` 同一个口径）。群的 `online` 是「有没有人在线」，不能拿来判。
 */
import { tr } from "../i18n/index.ts";

/** 这个会话现在是不是「对方离线」的 1:1。 */
export function isOfflineThread(t: { group?: unknown; online: boolean }): boolean {
  return !t.group && !t.online;
}

/** 气泡上那句状态：排队中的消息在 1:1 里说「对方离线」，不说「发送中」。 */
export function queuedStateText(): string {
  return tr("对方离线，上线后自动发送");
}

/** 输入框上方那一行：让对方知道这条不会立刻到。 */
export function queuedHintText(): string {
  return tr("他现在离线：这条会在 7 天内他上线后自动送到");
}

/** 还在排队的那条消息，右键菜单里的按钮（撤回 = 取消，不受 5 分钟窗口限制）。 */
export function cancelSendText(): string {
  return tr("取消发送");
}

/** 会话行里排队中的一条：离线时说的是「等他上线」，别谎称在传。 */
export function queuedRowText(): string {
  return tr("待发送（等他上线）");
}

/** 传输行里排队中的文件（`/transfers` 的 `waiting`）。 */
export function waitingTransferText(): string {
  return tr("等他上线");
}
