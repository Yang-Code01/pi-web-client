/**
 * 传输那一行的纯函数（体积、百分比、速率、排队中的说法）。从 `main.ts` 搬出来（D498 行数棘轮）。
 *
 * 页面只把这些当「一段数据怎么画成一行字」，不碰 DOM；`/transfers` 每 1.2 秒给一次原始字节，
 * 速率在这里自己采样求差（peer 没有速率字段）。
 */
import { tr } from "../i18n/index.ts";
import { waitingTransferText } from "./pending-state.ts";

export interface TransferLike {
  id: string;
  peerId: string;
  /** 群文件落在哪个群；1:1 没有。页面用 `thread ?? peerId` 认「这条该画在哪个会话」。 */
  thread?: string;
  direction: "out" | "in";
  name: string;
  size: number;
  bytes: number;
  status: "sending" | "receiving" | "done" | "failed";
  error?: string;
  /** 还没送出去、在等对方上线（#882 / D521）：`status` 仍是 sending。 */
  waiting?: boolean;
  at: number;
}

export function sizeOf(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let n = bytes;
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n >= 100 || i === 0 ? Math.round(n) : n.toFixed(1)} ${units[i]}`;
}

export function percentOf(t: TransferLike): number {
  return t.size ? Math.min(100, Math.round((t.bytes / t.size) * 100)) : 100;
}

/** 正在传的一条（还没定性的那种）。 */
export function inFlight(t: TransferLike): boolean {
  return t.status === "sending" || t.status === "receiving";
}

/**
 * 这一次开页面期间「我发出去过 / 亲眼看着它开始传」的那些传输 id。
 *
 * 为什么要有它：传完了历史里会有真卡片顶掉占位；**传失败的永远不会**，直接撤掉只会让人觉得
 * 「刚才那个文件呢」。所以失败的留一张红卡在最后，但只留这一批 id —— `/transfers` 会把失败
 * 记录留到 peer 重启（最多 20 条），不设这个闸，隔天打开会话尾巴上就是一串昨天半夜的红卡。
 *
 * 记账有两个入口：轮询里看到还在传（收别人的那次），以及**自己刚按了「发送」并拿到 id**
 * （`sendStaged()`）—— 后者不能省：像「发给已离线的 1:1 联系人」「只读更新组」「不在名册」
 * 这类失败在 `Files.run()` 开头就抛，状态从 sending 直接跳到 failed，1.2 秒一轮的轮询一次都
 * 看不到它 sending，只靠轮询记账的话对话里既没有占位也没有红卡，人就彻底不知道没发出去。
 */
export const seenInFlight = new Set<string>();

/**
 * 这个会话里正在传（或传失败了）的东西，按开始时间排。
 *
 * 为什么要它：peer 只在整份文件传完、核完哈希之后才往历史里写卡片（`Files.run()` 的最后一件事），
 * 所以传输期间对话流里一条都没有 —— 用户 2026-11-30 报「发送大文件没有进度提示，发图片、视频时
 * 不知道当前进度」。`/transfers` 本来每 1.2 秒就在手上，补进消息流就够，不用动协议。
 *
 * 认会话靠 `thread ?? peerId`：1:1 两个方向都是对方的 nodeId，群文件发出去时 peerId 就是群 id，
 * 收进来时 peerId 是发件人、另有 `thread` 指回群（见 peer/src/files.ts 的 `Transfer.thread`）。
 */
export function liveTransfers<T extends TransferLike>(transfers: readonly T[], threadId: string): T[] {
  if (!threadId) return [];
  return transfers
    .filter(
      (t) =>
        t.status !== "done" && (t.status !== "failed" || seenInFlight.has(t.id)) && (t.thread ?? t.peerId) === threadId,
    )
    .sort((a, b) => a.at - b.at);
}

/** 「发送中 42%」那种一行字（气泡里与左栏会话行共用）。 */
export function sendingWord(t: TransferLike): string {
  const p1 = String(percentOf(t));
  // 在补投队列里等着（#882 / D521）：不是 0% 的「发送中」，是「等他上线」。
  if (t.waiting && t.status === "sending") return waitingTransferText();
  if (t.status === "failed") return t.direction === "out" ? tr("发送失败") : tr("接收失败");
  return t.direction === "out" ? tr("发送中 {p1}%", { p1 }) : tr("接收中 {p1}%", { p1 });
}

function speed(bytes: number): string {
  return `${sizeOf(bytes)}/s`;
}

/**
 * 传输速率：`/transfers` 只给累计字节和状态，没有速率字段，所以自己采样求差。
 * 每渲染一次更新一次样本（1.2 秒一轮），样本太旧（换了状态 / 停了很久）就报 `—`。
 */
const rateSamples = new Map<string, { bytes: number; at: number }>();

export function speedOf(t: TransferLike): string {
  const now = Date.now();
  const running = t.status === "sending" || t.status === "receiving";
  const prev = rateSamples.get(t.id);
  rateSamples.set(t.id, { bytes: t.bytes, at: now });
  if (!running) return "";
  if (!prev || now - prev.at < 200 || now - prev.at > 10_000) return "—";
  const perSec = Math.max(0, (t.bytes - prev.bytes) / ((now - prev.at) / 1000));
  return perSec < 1 ? "—" : speed(perSec);
}
