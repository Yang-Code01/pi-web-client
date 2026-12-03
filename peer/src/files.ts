import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID, type Hash } from "node:crypto";
import { pipeline } from "node:stream/promises";
import { statePath, writeJson } from "./config.ts";
import type { PeerConfig } from "./config.ts";
import { PROTO, VERSION } from "./config.ts";
import type { Discovery } from "./discovery.ts";
import type { Entry, History, PeerIdentity } from "./history.ts";
import { canWriteGroup, isGroupId, type GroupGate } from "./groups.ts";
import { uuidv7 } from "./ids.ts";
import { imageSize, type ImageSize } from "./image.ts";
import { validateMixedAttachmentSizes } from "./mixed-message.ts";

/** 分块大小：1 MB。局域网里 TCP 已经帮我们做了分片，再切细只多几个 RTT。 */
export const CHUNK = 1024 * 1024;

/** 收件目录所在盘的下限（决定 20）：留 5 GB 与 10%，两个都要满。 */
const KEEP_BYTES = 5 * 1024 * 1024 * 1024;
const KEEP_RATIO = 0.1;

/** token 的有效期，每次收到分块就往后推（决定 24）。 */
const TOKEN_MS = 60_000;

const MIME: Record<string, string> = {
  // 图片
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
  ".avif": "image/avif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  // 文档
  ".pdf": "application/pdf",
  ".txt": "text/plain;charset=utf-8",
  ".log": "text/plain;charset=utf-8",
  ".md": "text/markdown;charset=utf-8",
  ".markdown": "text/markdown;charset=utf-8",
  ".json": "application/json",
  ".csv": "text/csv;charset=utf-8",
  ".tsv": "text/tab-separated-values;charset=utf-8",
  ".xml": "application/xml",
  ".yaml": "text/yaml;charset=utf-8",
  ".yml": "text/yaml;charset=utf-8",
  // 网页 / 前端：以前只有这一行没有 —— 收到的 report.html 变成 octet-stream，预览里就成源码了（D302）。
  ".html": "text/html;charset=utf-8",
  ".htm": "text/html;charset=utf-8",
  ".xhtml": "application/xhtml+xml",
  ".css": "text/css;charset=utf-8",
  ".js": "text/javascript;charset=utf-8",
  ".mjs": "text/javascript;charset=utf-8",
  // 压缩包
  ".zip": "application/zip",
  ".gz": "application/gzip",
  // Office（页面上都只能交给本机程序，但类型得对，才知道「这是 Office」）
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".xlsm": "application/vnd.ms-excel.sheet.macroEnabled.12",
  ".xls": "application/vnd.ms-excel",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".doc": "application/msword",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".pptm": "application/vnd.ms-powerpoint.presentation.macroEnabled.12",
  ".ppsx": "application/vnd.openxmlformats-officedocument.presentationml.slideshow",
  ".ppt": "application/vnd.ms-powerpoint",
  ".odt": "application/vnd.oasis.opendocument.text",
  ".ods": "application/vnd.oasis.opendocument.spreadsheet",
  ".odp": "application/vnd.oasis.opendocument.presentation",
  // 影音
  ".mp4": "video/mp4",
  ".m4v": "video/x-m4v",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".mkv": "video/x-matroska",
  ".avi": "video/x-msvideo",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".oga": "audio/ogg",
  ".opus": "audio/ogg",
  ".flac": "audio/flac",
  ".aac": "audio/aac",
};

export function mimeOf(name: string): string {
  return MIME[path.extname(name).toLowerCase()] ?? "application/octet-stream";
}

/** 泛型值：老版本对认不出来的后缀（含 .html）写的都是它。 */
const GENERIC_MIME = /^application\/(octet-stream|x-zip-compressed)$/i;

/**
 * 该按什么类型回这份文件。历史里的 mime 是发的时候写的，可能来自还没有 `.html` 那张表的旧版本，
 * 所以「泛型 + 名字认得出」时按名字重算一遍；名字也认不出才当真用泛型。
 */
export function typeOf(name: string, stored?: string): string {
  if (stored && !GENERIC_MIME.test(stored.trim())) return stored;
  return mimeOf(name);
}

/** 能在页面里直接看（`Content-Disposition: inline`）的类型。 */
export function inlineType(type: string): boolean {
  const t = type.split(";")[0].trim().toLowerCase();
  return (
    t.startsWith("image/") ||
    t.startsWith("text/") ||
    t.startsWith("video/") ||
    t.startsWith("audio/") ||
    t === "application/pdf" ||
    t === "application/json" ||
    t === "application/xml" ||
    t === "application/xhtml+xml"
  );
}

