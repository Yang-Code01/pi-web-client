import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { readJson, saveConfig, statePath, writeJson } from "./config.ts";
import type { PeerConfig } from "./config.ts";
import { PROTO, VERSION, MAX_AVATAR_HISTORY } from "./config.ts";
import { avatarHash, customAvatarHash, customAvatarId, knownAvatar, randomAvatar } from "./avatars.ts";
import { deleteAvatarFile, findAvatarFile, fetchRemoteAvatar, hasAvatarFile, listAvatarUploads, MAX_AVATAR_BYTES, pruneAvatarFiles, saveAvatarFile } from "./avatar-files.ts";
import type { AvatarImage } from "./avatar-files.ts";
import { buildUpdates, type Discovery } from "./discovery.ts";
import { isRepo } from "./repo.ts";
import { CHUNK, SANDBOX_CSP, inlineType, isHtmlType, mimeOf, typeOf } from "./files.ts";
import type { Files } from "./files.ts";
import { listDir } from "./fsbrowse.ts";
import { MAX_STICKER_BYTES, addSticker, listStickers, removeSticker, stickerCopy, stickerPath } from "./stickers.ts";
import { afterWatermark, type History } from "./history.ts";
import { REPLAY_DEFAULT, REPLAY_MAX, type Messages } from "./messages.ts";
import type { Relations } from "./peers.ts";
import { MAX_MARKET_FRAME, ingest, manifestResponse, parseFrame, touchBlob } from "./market.ts";
import type { LocalActivity } from "./presence.ts";
import type { Threads } from "./threads.ts";
import type { Groups } from "./groups.ts";
import { isGroupId, optOutIds } from "./groups.ts";
import { MIXED_CAPABILITY, normalizeReplyTo, validateMixedAttachmentSizes } from "./mixed-message.ts";
import type { BilliardService } from "./billiard/service.ts";
import { RoomError } from "./billiard/room.ts";

export interface PeerContext {
  cfg: PeerConfig;
  nodeId: string;
  discovery: Discovery;
  history: History;
  messages: Messages;
  relations: Relations;
  files: Files;
  ignored: Ignored;
  threads: Threads;
  activity: LocalActivity;
  groups: Groups;
  billiard: BilliardService;
}

const MAX_BODY = 1024 * 1024;
/** 分块请求的体上限：一个 CHUNK 再加一点余量。 */
const MAX_CHUNK = CHUNK + 64 * 1024;

/**
 * 被移除的在线 nodeId。独立落盘，不进关系记录，也不进状态 / 找人接口：
 * 只用来挡住「下一次轮询又把在线的人合并回通讯录」（#383）。
 */
export class Ignored {
  private set = new Set<string>();

  constructor(private readonly log: (msg: string) => void) {
    const raw = readJson<{ nodeIds?: unknown }>(statePath("ignored.json"), {});
    this.set = new Set(Array.isArray(raw.nodeIds) ? raw.nodeIds.filter((id): id is string => typeof id === "string") : []);
  }

  private save(): void {
    try {
      writeJson(statePath("ignored.json"), { nodeIds: [...this.set] });
    } catch (err) {
      this.log(`忽略名单落盘失败：${(err as Error).message}`);
    }
  }

  has(nodeId: string): boolean {
    return this.set.has(nodeId);
  }

  add(nodeId: string): void {
    if (!nodeId || this.set.has(nodeId)) return;
    this.set.add(nodeId);
    this.save();
  }

  clear(): void {
    if (!this.set.size) return;
    this.set.clear();
    this.save();
  }

  size(): number {
    return this.set.size;
  }

  list(): string[] {
    return [...this.set];
  }
}

function isLoopback(req: http.IncomingMessage): boolean {
  const addr = req.socket.remoteAddress ?? "";
  return /^(::1|::ffff:127\.0\.0\.1|127\.0\.0\.1)$/.test(addr);
}

function json(res: http.ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extra });
  res.end(payload);
}

/** 台球的业务错误自带状态码（404 没桌 / 410 桌散了 / 403 令牌不对 / 409 抢跑） */
function roomError(res: http.ServerResponse, err: unknown): void {
  if (err instanceof RoomError) return json(res, err.status, { error: err.message });
  return json(res, 500, { error: (err as Error).message });
}

/**
 * 请求体超过上限。和「传到一半断开」（ECONNRESET / req 的 error）区分开：
 * 只有这一种才该回 413，别的失败得让页面提示「重试」而不是「图太大」。
 */
export class BodyTooLargeError extends Error {}

function readBody(req: http.IncomingMessage): Promise<any> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    let tooLarge = false;
    req.on("data", (c: Buffer) => {
      // 超限只拒一次，剩下的字节继续收下再丢掉：直接 destroy 会把 socket 一起带走，
      // 外面那句 `json(res, 413)` 就再也写不出去了（调用方看到的是连接被重置）。
      if (tooLarge) return;
      size += c.length;
      if (size > MAX_BODY) {
        tooLarge = true;
        chunks.length = 0;
        reject(new BodyTooLargeError("body too large"));
        // 拒绝后暂停读：既让处理器能把 413 / 400 写回去，又不会陪着攻击者把
        // 一个无限 body 全收下（请求没读完就结束响应，Node 自己会关连接）。
        req.pause();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {});
      } catch (err) {
        reject(err as Error);
      }
    });
    req.on("error", reject);
    // 客户端没传完就断开时 `error` 不一定触发，但 `close` 会：没收到完整请求就关，
    // 按「上传中断」拒掉，别让 Promise 悬着（评审 4-5）。
    req.on("close", () => {
      if (!req.complete) reject(new Error("request aborted"));
    });
  });
}

/**
 * peer 的 HTTP 面。三条规矩：
 * - `/status`、`/peer/add`、`/peer/refresh` 只认回环（本机 bridge 用），局域网访问一律 403；
 * - `/peer/hello` 与将来的 `/peer/inbox` 对局域网开放（这就是协议本体），靠 `proto` 挡旧版本；
 * - 对端是谁不看它自报的字段，看 `req.socket.remoteAddress`（决定 7/10）。
 */
