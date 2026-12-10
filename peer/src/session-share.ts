/**
 * 会话分享卡片的文字载荷（#994）。
 *
 * 卡片本身仍是一条 `kind:"text"` 的消息：旧 peer 不认识 `sessionShare` 时只落普通文字，
 * 随后的 JSONL 文件仍能下载 / `/import`。所以这里的校验只负责「值不值得画成卡片」，
 * 不参与消息是否送达的判定。
 */
export interface SessionSharePayload {
  v: 1;
  title: string;
  source: { cwd: string };
  stats: { messages: number; tools: number; bytes: number };
  file: { entryId: string; name: string; size: number; sha256: string };
  createdAt: number;
}

export const SESSION_SHARE_LIMITS = {
  title: 200,
  cwd: 1024,
  fileName: 200,
  entryId: 200,
  bytes: 8 * 1024,
} as const;

function text(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const out = value.trim();
  return out.length > 0 && out.length <= max ? out : null;
}

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function object(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function tooLarge(value: unknown): boolean {
  return Buffer.byteLength(JSON.stringify(value), "utf8") > SESSION_SHARE_LIMITS.bytes;
}

function readSource(raw: unknown): SessionSharePayload["source"] | null {
  const it = object(raw);
  if (!it) return null;
  const cwd = text(it.cwd, SESSION_SHARE_LIMITS.cwd);
  return cwd ? { cwd } : null;
}

function readStats(raw: unknown): SessionSharePayload["stats"] | null {
  const it = object(raw);
  if (!it) return null;
  const messages = count(it.messages);
  const tools = count(it.tools);
  const bytes = count(it.bytes);
  return messages === null || tools === null || bytes === null ? null : { messages, tools, bytes };
}

function readFile(raw: unknown): SessionSharePayload["file"] | null {
  const it = object(raw);
  if (!it) return null;
  const entryId = text(it.entryId, SESSION_SHARE_LIMITS.entryId);
  const name = text(it.name, SESSION_SHARE_LIMITS.fileName);
  const size = count(it.size);
  const sha256 = typeof it.sha256 === "string" ? it.sha256.trim().toLowerCase() : "";
  if (!entryId || !name || size === null || !/^[a-f0-9]{64}$/.test(sha256)) return null;
  return { entryId, name, size, sha256 };
}

/**
 * 只认协议认识的字段；多出来的字段直接丢掉（旧 / 新客户端都可能夹带），
 * 归一化后的 JSON 超过 8 KB 也拒绝 —— 文字通道的上限不能被一个卡片撑破。
 */
export function normalizeSessionShare(raw: unknown): SessionSharePayload | null {
  const it = object(raw);
  if (!it) return null;
  if (it.v !== 1 || tooLarge(it)) return null;
  const title = text(it.title, SESSION_SHARE_LIMITS.title);
  const source = readSource(it.source);
  const stats = readStats(it.stats);
  const file = readFile(it.file);
  const createdAt = count(it.createdAt);
  if (!title || !source || !stats || !file || createdAt === null || createdAt <= 0) return null;
  const out: SessionSharePayload = { v: 1, title, source, stats, file, createdAt };
  return tooLarge(out) ? null : out;
}
