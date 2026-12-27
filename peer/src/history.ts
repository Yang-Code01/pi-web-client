import fs from "node:fs";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { statePath } from "./config.ts";
import { applyEdit } from "./edit-fold.ts";
import { isMessage, summarizeTail } from "./thread-tail.ts";

/** 已读水位的判据（D299）：`messages` / `http` 从这儿拿，实现跟会话行那套在一起。 */
export { afterWatermark } from "./thread-tail.ts";
import type { AnnouncePayload } from "./announce.ts";
import type { ProviderSharePayload } from "./provider-share.ts";
import type { SessionSharePayload } from "./session-share.ts";
import type { ThreadMeta } from "./threads.ts";
import type { GameInvite, GameResultPayload } from "./game/card.ts";
import type { BilliardsInvite, BilliardsResultPayload } from "./billiards/card.ts";

/**
 * 一条消息 / 一条回执 / 一条撤回，就是 JSONL 里的一行（D97）。
 *
 * 为什么不复用 pi 的会话格式：`bridge/src/sessionfile.ts` 解析的是 pi 自己的
 * `SessionHeader`/`SessionEntry`，字段含义都不一样；硬套只会在对方升级时炸在自己这边。
 * 这里的 schema 只有六个字段，v1.1 加群聊时 `to.kind` 和 `kind` 已经留好位置。
 *
 * D299 之后这是**加性**扩展：新字段全部可选，旧版本读新文件只是看不见它们。
 */
export type EntryKind =
  "text" | "receipt" | "file" | "mixed" | "recall" | "note" | "react" | "pin" | "sys" | "edit" | "call";

/** 群里的系统灰条：谁建了群 / 改了名 / 拉了谁 / 退了群 / 换了发布者。页面按 `op` 翻译，不落中文原句。 */
export interface SysInfo {
  op: "create" | "rename" | "invite" | "leave" | "publisher";
  actor: string;
  names?: string[];
  name?: string;
}

export interface PeerIdentity {
  nodeId: string;
  nickname?: string;
  hostname?: string;
  port?: number;
  /** 头像 id（见 `avatars.ts`）。没设就是空，页面退回首字母。 */
  avatar?: string;
}

/** 记录包的截图清单：截图本体逐张走文件通道，卡片只带 sha 对齐（#507）。 */
export interface NoteShot {
  name: string;
  size: number;
  sha256: string;
}

/** 记录包正文：标题 / 净化 HTML / 分类 / 发送时状态 / 截图清单（#507 / #508）。 */
export interface NotePayload {
  title: string;
  body: string;
  kind: "bug" | "change" | "idea" | "chore";
  status: "pending" | "done" | "dropped";
  shots: NoteShot[];
  noteCreatedAt?: number;
  noteUpdatedAt?: number;
}

/** 1:1 / 群通话卡片（#972）：状态变化追加同 callId 的新条目，读取时按 callId 折叠。 */
export interface CallPayload {
  callId: string;
  mode: "direct" | "group";
  state: "ringing" | "active" | "ended" | "missed" | "declined" | "busy" | "dnd" | "failed";
  host: string;
  title?: string;
  startedAt: number;
  endedAt?: number;
  participants?: { nodeId: string; nickname?: string; joinedAt?: number; leftAt?: number }[];
  sharer?: string;
  reason?: "hangup" | "timeout" | "declined" | "busy" | "dnd" | "error" | "interrupted";
}

/** 引用：`excerpt` 截过，不把整段原文塞进信封（D299）。 */
export interface ReplyRef {
  id: string;
  from: string;
  excerpt: string;
}

export type MixedPart =
  | { kind: "text"; text: string }
  | {
      kind: "file";
      fileId: string;
      file: { name: string; size: number; mime: string; sha256?: string; w?: number; h?: number };
    };