/**
 * HTML 一律在沙箱里渲染：字节是别人发来的，给个 `sandbox`（不带 `allow-same-origin`）
 * 它就跑不进本站的 localStorage / cookie / 同源接口。令牌词表与页面那侧共用一份，见 `./sandbox.ts`。
 */
export { SANDBOX_CSP, SANDBOX_TOKENS } from "./sandbox.ts";

export function isHtmlType(type: string): boolean {
  const t = type.split(";")[0].trim().toLowerCase();
  return t === "text/html" || t === "application/xhtml+xml";
}

export interface Transfer {
  id: string;
  peerId: string;
  /**
   * 群文件落在哪个群。1:1 没有这个字段 —— 页面用 `thread ?? peerId` 认「这条该画在哪个会话」：
   * 群文件的两个方向 peerId 含义不同（发出去是群 id，收进来是发件人），只有这个字段对得上。
   */
  thread?: string;
  direction: "out" | "in";
  name: string;
  size: number;
  bytes: number;
  status: "sending" | "receiving" | "done" | "failed";
  error?: string;
  at: number;
  /**
   * 还没送出去、在等对方上线（#882 / D521）：`status` 仍是 `sending`，
   * 但页面该说「等他上线」而不是画个 0% 的进度条。
   */
  waiting?: boolean;
}

interface Waiting {
  token: string;
  messageId: string;
  peerId: string;
  /** 群文件：落到哪个群会话（没有就是 1:1，落到 `peerId`）。 */
  thread?: string;
  from?: PeerIdentity;
  name: string;
  size: number;
  mime: string;
  sha256: string;
  mixed?: boolean;
  part: string;
  received: number;
  at: number;
  /**
   * 边收边算的 sha256。分块只能按序写（offset 必须正好接上），所以喂进来的顺序就是文件顺序。
   * 以前在 `end` 里同步把整份文件重读一遍：几 GB 时整个 peer 卡住十几秒，
   * 发送方等 `end` 的 8 秒先超时，报「失败」—— 其实我这边收好了。
   */
  hash: Hash;
}

export interface FileResult {
  status: number;
  body: unknown;
}

/**
 * `<entryId>` → 磁盘上的位置，**两个方向共用**：
 * - 收到的文件落在收件目录（`end` 时登记）；
 * - 自己发出去的文件指向它的原路径（`send()` 时登记）—— 卡片上的「预览」要用它。
 * 历史里只有一张卡片，文件本体不动。
 */
type Stored = Record<string, { path: string; name: string; size: number; mime: string }>;
type PendingMixedFile = {
  id: string;
  thread: string;
  path: string;
  name: string;
  size: number;
  sha256: string;
  peers: string[];
  /** 进补投队列的时间；超过 `MIXED_PENDING_MS` 就放弃。 */
  at: number;
  /** 按收件人记的失败次数与下次可试时间（退避）。 */
  tries?: Record<string, number>;
  nextAt?: Record<string, number>;
  /**
   * 普通文件（拖进对话 / 群文件）而不是混合消息的附件：推过去时对方要落卡片，
   * 发送方这张卡片也可能还没落（`needsCard`）。老记录没有这个字段 = 混合附件。
   */
  plain?: boolean;
  /** 发送方这边还没落文件卡片：推成功后补一张（#882 / D521）。 */
  needsCard?: boolean;
};

/** 附件 / 文件的补投期限，与 outbox 的 7 天对齐（#882 / D521）。 */
const MIXED_PENDING_MS = Number(process.env.PI_PEER_EXPIRE_MS) || 7 * 24 * 3600_000;
const MIXED_RETRY_MAX_MS = 10 * 60_000;
/** 每个收件人待发送附件的合计上限（#882 / D521）。 */
const MAX_PENDING_BYTES = 2 * 1024 ** 3;

export class Files {
  private tokens = new Map<string, Waiting>();
  private transfers = new Map<string, Transfer>();
  private stored: Stored = {};
  private mixedPending = new Map<string, PendingMixedFile>();
  private flushingMixed = false;

  constructor(
    private readonly ctx: {
      cfg: PeerConfig;
      nodeId: string;
      discovery: Discovery;
      history: History;
      log: (msg: string) => void;
      /** 群：成员（不含我）；不认识这个群 / 我已退出时是 `null`。 */
      groupMembers?: (groupId: string) => string[] | null;
      /** 群是不是只读更新组、发布者是谁（D451）：收文件时也要拦非发布者。 */
      groupAnnounceOnly?: (groupId: string) => GroupGate | null;
    },
  ) {
    for (const dir of [this.inbox(), statePath("out")]) fs.mkdirSync(dir, { recursive: true });
    this.loadStored();
    this.loadMixedPending();
    this.ctx.discovery.on("change", () => void this.flushMixedPending());
    setInterval(() => {
      this.prune();
      void this.flushMixedPending();
    }, 5_000).unref();
  }

