/**
 * #994 会话分享的三个桥端端点：
 *   POST /api/peer/session-share/send
 *   GET  /api/peer/session-share/preview
 *   POST /api/peer/session-share/accept
 *
 * 只做编排与校验；快照 / fork 的细节在 `peer-session-share.ts`，会话列表的操作在
 * `SessionManager.acceptShared()`。
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import type { Item } from "./items.ts";
import { entriesToItems } from "./items.ts";
import { statePath } from "./paths.ts";
import type { PeerHost } from "./peer.ts";
import {
  acceptedShareRecord,
  markAcceptedShare,
  readSessionShare,
  sanitizeSessionFile,
  sessionShareFallback,
  sha256File,
  shareStats,
  writeBranchSnapshot,
  type SessionSharePayload,
  type ShareStats,
} from "./peer-session-share.ts";
import { readHeader } from "./sessionfile.ts";
import type { SessionManager } from "./sessions.ts";
import { loadEntries, readMeta } from "./sessionfile.ts";

interface CardEntry {
  id: string;
  kind?: string;
  at?: number;
  from?: { nodeId?: string; nickname?: string; hostname?: string };
  sessionShare?: unknown;
}

export interface ShareRecipient {
  peer: string;
  status: "sent" | "queued" | "failed";
  cardEntryId?: string;
  fileEntryId?: string;
  error?: string;
}

function cardOf(entries: unknown[], id: string): CardEntry | null {
  return (
    (entries as CardEntry[]).find((entry) => entry.id === id && entry.kind === "text" && entry.sessionShare) ?? null
  );
}

async function findCard(peer: PeerHost, peerId: string, id: string): Promise<CardEntry> {
  const data = (await peer.history(peerId, 500)) as { entries?: unknown[] };
  const card = cardOf(data.entries ?? [], id);
  if (!card) throw new Error("这条会话分享不在了（可能被撤回，或历史里已经翻不到）");
  return card;
}

async function verifiedFile(peer: PeerHost, payload: SessionSharePayload): Promise<string> {
  const file = await peer.filePath(payload.file.entryId);
  if (!file) throw new Error("文件还没到本机，等对方传完再试");
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile()) throw new Error("收到的文件已经被挪走或删掉了");
  if (stat.size !== payload.file.size) throw new Error("文件大小和卡片对不上");
  if ((await sha256File(file)) !== payload.file.sha256) throw new Error("文件校验失败，可能没传完整");
  const header = readHeader(file);
  if (!header) throw new Error("收到的文件没有 pi 的会话头");
  if (header.version !== 3) throw new Error("这份会话是旧格式，先在终端用 pi 打开升级后再试");
  return file;
}

function stringField(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function cleanName(value: string): string {
  const trimmed = value.trim();
  return trimmed ? trimmed : "会话";
}

function hasText(value: string | null | undefined): value is string {
  return typeof value === "string" && value.trim() !== "";
}

function shareTitle(liveName: string | null | undefined, metaName: string | null | undefined): string {
  const named = hasText(liveName) ? liveName : hasText(metaName) ? metaName : "会话";
  return cleanName(named).slice(0, 200);
}

function fileBase(title: string): string {
  const slug = title.replace(/[\\/:*?"<>|\s]+/g, "_").slice(0, 80);
  return slug ? slug : "session";
}

function peerIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const ids = raw.filter((p): p is string => typeof p === "string" && p.trim() !== "").map((p) => p.trim());
  return [...new Set(ids)];
}

async function sendOne(
  peer: PeerHost,
  target: string,
  snapshot: string,
  base: string,
  title: string,
  sourceCwd: string,
  stats: SessionSharePayload["stats"],
  sha256: string,
  fallback: string,
  online: Set<string>,
  via?: "pi",
): Promise<ShareRecipient> {
  let fileEntryId: string | undefined;
  try {
    const file = await peer.sendFile(target, snapshot, `${base}.jsonl`, via);
    if (!file?.id) throw new Error("内网通没有返回文件 id");
    fileEntryId = file.id;
    const payload: SessionSharePayload = {
      v: 1,
      title,
      source: { cwd: sourceCwd },
      stats,
      file: { entryId: fileEntryId, name: `${base}.jsonl`, size: stats.bytes, sha256 },
      createdAt: Date.now(),
    };
    const card = await peer.sendText(target, fallback, via, undefined, { sessionShare: payload });
    return {
      peer: target,
      status: online.has(target) ? "sent" : "queued",
      cardEntryId: card.id,
      fileEntryId,
    };
  } catch (err) {
    return {
      peer: target,
      status: "failed",
      ...(fileEntryId ? { fileEntryId } : {}),
      error: (err as Error).message,
    };
  }
}

/** 发送前统计：只读当前会话的当前分支，不落快照。 */
export async function statSessionShare(sessions: SessionManager, sessionId: string): Promise<ShareStats> {
  const where = sessions.locate(sessionId);
  if (!where?.file) throw new Error("这个会话的文件不在本机");
  return shareStats(where.file);
}