export interface Entry {
  id: string;
  at: number;
  from: PeerIdentity;
  to: { kind: "node" | "group"; id: string };
  kind: EntryKind;
  text?: string;
  /** `kind:"mixed"` 的有序文字与附件片段。 */
  parts?: MixedPart[];
  ack?: { id: string; status: "delivered" | "failed"; error?: string };
  /**
   * `kind:"file"` 的元数据。文件本体不在历史里，只留一份能被 UI 画成卡片的描述（D106）。
   * `w`/`h` 只对图片有：页面先用它们把位置占住，缩略图下来时不会把整列消息顶得乱跳
   * —— 照 QQ 的 `PicMsgElem` 自带宽高（D305）。
   */
  file?: { name: string; size: number; mime: string; sha256?: string; w?: number; h?: number };
  /** 谁写的这条消息：`"pi"` = 由 pi（agent）代发，界面挂 🤖 徽章（决定 33）。 */
  via?: "pi";
  /** 会话内单调递增的序号，发送方分配；接收方只拿它当同毫秒的排序第二键（D299）。 */
  seq?: number;
  /** 引用回复。 */
  replyTo?: ReplyRef;
  /** 「重要 / 紧急」（Teams 的传递选项），普通消息不带。 */
  priority?: "important" | "urgent";
  /** 话题回复：话题第一条消息的 id（群里「回复这条话题」）。 */
  topic?: string;
  /** `kind:"recall"` 时指向被撤回的那条消息的 id。 */
  ref?: string;
  /** `kind:"edit"` 时给 `kind:"file"` 那条换的**显示名**（文件本体与落盘名都不动，D499）。 */
  name?: string;
  /** `kind:"note"` 的记录包（#507）。 */
  note?: NotePayload;
  /** `kind:"text"` 的会话分享卡（#994）：旧版本忽略它，只看 fallback 文字与后面的文件。 */
  sessionShare?: SessionSharePayload;
  /** `kind:"text"` 的模型配置分享卡：旧版本忽略它，只看 fallback 文字。 */
  providerShare?: ProviderSharePayload;
  /** `kind:"react"`：对 `ref` 那条消息点的表情；`on:false` 是取消（同一个人同一个表情最后一条说了算）。 */
  emoji?: string;
  on?: boolean;
  /** `kind:"sys"`：群的系统灰条。 */
  sys?: SysInfo;
  /** `kind:"call"`：通话卡片。 */
  call?: CallPayload;
  /**
   * 更新组里的公告（D451）：仍然是 `kind:"text"`，`text` 是给旧版本看的退化正文，
   * 这里只让认识它的页面把气泡画成卡片。
   */
  announce?: AnnouncePayload;
  /**
   * 斗地主邀请卡（D510）：同样是 `kind:"text"`，旧版本看到的是 `text` 那句
   * 「XXX 邀请你来打斗地主」，认识它的页面画成带「加入」的卡片。
   */
  game?: GameInvite | BilliardsInvite;
  /** 一局的成绩（房主按人投递，D510）：本机收到后记进 `game/scores.json`。 */
  gameResult?: GameResultPayload | BilliardsResultPayload;
}

/** 折叠后挂在消息上的表情回应：每个表情一组，`who` 是点了它的 nodeId（按先后）。 */
export interface Reaction {
  emoji: string;
  who: string[];
}

/**
 * 折叠后的消息：页面只画这一种。
 *
 * `recalled` / `state` / `tries` / `sendError` 都是**视图字段**，从来不落盘 —— 它们由
 * 「后面那条 receipt / recall」与「outbox 里还在排队的 id」现算出来（D299：状态派生、不落盘）。
 */
export interface ViewEntry extends Entry {
  recalled?: boolean;
  recalledVia?: "pi";
  reactions?: Reaction[];
  state?: "sending" | "delivered" | "failed";
  /** 还在排队时试过几次（送达到了就不带）。 */
  tries?: number;
  /** 上一次没送到的原因，原样是网络错误那串字（`fetch` 的 `The operation was aborted…`）。 */
  sendError?: string;
  /** 被谁固定在会话顶上（`kind:"pin"` 折叠出来的，最后一条说了算）。 */
  pinned?: { by: string; at: number };
  /** 不在这一页里、只因为被固定才带上的早期消息：页面只拿它画顶上的固定条，不进消息流。 */
  outside?: boolean;
  /** 我发的消息：哪些人已读（nodeId）。 */
  readBy?: string[];
  /** 被后面某条 `kind:"edit"` 改过（页面挂「已编辑」；旧版本还在 JSONL 里，D499）。 */
  edited?: boolean;
  /** 最后一次编辑是否由 AI（`via: "pi"`）执行。 */
  editedVia?: "pi";
}