  inbox(): string {
    return this.ctx.cfg.inbox;
  }

  private filesFile(): string {
    return statePath("files.json");
  }

  private loadStored(): void {
    try {
      this.stored = JSON.parse(fs.readFileSync(this.filesFile(), "utf8")) as Stored;
    } catch {
      this.stored = {};
    }
  }

  private mixedPendingFile(): string {
    return statePath("mixed-files-outbox.json");
  }

  private loadMixedPending(): void {
    try {
      const rows = JSON.parse(fs.readFileSync(this.mixedPendingFile(), "utf8")) as PendingMixedFile[];
      if (!Array.isArray(rows)) return;
      for (const row of rows) {
        if (
          row &&
          typeof row.id === "string" &&
          typeof row.thread === "string" &&
          typeof row.path === "string" &&
          Array.isArray(row.peers)
        ) {
          this.mixedPending.set(row.id, {
            ...row,
            peers: row.peers.filter((peer): peer is string => typeof peer === "string"),
            at: Number.isFinite(row.at) ? row.at : Date.now(),
          });
        }
      }
    } catch {
      /* first run */
    }
  }

  private saveMixedPending(): void {
    try {
      writeJson(this.mixedPendingFile(), [...this.mixedPending.values()]);
    } catch (err) {
      this.ctx.log(`混合附件补投队列写不进去：${(err as Error).message}`);
    }
  }

  /**
   * 这些附件对这个收件人还没就绪：还在传，或者在群补投队列里等他。
   * outbox 据此挡住混合消息，避免对方先收到一条「附件不存在」的消息。
   */
  mixedPendingFor(peerId: string, fileIds: string[]): boolean {
    return fileIds.some((id) => {
      const transfer = this.transfers.get(id);
      if (transfer?.direction === "out" && transfer.status === "sending") return true;
      return this.mixedPending.get(id)?.peers.includes(peerId) ?? false;
    });
  }

  private async flushMixedPending(): Promise<void> {
    if (this.flushingMixed || !this.mixedPending.size) return;
    this.flushingMixed = true;
    // ready：有人刚收到附件，或附件被放弃 —— 两种都要让 outbox 立刻重看被挡住的消息。
    const ready = new Set<string>();
    let changed = false;
    try {
      const now = Date.now();
      for (const pending of this.mixedPending.values()) {
        // 和 outbox 同一个期限：消息 24 小时没送到就算失败，附件不该比它活得久。
        if (now - pending.at > MIXED_PENDING_MS || !fs.existsSync(pending.path)) {
          this.ctx.log(
            `混合附件 ${pending.name} 放弃补投（${pending.peers.length} 人未收到）：${fs.existsSync(pending.path) ? "超过 24 小时" : "原文件不见了"}`,
          );
          pending.peers = [];
          ready.add(pending.id);
          if (pending.plain) this.fail(pending.id, `超过 ${Math.round(MIXED_PENDING_MS / 86400_000)} 天没送到`);
        }
        for (const peerId of [...pending.peers]) {
          const outcome = await this.pushPending(pending, peerId, now);
          if (outcome === "sent") ready.add(pending.id);
          if (outcome !== "skipped") changed = true;
        }
        if (!pending.peers.length) {
          this.mixedPending.delete(pending.id);
          changed = true;
        }
      }
      // 全员都还在退避 / 不在线时什么都没变：别每 5 秒把整个队列重写一遍。
      if (changed) this.saveMixedPending();
    } finally {
      this.flushingMixed = false;
      if (ready.size) this.mixedReady([...ready]);
    }
  }

