/**
 * 「发不出去 / 排队中」的那些判断，从 `messages.ts` 里搬出来（#882 / D521）。
 *
 * 一次搬四样，都是这次离线补投要动的地方，留在 1300 行的 `messages.ts` 里会继续顶体积棘轮
 * （D498）：
 *
 * - `queueTargets()`：1:1 的排队目标（离线也返回一条，地址留空）；
 * - `knownUnsupported()`：在线且明确不支持编辑 → 不发、不排队；
 * - `pendingShotIds()`：记录包里「还没到的截图」的条目 id（投递前要据此挡一下）；
 * - `createDelivery()`：outbox 的投递器本体（含旧版本混合消息的降级）。
 */
import { PROTO } from "./config.ts";
import { why } from "./errors.ts";
import { snapshot, type Group } from "./groups.ts";
import type { Entry } from "./history.ts";
import { MIXED_CAPABILITY } from "./mixed-message.ts";
import type { Queued, Verdict } from "./outbox.ts";

/** 要投给谁：`addr` 为空表示「对方现在不在线，等他上线由 outbox 的 locate 补上」。 */
export interface Target {
  peerId: string;
  addr: string;
  port: number;
}

/** 只看在线表里那两样东西：地址与能力声明。 */
export interface PeerLook {
  addr: string;
  port: number;
  capabilities: string[];
}

export interface OfflineCtx {
  discovery: { byId(nodeId: string): PeerLook | null };
  /** 群会话快照：群消息要带上名册，对方才知道这条落在哪个群。 */
  group(threadId: string): Group | null;
  /** 这些附件对这个收件人还没就绪（混合附件与记录包截图共用同一条补投队列）。 */
  attachmentPending(peerId: string, fileIds: string[]): boolean;
}

/**
 * 1:1 的排队目标：**对方离线不离线都返回一条**，离线时地址留空 —— 等他重新出现在在线表里，
 * `Outbox.locate()` 会把地址补上（#882 / D521）。群直接交给调用方的逐成员逻辑。
 */
export function queueTargets(
  discovery: OfflineCtx["discovery"],
  groupTargets: (threadId: string) => Target[],
  threadId: string,
  isGroup: boolean,
): Target[] {
  if (isGroup) return groupTargets(threadId);
  const peer = discovery.byId(threadId);
  return [{ peerId: threadId, addr: peer?.addr ?? "", port: peer?.port ?? 0 }];
}

/** 这个人在线、而且明确声明了「不支持编辑」：那就不发，也别排队（旧版本会把 edit 当 unknown 丢掉）。 */
export function knownUnsupported(discovery: OfflineCtx["discovery"], nodeId: string): boolean {
  const live = discovery.byId(nodeId);
  if (!live) return false;
  return !live.capabilities.includes("edit-message-v1");
}

/** 记录包里那些「要等附件补投」的截图条目 id（老帧没有 entryId → 空）。 */
export function pendingShotIds(entry: Entry | undefined): string[] {
  return (entry?.note?.shots ?? []).flatMap((shot) => (shot.entryId ? [shot.entryId] : []));
}

/**
 * 这条消息引用的附件还在这台机器上排队：混合消息的附件片段、记录包的截图条目 id。
 * 图没到就先别投正文，否则对方会收到一条缺图的一体卡 / 记录卡。
 */
function attachmentsPending(ctx: OfflineCtx, item: Queued): boolean {
  if (item.kind !== "mixed" && item.kind !== "note") return false;
  const ids =
    item.kind === "mixed"
      ? ((item.payload as Entry)?.parts ?? []).flatMap((part) => (part.kind === "file" ? [part.fileId] : []))
      : pendingShotIds(item.payload as Entry);
  return ctx.attachmentPending(item.peerId, ids);
}