/** 排队中的那条现在什么情况：重试过几次、上一次说了什么。 */
export interface PendingInfo {
  tries?: number;
  error?: string;
}

/** 群会话在列表里露出的那一小份：成员、群主、我是不是已经退出（D451 加了只读与发布者）。 */
export interface GroupSummary {
  name: string;
  members: PeerIdentity[];
  owner: string;
  /** 构造时总是填布尔值；标必填，别让调用方以为可能没有。 */
  left: boolean;
  announceOnly?: boolean;
  publisher?: string;
}

export interface ThreadSummary {
  nodeId: string;
  nickname: string;
  hostname: string;
  port: number;
  /** 最后一条可显示的消息；全被撤回时带 `recalled`（页面 `preview()` 说「撤回了一条消息」）。 */
  last: (Entry & { recalled?: boolean }) | null;
  count: number;
  online: boolean;
  /** 对端报的状态：online / away / busy（旧对端没有这个字段，按 online 算）。 */
  status: string;
  /** 头像 id：在线表里的最新值优先，离线时用通讯录里存下的。 */
  avatar: string;
  lastSeen: number;
  unread: number;
  pinned: boolean;
  muted: boolean;
  draft: string;
  /** 最后一条消息是不是我发的：页面据此加「你:」前缀。 */
  lastMine: boolean;
  /** 我这条还没送到（outbox 里排队）：会话行据此画一个「发送中」。 */
  sending: boolean;
  /** 对方正在输入（3 秒内的 typing 心跳，不落盘）。 */
  typing: boolean;
  /** 未读里有标「紧急」的消息：免打扰也照样提醒。 */
  urgent: boolean;
  /** 未读里有人 @ 我（或 @所有人）：免打扰也照样提醒。 */
  mention: boolean;
  /** 群会话才有：成员、群主、我是不是已经退出。 */
  group?: GroupSummary;
}

const TAIL_BYTES = 512 * 1024;

function safeName(nodeId: string): string {
  return nodeId.replace(/[^a-zA-Z0-9_-]/g, "_");
}

/**
 * 把 receipt / recall 折叠进它们指向的消息（D299 / P2）。
 *
 * - receipt → 给原消息挂 `ack`（同一条消息被重投多次时**最后一条回执说了算**）；
 * - recall → 把原消息标成 `recalled`，页面画成灰条；撤回记录本身不进消息流；
 * - `pending` 里的 id → `state:"sending"`，其余已送达的标 `delivered`；
 * - `why` 里的 id 再带上 `tries` / `sendError`：光说「发送中」等于不说，用户看不出是
 *   在等对方上线，还是对方的端口根本连不上（两种都可能是真的）。
 *
 * 不落盘、不改历史文件：同一份 JSONL 在旧版本里读出来还是它原来的样子。
 */
/** 同一通电话的状态更新只留最后一条（#973）：callId 是身份，不按 entry id 重复出卡。 */
function carryCallView(entry: ViewEntry, old: ViewEntry, byId: Map<string, ViewEntry>): ViewEntry {
  const carried: Partial<ViewEntry> = {
    ...(old.recalled ? { recalled: true } : {}),
    ...(old.reactions ? { reactions: old.reactions } : {}),
    ...(old.pinned ? { pinned: old.pinned } : {}),
    ...(old.edited ? { edited: true } : {}),
    ...(old.readBy ? { readBy: old.readBy } : {}),
  };
  const view: ViewEntry = { ...entry, ...carried };
  // 旧视图被替换后，先前按 entry.id 登记的固定 / 回应入口全部指到新视图。
  for (const [id, mapped] of byId) if (mapped === old) byId.set(id, view);
  return view;
}

