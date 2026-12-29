import type { Queued } from "./outbox.ts";

/**
 * 同一个人的队列是串行的：队头投不进去，后面的连一次都没试过（`tries` 恒为 0），页面就只能
 * 一直画「发送中…」。所以排在后面的那几条借队头的次数和原因。
 *
 * 队头要从**整条队列**里找：它可能属于另一个会话（真事：卡在更新群的一条建群通知后面，
 * 1:1 里的消息看不出任何原因）。只给页面看的副本，不改队列本身的退避。
 */
export function inheritStall(all: readonly Queued[], mine: Queued[]): Queued[] {
  const heads = new Map<string, Queued>();
  for (const item of all) if (!heads.has(item.peerId)) heads.set(item.peerId, item);
  return mine.map((item) => {
    const head = heads.get(item.peerId);
    if (!head || head === item || !head.tries) return item;
    return { ...item, tries: head.tries, lastError: head.lastError };
  });
}