/** outbox 的投递器：一次 HTTP POST，4xx 里带 `retryable` 决定「等 7 天」还是「立刻红」。 */
export function createDelivery(ctx: OfflineCtx): (item: Queued) => Promise<Verdict> {
  /** 这个收件人要不要收降级文字：在线表里看得到他且没声明混合能力。离线时不知道版本，照发 mixed。 */
  const legacyMixedTarget = (peerId: string, group: boolean): boolean => {
    const live = ctx.discovery.byId(peerId);
    if (group) return !live?.capabilities.includes(MIXED_CAPABILITY);
    if (!live) return false;
    return !live.capabilities.includes(MIXED_CAPABILITY);
  };

  /** 对方不认识 `kind:"mixed"`：退成一条带升级提示的纯文字（附件仍按文件单独到达）。 */
  const deliverLegacyMixed = async (item: Queued, group: Group | null): Promise<Verdict> => {
    const message = item.payload as Entry;
    const text = Array.isArray(message.parts)
      ? message.parts.flatMap((part) => (part.kind === "text" ? [part.text] : [])).join("\n")
      : "";
    const fallback = {
      ...message,
      id: `${message.id}:legacy-text`,
      kind: "text",
      text: `此消息含有序混合内容，建议升级内网通以获得完整显示。${text ? `\n\n${text}` : ""}`,
    };
    try {
      const res = await fetch(`http://${item.addr}:${item.port}/peer/inbox`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          proto: PROTO,
          kind: "text",
          message: fallback,
          ...(group ? { group: snapshot(group) } : {}),
        }),
        signal: AbortSignal.timeout(4000),
      });
      const reply = (await res.json().catch(() => ({}))) as { error?: string; retryable?: boolean };
      if (res.ok) return { ok: true };
      return { ok: false, retryable: reply.retryable !== false, error: reply.error ?? `HTTP ${res.status}` };
    } catch (err) {
      return { ok: false, retryable: true, error: why(err) };
    }
  };

  return async function deliver(item: Queued): Promise<Verdict> {
    // 对方不在线：入队时没有地址，等他上线（`locate` 补上地址）再投。
    if (!item.addr || !item.port) return { ok: false, retryable: true, error: "对方不在线" };
    // 控制消息也要看能力：离线时不知道对方版本，等他上线才发现是旧版本，就别一直重试（#882 / D521）。
    if (item.kind === "edit" && knownUnsupported(ctx.discovery, item.peerId)) {
      return { ok: false, retryable: false, error: "对方版本不支持编辑" };
    }
    try {
      const group = item.thread ? ctx.group(item.thread) : null;
      if (attachmentsPending(ctx, item)) return { ok: false, retryable: true, error: "附件仍在补投" };
      if (item.kind === "mixed" && legacyMixedTarget(item.peerId, Boolean(group))) {
        return deliverLegacyMixed(item, group);
      }
      const extra = group ? { group: snapshot(group) } : {};
      // text / mixed 带整条消息，其余是控制消息体。
      const carriesMessage = item.kind === "text" || item.kind === "mixed";
      const body = carriesMessage
        ? { proto: PROTO, kind: item.kind, message: item.payload, ...extra }
        : { proto: PROTO, kind: item.kind, control: item.payload, ...extra };
      const res = await fetch(`http://${item.addr}:${item.port}/peer/inbox`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(4000),
      });
      const reply = (await res.json().catch(() => ({}))) as { error?: string; retryable?: boolean };
      if (res.ok) return { ok: true };
      return { ok: false, retryable: reply.retryable !== false, error: reply.error ?? `HTTP ${res.status}` };
    } catch (err) {
      // 连不上（对端关了 / 换了 IP）先当可重试：7 天内他再上线还能补到。
      return { ok: false, retryable: true, error: why(err) };
    }
  };
}

/**
 * 发带附件的混合消息之前的预检（`/send/mixed` 与 `/upload?mixed=true` 都用它）。
 *
 * 离线时根本拿不到对方的能力声明：先排队，投递那一刻再判 —— 旧版本会在
 * `legacyMixedTarget()` 那一步降级成纯文字 + 文件（#882 / D521）。
 */
export function assertMixedSupport(discovery: OfflineCtx["discovery"], peerId: string): void {
  const peer = discovery.byId(peerId);
  if (!peer) return;
  if (!peer.capabilities.includes(MIXED_CAPABILITY)) {
    throw new Error("对方尚不支持混合消息；升级后可发送（消息和附件已保留）");
  }
}

/** 群消息：某个成员队列满了只跳过他那一条，不拖住其它成员（返回 false = 别排给他）。 */
export function roomForMember(
  outbox: { assertRoom(peerId: string): void },
  peerId: string,
  log: (msg: string) => void,
): boolean {
  try {
    outbox.assertRoom(peerId);
    return true;
  } catch {
    log(`待发送队列满了：这条没排给 ${peerId.slice(0, 8)}`);
    return false;
  }
}
