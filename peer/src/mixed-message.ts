import type { MixedPart, ReplyRef } from "./history.ts";

/** 每条混合消息的附件原始字节总量上限；文字不计入。 */
export const MAX_MIXED_ATTACHMENT_BYTES = 10 * 1024 ** 3;

/** announce / hello 里声明「能收混合消息」的能力名。协议升级时只改这一处。 */
export const MIXED_CAPABILITY = "mixed-message-v1";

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

/**
 * 把外来的片段数组按白名单重建：只留认识的字段、类型不对的可选字段直接丢掉。
 * 本机发送与对端来信共用，否则对端塞进来的额外字段会原样进历史、下发给页面。
 * 形状不对返回 null，由调用方决定报什么错。
 */
export function normalizeMixedParts(raw: unknown): MixedPart[] | null {
  if (!Array.isArray(raw) || raw.length < 2) return null;
  const parts: MixedPart[] = [];
  for (const part of raw) {
    if (!part || typeof part !== "object") return null;
    const value = part as Record<string, unknown>;
    if (value.kind === "text") {
      if (typeof value.text !== "string" || !value.text.trim()) return null;
      parts.push({ kind: "text", text: value.text });
      continue;
    }
    if (
      value.kind !== "file" ||
      typeof value.fileId !== "string" ||
      !value.fileId ||
      !value.file ||
      typeof value.file !== "object"
    )
      return null;
    const file = value.file as Record<string, unknown>;
    if (typeof file.name !== "string" || typeof file.mime !== "string" || typeof file.size !== "number") return null;
    parts.push({
      kind: "file",
      fileId: value.fileId,
      file: {
        name: file.name,
        mime: file.mime,
        size: file.size,
        ...(typeof file.sha256 === "string" && /^[0-9a-f]{64}$/i.test(file.sha256) ? { sha256: file.sha256 } : {}),
        ...(isDimension(file.w) ? { w: file.w } : {}),
        ...(isDimension(file.h) ? { h: file.h } : {}),
      },
    });
  }
  return parts;
}

function isDimension(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

/** 引用：只留 id + 发送人 + 120 字摘录，和 `/send` 的口径一致。 */
export function normalizeReplyTo(raw: unknown): ReplyRef | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const value = raw as Record<string, unknown>;
  if (typeof value.id !== "string" || !value.id) return undefined;
  return { id: value.id, from: String(value.from ?? ""), excerpt: String(value.excerpt ?? "").slice(0, 120) };
}
