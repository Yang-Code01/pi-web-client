/**
 * 内网通 MCP（`/mcp/peer`）的 23 颗工具执行器（D639）。
 *
 * 所有写工具：强制精确 nodeId / groupId、拒写只读更新组与已退群（rejoin 例外）、
 * 凭据路径硬拒发、全写路径带 `via: "pi"`、回执区分送达/离线排队/自聊/失败。
 */
import fs from "node:fs";
import path from "node:path";
import { extractPeerFilePaths, matchCredentialReason, normalizeAbsolutePath } from "./peer-mcp-policy.ts";
import type { PeerHost } from "./peer.ts";
import { previewSessionShare, sendSessionShare } from "./peer-session-share-api.ts";
import type { SessionManager } from "./sessions.ts";

export interface PeerMcpReply {
  content: { type: "text"; text: string }[];
  isError?: boolean;
}

export type PeerJson = Record<string, unknown>;
export type PeerFetchFn = (pathname: string, init?: RequestInit) => Promise<PeerJson>;

export interface PeerMcpCtx {
  peerPort?: number;
  peerFetch?: PeerFetchFn;
  peer?: PeerHost;
  sessions?: SessionManager;
}

const ok = (text: string, data?: unknown): PeerMcpReply => ({
  content: [{ type: "text", text: data === undefined ? text : `${text}\n\n${JSON.stringify(data, null, 2)}` }],
});
const fail = (text: string): PeerMcpReply => ({ content: [{ type: "text", text: `失败：${text}` }], isError: true });
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const rawStr = (v: unknown): string => (typeof v === "string" ? v : "");
const asRec = (v: unknown): PeerJson => (v && typeof v === "object" ? (v as PeerJson) : {});
const asArr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const errMsg = (body: PeerJson, fallback: string): string => (typeof body.error === "string" ? body.error : fallback);

function defaultFetch(port: number): PeerFetchFn {
  return async (pathname, init) => {
    let res: Response;
    try {
      res = await fetch(`http://127.0.0.1:${port}${pathname}`, { ...init, signal: AbortSignal.timeout(15_000) });
    } catch (err) {
      throw new Error(`连不上内网通 peer（${port}）：${(err as Error).message}。内网通没开时这些工具用不了，别重试。`, {
        cause: err,
      });
    }
    const body = asRec(await res.json().catch(() => ({})));
    if (!res.ok) throw new Error(errMsg(body, `peer 返回 HTTP ${res.status}`));
    return body;
  };
}

function fetcherOf(ctx: PeerMcpCtx): PeerFetchFn {
  return ctx.peerFetch ?? defaultFetch(ctx.peerPort ?? (Number(process.env.PI_PEER_PORT) || 7865));
}