/** 一次快照，逐人「文件 → 卡片」；单人失败不影响其他人。 */
export async function sendSessionShare(
  sessions: SessionManager,
  peer: PeerHost,
  body: Record<string, unknown>,
): Promise<{ shareId: string; recipients: ShareRecipient[] }> {
  const sessionId = stringField(body.sessionId);
  const peers = peerIds(body.peers);
  if (!sessionId) throw new Error("缺 sessionId");
  if (!peers.length) throw new Error("至少选一个好友");
  const where = sessions.locate(sessionId);
  if (!where?.file || !fs.existsSync(where.file)) throw new Error("这个会话还没写到磁盘（发过一条消息之后才有文件）");
  const liveName = sessions.get(sessionId)?.state.name;
  const metaName = readMeta(where.file)?.name;
  const title = shareTitle(liveName, metaName);
  const base = fileBase(title);
  const shareId = randomUUID();
  const snapshot = statePath("peer", "session-shares", `${shareId}.jsonl`);
  const { header, stats } = await writeBranchSnapshot(where.file, snapshot);
  const sha256 = await sha256File(snapshot);
  const fallback = sessionShareFallback(title, stats);
  const online = new Set((peer.view().status?.online ?? []).map((p) => p.nodeId));
  const sourceCwd = header.cwd ? header.cwd : where.cwd;
  const via = body.via === "pi" ? "pi" : undefined;
  const recipients: ShareRecipient[] = [];
  for (const target of peers) {
    recipients.push(
      await sendOne(peer, target, snapshot, base, title, sourceCwd, stats, sha256, fallback, online, via),
    );
  }
  return { shareId, recipients };
}

interface PreviewResult {
  title: string;
  source: { cwd: string };
  stats: SessionSharePayload["stats"];
  items: Item[];
  truncated: boolean;
  file: { name: string; size: number };
  sender: { nickname?: string; hostname?: string; nodeId?: string };
}

/** 只读预览：校验卡片 / 文件 / sha / 版本，再走现有的条目转换。 */
export async function previewSessionShare(peer: PeerHost, peerId: string, cardId: string): Promise<PreviewResult> {
  const card = await findCard(peer, peerId, cardId);
  const payload = readSessionShare(card.sessionShare);
  if (!payload) throw new Error("卡片里的会话信息不完整");
  const file = await verifiedFile(peer, payload);
  const loaded = loadEntries(file, 2 * 1024 * 1024);
  const all = entriesToItems(loaded.entries);
  const truncated = loaded.truncated || all.length > 500;
  return {
    title: payload.title,
    source: payload.source,
    stats: payload.stats,
    items: all.slice(-500),
    truncated,
    file: { name: payload.file.name, size: payload.file.size },
    sender: card.from ?? {},
  };
}

/** 接受：重新校验后 fork 到目标目录；同一个 (peer, 卡片) 只建一次。 */
export async function acceptSessionShare(
  sessions: SessionManager,
  peer: PeerHost,
  body: Record<string, unknown>,
): Promise<{ sessionId: string; dup?: boolean }> {
  const peerId = stringField(body.peer);
  const cardId = stringField(body.id);
  const cwd = stringField(body.cwd);
  if (!peerId || !cardId) throw new Error("缺 peer 或卡片 id");
  if (!cwd) throw new Error("先选一个放新会话的目录");
  const done = acceptedShareRecord(peerId, cardId);
  if (done) {
    // 旧版接受的会话文件里还带着连接绑定的 state：重新点「基于它新建会话」时补洗一次。
    if (!done.portable && !sessions.get(done.sessionId)?.state.running) {
      const where = sessions.locate(done.sessionId);
      if (where?.file && fs.existsSync(where.file)) {
        sanitizeSessionFile(where.file);
        markAcceptedShare(peerId, cardId, done.sessionId, true);
      }
    }
    return { sessionId: done.sessionId, dup: true };
  }
  const card = await findCard(peer, peerId, cardId);
  const payload = readSessionShare(card.sessionShare);
  if (!payload) throw new Error("卡片里的会话信息不完整");
  const file = await verifiedFile(peer, payload);
  const rawName = stringField(body.name).trim();
  const name = rawName ? rawName : payload.title;
  const accepted = await sessions.acceptShared(file, cwd, name);
  markAcceptedShare(peerId, cardId, accepted.sessionId, true);
  return accepted;
}