/** 读原始字节（文件分块用），不做 JSON 解析。 */
function readRaw(req: http.IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    let tooLarge = false;
    req.on("data", (c: Buffer) => {
      // 同上：不 destroy，让处理器还能回 413。
      if (tooLarge) return;
      size += c.length;
      if (size > limit) {
        tooLarge = true;
        chunks.length = 0;
        reject(new BodyTooLargeError("body too large"));
        // 同上：不再继续吞字节，响应写完由 Node 收尾。
        req.pause();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
    // 同上：传一半断开也走失败回调。
    req.on("close", () => {
      if (!req.complete) reject(new Error("request aborted"));
    });
  });
}

export function createPeerServer(ctx: PeerContext): http.Server {
  const { cfg, nodeId, discovery, history, messages, relations, files, ignored, threads, activity, groups, billiard } = ctx;

  /**
   * 按 nodeId 取头像字节：「我」直接读自己 `cfg.avatar` 对应的文件；对端先看本地缓存，
   * 没有就按他当前广播的 hash 去他的 `/avatar` 拉一次（结果落盘，离线也能再用）。
   * 只认他**当前**这张：旧 hash 不给，免得这个口子变成一张能无限探别人缓存的清单。
   */
  async function avatarFor(who: string, hash: string): Promise<AvatarImage | null> {
    if (who === nodeId) {
      const own = customAvatarHash(cfg.avatar);
      // 设置页的「上传过的」会按各自的 hash 来要图，不能都回当前那张（否则一排缩略图全一样）。
      // 只放开当前这张和上传记录，对端头像的缓存不从这个口子出。
      // 按请求的 hash 回对应字节：桥那边对同一 URL 长缓存，回错图会被浏览器记住。
      const wanted = hash === "" ? own : avatarHash(hash);
      if (!wanted || (wanted !== own && !cfg.avatarHistory.includes(wanted))) return null;
      return findAvatarFile(wanted);
    }
    const peer = discovery.byId(who);
    const current = customAvatarHash(peer?.avatar || relations.get(who)?.avatar || "");
    if (!current || (hash && hash !== current)) return null;
    const local = findAvatarFile(current);
    if (local) return local;
    const fetched = peer ? await fetchRemoteAvatar(peer.addr, peer.port, current) : null;
    // 对端拉回来的图也走同一份 mtime 清理，否则 avatars/ 只进不出（D442 说的「留 64 张」不成立）。
    if (fetched) pruneAvatarFiles([customAvatarHash(cfg.avatar), ...cfg.avatarHistory]);
    return fetched;
  }

  const sendImage = (res: http.ServerResponse, image: AvatarImage, cache: string): void => {
    res.writeHead(200, {
      "content-type": image.mime,
      "content-length": image.buf.length,
      "cache-control": cache,
      // 内容寻址：ETag 就是 hash，桥转发后浏览器能做 304。
      etag: `"${image.hash}"`,
      "x-content-type-options": "nosniff",
    });
    res.end(image.buf);
  };


  const identity = () => {
    // 与 announce 包用同一个拼装函数（评审 #6）：publisher=false 不能以显式字段发出，
    // opt-out 名单也要按 20 条截断——否则同一条机器在两条路上会带着不一样形状的 updates。
    const updates = buildUpdates(cfg.updates.repo, cfg.updates.publisher, cfg.updates.repo ? [...optOutIds()] : []);
    return {
      nodeId,
      nickname: cfg.nickname,
      hostname: os.hostname(),
      port: cfg.port,
      version: VERSION,
      status: activity.status(),
      avatar: cfg.avatar,
      capabilities: [MIXED_CAPABILITY],
      // hello 应答也要带 opt-out 名单：只靠手动地址单向认识的机器，看不到我们退过哪些组（评审 #9）。
      ...(updates ? { updates } : {}),
    };
  };
  const assertMixedPeerSupport = (peerId: string): void => {
    if (isGroupId(peerId)) return;
    const peer = discovery.byId(peerId);
    // 离线时根本拿不到对方的能力声明：别说成「对方不支持」，那会让人去催对方升级。
    if (!peer) throw new Error("对方不在线；带附件的混合消息要对方在线时发送（消息和附件已保留）");
    if (!peer.capabilities.includes(MIXED_CAPABILITY)) {
      throw new Error("对方尚不支持混合消息；升级后可发送（消息和附件已保留）");
    }
  };
  const configView = () => ({
    hidden: cfg.hidden,
    pauseFiles: cfg.pauseFiles,
    dnd: cfg.dnd,
    inbox: cfg.inbox,
    manual: cfg.manual,
    updates: { repo: cfg.updates.repo, publisher: cfg.updates.publisher },
  });

  return http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://peer");
    const loopback = isLoopback(req);
    const from = req.socket.remoteAddress ?? "";
    try {
      if (url.pathname === "/status" && req.method === "GET") {
        if (!loopback) return json(res, 403, { error: "只对回环开放" });
        return json(res, 200, {
          ok: true,
          proto: PROTO,
          version: VERSION,
          nodeId,
          nickname: cfg.nickname,
          hostname: os.hostname(),
          port: cfg.port,
          avatar: cfg.avatar,
          status: activity.status(),
          idleMs: activity.idleMs(),
          online: discovery.online(),
          config: configView(),
        });
      }

      if (url.pathname === "/config" && req.method === "POST") {
        // 页面上的三个开关（隐身 / 免打扰 / 暂停收文件）走这里：改的是同一个 cfg 对象，
        // discovery / files 下一次检查就生效，再落盘让重启后保持。
        if (!loopback) return json(res, 403, { error: "只对回环开放" });
        const body = (await readBody(req).catch(() => null)) as Record<string, unknown> | null;
        if (!body || typeof body !== "object") return json(res, 400, { error: "bad body" });
        const wasHidden = cfg.hidden;
        // 先把每一项都校验、算成 next*，最后一次性写 cfg：任何一步 400 都不能留下
        // 「内存改了、磁盘没存」的半截状态（评审 #9）。
        // D303：自己的名字也能改。上限 40（公告里塞得下），改完立刻重播一次，别等下一轮。
        const nextNickname =
          typeof body.nickname === "string" ? body.nickname.trim().replace(/[\s\u3000]+/g, " ").slice(0, 40) : undefined;
        if (nextNickname !== undefined && !nextNickname) return json(res, 400, { error: "名字不能是空的" });
        // 头像：名单里的 id 或合法的 `custom:<hash>`。自定义的必须本机真有这张图，
        // 否则广播出去的是一个永远拉不到的地址，别人只能一直看首字母。
        const nextAvatar = body.avatar !== undefined ? knownAvatar(body.avatar) : undefined;
        if (body.avatar !== undefined && !nextAvatar) return json(res, 400, { error: "没有这张头像" });
        if (nextAvatar) {
          const custom = customAvatarHash(nextAvatar);
          if (custom && !hasAvatarFile(custom)) return json(res, 400, { error: "这张头像不存在" });
        }
        // 更新组（D451）：`repo` = 这台机器认的仓库（announce 带出去，发布者据此邀请）；
        // `publisher` = 这台机器负责查 origin/main。两者都改了要重播，别等下一轮 10 秒。
        let nextUpdates: { repo: string; publisher: boolean } | null = null;
        if (body.updates !== undefined) {
          // 形状不对就别装作改成功了（评审 #2）。
          if (!body.updates || typeof body.updates !== "object" || Array.isArray(body.updates)) {
            return json(res, 400, { error: "updates 要是一个对象，可以只带 repo 或 publisher" });
          }
          const u = body.updates as Record<string, unknown>;
          let repo = cfg.updates.repo;
          if (typeof u.repo === "string") {
            repo = u.repo.trim();
            if (repo && !isRepo(repo)) return json(res, 400, { error: "仓库标识要写成 host/owner/name（GitLab 是 host/group/subgroup/name）" });
          }
          const publisher = typeof u.publisher === "boolean" ? u.publisher : cfg.updates.publisher;
          if (publisher && !repo) return json(res, 400, { error: "先填仓库标识（host/owner/name）再打开发布" });
          nextUpdates = { repo, publisher };
        }
        // 校验全过：现在才动 cfg 与落盘。
        let changed = false;
        for (const key of ["hidden", "dnd", "pauseFiles"] as const) {
          if (typeof body[key] !== "boolean") continue;
          if (cfg[key] !== body[key]) changed = true;
          cfg[key] = body[key] as boolean;
        }
        if (nextNickname !== undefined && nextNickname !== cfg.nickname) {
          cfg.nickname = nextNickname;
          changed = true;
        }
        if (nextAvatar && nextAvatar !== cfg.avatar) {
          cfg.avatar = nextAvatar;
          changed = true;
        }
        if (nextUpdates) {
          if (nextUpdates.repo !== cfg.updates.repo) changed = true;
          if (nextUpdates.publisher !== cfg.updates.publisher) changed = true;
          cfg.updates = nextUpdates;
        }
        saveConfig(cfg);
        if (changed) discovery.announce();
        // 隐身→可见：立刻丢一份 announce，别等下一轮定时（10 秒里对方还看不见）。
        // 可见→隐身不发：`announce()` 自己就查 hidden（D99），这里再额外补一刀只会绕开那个守卫。
        if (wasHidden && !cfg.hidden) discovery.announce();
        return json(res, 200, {
          ok: true,
          nickname: cfg.nickname,
          avatar: cfg.avatar,
          config: configView(),
        });
      }

      // 忽略名单是通讯录自己的读口：状态 / 找人接口不看它，页面只用它挡住在线表兜底合并。
      if (url.pathname === "/ignored" && req.method === "GET") {
        if (!loopback) return json(res, 403, { error: "只对回环开放" });
        return json(res, 200, { ok: true, nodeIds: ignored.list() });
      }

      // 设置页整体清空忽略名单：只动这份名单，不动关系记录，也不碰状态 / 找人接口。
      if (url.pathname === "/ignored/clear" && req.method === "POST") {
        if (!loopback) return json(res, 403, { error: "只对回环开放" });
        const cleared = ignored.size();
        ignored.clear();
        return json(res, 200, { ok: true, cleared });
      }

      // 自定义头像：POST 只回环（页面 → 桥 → 这里），GET `/avatar?h=` 对局域网开放，
      // 对端按 hash 来取图。图是内容寻址的：同一个 hash 的字节永远一样，可以放心长缓存。
      if (url.pathname === "/avatar" && req.method === "POST") {
        if (!loopback) return json(res, 403, { error: "只对回环开放" });
        const raw = await readRaw(req, MAX_AVATAR_BYTES).catch((err: unknown) => err);
        if (raw instanceof BodyTooLargeError) {
          // 数字跟着 `MAX_AVATAR_BYTES` 走，改上限时不会留一句骗人的提示（评审 5-8）。
          return json(
            res,
            413,
            { error: `图片太大了（上限 ${Math.round(MAX_AVATAR_BYTES / 1024)} KB）` },
            { connection: "close" },
          );
        }
        if (!Buffer.isBuffer(raw)) {
          // 传一半断开（断网 / 关页面）也走失败分支，但原因不是「太大」。
          return json(res, 400, { error: "上传中断了，再试一次" });
        }
        const saved = saveAvatarFile(raw);
        if (!saved) return json(res, 400, { error: "不是支持的图片（PNG / JPEG / WebP / GIF）" });
        const changed = cfg.avatar !== saved.id;
        cfg.avatar = saved.id;
        // 上传过的才进历史（对端缓存不算）。同一张重传只把它提到最前。
        cfg.avatarHistory = [saved.hash, ...cfg.avatarHistory.filter((h) => h !== saved.hash)].slice(0, MAX_AVATAR_HISTORY);
        saveConfig(cfg);
        // 自己上传过的全不剔；其余按 mtime 留最近 64 张。
        pruneAvatarFiles(cfg.avatarHistory);
        if (changed) discovery.announce();
        return json(res, 200, { ok: true, avatar: saved.id });
      }

      if (url.pathname === "/avatar" && req.method === "GET") {
        // 对局域网只回「本机当前广播的那一张」：这是给对端拉我们现在这张脸用的。
        // 其它 hash（我换下来的旧图、对端缓存在我这里的图）只能走回环的 `/avatar/<nodeId>`，
        // 否则局域网里拿着旧 hash 就能把 avatars/ 当图库翻（评审 4-6）。
        const own = customAvatarHash(cfg.avatar);
        const asked = url.searchParams.get("h") ?? "";
        const found = own && asked === own ? findAvatarFile(own) : null;
        if (!found) return json(res, 404, { error: "没有这张图片" });
        return sendImage(res, found, "public, max-age=31536000, immutable");
      }

      // 桥只从回环来取；对端头像由 peer 自己按 hash 拉，页面不直接连别人的 7865。
      if (url.pathname.startsWith("/avatar/") && req.method === "GET") {
        if (!loopback) return json(res, 403, { error: "只对回环开放" });
        let who: string;
        try {
          who = decodeURIComponent(url.pathname.slice("/avatar/".length));
        } catch {
          return json(res, 400, { error: "地址不对" });
        }
        const found = await avatarFor(who, url.searchParams.get("h") ?? "");
        if (!found) return json(res, 404, { error: "没有这张头像" });
        return sendImage(res, found, "private, max-age=86400");
      }

      // 上传过的自定义头像（只给设置页用）：带 mtime，页面按「最近在前」画缩略图。
      if (url.pathname === "/custom-avatars" && req.method === "GET") {
        if (!loopback) return json(res, 403, { error: "只对回环开放" });
        const uploads = listAvatarUploads(cfg.avatarHistory);
        return json(res, 200, { ok: true, uploads, current: customAvatarHash(cfg.avatar) });
      }

      // 删掉一张上传过的图：历史里没有的 hash 不接（对端缓存不归这个口子管）。
      // 如果删的正是当前头像，就换到剩下的最新一张；一张不剩才随机回内置。
      if (url.pathname === "/custom-avatars/delete" && req.method === "POST") {
        if (!loopback) return json(res, 403, { error: "只对回环开放" });
        let body: { hash?: unknown } | null = null;
        try {
          body = (await readBody(req)) as { hash?: unknown } | null;
        } catch (err) {
          // 只有「超过 1 MB」要单独说；不是 JSON / 传了一半，分别给「hash 不对」和「请求中断」。
          if (err instanceof BodyTooLargeError) {
            return json(res, 413, { error: "请求太大了" }, { connection: "close" });
          }
          // readBody 在 JSON 解析失败时抛 SyntaxError，在请求没传完就断开时抛普通 Error。
          // 后者不是用户填错了 hash，别让页面提示「hash 不对」（评审 8-18）。
          if (!(err instanceof SyntaxError)) return json(res, 400, { error: "请求中断了，再试一次" });
        }
        const hash = avatarHash(body?.hash);
        if (!hash) return json(res, 400, { error: "hash 不对" });
        if (!cfg.avatarHistory.includes(hash)) return json(res, 404, { error: "不在上传记录里" });
        try {
          // 文件已经不在了（手动删过 / 被 prune 收走）也算删成功：正好把这条死记录清掉。
          deleteAvatarFile(hash);
        } catch {
          // 文件删不掉（被占用 / 没权限）就别动历史记录，否则留下一条永远删不掉的幽灵图。
          return json(res, 500, { error: "删不掉这张图（文件被占用或没有权限）" });
        }
        cfg.avatarHistory = cfg.avatarHistory.filter((h) => h !== hash);
        const wasCurrent = customAvatarHash(cfg.avatar) === hash;
        if (wasCurrent) {
          const next = cfg.avatarHistory.map((h) => ({ h, found: hasAvatarFile(h) })).find((row) => row.found);
          cfg.avatar = next ? customAvatarId(next.h) : randomAvatar();
        }
        saveConfig(cfg);
        if (wasCurrent) discovery.announce();
        return json(res, 200, { ok: true, avatar: cfg.avatar, removed: hash, uploads: listAvatarUploads(cfg.avatarHistory) });
      }

      if (url.pathname === "/peer/hello" && req.method === "POST") {
        const body = await readBody(req).catch(() => null);
        if (!body || body.proto !== PROTO || typeof body.nodeId !== "string") return json(res, 400, { error: "bad hello" });
        if (body.nodeId !== nodeId) {
          // 这个地址之前就收到过他的包吗？**必须在 recordHello 之前问**：它会把 `from` 也
          // 记进 ips，之后再问就永远为真。
          const knownFrom = discovery.hasAddr(body.nodeId, from);
          discovery.recordHello(body, from);
          // 通讯录里已经有的人：顺手把他的头像对齐（announce 每 10 秒来一次，这里几乎不落盘）。
          // 只对「来源地址对得上」的做：在线表是内存里的、30 秒就自愈，而这里写的是
          // `peers.json`，落盘之后对方离线也还留着 —— 不核对来源的话，局域网里谁都能
          // 拿别人的 nodeId 把头像永久改掉。（局域网本身是信任模型，消息 / 文件都不核对
          // 来源，这里只保证「落盘的那份」不比 announce 更轻信。）
          if (knownFrom) {
            relations.noteSeen({
              nodeId: body.nodeId,
              nickname: typeof body.nickname === "string" ? body.nickname : undefined,
              hostname: typeof body.hostname === "string" ? body.hostname : undefined,
              port: Number(body.port) || undefined,
              avatar: typeof body.avatar === "string" ? body.avatar : undefined,
            });
          }
        }
        if (cfg.hidden) return json(res, 200, { proto: PROTO, hidden: true });
        return json(res, 200, identity());
      }

      if (url.pathname === "/peer/refresh" && req.method === "POST") {
        if (!loopback) return json(res, 403, { error: "只对回环开放" });
        discovery.announce();
        return json(res, 200, { ok: true, online: discovery.online() });
      }

      if (url.pathname === "/peer/add" && req.method === "POST") {
        if (!loopback) return json(res, 403, { error: "只对回环开放" });
        const body = await readBody(req).catch(() => ({}));
        try {
          discovery.addManual(String(body?.addr ?? ""));
        } catch (err) {
          return json(res, 400, { error: (err as Error).message });
        }
        return json(res, 200, { ok: true, manual: cfg.manual });
      }

      if (url.pathname === "/peer/inbox" && req.method === "POST") {
        const body = await readBody(req).catch(() => null);
        if (!body) return json(res, 400, { error: "bad body", retryable: false });
        const result = await messages.accept(from, body);
        return json(res, result.status, result.body);
      }

      // 第 4 片：文件。三条都在局域网面上，但都没法绕过 begin（决定 13/24）：
      // token 只在收方 begin 成功后才存在，伪造 from 的人拿不到 token，写不进盘。
      if (url.pathname === "/peer/file/begin" && req.method === "POST") {
        const body = await readBody(req).catch(() => null);
        if (!body) return json(res, 400, { error: "bad begin", retryable: false });
        const result = await files.begin(from, body, (addr, who) => messages.verify(addr, who));
        return json(res, result.status, result.body);
      }

      if (url.pathname === "/peer/file/chunk" && req.method === "POST") {
        const token = url.searchParams.get("token") ?? "";
        const offset = Number(url.searchParams.get("offset"));
        const data = await readRaw(req, MAX_CHUNK).catch(() => null);
        if (!data) return json(res, 413, { error: "分块太大", retryable: false });
        const result = files.chunk(token, Number.isFinite(offset) ? offset : -1, data);
        return json(res, result.status, result.body);
      }

      if (url.pathname === "/peer/file/end" && req.method === "POST") {
        const result = files.end(url.searchParams.get("token") ?? "");
        return json(res, result.status, result.body);
      }

      if (url.pathname === "/peer/billiard/join" && req.method === "POST") {
        const body = await readBody(req).catch(() => null);
        if (!body) return json(res, 400, { error: "bad body", retryable: false });
        try {
          return json(res, 200, billiard.lanJoin(body));
        } catch (err) {
          return roomError(res, err);
        }
      }

      if (url.pathname === "/peer/billiard/state" && req.method === "GET") {
        try {
          return json(res, 200, billiard.lanState(url.searchParams));
        } catch (err) {
          return roomError(res, err);
        }
      }

      if (url.pathname === "/peer/billiard/shot" && req.method === "POST") {
        const body = await readBody(req).catch(() => null);
        if (!body) return json(res, 400, { error: "bad body", retryable: false });
        try {
          return json(res, 200, billiard.lanShot(body));
        } catch (err) {
          return roomError(res, err);
        }
      }

      if (url.pathname === "/peer/billiard/leave" && req.method === "POST") {
        const body = await readBody(req).catch(() => ({}));
        try {
          return json(res, 200, billiard.lanLeave(body));
        } catch (err) {
          return roomError(res, err);
        }
      }

      // 本机面（只给本机页面 / pi 工具）：开桌、邀请、加入、状态、出杆、离桌、关桌。
      if (url.pathname.startsWith("/billiard/") && !loopback) {
        return json(res, 403, { error: "只对回环开放" });
      }

      if (url.pathname === "/billiard/open" && req.method === "POST") {
        const body = await readBody(req).catch(() => ({}));
        try {
          return json(res, 200, { ok: true, state: billiard.open(body?.practice === true) });
        } catch (err) {
          return roomError(res, err);
        }
      }

      if (url.pathname === "/billiard/invite" && req.method === "POST") {
        const body = await readBody(req).catch(() => ({}));
        const to = Array.isArray(body?.to) ? body.to.map(String) : body?.to ? [String(body.to)] : [];
        if (!to.length) return json(res, 400, { error: "没有要邀请的人" });
        try {
          return json(res, 200, { ok: true, ...billiard.invite(to) });
        } catch (err) {
          return roomError(res, err);
        }
      }

      if (url.pathname === "/billiard/join" && req.method === "POST") {
        const body = await readBody(req).catch(() => ({}));
        try {
          return json(res, 200, { ok: true, state: await billiard.join(body ?? {}) });
        } catch (err) {
          return roomError(res, err);
        }
      }

      if (url.pathname === "/billiard/state" && req.method === "GET") {
        try {
          const since = Number(url.searchParams.get("since")) || 0;
          return json(res, 200, { ok: true, state: await billiard.state(since) });
        } catch (err) {
          return roomError(res, err);
        }
      }

      if (url.pathname === "/billiard/shot" && req.method === "POST") {
        const body = await readBody(req).catch(() => ({}));
        try {
          const rev = body?.rev === undefined ? undefined : Number(body.rev);
          const state = await billiard.shoot(Number(body?.power) || 0, Number(body?.aimX) || 0, Number(body?.aimY) || 0, rev);
          return json(res, 200, { ok: true, state });
        } catch (err) {
          return roomError(res, err);
        }
      }

      if (url.pathname === "/billiard/restart" && req.method === "POST") {
        try {
          return json(res, 200, { ok: true, state: billiard.restart() });
        } catch (err) {
          return roomError(res, err);
        }
      }

      if (url.pathname === "/billiard/leave" && req.method === "POST") {
        billiard.leave();
        return json(res, 200, { ok: true });
      }

      if (url.pathname === "/billiard/close" && req.method === "POST") {
        billiard.close();
        return json(res, 200, { ok: true });
      }

      // 以下三条只给本机页面 / pi 工具用。历史只在回环上可读（决定 4；隧道里那条 403 是设计好的）。
      if (url.pathname === "/threads" && req.method === "GET") {
        if (!loopback) return json(res, 403, { error: "只对回环开放" });
        return json(res, 200, {
          ok: true,
          threads: history.threads({
            online: discovery.online(),
            contacts: relations.list(),
            me: nodeId,
            meName: cfg.nickname,
            meta: (id) => threads.get(id),
            typing: (id) => messages.typing(id),
            pending: (id) => messages.pending(id),
            group: (id) => {
              const g = groups.get(id);
              return g ? { ...g, left: g.left === true } : null;
            },
          }),
        });
      }

      // 群聊：列表 + create / rename / invite / leave（都只在回环上）。
      if (url.pathname === "/groups" && req.method === "GET") {
        if (!loopback) return json(res, 403, { error: "只对回环开放" });
        return json(res, 200, { ok: true, groups: groups.list() });
      }
      if (url.pathname === "/groups" && req.method === "POST") {
        if (!loopback) return json(res, 403, { error: "只对回环开放" });
        const body = await readBody(req).catch(() => ({}));
        const ids = Array.isArray(body?.members) ? body.members.map((x: unknown) => String(x)).filter(Boolean) : [];
        const id = String(body?.id ?? "");
        try {
          activity.touch();
          const action = String(body?.action ?? "");
          if (action === "create")
            return json(res, 200, {
              ok: true,
              group: messages.createGroup(String(body?.name ?? ""), ids, {
                ...(id ? { id } : {}),
                ...(body?.announceOnly === true ? { announceOnly: true } : {}),
                // nodeId 的格式不在这里收紧（内网通其它地方也没要求 UUID）；是不是成员由 createGroup 校验（评审 #24）。
                ...(typeof body?.publisher === "string" && body.publisher ? { publisher: body.publisher } : {}),
              }),
            });
          if (action === "rename") return json(res, 200, { ok: true, group: messages.renameGroup(id, String(body?.name ?? "")) });
          if (action === "invite") return json(res, 200, { ok: true, group: messages.inviteGroup(id, ids) });
          if (action === "leave") return json(res, 200, { ok: true, group: messages.leaveGroup(id) });
          if (action === "rejoin") return json(res, 200, messages.rejoinGroup(id));
          if (action === "publisher") return json(res, 200, { ok: true, group: messages.claimPublisher(id) });
          return json(res, 400, { error: "action 只能是 create / rename / invite / leave / rejoin / publisher" });
        } catch (err) {
          return json(res, 400, { error: (err as Error).message });
        }
      }

      // 固定消息：本机落一条 pin，再通知对端 / 群成员。
      if (url.pathname === "/pin" && req.method === "POST") {
        if (!loopback) return json(res, 403, { error: "只对回环开放" });
        const body = await readBody(req).catch(() => ({}));
        try {
          return json(res, 200, messages.pin(String(body?.peer ?? ""), String(body?.id ?? ""), body?.on !== false));
        } catch (err) {
          return json(res, 400, { error: (err as Error).message });
        }
      }

      // 会话元数据（D299 / P1）：三个开关 + 已读水位 + 草稿，都只改本机那份小 json。
      if (url.pathname === "/threads/read" && req.method === "POST") {
        if (!loopback) return json(res, 403, { error: "只对回环开放" });
        const body = await readBody(req).catch(() => ({}));
        const peerId = String(body?.peer ?? "");
        if (!peerId) return json(res, 400, { error: "缺 peer" });
        const at = Number(body?.at);
        const id = String(body?.id ?? "");
        if (!Number.isFinite(at) || !id) return json(res, 400, { error: "缺 at / id" });
        // 送来的水位是页面看到的「最后一条」，可落盘顺序是**到达**顺序：文件走 begin/chunk/end，
        // 后到的图可能比它上面那条记录包更早发出（`at` 是发送方的时间）。只按送来的那条打水位，
        // 那条「更早发出、更晚到达」的就永远落在水位之后 —— 未读徽标卡在 1 清不掉
        // （2026-11-27 本机「邓亚文」会话：记录包 at=…728610 在前，文件 at=…727599 在后）。
        // 兜底到这条会话里 `{at,id}` 的最大值：用户打开 / 贴底看了这个会话，尾巴上每一条
        // 都在眼前（页面按到达顺序画，最后一条就是屏幕上最下面那条）。
        // 但只能扫到「送来那条」为止：页面算出 last 之后、POST 到达之前可能又落盘了几条，
        // 那几条用户根本没看到，跟着标已读还会给对方发出错的回执。找不到送来那条
        // （不在尾部窗口里）就原样采信，不乱推。
        let mark = { at, id };
        const tail = history.read(peerId, 2000);
        const stop = tail.findIndex((entry) => entry.id === id);
        if (stop >= 0) {
          for (const entry of tail.slice(0, stop + 1)) {
            if (afterWatermark(entry, mark.at, mark.id)) mark = { at: entry.at, id: entry.id };
          }
        }
        // 水位往前走了才回「已读」：告诉这段里发过消息的人。
        const before = threads.get(peerId);
        const moved = before.readAt === undefined || afterWatermark(mark, before.readAt, before.readId ?? "");
        const meta = threads.setRead(peerId, mark);
        if (moved) {
          try {
            messages.sendRead(peerId, { at: before.readAt, id: before.readId }, mark);
          } catch (err) {
            console.warn(`[peer] 已读回执没发出去：${(err as Error).message}`);
          }
        }
        return json(res, 200, { ok: true, meta });
      }

      if (url.pathname === "/threads/patch" && req.method === "POST") {
        if (!loopback) return json(res, 403, { error: "只对回环开放" });
        const body = await readBody(req).catch(() => ({}));
        const peerId = String(body?.peer ?? "");
        if (!peerId) return json(res, 400, { error: "缺 peer" });
        const patch: Record<string, unknown> = {};
        if (typeof body?.pinned === "boolean") patch.pinned = body.pinned;
        if (typeof body?.muted === "boolean") patch.muted = body.muted;
        if (typeof body?.draft === "string") {
          try {
            threads.setDraft(peerId, body.draft);
          } catch (err) {
            return json(res, 400, { error: (err as Error).message });
          }
        }
        if (patch.pinned !== undefined || patch.muted !== undefined) threads.patch(peerId, patch);
        // 标为未读（Teams 那个）：把已读水位退到对方最后一条消息之前，这条又算进未读。
        if (body?.unread === true) {
          const me = nodeId;
          const tail = history.read(peerId, 200);
          const last = [...tail].reverse().find((e) => e.from.nodeId !== me && (e.kind === "text" || e.kind === "file" || e.kind === "note"));
          if (last) threads.patch(peerId, { readAt: last.at - 1, readId: null });
        }
        return json(res, 200, { ok: true, meta: threads.get(peerId) });
      }

      if (url.pathname === "/messages" && req.method === "GET") {
        if (!loopback) return json(res, 403, { error: "只对回环开放" });
        const peerId = url.searchParams.get("peer") ?? "";
        if (!peerId) return json(res, 400, { error: "缺 peer" });
        const limit = Math.min(500, Math.max(1, Number(url.searchParams.get("limit")) || 200));
        return json(res, 200, { ok: true, peer: peerId, entries: messages.view(peerId, limit) });
      }

      // P2：重发**同一条**消息（同一个 id），不造新消息。
      if (url.pathname === "/send/retry" && req.method === "POST") {
        if (!loopback) return json(res, 403, { error: "只对回环开放" });
        const body = await readBody(req).catch(() => ({}));
        try {
          return json(res, 200, messages.retry(String(body?.peer ?? ""), String(body?.id ?? "")));
        } catch (err) {
          return json(res, 400, { error: (err as Error).message });
        }
      }

      // P3：撤回（本机落灰条 + 通知对端）与输入中（不落盘、不重试）。
      if (url.pathname === "/recall" && req.method === "POST") {
        if (!loopback) return json(res, 403, { error: "只对回环开放" });
        const body = await readBody(req).catch(() => ({}));
        try {
          return json(res, 200, messages.recall(String(body?.peer ?? ""), String(body?.id ?? "")));
        } catch (err) {
          return json(res, 400, { error: (err as Error).message });
        }
      }

      // 表情回应：本机落一条 react，再通知对端（对端不在线就只在本机）。
      if (url.pathname === "/react" && req.method === "POST") {
        if (!loopback) return json(res, 403, { error: "只对回环开放" });
        const body = await readBody(req).catch(() => ({}));
        try {
          return json(res, 200, messages.react(String(body?.peer ?? ""), String(body?.id ?? ""), String(body?.emoji ?? ""), body?.on !== false));
        } catch (err) {
          return json(res, 400, { error: (err as Error).message });
        }
      }

      if (url.pathname === "/typing" && req.method === "POST") {
        if (!loopback) return json(res, 403, { error: "只对回环开放" });
        const body = await readBody(req).catch(() => ({}));
        activity.touch();
        void messages.sendTyping(String(body?.peer ?? ""));
        return json(res, 200, { ok: true });
      }

      // P4：页面还开着就是「人在」——away 只在没人动 10 分钟后才成立。
      if (url.pathname === "/presence" && req.method === "POST") {
        if (!loopback) return json(res, 403, { error: "只对回环开放" });
        activity.touch();
        return json(res, 200, { ok: true, status: activity.status() });
      }

      if (url.pathname === "/send" && req.method === "POST") {
        if (!loopback) return json(res, 403, { error: "只对回环开放" });
        const body = await readBody(req).catch(() => ({}));
        try {
          const via = body?.via === "pi" ? ("pi" as const) : undefined;
          // 引用（P3）：只带 id + 一小段摘录，不把整段原文塞进信封。
          const replyTo =
            body?.replyTo && typeof body.replyTo === "object" && typeof body.replyTo.id === "string"
              ? {
                  id: String(body.replyTo.id),
                  from: String(body.replyTo.from ?? ""),
                  excerpt: String(body.replyTo.excerpt ?? "").slice(0, 120),
                }
              : undefined;
          activity.touch();
          const result = messages.send(String(body?.peer ?? ""), String(body?.text ?? ""), via, replyTo, {
            priority: body?.priority,
            topic: body?.topic,
            ...(body?.announce ? { announce: body.announce } : {}),
          });
          return json(res, 200, result);
        } catch (err) {
          return json(res, 400, { error: (err as Error).message });
        }
      }

      if (url.pathname === "/send/mixed" && req.method === "POST") {
        if (!loopback) return json(res, 403, { error: "只对回环开放" });
        const body = await readBody(req).catch(() => ({}));
        try {
          activity.touch();
          if (!Array.isArray(body?.parts)) throw new Error("混合内容格式无效");
          const peerId = String(body?.peer ?? "");
          assertMixedPeerSupport(peerId);
          // 先把所有附件验一遍再开始传：第二个文件不对时，第一个不该已经在后台传给对方。
          const sizes: number[] = [];
          for (const part of body.parts) {
            if (part?.kind !== "file" || typeof part.path !== "string") continue;
            const stat = part.path ? fs.statSync(part.path, { throwIfNoEntry: false }) : undefined;
            if (!stat?.isFile()) throw new Error("附件不是有效文件");
            sizes.push(stat.size);
          }
          // 带 path 的片段上面已按 stat 计过，这里只算已上传（只有 file 元数据）的，别重复计。
          for (const part of body.parts) {
            if (part?.kind === "file" && typeof part.path !== "string" && typeof part.file?.size === "number") sizes.push(part.file.size);
          }
          validateMixedAttachmentSizes(sizes);
          const parts = [];
          for (const part of body.parts) {
            if (part?.kind === "file" && typeof part.path === "string") {
              // 只登记并在后台传，立刻返回：桥等这个请求只有 4 秒。
              parts.push(files.sendMixedAttachment(peerId, part.path, String(part.name ?? path.basename(part.path))));
            } else {
              parts.push(part);
            }
          }
          return json(res, 200, messages.sendMixed(peerId, parts, normalizeReplyTo(body?.replyTo), { priority: body?.priority }));
        } catch (err) {
          return json(res, 400, { error: (err as Error).message });
        }
      }

      // 补发公告（D451）：发布者刚拉起一个成员时，把这个组里最近几条公告单播给他。
      if (url.pathname === "/announce/replay" && req.method === "POST") {
        if (!loopback) return json(res, 403, { error: "只对回环开放" });
        const body = await readBody(req).catch(() => ({}));
        try {
          activity.touch();
          // 只认 number：字符串 "5" 这种「看着能用」的输入一律走默认值（评审 #10）。
          const raw = typeof body?.limit === "number" ? body.limit : REPLAY_DEFAULT;
          const limit = Number.isFinite(raw) ? Math.max(0, Math.min(REPLAY_MAX, raw)) : REPLAY_DEFAULT;
          return json(res, 200, messages.replayAnnouncements(String(body?.group ?? ""), String(body?.peer ?? ""), limit));
        } catch (err) {
          return json(res, 400, { error: (err as Error).message });
        }
      }

      // 记录包（#507）：一条 kind:"note" 的消息；截图本体随后由页面逐张走 /files/send。
      if (url.pathname === "/note" && req.method === "POST") {
        if (!loopback) return json(res, 403, { error: "只对回环开放" });
        const body = await readBody(req).catch(() => ({}));
        try {
          activity.touch();
          const result = messages.sendNote(String(body?.peer ?? ""), body?.note);
          return json(res, 200, result);
        } catch (err) {
          return json(res, 400, { error: (err as Error).message });
        }
      }

      // pi 的三个工具里「找人」这一步（第 5 片，决定 33）：昵称可以重名，
      // 所以必须把 nodeId 一起给模型，让它下次直接用 id。
      if (url.pathname === "/tools/find" && req.method === "GET") {
        if (!loopback) return json(res, 403, { error: "只对回环开放" });
        const q = (url.searchParams.get("q") ?? "").trim().toLowerCase();
        const online = new Map(discovery.online().map((peer) => [peer.nodeId, peer]));
        const seen = new Set<string>();
        const rows: Record<string, unknown>[] = [];
        const push = (nodeId: string, nickname: string, hostname: string, port: number): void => {
          if (seen.has(nodeId)) return;
          seen.add(nodeId);
          rows.push({ nodeId, nickname, hostname, port, online: online.has(nodeId), friend: relations.isFriend(nodeId) });
        };
        for (const contact of relations.list()) push(contact.nodeId, contact.nickname, contact.hostname, contact.port);
        for (const peer of online.values()) push(peer.nodeId, peer.nickname, peer.hostname, peer.port);
        const hit = q ? rows.filter((row) => `${row.nickname} ${row.hostname} ${row.nodeId}`.toLowerCase().includes(q)) : rows;
        return json(res, 200, { ok: true, peers: hit.slice(0, 20) });
      }

      // 第 3 片：通讯录。收藏 / 删除 / 接受都在这里改，对方只收到一条控制消息。
      if (url.pathname === "/contacts" && req.method === "GET") {
        if (!loopback) return json(res, 403, { error: "只对回环开放" });
        const onlinePeers = discovery.online();
        const online = new Map(onlinePeers.map((peer) => [peer.nodeId, peer]));
        const known = new Set<string>();
        const contacts = relations.list().map((contact) => {
          known.add(contact.nodeId);
          const peer = online.get(contact.nodeId);
          return { ...contact, quick: contact.quick ?? false, ignored: ignored.has(contact.nodeId), online: Boolean(peer), addr: peer?.addr ?? "", livePort: peer?.port ?? 0, avatar: peer?.avatar || contact.avatar || "" };
        });
        for (const peer of onlinePeers) {
          // 忽略名单只过滤由在线表合并出来的无关系行：已有关系的人照样列出来。
          if (peer.nodeId === nodeId || known.has(peer.nodeId) || ignored.has(peer.nodeId)) continue;
          contacts.push({
            nodeId: peer.nodeId,
            nickname: peer.nickname,
            hostname: peer.hostname,
            port: peer.port,
            quick: false,
            friend: false,
            favorite: false,
            incoming: false,
            outgoing: false,
            ignored: false,
            at: peer.lastSeen,
            online: true,
            addr: peer.addr,
            livePort: peer.port,
            avatar: peer.avatar || "",
          });
        }
        return json(res, 200, { ok: true, contacts });
      }

      if (url.pathname === "/friend" && req.method === "POST") {
        if (!loopback) return json(res, 403, { error: "只对回环开放" });
        const body = await readBody(req).catch(() => ({}));
        const peerId = String(body?.peer ?? "");
        const action = String(body?.action ?? "");
        const who = discovery.byId(peerId);
        if (!peerId) return json(res, 400, { error: "缺 peer" });
        try {
          if (action === "request") {
            if (!who) return json(res, 400, { error: "这个人已经不在线了" });
            messages.sendControl(peerId, "friend-request");
            return json(res, 200, { ok: true, contact: relations.get(peerId) });
          }
          // 快捷添加只认 30 秒在线窗口（不是 5 分钟 IP 宽松窗口），离线直接拒、不进补投。
          if (action === "quick") {
            if (!discovery.online().some((peer) => peer.nodeId === peerId)) {
              return json(res, 400, { error: "对方已离线，等他上线再试" });
            }
            messages.sendControl(peerId, "friend-quick");
            return json(res, 200, { ok: true, contact: relations.get(peerId) });
          }
          if (action === "accept") {
            const known = relations.get(peerId);
            if (!known?.incoming) return json(res, 400, { error: "没有待接受的请求" });
            if (!who) return json(res, 400, { error: "他不在线，等他在线再接受（否则他不知道）" });
            relations.accept({ nodeId: peerId, nickname: known.nickname, hostname: known.hostname, port: known.port });
            messages.sendControl(peerId, "friend-accept");
            return json(res, 200, { ok: true, contact: relations.get(peerId) });
          }
          if (action === "favorite") {
            // 由在线表合并出来的「附近的人」还没有关系记录：收藏时当场建一行本机备注。
            const known = relations.get(peerId) ?? who;
            if (!known) return json(res, 400, { error: "不在通讯录里" });
            relations.favorite({ nodeId: peerId, nickname: known.nickname, hostname: known.hostname, port: known.port }, Boolean(body?.on));
            return json(res, 200, { ok: true, contact: relations.get(peerId) });
          }
          // D303：改备注名。只写本机的关系记录，不发给对方（对方改自己的名字也不覆盖它）。
          if (action === "rename") {
            const name = String(body?.name ?? "").trim().replace(/\s+/g, " ").slice(0, 40);
            if (!name) return json(res, 400, { error: "名字不能是空的" });
            const known = relations.get(peerId) ?? who;
            if (!known) return json(res, 400, { error: "这个人已经不在线了：刷新在线列表再试" });
            relations.rename({ nodeId: peerId, nickname: known.nickname, hostname: known.hostname, port: known.port }, name);
            return json(res, 200, { ok: true, contact: relations.get(peerId) });
          }
          if (action === "remove") {
            // 移除有关系的人：先清关系，再写忽略，否则下一轮在线表会把他合并回来。
            relations.remove(peerId);
            ignored.add(peerId);
            return json(res, 200, { ok: true });
          }
          return json(res, 400, { error: "未知动作" });
        } catch (err) {
          return json(res, 400, { error: (err as Error).message });
        }
      }

      // 第 4 片：本机侧。发文件走「传路径」而不是「传字节」——页面、peer 在同一台机器上，
      // 让 peer 直接读盘比浏览器先把 2 GB 塞进 base64 再吐出来快得多；剪贴板里的图走 upload 兜底。
      // 不对好友做闸门（D300）：这里是**本机用户自己选的**文件和收件人，拦它没有意义。
      if (url.pathname === "/files/send" && req.method === "POST") {
        if (!loopback) return json(res, 403, { error: "只对回环开放" });
        const body = await readBody(req).catch(() => ({}));
        const peerId = String(body?.peer ?? "");
        const file = String(body?.path ?? "");
        if (!peerId || !file) return json(res, 400, { error: "缺 peer 或 path" });
        try {
          const stat = fs.statSync(file);
          if (!stat.isFile()) return json(res, 400, { error: "这不是一个文件" });
          const name = String(body?.name ?? "") || path.basename(file);
          return json(res, 200, await files.send(peerId, file, name));
        } catch (err) {
          return json(res, 400, { error: (err as Error).message });
        }
      }

      if (url.pathname === "/files/upload" && req.method === "POST") {
        if (!loopback) return json(res, 403, { error: "只对回环开放" });
        const peerId = url.searchParams.get("peer") ?? "";
        const name = url.searchParams.get("name") ?? "粘贴的图片.png";
        if (!peerId) return json(res, 400, { error: "缺 peer" });
        const mixed = url.searchParams.get("mixed") === "true";
        try {
          if (mixed) assertMixedPeerSupport(peerId);
        } catch (err) {
          return json(res, 400, { error: (err as Error).message });
        }
        const data = await readRaw(req, 64 * 1024 * 1024).catch(() => null);
        if (!data) return json(res, 413, { error: "太大了（上限 64 MB）" });
        const tmp = path.join(statePath("out"), `up-${randomUUID()}${path.extname(name)}`);
        fs.writeFileSync(tmp, data);
        if (mixed) {
          try {
            return json(res, 200, files.sendMixedAttachment(peerId, tmp, name, { keepLocalCopy: true }));
          } finally {
            fs.rmSync(tmp, { force: true });
          }
        }
        return json(res, 200, await files.send(peerId, tmp, name));
      }

      // 「我的表情」：本机收藏的小图。列表 / 收藏（原始字节）/ 删除 / 取图 / 发给某人。
      if (url.pathname === "/stickers" && req.method === "GET") {
        if (!loopback) return json(res, 403, { error: "只对回环开放" });
        return json(res, 200, { ok: true, stickers: listStickers() });
      }
      if (url.pathname === "/stickers/add" && req.method === "POST") {
        if (!loopback) return json(res, 403, { error: "只对回环开放" });
        const data = await readRaw(req, MAX_STICKER_BYTES).catch(() => null);
        if (!data) return json(res, 413, { error: "表情太大了（上限 5 MB）" });
        try {
          return json(res, 200, { ok: true, sticker: addSticker(url.searchParams.get("name") ?? "表情.png", data) });
        } catch (err) {
          return json(res, 400, { error: (err as Error).message });
        }
      }
      if (url.pathname === "/stickers/remove" && req.method === "POST") {
        if (!loopback) return json(res, 403, { error: "只对回环开放" });
        const body = await readBody(req).catch(() => ({}));
        return json(res, 200, { ok: removeSticker(String(body?.id ?? "")) });
      }
      if (url.pathname === "/stickers/raw" && req.method === "GET") {
        if (!loopback) return json(res, 403, { error: "只对回环开放" });
        const file = stickerPath(url.searchParams.get("id") ?? "");
        if (!file) return json(res, 404, { error: "没有这个表情" });
        const stat = fs.statSync(file);
        res.writeHead(200, { "content-type": mimeOf(file), "content-length": stat.size, "cache-control": "private, max-age=86400" });
        return void fs.createReadStream(file).pipe(res);
      }
      if (url.pathname === "/stickers/send" && req.method === "POST") {
        if (!loopback) return json(res, 403, { error: "只对回环开放" });
        const body = await readBody(req).catch(() => ({}));
        const peerId = String(body?.peer ?? "");
        if (!peerId) return json(res, 400, { error: "缺 peer" });
        try {
          const copy = stickerCopy(String(body?.id ?? ""));
          return json(res, 200, await files.send(peerId, copy.path, copy.name));
        } catch (err) {
          return json(res, 400, { error: (err as Error).message });
        }
      }

      if (url.pathname === "/files/retry-mixed" && req.method === "POST") {
        if (!loopback) return json(res, 403, { error: "只对回环开放" });
        const body = await readBody(req).catch(() => ({}));
        const peerId = String(body?.peer ?? "");
        const id = String(body?.id ?? "");
        try {
          assertMixedPeerSupport(peerId);
          return json(res, 200, files.retryMixedAttachment(peerId, id));
        } catch (err) {
          return json(res, 400, { error: (err as Error).message });
        }
      }

      // D209：收件目录里那份文件的绝对路径。站内翻页 / 「用本机程序打开」都要它，
      // 只回环——和 /files 同一道门（能拿字节能拿路径）。
      if (url.pathname === "/files/meta" && req.method === "GET") {
        if (!loopback) return json(res, 403, { error: "只对回环开放" });
        const stored = files.storedPath(url.searchParams.get("id") ?? "");
        if (!stored) return json(res, 404, { error: "没有这个文件" });
        return json(res, 200, { ok: true, path: stored.path, name: stored.name, size: stored.size, mime: stored.mime });
      }

      if (url.pathname === "/files" && req.method === "GET") {
        if (!loopback) return json(res, 403, { error: "只对回环开放" });
        const stored = files.storedPath(url.searchParams.get("id") ?? "");
        if (!stored) return json(res, 404, { error: "没有这个文件" });
        let stat: fs.Stats;
        try {
          stat = fs.statSync(stored.path);
        } catch {
          return json(res, 404, { error: "文件已经被挪走或删掉了" });
        }
        const type = typeOf(stored.name, stored.mime);
        const head: Record<string, string | number> = {
          "content-type": type,
          "content-length": stat.size,
          "content-disposition": `${inlineType(type) ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(stored.name)}`,
          "cache-control": "private, max-age=60",
          "x-content-type-options": "nosniff",
        };
        // 别人发来的网页：沙箱里渲染（D302）。没有这一条，页面里点开就是下载或源码。
        if (isHtmlType(type)) head["content-security-policy"] = SANDBOX_CSP;
        res.writeHead(200, head);
        return void fs.createReadStream(stored.path).pipe(res);
      }

      if (url.pathname === "/fs" && req.method === "GET") {
        if (!loopback) return json(res, 403, { error: "只对回环开放" });
        try {
          return json(res, 200, { ok: true, ...listDir(url.searchParams.get("path") ?? "") });
        } catch (err) {
          return json(res, 400, { error: (err as Error).message });
        }
      }

      // 选择器里的「预览」（D304）：把本机一份文件的字节原样吐回去（inline），
      // 让页面能在发送之前看一眼。只认回环，单文件上限 64 MB。
      // 不比 `/files/send` 多开什么口子 —— 那个本来就能把任意本机路径发出去。
      if (url.pathname === "/fs/raw" && req.method === "GET") {
        if (!loopback) return json(res, 403, { error: "只对回环开放" });
        const file = path.resolve(url.searchParams.get("path") ?? "");
        let stat: fs.Stats;
        try {
          stat = fs.statSync(file);
        } catch {
          return json(res, 404, { error: "没有这个文件" });
        }
        if (!stat.isFile()) return json(res, 400, { error: "这不是一个文件" });
        if (stat.size > 64 * 1024 * 1024) return json(res, 413, { error: "太大了（上限 64 MB）" });
        const raw = mimeOf(file);
        const rawHead: Record<string, string | number> = {
          "content-type": raw,
          "content-length": stat.size,
          "content-disposition": `inline; filename*=UTF-8''${encodeURIComponent(path.basename(file))}`,
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
        };
        if (isHtmlType(raw)) rawHead["content-security-policy"] = SANDBOX_CSP;
        res.writeHead(200, rawHead);
        return void fs.createReadStream(file).pipe(res);
      }

      if (url.pathname === "/transfers" && req.method === "GET") {
        if (!loopback) return json(res, 403, { error: "只对回环开放" });
        return json(res, 200, { ok: true, transfers: files.transfers_(), free: files.free() });
      }

      // 局域网市场：清单与字节对 LAN 开放，发布/镜像/删除只认本机 bridge（D248）。
      if (url.pathname === "/market/manifest" && req.method === "GET") {
        return json(res, 200, manifestResponse(nodeId, cfg.nickname, os.hostname()));
      }

      if (url.pathname === "/market/blob" && req.method === "GET") {
        const sha = (url.searchParams.get("sha256") ?? "").toLowerCase();
        const file = touchBlob(sha);
        if (!file) return json(res, 404, { error: "本机没有这个包字节" });
        const stat = fs.statSync(file);
        res.writeHead(200, {
          "content-type": "application/octet-stream",
          "content-length": stat.size,
          "cache-control": "no-store",
        });
        return void fs.createReadStream(file).pipe(res);
      }

      if (url.pathname === "/market/publish" && req.method === "POST") {
        if (!loopback) return json(res, 403, { error: "只对回环开放" });
        let frame: Buffer;
        try {
          frame = await readRaw(req, MAX_MARKET_FRAME);
        } catch {
          return json(res, 413, { error: "太大了（上限 64 MB）" });
        }
        try {
          const parsed = parseFrame(frame);
          const out = ingest(parsed.manifest, parsed.zip, nodeId);
          if (!out.ok) return json(res, 400, { error: out.error });
          return json(res, 200, { ok: true });
        } catch (err) {
          return json(res, 400, { error: (err as Error).message });
        }
      }

      return json(res, 404, { error: "not found" });
    } catch (err) {
      return json(res, 500, { error: (err as Error).message });
    }
  });
}
