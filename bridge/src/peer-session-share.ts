/**
 * 会话分享（#994）的桥端数据形状：文字卡片上的 `sessionShare`、当前分支快照、
 * 接收端 fork。页面 / 主界面只调用 index.ts 的三个端点，协议校验集中在这里。
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { piModule } from "./pimods.ts";
import { readJsonChecked, statePath, writeJson } from "./paths.ts";
import { readAllEntries, type SessionEntry, type SessionHeader } from "./sessionfile.ts";
import { currentBranch } from "./items.ts";

export interface SessionSharePayload {
  v: 1;
  title: string;
  source: { cwd: string };
  stats: { messages: number; tools: number; bytes: number };
  file: { entryId: string; name: string; size: number; sha256: string };
  createdAt: number;
}

export interface ShareStats {
  messages: number;
  tools: number;
  bytes: number;
}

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

function readSource(raw: unknown): SessionSharePayload["source"] | null {
  const it = object(raw);
  if (!it) return null;
  const cwd = text(it.cwd, 1024);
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
  const entryId = text(it.entryId, 200);
  const name = text(it.name, 200);
  const size = count(it.size);
  const sha256 = typeof it.sha256 === "string" ? it.sha256.trim().toLowerCase() : "";
  if (!entryId || !name || size === null || !/^[a-f0-9]{64}$/.test(sha256)) return null;
  return { entryId, name, size, sha256 };
}

/** 收端只认协议认识的字段；版本 / 必要字段 / sha 形状不对就当没有卡片（退回普通文字）。 */
export function readSessionShare(raw: unknown): SessionSharePayload | null {
  const it = object(raw);
  if (it?.v !== 1) return null;
  const title = text(it.title, 200);
  const source = readSource(it.source);
  const stats = readStats(it.stats);
  const file = readFile(it.file);
  const createdAt = count(it.createdAt);
  if (!title || !source || !stats || !file || createdAt === null || createdAt <= 0) return null;
  return { v: 1, title, source, stats, file, createdAt };
}

/** 卡片正文的兜底：老客户端不认 `sessionShare` 时，至少读得懂这段话与下面的文件。 */
export function sessionShareFallback(title: string, stats: ShareStats): string {
  const size =
    stats.bytes >= 1024 * 1024
      ? `${(stats.bytes / 1024 / 1024).toFixed(1)} MB`
      : `${Math.max(1, Math.round(stats.bytes / 1024))} KB`;
  return `我分享了一段会话：「${title}」 · ${stats.messages} 条消息 · ${stats.tools} 次工具调用 · ${size}。用新版 pi-web-client 可预览并基于它新建会话；完整 JSONL 见下方文件。`;
}

/** 分支里的消息 / 工具计数与快照本身一致；卡片、预览、fork 都读同一份。 */
export function branchStats(entries: SessionEntry[], bytes: number): ShareStats {
  let messages = 0;
  let tools = 0;
  for (const entry of entries) {
    if (entry.type !== "message") continue;
    const message = entry.message as { role?: unknown; content?: unknown } | undefined;
    if (message?.role === "user" || message?.role === "assistant") messages += 1;
    const parts = Array.isArray(message?.content) ? message.content : [];
    for (const part of parts) {
      if (part && typeof part === "object" && (part as { type?: unknown }).type === "toolCall") tools += 1;
    }
  }
  return { messages, tools, bytes };
}

/** 发送前预览统计：只读源文件，不落临时快照；bytes 按快照同样的序列化方式算。 */
export async function shareStats(source: string): Promise<ShareStats> {
  const { header, entries } = await readAllEntries(source);
  if (!header) throw new Error("会话文件没有 pi 的会话头");
  if (header.version !== 3) throw new Error("这个会话是旧格式，先在终端用 pi 打开升级后再分享");
  const branch = currentBranch(entries);
  if (!branch.length) throw new Error("当前分支没有可分享的条目");
  const bytes =
    Buffer.byteLength(JSON.stringify(header)) +
    1 +
    branch.reduce((sum, entry) => sum + Buffer.byteLength(JSON.stringify(entry)) + 1, 0);
  return branchStats(branch, bytes);
}

