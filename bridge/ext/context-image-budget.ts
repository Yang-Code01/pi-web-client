/**
 * 上下文图片体积守卫（`context` 事件）：发给模型前若会话序列化体积超过预算，
 * 从最旧的 `image` 块开始替换为短文本占位，保留最新图片且不改会话落盘记录。
 *
 * 根因：上游网关（如 copilot-api / Anthropic）对单次 HTTP 请求体有 5 MiB 硬上限，
 * 而 pi 的 compaction 按 token 数估切点（每张图只折算固定 token，不计字节数），
 * 导致多张大图（单张 2+ MiB）留在保留区里触发 413 → 无效压缩 → 再次 413 死循环。
 *
 * 纪律：
 * - 无图片或未超限时返回 undefined（不复制不改动），保证 prompt cache 前缀命中；
 * - 任何异常 fail-open，绝不阻断正常请求；
 * - stdout 属于 RPC 协议：日志只能走 console.error。
 */

/** 默认会话消息体预算：4 MiB（为 system prompt、tool 声明与 HTTP JSON 封装留出 ~1 MiB 余量）。 */
export const DEFAULT_MAX_CONTEXT_BYTES = 4 * 1024 * 1024;

export interface PruneResult {
  messages: unknown[];
  pruned: number;
  beforeBytes: number;
  afterBytes: number;
}

interface ImageRef {
  msgIdx: number;
  blockIdx: number;
  mimeType: string;
  base64Bytes: number;
}

interface ContextEventLike {
  messages?: readonly unknown[];
}

interface ExtensionPiLike {
  on(
    event: "context",
    handler: (event: ContextEventLike | null | undefined) => { messages: unknown[] } | undefined,
  ): void;
  on(event: "session_start", handler: () => void): void;
}

/** 解析 `PI_WEB_CONTEXT_MAX_BYTES`；设为 `"0"` 表示关闭守卫。 */
export function resolveMaxContextBytes(env: Record<string, string | undefined> = process.env): number {
  const raw = env.PI_WEB_CONTEXT_MAX_BYTES?.trim();
  if (!raw) return DEFAULT_MAX_CONTEXT_BYTES;
  if (raw === "0") return 0;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return DEFAULT_MAX_CONTEXT_BYTES;
  return Math.floor(n);
}

function isImageBlock(block: unknown): block is { type: "image"; data?: string; mimeType?: string } {
  return Boolean(block && typeof block === "object" && (block as { type?: unknown }).type === "image");
}

function collectImages(messages: readonly unknown[]): ImageRef[] {
  const refs: ImageRef[] = [];
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (!msg || typeof msg !== "object") continue;
    const content = (msg as { content?: unknown }).content;
    if (!Array.isArray(content)) continue;
    const blocks = content as readonly unknown[];
    for (let j = 0; j < blocks.length; j++) {
      const block = blocks[j];
      if (!isImageBlock(block)) continue;
      const data = typeof block.data === "string" ? block.data : "";
      const mimeType = typeof block.mimeType === "string" && block.mimeType ? block.mimeType : "image";
      refs.push({
        msgIdx: i,
        blockIdx: j,
        mimeType,
        base64Bytes: Buffer.byteLength(data, "utf8"),
      });
    }
  }
  return refs;
}

function placeholderFor(ref: ImageRef): { type: "text"; text: string } {
  const kb = Math.max(1, Math.round((ref.base64Bytes * 0.75) / 1024));
  return {
    type: "text",
    text: `[已省略较早的图片（${ref.mimeType}，约 ${kb} KB）以控制请求体积上限、避免 413 超限；如需重新查看请再次 read 原文件]`,
  };
}

/**
 * 若 `messages` 含图片且序列化字节数超过 `maxBytes`，按时间从旧到新将图片块替换为文本占位，
 * 返回新数组（不修改入参）；无需裁剪时返回 `null`。
 */
export function pruneContextImages(
  messages: readonly unknown[],
  maxBytes: number = DEFAULT_MAX_CONTEXT_BYTES,
): PruneResult | null {
  if (maxBytes <= 0 || !Array.isArray(messages) || messages.length === 0) return null;
  const images = collectImages(messages);
  if (images.length === 0) return null;

  const beforeBytes = Buffer.byteLength(JSON.stringify(messages), "utf8");
  if (beforeBytes <= maxBytes) return null;

  const toDrop = new Map<number, Map<number, ImageRef>>();
  let estimatedBytes = beforeBytes;
  let pruned = 0;

  for (const ref of images) {
    if (estimatedBytes <= maxBytes) break;
    let byBlock = toDrop.get(ref.msgIdx);
    if (!byBlock) {
      byBlock = new Map();
      toDrop.set(ref.msgIdx, byBlock);
    }
    byBlock.set(ref.blockIdx, ref);
    const placeholderBytes = Buffer.byteLength(JSON.stringify(placeholderFor(ref)), "utf8");
    estimatedBytes = Math.max(0, estimatedBytes - ref.base64Bytes + placeholderBytes);
    pruned += 1;
  }

  if (pruned === 0) return null;

  const nextMessages: unknown[] = messages.map((msg, idx): unknown => {
    const byBlock = toDrop.get(idx);
    if (!byBlock || !msg || typeof msg !== "object") return msg;
    const rec = msg as Record<string, unknown>;
    const content = rec.content;
    if (!Array.isArray(content)) return msg;
    const blocks = content as readonly unknown[];
    const nextContent: unknown[] = blocks.map((block, bIdx): unknown => {
      const ref = byBlock.get(bIdx);
      return ref ? placeholderFor(ref) : block;
    });
    return { ...rec, content: nextContent };
  });

  const afterBytes = Buffer.byteLength(JSON.stringify(nextMessages), "utf8");
  return { messages: nextMessages, pruned, beforeBytes, afterBytes };
}

export default function contextImageBudget(pi: ExtensionPiLike): void {
  pi.on("context", (event) => {
    try {
      const maxBytes = resolveMaxContextBytes();
      if (maxBytes <= 0 || !event?.messages) return undefined;
      const result = pruneContextImages(event.messages, maxBytes);
      if (!result) return undefined;
      const fmt = (n: number) => (n / (1024 * 1024)).toFixed(2);
      console.error(
        `[context-image-budget] pruned ${result.pruned} image(s) (${fmt(result.beforeBytes)}MiB -> ${fmt(result.afterBytes)}MiB, budget ${fmt(maxBytes)}MiB)`,
      );
      return { messages: result.messages };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[context-image-budget] skipped: ${msg}`);
      return undefined;
    }
  });
  pi.on("session_start", () => {
    console.error("[context-image-budget] active");
  });
}
