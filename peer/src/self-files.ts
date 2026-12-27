/**
 * 内网通「自己」（D540）：会话 id 就是本机 nodeId。
 *
 * 为什么这一路的文件**一条也不出网**：discovery 会丢掉自己的包，我方不在任何人的在线表里；
 * 真发出去会被收件方的 `verifySource` 当陌生来源拒掉（409「还没学到你」），然后在 outbox 里无限重投。
 * 所以自己给自己发文件 = 复制一份进 `state/out/`、登记成「已完成」，再记一张卡片。
 *
 * 为什么单独成模块：`files.ts` 顶到 D498 的行数预算（见 `docs/PLAN-app-split.md` §3），
 * 而这段只跟「自己」有关，跟传输协议没有关系。
 */
import fs from "node:fs";
import path from "node:path";
import { statePath } from "./config.ts";
import type { MixedPart } from "./history.ts";
import { isGroupId } from "./groups.ts";
import { imageSize } from "./image.ts";

/** 落盘后的文件条目（`state/files.json` 里那一层的形状）。 */
export interface StoredFile {
  path: string;
  name: string;
  size: number;
  mime: string;
}

/** 一张文件卡片要写进历史的内容（与 `run()` 末尾那张同形，只是 already-done、不算 sha256）。 */
export interface FileCard {
  id: string;
  at: number;
  from: { nodeId: string; nickname: string; port: number };
  to: { kind: "node" | "group"; id: string };
  kind: "file";
  via?: "pi";
  file: { name: string; size: number; mime: string; w?: number; h?: number };
}

/** `files.ts` 借给这里的两件小事：记账、写历史（模块不直接摸它的私有表）。 */
export interface SelfFileHost {
  nodeId: string;
  nickname: string;
  port: number;
  /** 写进文件索引与传输表：自己发的不需要传，状态直接是 done。 */
  register(id: string, stored: StoredFile, size: number): void;
  card(threadId: string, entry: FileCard): void;
}

/** 这个会话是不是「自己和自己的那个」（1:1、id 就是本机 nodeId）。 */
export function isSelfThread(nodeId: string, threadId: string): boolean {
  return !isGroupId(threadId) && threadId === nodeId;
}

export interface SelfFileArgs {
  localPath: string;
  name: string;
  id: string;
  size: number;
  mime: string;
}

/** 复制进 `state/out/`（原文件删了也要能再点开），登记成已完成，返回落盘后的条目。 */
function keepCopy(host: SelfFileHost, args: SelfFileArgs): StoredFile {
  const copyPath = path.join(statePath("out"), `${args.id}${path.extname(args.name)}`);
  fs.copyFileSync(args.localPath, copyPath);
  const stored: StoredFile = { path: copyPath, name: args.name, size: args.size, mime: args.mime };
  host.register(args.id, stored, args.size);
  return stored;
}

/** 卡片 / 附件片段里那段 `file`：图片补宽高（与 `files.ts` 同一个口径：mime 以 image/ 开头才量）。 */
function fileMeta(
  name: string,
  size: number,
  stored: StoredFile,
): { name: string; size: number; mime: string; w?: number; h?: number } {
  const dims = stored.mime.startsWith("image/") ? imageSize(stored.path) : null;
  return { name, size, mime: stored.mime, ...(dims ? { w: dims.w, h: dims.h } : {}) };
}

/**
 * 给自己发一个文件。`card` 为真时顺带记一张文件卡片（混合消息的附件不记：
 * 卡片由那条消息本体带着）。
 */
export function sendSelfFile(host: SelfFileHost, args: SelfFileArgs & { card: boolean; via?: "pi" }): void {
  const stored = keepCopy(host, args);
  if (!args.card) return;
  host.card(host.nodeId, {
    id: args.id,
    at: Date.now(),
    from: { nodeId: host.nodeId, nickname: host.nickname, port: host.port },
    to: { kind: "node", id: host.nodeId },
    kind: "file",
    ...(args.via === "pi" ? { via: "pi" } : {}),
    file: fileMeta(args.name, args.size, stored),
  });
}

/** 混合消息里的附件片段（同一个传动类型：`kind:"file"` 那一支）。 */
export function sendSelfMixed(host: SelfFileHost, args: SelfFileArgs): Extract<MixedPart, { kind: "file" }> {
  const stored = keepCopy(host, args);
  return { kind: "file", fileId: args.id, file: fileMeta(args.name, args.size, stored) };
}