  /** 把一个待补投附件推给一个成员。对方不在线 / 还在退避就跳过；失败会改退避状态。 */
  private async pushPending(
    pending: PendingMixedFile,
    peerId: string,
    now: number,
  ): Promise<"sent" | "failed" | "skipped"> {
    const peer = this.ctx.discovery.byId(peerId);
    if (!peer || now < (pending.nextAt?.[peerId] ?? 0)) return "skipped";
    const plain = pending.plain === true;
    try {
      await this.push(
        peer,
        pending.path,
        pending.name,
        pending.id,
        pending.size,
        pending.sha256,
        pending.thread,
        !plain,
      );
      pending.peers = pending.peers.filter((id) => id !== peerId);
      if (pending.nextAt) delete pending.nextAt[peerId];
      if (plain) {
        // 普通文件：发送方这张卡片（如果还没落）与传输状态在这时候补上 —— 传完才算发出去。
        if (pending.needsCard) {
          this.appendOwnCard(
            pending.id,
            pending.thread,
            isGroupId(pending.thread),
            pending.name,
            pending.size,
            pending.sha256,
            pending.path,
          );
          pending.needsCard = false;
        }
      }
      // 传输状态两种都要改：混合附件的「done」是 outbox 放行那条消息的依据
      // （`mixedPendingFor` 会看 transfer.status === "sending"）。
      const transfer = this.transfers.get(pending.id);
      if (transfer) {
        transfer.status = "done";
        transfer.bytes = pending.size;
      }
      return "sent";
    } catch (err) {
      // 推不过去的人退避（5 秒起翻倍，最多 10 分钟），不然每 5 秒重推整个文件、刷一行日志。
      const tries = pending.tries ?? {};
      const nextAt = pending.nextAt ?? {};
      pending.tries = tries;
      pending.nextAt = nextAt;
      const n = (tries[peerId] ?? 0) + 1;
      tries[peerId] = n;
      nextAt[peerId] = Date.now() + Math.min(MIXED_RETRY_MAX_MS, 5_000 * 2 ** Math.min(n - 1, 7));
      this.ctx.log(`混合附件 ${pending.name} → ${peer.nickname} 补投失败（第 ${n} 次）：${(err as Error).message}`);
      return "failed";
    }
  }

  private saveStored(): void {
    try {
      fs.writeFileSync(this.filesFile(), JSON.stringify(this.stored));
    } catch (err) {
      this.ctx.log(`文件索引写不进去：${(err as Error).message}`);
    }
  }

  private prune(): void {
    const now = Date.now();
    for (const [token, waiting] of this.tokens) {
      if (now - waiting.at > TOKEN_MS) {
        this.tokens.delete(token);
        try {
          fs.rmSync(waiting.part, { force: true });
        } catch {
          /* 删不掉就留着 */
        }
      }
    }
  }

  /** 收件盘还剩多少；`statfs` 不可用时退回 Infinity，宁可收下也不要误拒。 */
  free(): number {
    try {
      const st = fs.statfsSync(this.inbox());
      return Number(st.bavail) * Number(st.bsize);
    } catch {
      return Infinity;
    }
  }

  transfers_(): Transfer[] {
    return [...this.transfers.values()]
      .sort((a, b) => b.at - a.at)
      .slice(0, 20)
      .map((t) => (this.mixedPending.has(t.id) ? { ...t, waiting: true } : t));
  }

  // ------------------------------------------------------------------ 收