const postJson = (fn: PeerFetchFn, pathname: string, body: PeerJson) =>
  fn(pathname, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function guardGroup(fn: PeerFetchFn, targetId: string, allowLeft: boolean): Promise<string> {
  const groupsRes = await fn("/groups");
  const grp = asArr(groupsRes.groups)
    .map(asRec)
    .find((g) => g.id === targetId);
  if (!grp) throw new Error(`找不到群 ${targetId}`);
  if (grp.announceOnly && !allowLeft)
    throw new Error(`群「${rawStr(grp.name)}」是只读更新组（announceOnly），拒绝写入`);
  if (grp.left && !allowLeft) throw new Error(`你已退出群「${rawStr(grp.name)}」，拒绝写入`);
  return `群目标：${rawStr(grp.name)}（${rawStr(grp.id)}）。`;
}

type DeliveryMode = "outbox" | "file" | "local-if-offline";

async function guardTarget(
  fn: PeerFetchFn,
  targetId: string,
  opts: { allowLeft?: boolean; allowGroup?: boolean; delivery?: DeliveryMode } = {},
): Promise<string> {
  if (!targetId) throw new Error("缺少精确的 nodeId 或 groupId");
  if (/\s/.test(targetId) || !/^[A-Za-z0-9._:-]+$/.test(targetId)) {
    throw new Error(`写工具只接受精确 nodeId / groupId，不接受昵称或模糊名称（收到：${targetId}）`);
  }
  const status = await fn("/status");
  if (targetId === status.nodeId) return "目标为「自己」（自聊），仅落本机、不过网。";
  if (targetId.startsWith("grp-")) {
    if (opts.allowGroup === false) throw new Error("该操作不支持群聊");
    return guardGroup(fn, targetId, opts.allowLeft === true);
  }
  const online = new Set(asArr(status.online).map((p) => rawStr(asRec(p).nodeId)));
  if (online.has(targetId)) return "回执：对方当前在线，已交给内网通投递。";
  const delivery = opts.delivery ?? "outbox";
  if (delivery === "file") {
    return "回执：对方当前离线，文件/表情不走 outbox 补投（后台传输可能会失败），请确认对方上线后再发。";
  }
  if (delivery === "local-if-offline") {
    return "回执：对方当前离线，该变更仅在本机生效，不会排队补投。";
  }
  return "回执：对方当前离线，已排队至 outbox，待上线后补投（24 小时内）。";
}

function assertNoCredentialPaths(toolName: string, args: PeerJson): void {
  for (const p of extractPeerFilePaths(`mcp__peer__${toolName}`, args)) {
    const cred = matchCredentialReason(p);
    if (cred) {
      throw new Error(`凭据硬拒发（含自动模式也拦截）：${cred}（${p}）。如确需发送，请用户在内网通界面手动拖放。`);
    }
    if (!normalizeAbsolutePath(p)) {
      throw new Error(`只接受本机绝对路径（收到：${p}）`);
    }
  }
}

async function readFind(fn: PeerFetchFn, args: PeerJson): Promise<PeerMcpReply> {
  const res = await fn(`/tools/find?q=${encodeURIComponent(str(args.query))}`);
  const peers = asArr(res.peers).map(asRec);
  if (!peers.length) return ok("没找到匹配的人。");
  const lines = peers.map((p) => {
    const id = rawStr(p.nodeId);
    const label = rawStr(p.nickname) || id.slice(0, 8);
    const host = rawStr(p.hostname) ? `（${rawStr(p.hostname)}）` : "";
    const rel = p.friend ? "好友" : p.quick ? "快捷" : "非好友";
    return `- ${label}${host} · ${id} · ${p.online ? "在线" : "离线"} · ${rel}`;
  });
  return ok(`找到 ${peers.length} 个对象：\n${lines.join("\n")}`, { peers });
}

async function readSearch(fn: PeerFetchFn, args: PeerJson): Promise<PeerMcpReply> {
  const params = new URLSearchParams();
  for (const k of ["q", "kind", "from", "peer", "direction", "since", "until", "limit", "offset"]) {
    const v = args[k];
    if (typeof v === "string" && v !== "") params.set(k, v);
    else if (typeof v === "number" && Number.isFinite(v)) params.set(k, String(v));
  }
  const res = await fn(`/search?${params.toString()}`);
  return ok(`跨对话搜索命中 ${Number(res.total ?? 0)} 条（本页 ${asArr(res.hits).length} 条）：`, res);
}

async function readFiles(fn: PeerFetchFn, args: PeerJson): Promise<PeerMcpReply> {
  const id = str(args.id);
  if (id) {
    const meta = await fn(`/files/meta?id=${encodeURIComponent(id)}`);
    let exists: boolean;
    try {
      exists = Boolean(meta.path) && fs.statSync(rawStr(meta.path)).isFile();
    } catch {
      exists = false;
    }
    return ok(`文件元信息（exists=${exists}）：`, { ...meta, exists });
  }
  const tr = await fn("/transfers");
  const filter = str(args.peer);
  const list = asArr(tr.transfers)
    .map(asRec)
    .filter((t) => !filter || t.thread === filter || t.peerId === filter);
  return ok(`传输记录 ${list.length} 条：`, { transfers: list });
}

const SIMPLE_READS: Record<string, { path: string; label: string }> = {
  peer_status: { path: "/status", label: "内网通状态：" },
  peer_contacts: { path: "/contacts", label: "通讯录与关系：" },
  peer_ignored: { path: "/ignored", label: "忽略名单：" },
  peer_threads: { path: "/threads", label: "对话列表：" },
  peer_groups: { path: "/groups", label: "群列表：" },
  peer_stickers: { path: "/stickers", label: "我的表情：" },
};

async function handleReadTool(
  name: string,
  args: PeerJson,
  fn: PeerFetchFn,
  ctx: PeerMcpCtx,
): Promise<PeerMcpReply | null> {
  const simple = SIMPLE_READS[name];
  if (simple) return ok(simple.label, await fn(simple.path));
  if (name === "peer_find") return readFind(fn, args);
  if (name === "peer_messages") {
    const peer = str(args.peer);
    if (!peer) return fail("缺 peer");
    const limit = Math.min(200, Math.max(1, Number(args.limit) || 30));
    const res = await fn(`/messages?peer=${encodeURIComponent(peer)}&limit=${limit}`);
    return ok(`对话 ${peer} 最近 ${asArr(res.entries).length} 条：`, res);
  }
  if (name === "peer_search") return readSearch(fn, args);
  if (name === "peer_files") return readFiles(fn, args);
  if (name === "peer_preview_session") {
    if (!ctx.peer) return fail("当前桥未接入会话分享能力");
    const preview = await previewSessionShare(ctx.peer, str(args.peer), str(args.id));
    return ok(`会话分享预览：「${preview.title}」`, preview);
  }
  return null;
}

async function handleSendTool(
  name: string,
  args: PeerJson,
  fn: PeerFetchFn,
  ctx: PeerMcpCtx,
): Promise<PeerMcpReply | null> {
  if (name === "peer_send") {
    const peer = str(args.peer);
    const note = await guardTarget(fn, peer);
    const res = await postJson(fn, "/send", {
      peer,
      text: rawStr(args.text),
      via: "pi",
      ...(args.replyTo ? { replyTo: args.replyTo } : {}),
      ...(args.topic ? { topic: args.topic } : {}),
      ...(args.priority ? { priority: args.priority } : {}),
    });
    return ok(`已发出（标记 AI 代发）。${note}`, res);
  }
  if (name === "peer_send_mixed") {
    assertNoCredentialPaths(name, args);
    const peer = str(args.peer);
    const note = await guardTarget(fn, peer);
    const res = await postJson(fn, "/send/mixed", {
      peer,
      parts: args.parts,
      via: "pi",
      ...(args.replyTo ? { replyTo: args.replyTo } : {}),
      ...(args.priority ? { priority: args.priority } : {}),
    });
    return ok(`混合消息已发出（标记 AI 代发）。${note}`, res);
  }
  if (name === "peer_send_file") {
    assertNoCredentialPaths(name, args);
    const peer = str(args.peer);
    const filePath = str(args.path);
    const note = await guardTarget(fn, peer, { delivery: "file" });
    const res = await postJson(fn, "/files/send", {
      peer,
      path: filePath,
      name: str(args.name) || path.basename(filePath),
      via: "pi",
    });
    return ok(`文件已提交发送（标记 AI 代发）。${note}`, res);
  }
  if (name === "peer_send_note") {
    const peer = str(args.peer);
    const note = await guardTarget(fn, peer, { allowGroup: false });
    return ok(
      `记录包已发出（标记 AI 代发）。${note}`,
      await postJson(fn, "/note", { peer, note: args.note, via: "pi" }),
    );
  }
  if (name === "peer_send_session") {
    if (!ctx.peer || !ctx.sessions) return fail("当前桥未接入会话分享能力");
    const peers = asArr(args.peers).map(str).filter(Boolean);
    for (const p of peers) await guardTarget(fn, p);
    const res = await sendSessionShare(ctx.sessions, ctx.peer, { sessionId: str(args.sessionId), peers, via: "pi" });
    return ok("会话分享已处理（标记 AI 代发）。", res);
  }
  return null;
}

async function handleMessageAction(args: PeerJson, fn: PeerFetchFn): Promise<PeerMcpReply> {
  const action = str(args.action);
  const peer = str(args.peer);
  const id = str(args.id);
  const delivery: DeliveryMode = action === "retry" ? "outbox" : action === "retry_mixed" ? "file" : "local-if-offline";
  const note = await guardTarget(fn, peer, { delivery });
  if (action === "edit") {
    const edit: PeerJson = {};
    if (typeof args.text === "string") edit.text = args.text;
    if (typeof args.name === "string") edit.name = args.name;
    const res = await postJson(fn, "/edit", { peer, id, edit, via: "pi" });
    return ok(`消息已编辑（AI 代办）。${res.local ? "对方离线或版本旧，本次编辑仅在本机生效。" : note}`, res);
  }
  if (action === "recall") {
    const res = await postJson(fn, "/recall", { peer, id, via: "pi" });
    return ok("消息已撤回（AI 代办）。注意：对方离线或版本旧时可能仅在本机生效。", res);
  }
  if (action === "react") {
    const res = await postJson(fn, "/react", { peer, id, emoji: rawStr(args.emoji), on: args.on !== false, via: "pi" });
    return ok(`已更新表情回应（AI 代办）。${note}`, res);
  }
  if (action === "pin") {
    const res = await postJson(fn, "/pin", { peer, id, on: args.on !== false, via: "pi" });
    return ok(`已更新固定状态（AI 代办）。${note}`, res);
  }
  if (action === "retry") return ok("已触发重发（AI 代办）。", await postJson(fn, "/send/retry", { peer, id }));
  if (action === "retry_mixed")
    return ok("已触发混合附件重传（AI 代办）。", await postJson(fn, "/files/retry-mixed", { peer, id }));
  return fail(`不支持的消息动作：${action}`);
}

async function handleStickerManage(args: PeerJson, fn: PeerFetchFn): Promise<PeerMcpReply> {
  const action = str(args.action);
  if (action === "send") {
    const peer = str(args.peer);
    const note = await guardTarget(fn, peer, { delivery: "file" });
    return ok(
      `表情已发送（AI 代发）。${note}`,
      await postJson(fn, "/stickers/send", { peer, id: str(args.id), via: "pi" }),
    );
  }
  if (action === "remove") {
    const res = await postJson(fn, "/stickers/remove", { id: str(args.id) });
    if (!res.ok) return fail("没找到这个表情（可能已被删除或 id 为空）");
    return ok("已删除表情（AI 代办）。", res);
  }
  if (action === "add") {
    const filePath = str(args.path);
    const cred = matchCredentialReason(filePath);
    if (cred) throw new Error(`凭据硬拒发：${cred}`);
    if (!normalizeAbsolutePath(filePath)) throw new Error(`只接受本机绝对路径（收到：${filePath}）`);
    const label = str(args.name) || path.basename(filePath);
    const res = await fn(`/stickers/add?name=${encodeURIComponent(label)}`, {
      method: "POST",
      headers: { "content-type": "application/octet-stream" },
      body: fs.readFileSync(filePath),
    });
    return ok(`已收藏表情「${label}」（AI 代办）。`, res);
  }
  return fail(`不支持的表情动作：${action}`);
}

async function handleThreadState(args: PeerJson, fn: PeerFetchFn): Promise<PeerMcpReply> {
  const action = str(args.action);
  const peer = str(args.peer);
  if (action === "read") {
    return ok("已更新已读水位。", await postJson(fn, "/threads/read", { peer, at: Number(args.at), id: str(args.id) }));
  }
  if (action === "draft") {
    if (typeof args.draft !== "string") return fail("draft 操作必须显式指定字符串 draft（清空请传空串）");
    return ok("已更新对话状态（draft）。", await postJson(fn, "/threads/patch", { peer, draft: args.draft }));
  }
  if (action === "pin") {
    return ok("已更新对话状态（pin）。", await postJson(fn, "/threads/patch", { peer, pinned: args.on !== false }));
  }
  if (action === "mute") {
    return ok("已更新对话状态（mute）。", await postJson(fn, "/threads/patch", { peer, muted: args.on !== false }));
  }
  return fail(`不支持的对话状态动作：${action}`);
}

async function handleGroupManage(args: PeerJson, fn: PeerFetchFn): Promise<PeerMcpReply> {
  const action = str(args.action);
  const id = str(args.id);
  if (action !== "create") await guardTarget(fn, id, { allowLeft: action === "rejoin" });
  const members = asArr(args.members).map(str).filter(Boolean);
  const res = await postJson(fn, "/groups", {
    action,
    ...(id ? { id } : {}),
    ...(typeof args.name === "string" ? { name: args.name } : {}),
    ...(members.length ? { members } : {}),
    via: "pi",
  });
  return ok(`群操作 ${action} 已完成（AI 代办）。`, res);
}

async function handleManageTool(name: string, args: PeerJson, fn: PeerFetchFn): Promise<PeerMcpReply> {
  if (name === "peer_discover_add") {
    const addr = str(args.addr);
    const res = addr ? await postJson(fn, "/peer/add", { addr }) : await postJson(fn, "/peer/refresh", {});
    return ok(addr ? `已添加节点地址 ${addr}（AI 代办）。` : "已触发刷新发现（AI 代办）。", res);
  }
  if (name === "peer_friend") {
    const action = str(args.action);
    const peer = str(args.peer);
    if (action === "favorite" && typeof args.favorite !== "boolean") {
      return fail("favorite 操作必须显式指定布尔值 favorite");
    }
    await guardTarget(fn, peer, { allowGroup: false });
    const res = await postJson(fn, "/friend", {
      action,
      peer,
      ...(typeof args.nickname === "string" ? { name: args.nickname } : {}),
      ...(typeof args.favorite === "boolean" ? { on: args.favorite } : {}),
    });
    return ok(`关系操作 ${action} 已完成（AI 代办）。`, res);
  }
  if (name === "peer_ignored_clear") return ok("已清空忽略名单（AI 代办）。", await postJson(fn, "/ignored/clear", {}));
  if (name === "peer_message_action") return handleMessageAction(args, fn);
  if (name === "peer_thread_state") return handleThreadState(args, fn);
  if (name === "peer_group_manage") return handleGroupManage(args, fn);
  if (name === "peer_sticker_manage") return handleStickerManage(args, fn);
  return fail(`未知工具：${name}`);
}

export async function callPeerMcpTool(name: string, args: PeerJson, ctx: PeerMcpCtx): Promise<PeerMcpReply> {
  const fn = fetcherOf(ctx);
  try {
    return (
      (await handleReadTool(name, args, fn, ctx)) ??
      (await handleSendTool(name, args, fn, ctx)) ??
      (await handleManageTool(name, args, fn))
    );
  } catch (err) {
    return fail((err as Error)?.message ?? String(err));
  }
}
