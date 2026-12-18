/**
 * D603：任务栏图标上的待答数字（App Badge）+ 标题数字前缀 `(n) `。
 *
 * 数字口径在 `pending.ts` 的 `pendingTotal()`：全部会话的待回答问卷 + 待确认审批，每份 / 每张各算
 * 1 件；不含非阻塞通知，静音会话照样算（与顶栏提醒中心角标不是同一个数）。
 *
 * 两条显示通道：
 * - 标题：`window-title.ts` 的 `documentTitle()` 前面加 `(n) `，所有浏览器都看得到（标签页、任务栏
 *   窗口标题 / 悬停缩略图、Alt+Tab）。0 件时完全还原。
 * - App Badge：`navigator.setAppBadge(n)`（0 件时 `clearAppBadge()`），只有把页面「安装为应用」
 *   （PWA 窗口）后任务栏图标上才显示数字；普通浏览器标签页看不到，也不报错。不支持的浏览器
 *   （Firefox 等）/ 非安全上下文 / 调用失败一律安静跳过；同一数值不重复调系统接口。
 */
import { localPending, pendingTotal } from "./pending.ts";
import type { SessionState } from "./types.ts";
import { documentTitle, windowTitlePrefix } from "./window-title.ts";

export interface BadgeNav {
  setAppBadge?: (count?: number) => Promise<void>;
  clearAppBadge?: () => Promise<void>;
}

/**
 * 同步数字所需的那几项 App 状态。App 里都是 private 字段，调用处用
 * `this as unknown as TaskbarBadgeHost`（与 `frameView()` 同一种做法，运行期字段都在）。
 */
export interface TaskbarBadgeHost {
  sessions: SessionState[];
  currentId: string | null;
  approvals: readonly unknown[];
  asks: readonly unknown[];
  pendingFresh: boolean;
  ext: { title: string | null };
}

function defaultNav(): BadgeNav | null {
  try {
    return typeof navigator !== "undefined" ? navigator : null;
  } catch {
    return null;
  }
}

/** App Badge 的写入方：同一数值不重复调，0 件清掉角标。 */
export class AppBadgeWriter {
  private last: number | null = null;
  private readonly nav: BadgeNav | null;

  constructor(nav: BadgeNav | null = defaultNav()) {
    this.nav = nav;
  }

  set(count: number): void {
    const n = Math.max(0, Math.trunc(Number(count) || 0));
    if (this.last === n) return;
    const nav = this.nav;
    if (!nav) {
      this.last = n;
      return;
    }
    try {
      const call =
        n > 0
          ? nav.setAppBadge?.(n)
          : nav.clearAppBadge
            ? nav.clearAppBadge()
            : nav.setAppBadge
              ? nav.setAppBadge(0)
              : undefined;
      if (call && typeof call.catch === "function") void call.catch(() => undefined);
    } catch {
      /* 不支持 / 被拒 / 非安全上下文：安静跳过 */
    }
    this.last = n;
  }
}

const badgeWriter = new AppBadgeWriter();

function pendingCount(host: TaskbarBadgeHost): number {
  return pendingTotal(host.sessions, host.currentId, localPending(host.approvals, host.asks), host.pendingFresh);
}

function paintTitle(host: TaskbarBadgeHost, count: number): void {
  const next = documentTitle(host.currentId ? host.ext.title : null, windowTitlePrefix(), count);
  if (document.title !== next) document.title = next;
}

/** 标题唯一出口：D360 的 `documentTitle()` + D603 的 `(n) ` 前缀；供 `fillExt()` 调。 */
export function paintTaskbarTitle(host: TaskbarBadgeHost): void {
  paintTitle(host, pendingCount(host));
}

/** 待答件数变了 / 换会话 / 起会话：同步任务栏图标数字与标题前缀。 */
export function syncTaskbarBadge(host: TaskbarBadgeHost): void {
  const n = pendingCount(host);
  badgeWriter.set(n);
  paintTitle(host, n);
}
