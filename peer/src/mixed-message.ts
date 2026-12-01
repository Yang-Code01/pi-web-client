/** 每条混合消息的附件原始字节总量上限；文字不计入。 */
export const MAX_MIXED_ATTACHMENT_BYTES = 10 * 1024 ** 3;

/**
 * 校验一条混合消息里所有附件的原始字节大小，并返回合计。
 * 先对单项做安全整数校验，再在累加时短路，避免超大总量发生精度溢出。
 */
export function validateMixedAttachmentSizes(sizes: readonly number[]): number {
  let total = 0;
  for (const size of sizes) {
    if (!Number.isSafeInteger(size) || size < 0) throw new Error("附件大小无效");
    if (size > MAX_MIXED_ATTACHMENT_BYTES - total) throw new Error("附件总大小不能超过 10 GB");
    total += size;
  }
  return total;
}