/** 通话卡折叠：同一 callId 只留最后一张卡，并把用户挂上的回应 / 固定带过去。 */
function foldCall(entry: Entry, out: ViewEntry[], callAt: Map<string, number>, byId: Map<string, ViewEntry>): boolean {
  if (entry.kind !== "call") return false;
  if (!entry.call?.callId) {
    const view: ViewEntry = { ...entry };
    byId.set(entry.id, view);
    out.push(view);
    return true;
  }
  const prev = callAt.get(entry.call.callId);
  if (prev === undefined) {
    const view: ViewEntry = { ...entry };
    callAt.set(entry.call.callId, out.length);
    out.push(view);
    byId.set(entry.id, view);
    return true;
  }
  // 状态更新是「后一条盖前一条」，但卡片上已经落过的回应 / 固定不能跟着旧视图一起丢。
  const old = out[prev];
  const view = carryCallView(entry, old, byId);
  // 通话卡要停在后一条状态的时间线上：先摘掉旧卡，再把合并后的卡追到末尾。
  out.splice(prev, 1);
  for (const [id, index] of callAt) if (index > prev) callAt.set(id, index - 1);
  callAt.set(entry.call.callId, out.length);
  out.push(view);
  byId.set(entry.id, view);
  return true;
}

export function foldEntries(
  entries: Entry[],
  me: string,
  pending: Set<string>,
  why?: Map<string, PendingInfo>,
): ViewEntry[] {
  const byId = new Map<string, ViewEntry>(),
    out: ViewEntry[] = [];
  const callAt = new Map<string, number>();
  for (const entry of entries) {
    if (foldCall(entry, out, callAt, byId)) continue;
    if (
      entry.kind === "text" ||
      entry.kind === "file" ||
      entry.kind === "mixed" ||
      entry.kind === "note" ||
      entry.kind === "sys"
    ) {
      const view: ViewEntry = { ...entry };
      byId.set(entry.id, view);
      out.push(view);
      continue;
    }
    if (entry.kind === "receipt" && entry.ack) {
      const target = byId.get(entry.ack.id);
      if (target) {
        target.ack = {
          id: entry.ack.id,
          status: entry.ack.status,
          ...(entry.ack.error ? { error: entry.ack.error } : {}),
        };
      }
    }
    if (entry.kind === "recall" && entry.ref) {
      const target = byId.get(entry.ref);
      if (target) {
        target.recalled = true;
        if (entry.via === "pi") target.recalledVia = "pi";
      }
    }
    if (entry.kind === "react" && entry.ref && entry.emoji) {
      const target = byId.get(entry.ref);
      if (target) applyReaction(target, entry.from.nodeId, entry.emoji, entry.on !== false);
    }
    if (entry.kind === "pin" && entry.ref) {
      const target = byId.get(entry.ref);
      if (target) {
        if (entry.on === false) delete target.pinned;
        else target.pinned = { by: entry.from.nodeId, at: entry.at };
      }
    }
    // 编辑（D499）：最后一条盖住前面所有的，原文仍在 JSONL 里。
    if (entry.kind === "edit" && entry.ref) {
      const target = byId.get(entry.ref);
      if (target && !target.recalled) applyEdit(target, entry);
    }
  }
  for (const view of out) {
    if (view.pinned && view.recalled) delete view.pinned;
    if (view.from.nodeId !== me || view.kind === "sys") continue;
    if (pending.has(view.id)) {
      view.state = "sending";
      const info = why?.get(view.id);
      if (info?.tries) view.tries = info.tries;
      if (info?.error) view.sendError = info.error;
    } else if (view.ack?.status === "failed") view.state = "failed";
    else if (view.ack?.status === "delivered") view.state = "delivered";
  }
  return out;
}

/** 同一个人对同一个表情：点了就加（不重复），取消就摘；一组空了就整组拿掉。 */
function applyReaction(target: ViewEntry, who: string, emoji: string, on: boolean): void {
  const list = target.reactions ?? [];
  let group = list.find((r) => r.emoji === emoji);
  if (on) {
    if (!group) {
      group = { emoji, who: [] };
      list.push(group);
    }
    if (!group.who.includes(who)) group.who.push(who);
  } else if (group) {
    group.who = group.who.filter((x) => x !== who);
  }
  const kept = list.filter((r) => r.who.length > 0);
  if (kept.length) target.reactions = kept;
  else delete target.reactions;
}