  /** 对方要发文件：查盘、开 token，并告诉他我这边已经有多少字节（续传用）。
   *
   * D300：**不看好友**。好友关系现在只决定「在不在好友列表里」，不再是一道权限。
   * 收不收得下由下面三个真正的约束管：`pauseFiles` 开关、磁盘余量、token 只能由
   * 收到 begin 的那一方发出来（来源校验在 `verify` 里，与好友无关）。
   */
  begin(
    fromAddr: string,
    body: any,
    verify: (addr: string, who: PeerIdentity) => Promise<FileResult | null>,
  ): Promise<FileResult> {
    return (async () => {
      const from = body?.from as PeerIdentity | undefined;
      const messageId = String(body?.messageId ?? "");
      const name =
        String(body?.name ?? "")
          .replace(/[\\/:*?"<>|]/g, "_")
          .slice(0, 180) || "文件";
      const size = Number(body?.size);
      // 0 字节也是合法文件（空日志、占位符）：只拒负数与非数字。
      if (!from?.nodeId || !messageId || !Number.isFinite(size) || size < 0) {
        return { status: 400, body: { error: "bad begin", retryable: false } };
      }
      const check = await verify(fromAddr, from);
      if (check) return check;
      const thread = typeof body?.group === "string" && isGroupId(body.group) ? body.group : undefined;
      if (thread) {
        const members = this.ctx.groupMembers?.(thread);
        if (!members) return { status: 404, body: { error: "不认识这个群（或已退出）", retryable: false } };
        if (!members.includes(from.nodeId)) return { status: 403, body: { error: "不是群成员", retryable: false } };
        const gate = this.ctx.groupAnnounceOnly?.(thread);
        // 成员校验已经在上一步 404 掉；这里只判写权限，规则与 messages / groups 共用（评审 #2/#21）。
        if (
          gate &&
          !canWriteGroup(
            { announceOnly: gate.announceOnly, publisher: gate.publisher, owner: gate.owner ?? "" },
            from.nodeId,
          )
        ) {
          return { status: 403, body: { error: "只读群：只有发布者能发消息", retryable: false } };
        }
      }
      if (this.ctx.cfg.pauseFiles) return { status: 503, body: { error: "我这边暂停收文件了", retryable: true } };
      const free = this.free();
      if (free < size + KEEP_BYTES || free < size / KEEP_RATIO) {
        return {
          status: 507,
          body: { error: `收件盘不够了（剩 ${Math.round(free / 1024 ** 3)} GB）`, retryable: true },
        };
      }

      // 同一个 messageId 重发：复用原来的 .part，把已收字节数告诉对方接着传。
      const existing = [...this.tokens.values()].find((t) => t.messageId === messageId);
      if (existing) {
        existing.at = Date.now();
        return { status: 200, body: { ok: true, token: existing.token, offset: existing.received } };
      }
      const token = randomUUID();
      const part = path.join(this.inbox(), `${token}.part`);
      fs.writeFileSync(part, "");
      this.tokens.set(token, {
        token,
        messageId,
        peerId: from.nodeId,
        ...(thread ? { thread } : {}),
        from: { nodeId: from.nodeId, ...(from.nickname ? { nickname: String(from.nickname).slice(0, 64) } : {}) },
        name,
        size,
        mime: mimeOf(name),
        sha256: String(body?.sha256 ?? ""),
        mixed: body?.mixed === true,
        part,
        received: 0,
        at: Date.now(),
        hash: createHash("sha256"),
      });
      this.transfers.set(messageId, {
        id: messageId,
        peerId: from.nodeId,
        ...(thread ? { thread } : {}),
        direction: "in",
        name,
        size,
        bytes: 0,
        status: "receiving",
        at: Date.now(),
      });
      this.ctx.log(`开始收 ${name}（${Math.round(size / 1024)} KB）来自 ${from.nickname ?? from.nodeId.slice(0, 8)}`);
      return { status: 200, body: { ok: true, token, offset: 0 } };
    })();
  }

  /** 一个分块。`offset` 必须正好接上（按序写，不做稀疏文件）。 */
  chunk(token: string, offset: number, data: Buffer): FileResult {
    const waiting = this.tokens.get(token);
    if (!waiting) return { status: 410, body: { error: "token 过期了，重新 begin" } };
    if (offset !== waiting.received) {
      return {
        status: 409,
        body: { error: `错位：我这边到 ${waiting.received}`, offset: waiting.received, retryable: true },
      };
    }
    if (waiting.received + data.length > waiting.size) return { status: 400, body: { error: "超出声明的大小" } };
    const fd = fs.openSync(waiting.part, "r+");
    try {
      fs.writeSync(fd, data, 0, data.length, waiting.received);
    } finally {
      fs.closeSync(fd);
    }
    waiting.received += data.length;
    waiting.hash.update(data);
    waiting.at = Date.now();
    const transfer = this.transfers.get(waiting.messageId);
    if (transfer) transfer.bytes = waiting.received;
    return { status: 200, body: { ok: true, received: waiting.received } };
  }

  /** 传完了：核对大小与哈希，改名落盘，往历史里写一张卡片。 */
  end(token: string): FileResult {
    const waiting = this.tokens.get(token);
    if (!waiting) return { status: 410, body: { error: "token 过期了" } };
    if (waiting.received !== waiting.size) {
      return {
        status: 400,
        body: { error: `还差 ${waiting.size - waiting.received} 字节`, offset: waiting.received, retryable: true },
      };
    }
    if (waiting.sha256) {
      const got = waiting.hash.digest("hex");
      if (got !== waiting.sha256) {
        this.tokens.delete(token);
        fs.rmSync(waiting.part, { force: true });
        this.fail(waiting.messageId, "内容对不上（哈希不一致），已丢弃");
        return { status: 400, body: { error: "哈希不一致，已丢弃", retryable: false } };
      }
    }
    const final = this.uniquePath(waiting.name);
    fs.renameSync(waiting.part, final);
    this.tokens.delete(token);
    this.stored[waiting.messageId] = {
      path: final,
      name: path.basename(final),
      size: waiting.size,
      mime: waiting.mime,
    };
    this.saveStored();
    const dims: ImageSize | null = /^image\//.test(waiting.mime) ? imageSize(final) : null;
    if (!waiting.mixed)
      this.ctx.history.append(waiting.thread ?? waiting.peerId, {
        id: waiting.messageId,
        at: Date.now(),
        // 到达时刻（#882 / D521）：文件是「传完才算收到」，和消息的 at 可能差好几天。
        rcvAt: Date.now(),
        from: waiting.thread && waiting.from ? waiting.from : { nodeId: waiting.peerId },
        to: waiting.thread ? { kind: "group", id: waiting.thread } : { kind: "node", id: this.ctx.nodeId },
        kind: "file",
        file: {
          name: path.basename(final),
          size: waiting.size,
          mime: waiting.mime,
          sha256: waiting.sha256 || undefined,
          ...(dims ? { w: dims.w, h: dims.h } : {}),
        },
      });
    const transfer = this.transfers.get(waiting.messageId);
    if (transfer) {
      transfer.status = "done";
      transfer.bytes = waiting.size;
      transfer.name = path.basename(final);
    }
    this.ctx.log(`收到 ${path.basename(final)}（${Math.round(waiting.size / 1024)} KB）`);
    return { status: 200, body: { ok: true, name: path.basename(final), id: waiting.messageId } };
  }

  /** 同名文件不覆盖：`报告.pdf` → `报告 (2).pdf`。 */
  private uniquePath(name: string): string {
    const dir = this.inbox();
    const ext = path.extname(name);
    const base = path.basename(name, ext);
    let candidate = path.join(dir, name);
    for (let n = 2; fs.existsSync(candidate); n++) candidate = path.join(dir, `${base} (${n})${ext}`);
    return candidate;
  }

  private fail(id: string, error: string): void {
    const transfer = this.transfers.get(id);
    if (transfer) {
      transfer.status = "failed";
      transfer.error = error;
    }
  }

  /** 收件目录里的文件给页面看（图片气泡、下载都用它）。只认索引里的 id，不接受任意路径。 */
  storedPath(id: string): Stored[string] | null {
    return this.stored[id] ?? null;
  }

  // ------------------------------------------------------------------ 发

  /**
   * 发一个文件：先算 sha256（大文件也只读一遍），再 begin → 逐块 POST → end。
   * 出错不抛给调用方：写进 transfers，让页面能显示「失败了 / 在传」。
   */
  async send(
    peerId: string,
    localPath: string,
    name: string,
    options: { mixed?: boolean } = {},
  ): Promise<{ ok: true; id: string }> {
    const stat = fs.statSync(localPath);
    // 对方离线时这条文件会进补投队列：队列满了当场拒，别让它变成一张红卡（#882 / D521）。
    if (!isGroupId(peerId) && !this.ctx.discovery.byId(peerId)) this.assertPendingRoom(peerId, stat.size);
    const id = uuidv7();
    // 自己发的也要能被「预览 / 打开」找到：索引里指向原路径（不是副本，用户挪了就是挪了）。
    this.stored[id] = { path: localPath, name, size: stat.size, mime: mimeOf(name) };
    this.saveStored();
    this.transfers.set(id, {
      id,
      peerId,
      ...(isGroupId(peerId) ? { thread: peerId } : {}),
      direction: "out",
      name,
      size: stat.size,
      bytes: 0,
      status: "sending",
      at: Date.now(),
    });
    void this.run(peerId, localPath, name, id, stat.size, options.mixed === true).catch((err: Error) => {
      this.fail(id, err.message);
      this.ctx.log(`发 ${name} 失败：${err.message}`);
    });
    return { ok: true, id };
  }

  /**
   * 混合消息的附件：登记传输后**立刻返回**消息片段，字节在后台传（桥到 peer 的请求只等 4 秒）。
   * 消息本身由 outbox 投递，`mixedPendingFor` 在附件传完前把它挡住，所以对方不会先看到缺图的消息。
   */
  sendMixedAttachment(
    peerId: string,
    localPath: string,
    name: string,
    options: { keepLocalCopy?: boolean } = {},
  ): Extract<import("./history.ts").MixedPart, { kind: "file" }> {
    const stat = fs.statSync(localPath);
    validateMixedAttachmentSizes([stat.size]);
    const id = uuidv7();
    const mime = mimeOf(name);
    const transferPath = options.keepLocalCopy ? path.join(statePath("out"), `${id}${path.extname(name)}`) : localPath;
    if (options.keepLocalCopy) fs.copyFileSync(localPath, transferPath);
    this.stored[id] = { path: transferPath, name, size: stat.size, mime };
    this.saveStored();
    this.transfers.set(id, {
      id,
      peerId,
      ...(isGroupId(peerId) ? { thread: peerId } : {}),
      direction: "out",
      name,
      size: stat.size,
      bytes: 0,
      status: "sending",
      at: Date.now(),
    });
    this.runMixed(peerId, transferPath, name, id, stat.size);
    const dims: ImageSize | null = /^image\//.test(mime) ? imageSize(transferPath) : null;
    return {
      kind: "file",
      fileId: id,
      file: { name, size: stat.size, mime, ...(dims ? { w: dims.w, h: dims.h } : {}) },
    };
  }

  /** 后台跑一次混合附件传输；成败都通知 outbox 重看被挡住的混合消息。 */
  private runMixed(peerId: string, localPath: string, name: string, id: string, size: number): void {
    void this.run(peerId, localPath, name, id, size, true)
      .catch((err: Error) => {
        this.fail(id, err.message);
        this.ctx.log(`混合附件 ${name} 发送失败，可单独重试：${err.message}`);
      })
      .finally(() => this.mixedReady([id]));
  }

  private mixedReady: (fileIds: string[]) => void = () => {};

  /** 附件传完（或失败 / 放弃）时的回调：index.ts 用它让 outbox 立刻重试引用这些附件的混合消息。 */
  onMixedReady(cb: (fileIds: string[]) => void): void {
    this.mixedReady = cb;
  }

  retryMixedAttachment(peerId: string, id: string): { ok: true; id: string } {
    const stored = this.stored[id];
    const transfer = this.transfers.get(id);
    if (!stored || !transfer || transfer.direction !== "out" || transfer.peerId !== peerId)
      throw new Error("找不到可重试的混合附件");
    if (transfer.status !== "failed") throw new Error("这个附件当前不需要重试");
    const stat = fs.statSync(stored.path);
    if (!stat.isFile()) throw new Error("原附件已不是文件，无法重试");
    validateMixedAttachmentSizes([stat.size]);
    transfer.status = "sending";
    transfer.error = undefined;
    transfer.bytes = 0;
    this.runMixed(peerId, stored.path, stored.name, id, stat.size);
    return { ok: true, id };
  }

  private async run(
    threadId: string,
    localPath: string,
    name: string,
    id: string,
    size: number,
    mixed = false,
  ): Promise<void> {
    const group = isGroupId(threadId);
    if (group) {
      const gate = this.ctx.groupAnnounceOnly?.(threadId);
      if (gate) {
        // 与 messages.assertWritable 的口径对齐：先看名册，再判写权限（评审 #29）。
        if (gate.members && !gate.members.includes(this.ctx.nodeId)) throw new Error("你不在这个群的名册里");
        if (
          !canWriteGroup(
            { announceOnly: gate.announceOnly, publisher: gate.publisher, owner: gate.owner ?? "" },
            this.ctx.nodeId,
          )
        ) {
          throw new Error("这是只读的更新组：只有发布者能发文件");
        }
      }
    }
    const targets = group ? (this.ctx.groupMembers?.(threadId) ?? null) : [threadId];
    if (!targets) throw new Error("不在这个群里了");
    const sha256 = await this.sha256(localPath);
    // 文件也排队（#882 / D521）：对方离线、或者这次传失败，都进补投队列等他上线再传。
    // 以前 1:1 离线直接拒、群里普通文件只挑在线的人，等于「离线就永远收不到」。
    let endName = name;
    let sent = 0;
    let lastError = "";
    const pendingPeers: string[] = [];
    for (const peerId of targets) {
      const peer = this.ctx.discovery.byId(peerId);
      if (!peer) {
        lastError = group ? "群里没有在线的人" : "对方不在线";
        if (this.hasRoom(peerId, size)) pendingPeers.push(peerId);
        else lastError = "对方的待发送附件满了";
        continue;
      }
      try {
        endName = await this.push(peer, localPath, name, id, size, sha256, group ? threadId : undefined, mixed);
        sent += 1;
      } catch (err) {
        lastError = (err as Error).message;
        if (this.hasRoom(peerId, size)) pendingPeers.push(peerId);
        this.ctx.log(`发文件 ${name} → ${peer.nickname} 这次没成：${lastError}`);
      }
    }
    if (pendingPeers.length) {
      this.mixedPending.set(id, {
        id,
        thread: threadId,
        path: this.queueCopy(id, localPath, name),
        name,
        size,
        sha256,
        peers: [...new Set(pendingPeers)],
        at: Date.now(),
        ...(mixed ? {} : { plain: true, needsCard: sent === 0 }),
      });
      this.saveMixedPending();
      this.ctx.log(`文件 ${name} 进补投队列（${pendingPeers.length} 人等上线）`);
    }
    if (!sent && !pendingPeers.length) throw new Error(lastError || "群里没有在线的人");

    // 自己这边也留一张卡片：发出去的东西在对话里要看得见。还没送出去的那些等推成功再补
    // （`pushPending` 里按 `needsCard`）。
    if (!mixed && sent) this.appendOwnCard(id, threadId, group, endName, size, sha256, localPath);
    const transfer = this.transfers.get(id);
    if (transfer && sent) {
      transfer.status = "done";
      transfer.bytes = size;
    }
    if (sent) this.ctx.log(`发出 ${name}（${Math.round(size / 1024)} KB）`);
  }

  /** 发送方这边的文件卡片（自己发的在对话里也要看得见）。 */
  private appendOwnCard(
    id: string,
    threadId: string,
    group: boolean,
    name: string,
    size: number,
    sha256: string,
    localPath: string,
  ): void {
    const mime = mimeOf(name);
    const dims: ImageSize | null = /^image\//.test(mime) ? imageSize(localPath) : null;
    this.ctx.history.append(threadId, {
      id,
      at: Date.now(),
      from: { nodeId: this.ctx.nodeId, nickname: this.ctx.cfg.nickname, port: this.ctx.cfg.port },
      to: group ? { kind: "group", id: threadId } : { kind: "node", id: threadId },
      kind: "file",
      file: { name, size, mime, sha256, ...(dims ? { w: dims.w, h: dims.h } : {}) },
    });
  }

  /** 进补投队列的文件先复制到 `state/out`：用户挪走 / 删掉原文件之后还得投得出去（#882）。 */
  private queueCopy(id: string, localPath: string, name: string): string {
    const dest = path.join(statePath("out"), `${id}${path.extname(name)}`);
    if (path.resolve(dest) !== path.resolve(localPath)) fs.copyFileSync(localPath, dest);
    const stored = this.stored[id];
    if (stored) {
      stored.path = dest;
      this.saveStored();
    }
    return dest;
  }

  /** 这个收件人还放得下这么大的附件吗（每收件人 2 GB）。 */
  private hasRoom(peerId: string, size: number): boolean {
    let used = 0;
    for (const pending of this.mixedPending.values()) if (pending.peers.includes(peerId)) used += pending.size;
    return used + size <= MAX_PENDING_BYTES;
  }

  /** `/files/send` 的同步预检：对方离线且队列放不下时当场 400，而不是变成一张红卡。 */
  private assertPendingRoom(peerId: string, size: number): void {
    if (this.hasRoom(peerId, size)) return;
    throw new Error("给对方待发送的附件太多了（合计上限 2 GB）：等他上线，或者先取消几条");
  }

  /** 一次 begin → 分块 → end，返回对方落盘后的文件名。 */
  private async push(
    peer: { addr: string; port: number },
    localPath: string,
    name: string,
    id: string,
    size: number,
    sha256: string,
    group?: string,
    mixed = false,
  ): Promise<string> {
    const me = {
      nodeId: this.ctx.nodeId,
      nickname: this.ctx.cfg.nickname,
      hostname: process.env.COMPUTERNAME ?? "",
      port: this.ctx.cfg.port,
    };
    const base = `http://${peer.addr}:${peer.port}`;
    const beginRes = await fetch(`${base}/peer/file/begin`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        proto: PROTO,
        messageId: id,
        name,
        size,
        sha256,
        from: me,
        ...(group ? { group } : {}),
        ...(mixed ? { mixed: true } : {}),
      }),
      signal: AbortSignal.timeout(8000),
    });
    const begin = (await beginRes.json().catch(() => ({}))) as { token?: string; offset?: number; error?: string };
    if (!beginRes.ok || !begin.token) throw new Error(begin.error ?? `对方拒收（HTTP ${beginRes.status}）`);

