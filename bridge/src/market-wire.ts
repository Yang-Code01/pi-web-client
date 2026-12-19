/**
 * 局域网市场 · 协议层的两个纯工具：无字节条目的规范摘要与 publish/mirror 帧。
 * 由 market-lan.ts 与 market-git-catalog.ts 共用，避免两处各写一份。
 */
import crypto from "node:crypto";

/** 无字节条目（source-ref / config-fragment / git）的 sha256：规范 manifest JSON 去掉 sha256 字段。 */
export function recordDigest(rec: unknown): string {
  const { sha256: _ignored, ...rest } = rec as Record<string, unknown>;
  return crypto.createHash("sha256").update(JSON.stringify(rest), "utf8").digest("hex");
}

/** POST /market/publish 帧：uint32BE manifestLen + manifestJson + zipBytes（git 条目 zip 为空）。 */
export function frameOf(manifest: unknown, zip: Buffer<ArrayBufferLike> = Buffer.alloc(0)): Buffer<ArrayBufferLike> {
  const json = Buffer.from(JSON.stringify(manifest), "utf8");
  const head = Buffer.alloc(4);
  head.writeUInt32BE(json.length, 0);
  return Buffer.concat([head, json, zip]);
}
