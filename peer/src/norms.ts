/**
 * 收信时那几个「规格化一小段外来输入」的纯函数。
 *
 * 从 `messages.ts` 搬出来的（D498 行数棘轮）：它们不碰任何状态，`accept*` 与发送侧共用；
 * 留在一个 1200 行的类里只会让编辑协议没地方写。
 */

/** 回应用的表情：一小段字（一个 emoji 可能由好几个码点拼成），不许空、不许长。 */
export function normEmoji(raw: unknown): string {
  const s = typeof raw === "string" ? raw.trim() : "";
  if (!s || s.length > 16 || /[\s<>]/.test(s)) return "";
  return s;
}

/** 消息的「重要 / 紧急」标记（Teams 的传递选项）；别的值一律当普通。 */
export function normPriority(raw: unknown): "important" | "urgent" | undefined {
  return raw === "important" || raw === "urgent" ? raw : undefined;
}

/** 话题（群里「回复这条话题」）：值是话题第一条消息的 id。 */
export function normTopic(raw: unknown): string | undefined {
  return typeof raw === "string" && /^[\w-]{8,80}$/.test(raw) ? raw : undefined;
}