export class History {
  private readonly log: (msg: string) => void;

  constructor(log: (msg: string) => void) {
    this.log = log;
    try {
      fs.mkdirSync(statePath("history"), { recursive: true });
    } catch (err) {
      this.log(`history 目录建不出来：${(err as Error).message}`);
    }
  }

  private file(nodeId: string): string {
    return path.join(statePath("history"), `${safeName(nodeId)}.jsonl`);
  }

  /** 一行一次 `appendFileSync`：崩溃最多丢最后半行，前面的都还在（append-only 的便宜版本）。 */
  append(nodeId: string, entry: Entry): void {
    try {
      fs.appendFileSync(this.file(nodeId), `${JSON.stringify(entry)}\n`);
    } catch (err) {
      this.log(`写历史失败（${nodeId}）：${(err as Error).message}`);
    }
  }

  /** 只读尾巴：2 GB 的对话文件也不该整份读进内存。 */
  read(nodeId: string, limit = 200): Entry[] {
    const file = this.file(nodeId);
    let text: string;
    try {
      const size = fs.statSync(file).size;
      const start = Math.max(0, size - TAIL_BYTES);
      const fd = fs.openSync(file, "r");
      const buf = Buffer.alloc(Math.min(size, TAIL_BYTES));
      fs.readSync(fd, buf, 0, buf.length, start);
      fs.closeSync(fd);
      text = buf.toString("utf8");
      if (start > 0) text = text.slice(text.indexOf("\n") + 1);
    } catch {
      return [];
    }
    const out: Entry[] = [];
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      try {
        out.push(JSON.parse(line) as Entry);
      } catch {
        /* 半行（上一轮崩在写入中间）直接跳过 */
      }
    }
    return out.slice(-limit);
  }

  /** 按 id 找一条消息：撤回 / 重投都要把原 entry 原样捞回来。 */
  find(nodeId: string, id: string): Entry | null {
    if (!id) return null;
    const tail = this.read(nodeId, 2000);
    for (let i = tail.length - 1; i >= 0; i -= 1) {
      if (tail[i].id === id) return tail[i];
    }
    return null;
  }

  /** 列出本机磁盘上全部对话 id（含 1:1、群与「自己」自聊）。 */
  threadIds(): string[] {
    try {
      return fs
        .readdirSync(statePath("history"))
        .filter((f) => f.endsWith(".jsonl"))
        .map((f) => f.slice(0, -".jsonl".length));
    } catch {
      return [];
    }
  }

  /** 读取某个对话的完整 JSONL 历史（分块按行流式读，避免大文件整份进内存或超过字符串上限）。 */
  readAll(nodeId: string): Entry[] {
    const file = this.file(nodeId);
    let fd: number;
    try {
      fd = fs.openSync(file, "r");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        this.log(`读完整历史失败（${nodeId}）：${(err as Error).message}`);
      }
      return [];
    }
    const out: Entry[] = [];
    const buf = Buffer.alloc(64 * 1024);
    const decoder = new StringDecoder("utf8");
    let carry = "";
    const pushLine = (line: string): void => {
      if (!line.trim()) return;
      try {
        out.push(JSON.parse(line) as Entry);
      } catch {
        /* 跳过半行 */
      }
    };
    try {
      while (true) {
        const bytes = fs.readSync(fd, buf, 0, buf.length, null);
        if (bytes <= 0) break;
        const lines = (carry + decoder.write(buf.subarray(0, bytes))).split("\n");
        carry = lines.pop() ?? "";
        for (const line of lines) pushLine(line);
      }
      pushLine(carry + decoder.end());
    } catch (err) {
      this.log(`读完整历史中断（${nodeId}）：${(err as Error).message}`);
    } finally {
      fs.closeSync(fd);
    }
    return out;
  }

  /** 会话内下一个序号：只看尾巴，够用（消息只在会话里单调，不需要全局）。 */
  nextSeq(nodeId: string): number {
    const tail = this.read(nodeId, 200);
    for (let i = tail.length - 1; i >= 0; i -= 1) {
      const seq = tail[i].seq;
      if (typeof seq === "number" && Number.isFinite(seq)) return seq + 1;
      // 通话卡是服务端折进来的状态行，没有 seq；它不能把会话的编号重置回 1。
      if (tail[i].kind === "call") continue;
      if (isMessage(tail[i])) return 1;
    }
    return 1;
  }

  /** 补投前查重：最近 2000 条就够了，不需要单独的状态文件（决定 3）。 */
  recentIds(nodeId: string, count = 2000): Set<string> {
    return new Set(this.read(nodeId, count).map((entry) => entry.id));
  }

  /** 会话列表；名字：在线表 → 通讯录 → 最后一条 from；count 只算文字/混合。 */
  threads(input: {
    online: {
      nodeId: string;
      nickname: string;
      hostname: string;
      port: number;
      status?: string;
      lastSeen: number;
      avatar?: string;
    }[];
    contacts: { nodeId: string; nickname: string; hostname: string; port: number; avatar?: string }[];
    me: string;
    /** 我的昵称：未读里有没有人 @ 我。 */
    meName?: string;
    meta: (nodeId: string) => ThreadMeta;
    typing: (nodeId: string) => boolean;
    pending: (nodeId: string) => boolean;
    group?: (id: string) => GroupSummary | null;
  }): ThreadSummary[] {
    const byId = new Map(input.online.map((peer) => [peer.nodeId, peer]));
    const byContact = new Map(input.contacts.map((contact) => [contact.nodeId, contact]));
    let files: string[];
    try {
      files = fs.readdirSync(statePath("history")).filter((name) => name.endsWith(".jsonl"));
    } catch {
      return [];
    }
    const out: ThreadSummary[] = [];
    for (const name of files) {
      const nodeId = name.slice(0, -".jsonl".length);
      const tail = this.read(nodeId, 2000);
      const meta = input.meta(nodeId);
      const { last, unread, urgent, mention } = summarizeTail(tail, {
        me: input.me,
        meName: input.meName,
        readAt: meta.readAt,
        readId: meta.readId,
      });
      const group = nodeId.startsWith("grp-") ? (input.group?.(nodeId) ?? null) : null;
      const row = last ?? (group ? ([...tail].reverse().find((entry) => entry.kind === "sys") ?? null) : null);
      if (!row) continue;
      const [live, contact] = [byId.get(nodeId), byContact.get(nodeId)];
      const known = contact ?? live ?? byId.get(row.from.nodeId) ?? byContact.get(row.from.nodeId);
      const from = row.from.nodeId === nodeId ? row.from : null;
      const anyOnline = group ? group.members.some((m) => m.nodeId !== input.me && byId.has(m.nodeId)) : false;
      out.push({
        nodeId,
        nickname: group ? group.name : known?.nickname || from?.nickname || nodeId.slice(0, 8),
        hostname: group ? "" : live?.hostname || known?.hostname || from?.hostname || "",
        port: group ? 0 : (live?.port ?? known?.port ?? from?.port ?? 0),
        last: row,
        count: tail.filter((entry) => entry.kind === "text" || entry.kind === "mixed").length,
        online: group ? anyOnline : byId.has(nodeId),
        status: group ? (anyOnline ? "online" : "offline") : (live?.status ?? (live ? "online" : "offline")),
        // 头像永远拿最新的：在线表里是他刚报的，离线就显通讯录里存下的（上一次说 hello 时的）。
        avatar: group ? "" : live?.avatar || contact?.avatar || "",
        lastSeen: live?.lastSeen ?? 0,
        unread,
        pinned: meta.pinned === true,
        muted: meta.muted === true,
        draft: meta.draft ?? "",
        lastMine: row.from.nodeId === input.me,
        sending: input.pending(nodeId),
        typing: input.typing(nodeId),
        urgent,
        mention,
        ...(group
          ? {
              group: {
                name: group.name,
                members: group.members,
                owner: group.owner,
                left: group.left === true,
                ...(group.announceOnly ? { announceOnly: true } : {}),
                ...(group.publisher ? { publisher: group.publisher } : {}),
              },
            }
          : {}),
      });
    }
    return out.sort((a, b) => Number(b.pinned) - Number(a.pinned) || (b.last?.at ?? 0) - (a.last?.at ?? 0));
  }
}