    const fd = fs.openSync(localPath, "r");
    try {
      let offset = Math.min(Number(begin.offset) || 0, size);
      const buf = Buffer.alloc(CHUNK);
      while (offset < size) {
        const read = fs.readSync(fd, buf, 0, Math.min(CHUNK, size - offset), offset);
        if (read <= 0) throw new Error("读文件读到 0 字节");
        const res = await fetch(`${base}/peer/file/chunk?token=${encodeURIComponent(begin.token)}&offset=${offset}`, {
          method: "POST",
          headers: { "content-type": "application/octet-stream" },
          body: buf.subarray(0, read),
          signal: AbortSignal.timeout(30_000),
        });
        const reply = (await res.json().catch(() => ({}))) as { received?: number; offset?: number; error?: string };
        if (!res.ok) throw new Error(reply.error ?? `分块被拒（HTTP ${res.status}）`);
        offset = Number(reply.received) || offset + read;
        const transfer = this.transfers.get(id);
        if (transfer) transfer.bytes = offset;
      }
    } finally {
      fs.closeSync(fd);
    }

    const endRes = await fetch(`${base}/peer/file/end?token=${encodeURIComponent(begin.token)}`, {
      method: "POST",
      signal: AbortSignal.timeout(8000),
    });
    const end = (await endRes.json().catch(() => ({}))) as { name?: string; error?: string };
    if (!endRes.ok) throw new Error(end.error ?? `收尾失败（HTTP ${endRes.status}）`);
    return end.name ?? name;
  }

  private sha256(file: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const hash = createHash("sha256");
      pipeline(fs.createReadStream(file), hash).then(() => resolve(hash.digest("hex")), reject);
    });
  }

  version(): string {
    return VERSION;
  }
}

export type { Entry };
