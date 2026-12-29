/**
 * 会话分享（#994）的桥端数据形状：文字卡片上的 `sessionShare`、当前分支快照、
 * 接收端 fork。页面 / 主界面只调用 index.ts 的三个端点，协议校验集中在这里。
 */
import { isNarration } from "./narration.ts";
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

/** Responses API 把工具调用 id 记成 `callId|itemId`；`|` 后面是签发连接的 item id，跨机器不能重放。 */
function portableCallId(id: string): string {
  const cut = id.indexOf("|");
  return cut > 0 ? id.slice(0, cut) : id;
}

/**
 * 会话分享是跨机器 / 跨账号的：把 provider 连接绑定的不透明重放痕迹洗掉，只留下可移植的内容。
 * - `thinking.thinkingSignature`：Copilot Responses 里是带 id + encrypted_content 的 reasoning item，
 *   换连接后重放会 401 `input item ID does not belong to this connection`；Anthropic / Google 的签名同理。
 *   redacted 块整个只剩这段签名，直接丢掉；普通 thinking 文本保留。
 * - `text.textSignature`、`toolCall.thoughtSignature`、`responseId`。
 * - `toolCall.id` / `toolResult.toolCallId` 里 `|` 后的 item id，保留 callId 让调用与结果对得上。
 * 不改原条目，返回新副本。
 */
interface PortablePart {
  type?: unknown;
  redacted?: unknown;
  thinkingSignature?: unknown;
  textSignature?: unknown;
  thoughtSignature?: unknown;
  id?: unknown;
}

interface PortableMessage {
  role?: unknown;
  content?: unknown;
  toolCallId?: unknown;
  responseId?: unknown;
}

function isPortablePart(value: unknown): value is PortablePart {
  return Boolean(value) && typeof value === "object";
}

function stripConnectionState(part: PortablePart & { thinking?: unknown; text?: unknown }): void {
  if (isNarration(part)) {
    // 签名一删就认不出这是正文了（见 narration.ts），先落成 text。
    Object.assign(part, { type: "text", text: part.thinking });
    delete part.thinking;
    delete part.thinkingSignature;
  } else if (part.type === "thinking") {
    delete part.thinkingSignature;
  } else if (part.type === "text") {
    delete part.textSignature;
  } else if (part.type === "toolCall") {
    delete part.thoughtSignature;
    if (typeof part.id === "string") part.id = portableCallId(part.id);
  }
}

export function portableEntries(entries: SessionEntry[]): SessionEntry[] {
  return entries.map((entry) => {
    if (entry.type !== "message" || !entry.message || typeof entry.message !== "object") return entry;
    const copy = structuredClone(entry);
    const message = copy.message as PortableMessage;
    if (message.role === "assistant") {
      delete message.responseId;
      if (Array.isArray(message.content)) {
        message.content = (message.content as unknown[])
          .filter((part) => !(isPortablePart(part) && part.type === "thinking" && part.redacted))
          .map((part) => {
            if (isPortablePart(part)) stripConnectionState(part);
            return part;
          });
      }
    }
    if (message.role === "toolResult" && typeof message.toolCallId === "string") {
      message.toolCallId = portableCallId(message.toolCallId);
    }
    return copy;
  });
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
  const branch = portableEntries(currentBranch(entries));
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
  const branch = portableEntries(currentBranch(entries));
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

export interface AcceptedShareEntry {
  sessionId: string;
  at: number;
  /** 新会话已经洗过连接绑定的 state（旧 sidecar 没这个字段，见 acceptSessionShare 的补洗）。 */
  portable?: boolean;
}

export function readAcceptedShares(): Record<string, AcceptedShareEntry> {
  const res = readJsonChecked<Record<string, AcceptedShareEntry>>(acceptedSharesFile(), {});
  if (!res.ok || !res.value || typeof res.value !== "object") return {};
  return res.value;
}

export function acceptedShareRecord(peer: string, cardId: string): AcceptedShareEntry | null {
  const hit = readAcceptedShares()[`${peer}:${cardId}`];
  return typeof hit?.sessionId === "string" ? hit : null;
}

export function readAcceptedShare(peer: string, cardId: string): string | null {
  return acceptedShareRecord(peer, cardId)?.sessionId ?? null;
}

export function markAcceptedShare(peer: string, cardId: string, sessionId: string, portable = false): void {
  const all = readAcceptedShares();
  all[`${peer}:${cardId}`] = { sessionId, at: Date.now(), ...(portable ? { portable: true } : {}) };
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

/**
 * 把一份会话文件里连接绑定的 state 洗掉。只改需要改的行，未变化时不写盘；
 * 读不了 / 没有条目时不动文件。返回是否真的改写。
 */
export function sanitizeSessionFile(file: string): boolean {
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch {
    return false;
  }
  const hadTrailing = raw.endsWith("\n");
  const lines = (hadTrailing ? raw.slice(0, -1) : raw).split("\n");
  let changed = false;
  const out = lines.map((line) => {
    if (!line.trim()) return line;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      return line;
    }
    if (!value || typeof value !== "object") return line;
    const entry = value as SessionEntry;
    if (entry.type === "session" || typeof entry.id !== "string") return line;
    const next = JSON.stringify(portableEntries([entry])[0]);
    if (next !== line) {
      changed = true;
      return next;
    }
    return line;
  });
  if (!changed) return false;
  fs.writeFileSync(file, `${out.join("\n")}${hadTrailing ? "\n" : ""}`);
  return true;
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
  // 旧版客户端发来的文件没洗过连接绑定的 state，fork 之后再洗一遍（新快照洗过，这里是幂等的）。
  sanitizeSessionFile(file);
  return { sessionId, file };
}
