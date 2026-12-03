import { tr } from "../i18n/index.ts";

/**
 * 内网通新消息的系统通知（D499）：**认领 + 弹一条**，两个页面共用。
 *
 * 主页面（`peer/peer-watch.ts` 的 `PeerWatch`）和 `/peer` 单开页各有一份轮询，从前各弹一条 —— 两个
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

/** 「我刚把未读打到已读」的喊话（`peer-read`）：内网通页面 → 外层主页面。 */
const PEER_READ = "peer-read";

/**
 * 打完水位之后喊一声外层主页面，让顶栏那颗徽标当场重算。
 *
 * 未读是**服务端**算的（`threads.json` 的水位），主页面自己只按 12 秒一轮去问，所以从前
 * 「看完关掉弹层」之后徽标还挂着旧数字，要等下一轮才掉（实测最多差 12 秒）。这一声把那段
 * 等去掉：只在 `POST /api/peer/read` 成功之后喊，主页面收到就重取一次。单开页（`/peer`）
 * 没有外层，直接不喊。
 */
export function reportPeerRead(): void {
  if (window.parent === window) return;
  try {
    window.parent.postMessage({ type: PEER_READ }, window.location.origin);
  } catch {
    /* 跨域 / 已经卸载：主页面还有 12 秒一轮的轮询兜底 */
  }
}

/** 内网通那一扇 iframe 的类名（`app.ts` 的 `openPeerSheet()` 建它时写的）。 */
const PEER_FRAME = "peer-frame";

/**
 * 主页面这一侧：收到内网通页面的「已读」喊话就调 `fn`。
 *
 * 只认**内网通那一扇 iframe**，不只验同源：同源页面 / 同源 iframe 本来就能自己 fetch（所以这条
 * 不是权限边界），但同源不等于同一个意思 —— 预览里那些同源 iframe 随手 `postMessage` 一下，就能把
 * 主页面的未读轮询从 12 秒一轮催成 120ms 一轮（约 100 倍请求量）。挡的就是这一下。
 */
export function watchPeerRead(fn: () => void): void {
  window.addEventListener("message", (ev: MessageEvent) => {
    if (ev.origin !== window.location.origin) return;
    if ((ev.data as { type?: string } | null)?.type !== PEER_READ) return;
    if (!fromPeerFrame(ev.source)) return;
    fn();
  });
}

/** `ev.source` 是不是内网通那扇 iframe（跨域取不到 `frameElement` 的，一律不算）。 */
function fromPeerFrame(source: MessageEventSource | null): boolean {
  try {
    const frame = (source as Window | null)?.frameElement;
    return frame instanceof HTMLIFrameElement && frame.classList.contains(PEER_FRAME);
  } catch {
    return false;
  }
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
