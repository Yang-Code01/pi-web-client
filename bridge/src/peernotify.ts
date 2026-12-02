import type { IncomingMessage, ServerResponse } from "node:http";
import type { Notifier } from "./notify.ts";
import type { PeerThread } from "./peer.ts";

/**
 * 内网通新消息的系统通知：**一条消息只该弹一次**（D499）。
 *
 * 之前三条路各弹各的 —— 主页面 `pollPeer`、`/peer` 单开页、桥的 Web Push —— 互相不知道
 * 对方弹过；两个浏览器 origin（`127.0.0.1` 与 `localhost`）开着同一份桥时，同一条消息就
 * 弹两遍（用户截图里的「提醒多次」）。桥是唯一看得见所有页面的地方，所以由它当**认领点**：
 * 谁先认领谁弹，其余的静默。
 *
 * 认领的粒度是**会话**，不是消息：三条消息连着一起来，要看到的是「小张（3 条未读）」，
 * 不是三张叠起来的卡片。30 秒窗口内的第二次认领直接失败。
 */
const CLAIM_WINDOW_MS = 30_000;
const FORGET_MS = 10 * 60_000;

export class PeerNotifyClaims {
  private readonly at = new Map<string, number>();
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /** 这次能不能弹：窗口内已经有人弹过就 `false`（不区分是哪个页面 / 桥自己认领的）。 */
  claim(thread: string): boolean {
    const now = this.now();
    for (const [key, stamp] of this.at) if (now - stamp > FORGET_MS) this.at.delete(key);
    const last = this.at.get(thread);
    if (last !== undefined && now - last < CLAIM_WINDOW_MS) return false;
    this.at.set(thread, now);
    return true;
  }
}

/** 通知的标题 / 正文：未读数进标题（`>1` 才带），正文取最新那条。 */
export function peerNotifyText(thread: PeerThread): { title: string; body: string } {
  const unread = Number(thread.unread) || 0;
  const title = unread > 1 ? `内网通 · ${thread.nickname}（${unread} 条未读）` : `内网通 · ${thread.nickname}`;
  const last = thread.last;
  let body = "发来一条新消息";
  if (last?.text) body = last.text.replace(/\s+/g, " ").trim().slice(0, 140);
  else if (last?.file) body = `[文件] ${last.file.name}`;
  return { title, body };
}

/**
 * 把「内网通新消息 → 桌面通知」接到桥的 notifier 上。
 *
 * 没有任何送达渠道（Web Push 订阅与微信都不可用）时**不认领**：认了也没人能弹，反而
 * 会把页面那条也挡掉。
 * 返回认领点，`/api/peer/notify-claim` 与页面共用同一份。
 */
export function watchPeerNotify(opts: {
  peer: { onNew(fn: (thread: PeerThread) => void): void };
  notifier: Notifier;
  shouldNotify: () => boolean;
  link: () => string;
}): PeerNotifyClaims {
  const claims = new PeerNotifyClaims();
  opts.peer.onNew((thread) => {
    if (!opts.shouldNotify()) return;
    // 桥这边得有**至少一条**送达渠道才认领：Web Push 订阅或微信。只看订阅数会把只配了
    // 微信的人从这次改动起变成「永远收不到」（评审 #847）。认领了却弹不出来的话，还会
    // 把页面那条也一起挡掉。
    if (opts.notifier.subscriptionCount() === 0 && !opts.notifier.wechatReady) return;
    if (!claims.claim(thread.nodeId)) return;
    const { title, body } = peerNotifyText(thread);
    // tag 带上会话：同一会话的重复推送在每个 origin 内按 tag 折叠（跨 origin 的订阅是各自
    // 独立的 Web Push 端点，桥这边分不出「同一台机器的两个 origin」与「两台设备」）。
    void opts.notifier.notify(title, body, opts.link(), false, { tag: `peer-${thread.nodeId}` });
  });
  return claims;
}

/**
 * `POST /api/peer/notify-claim`：页面弹通知之前来这里占坑。
 *
 * body: `{thread}`；回 `{ok, claimed}`。1:1 与群的会话 id 都是 `thread.nodeId`，两边口径一致。
 */
export async function claimRoute(
  req: IncomingMessage,
  res: ServerResponse,
  claims: PeerNotifyClaims,
  deps: {
    readBody: (req: IncomingMessage) => Promise<unknown>;
    json: (res: ServerResponse, status: number, body: unknown) => void;
  },
): Promise<void> {
  const body = (await deps.readBody(req).catch(() => ({}))) as { thread?: unknown } | null;
  const thread = typeof body?.thread === "string" ? body.thread : "";
  if (!thread) return deps.json(res, 400, { error: "缺 thread" });
  deps.json(res, 200, { ok: true, claimed: claims.claim(thread) });
}