/**
 * 把当前分支写成一份独立的 pi 会话文件（头 + 分支条目）。不写回源文件。
 * 返回的 stats 从这份快照算，所以卡片上的数字与对方真正拿到的东西一致。
 */
export async function writeBranchSnapshot(
  source: string,
  dest: string,
): Promise<{ header: SessionHeader; stats: ShareStats; entries: SessionEntry[] }> {
  const { header, entries } = await readAllEntries(source);
  if (!header) throw new Error("会话文件没有 pi 的会话头");
  if (header.version !== 3) throw new Error("这个会话是旧格式，先在终端用 pi 打开升级后再分享");
  const branch = currentBranch(entries);
  if (!branch.length) throw new Error("当前分支没有可分享的条目");
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const fd = fs.openSync(dest, "w");
  try {
    fs.writeFileSync(fd, `${JSON.stringify(header)}\n`);
    for (const entry of branch) fs.writeFileSync(fd, `${JSON.stringify(entry)}\n`);
  } finally {
    fs.closeSync(fd);
  }
  const bytes = fs.statSync(dest).size;
  return { header, stats: branchStats(branch, bytes), entries: branch };
}

export async function sha256File(file: string): Promise<string> {
  const hash = createHash("sha256");
  const stream = fs.createReadStream(file) as AsyncIterable<Buffer>;
  for await (const chunk of stream) hash.update(chunk);
  return hash.digest("hex");
}

/** 接受状态放 sidecar：peer 的 JSONL 是 append-only，不改写它。 */
export function acceptedSharesFile(): string {
  return statePath("peer", "session-shares-accepted.json");
}

export function readAcceptedShares(): Record<string, { sessionId: string; at: number }> {
  const res = readJsonChecked<Record<string, { sessionId: string; at: number }>>(acceptedSharesFile(), {});
  if (!res.ok || !res.value || typeof res.value !== "object") return {};
  return res.value;
}

export function readAcceptedShare(peer: string, cardId: string): string | null {
  const hit = readAcceptedShares()[`${peer}:${cardId}`];
  return typeof hit?.sessionId === "string" ? hit.sessionId : null;
}

export function markAcceptedShare(peer: string, cardId: string, sessionId: string): void {
  const all = readAcceptedShares();
  all[`${peer}:${cardId}`] = { sessionId, at: Date.now() };
  writeJson(acceptedSharesFile(), all);
}

/**
 * 用 pi 自己的 `SessionManager.forkFrom` 建新会话：新 id、新 cwd、`parentSession` 指向收到的文件。
 * `sessionDir` 由调用方按现有会话根规则算好（custom 目录平铺 / 默认按 cwd 分文件夹）。
 */
interface ForkedSession {
  getSessionFile(): string | undefined;
  getSessionId(): string | undefined;
}

interface PiSessionModule {
  SessionManager: {
    forkFrom(source: string, targetCwd: string, sessionDir: string): ForkedSession;
  };
}

/** 用 pi 自己的 `SessionManager.forkFrom` 建新会话：新 id、新 cwd、`parentSession` 指向收到的文件。 */
export async function forkSharedSession(
  cli: string,
  source: string,
  cwd: string,
  sessionDir: string,
): Promise<{ sessionId: string; file: string }> {
  const stat = fs.statSync(cwd, { throwIfNoEntry: false });
  if (!stat?.isDirectory()) throw new Error("目标目录不存在，或者不是文件夹");
  const head = (await readAllEntries(source)).header;
  if (!head) throw new Error("收到的文件没有 pi 的会话头");
  if (head.version !== 3) throw new Error("这份会话是旧格式，先在终端用 pi 打开升级后再新建");
  fs.mkdirSync(sessionDir, { recursive: true });
  const mod = await piModule<PiSessionModule>(cli, "core/session-manager.js");
  const sm = mod.SessionManager.forkFrom(source, cwd, sessionDir);
  const file = sm.getSessionFile();
  const sessionId = sm.getSessionId();
  if (!file || !sessionId) throw new Error("pi 没有给出新会话文件");
  return { sessionId, file };
}
