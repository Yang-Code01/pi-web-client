import { tr } from "../i18n/index.ts";

/**
 * 内网通新消息的系统通知（D5xx）：**认领 + 弹一条**，两个页面共用。
 *
 * 主页面（`app.ts` 的 `pollPeer`）和 `/peer` 单开页各有一份轮询，从前各弹一条 —— 两个
 * origin（`127.0.0.1` 与 `localhost`）都开着页面时，同一条消息就弹两遍。现在弹之前先到桥
 * 上认领：先到的弹，其余静默（`bridge/src/peernotify.ts`）。认领失败（旧桥 / 断网）时
 * 一律放行：宁可多弹一条，也别一条都不弹。
 */
export async function claimPeerNotify(thread: string): Promise<boolean> {
  try {
    const res = await fetch("/api/peer/notify-claim", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ thread }),
    });
    if (!res.ok) return true;
    const data = (await res.json().catch(() => ({}))) as { claimed?: boolean };
    return data.claimed !== false;
  } catch {
    return true;
  }
}

/** 标题：未读数大于 1 时带进括号（一条就不啰嗦）。 */
export function peerNotifyTitle(nickname: string, unread: number): string {
  return unread > 1
    ? tr("内网通 · {p1}（{p2} 条未读）", { p1: nickname, p2: String(unread) })
    : tr("内网通 · {p1}", { p1: nickname });
}

/**
 * 弹一条：`tag` 用**会话**而不是消息 id —— 同一会话连着来三条，Windows 上只留一张卡片、
 * 后来那条替换前面的（与「一条只弹一次」配套，用户要的就是这个）。
 */
export function showPeerNotification(opts: { thread: string; title: string; body: string; onClick: () => void }): void {
  try {
    // `renotify` 在浏览器里是标准字段，但这份 DOM 类型里还没声明：同一个 tag 再弹时要重新提醒。
    const options = {
      body: opts.body.slice(0, 120),
      tag: `peer-${opts.thread}`,
      renotify: true,
    } as NotificationOptions;
    const note = new Notification(opts.title, options);
    note.onclick = () => {
      window.focus();
      opts.onClick();
      note.close();
    };
  } catch {
    /* 不支持 / 权限被撤：不弹就是了 */
  }
}
