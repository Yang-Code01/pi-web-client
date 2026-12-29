import { loadConfig, ensureNodeId, stateDir, statePath, saveConfig, PROTO, VERSION } from "./config.ts";
import { PeerLogger } from "./logger.ts";
import { randomAvatar, customAvatarId, customAvatarHash } from "./avatars.ts";
import { hasAvatarFile } from "./avatar-files.ts";
import { Discovery } from "./discovery.ts";
import { createPeerServer } from "./http.ts";
import { Ignored } from "./ignored.ts";
import { History } from "./history.ts";
import { Outbox } from "./outbox.ts";
import { uuidv7 } from "./ids.ts";
import { Messages } from "./messages.ts";
import { Reads } from "./reads.ts";
import { Relations } from "./peers.ts";
import { Files } from "./files.ts";
import { LocalActivity } from "./presence.ts";
import { Threads } from "./threads.ts";
import { Groups } from "./groups.ts";
import { GameService } from "./game/service.ts";
import { BilliardsService } from "./billiards/service.ts";
import { isBilliardsResult } from "./billiards/card.ts";
import { handleTk27Upgrade, initTk27, stopTk27 } from "./tk27/service.ts";

const cfg = loadConfig();
const nodeId = ensureNodeId();

// 日志出口要在任何一行输出之前建好：桥重启后 stdout 管道会断，晚挂一步第一条 EPIPE
// 就已经变成 uncaughtException 了（见 logger.ts 的注释）。
const logger = new PeerLogger({ dir: statePath("logs") });
logger.guardStreams();
const log = logger.log;

// 第一次启动（配置里还没头像）就随机挑一张并落盘。**只挑这一次**：头像每重启一次就换一个的话，
// 别人那边看着莫名其妙，自己也无从认起。之后换头像只走页面上的「我 → 头像」。
// 自定义头像另查一次文件：状态目录被删 / 图被手动清掉时，别让广播里挂一个永远取不到的 hash。
const ownAvatar = customAvatarHash(cfg.avatar);
if (!cfg.avatar || (ownAvatar && !hasAvatarFile(ownAvatar))) {
  // 当前这张的文件不见了，但「上传过的」里可能还有别的本机图：先退到最近上传的一张，
  // 找不到才回内置随机图（评审 7-21：以前会直接跳过用户传过的所有图）。
  const next = cfg.avatarHistory.find((h) => hasAvatarFile(h));
  if (ownAvatar) {
    log(`自定义头像 ${ownAvatar} 的文件不见了，改用${next ? "最近上传的一张" : "一张内置的"}（可从「我 → 头像」重传）`);
  }
  cfg.avatar = next ? customAvatarId(next) : randomAvatar();
  saveConfig(cfg);
}

// 和 bridge 一样：单个 stream 报错不该带走整个进程（PEER 一死，在线列表和半截文件全断）。
// 再加一道「正在报错」的闸：处理器自己 log() 时如果又炸，不能回头再进这个处理器。
let reporting = false;
const reportCrash =
  (kind: string) =>
  (err: unknown): void => {
    if (reporting) return;
    reporting = true;
    try {
      log(`${kind}: ${(err as Error)?.stack ?? err}`);
    } finally {
      reporting = false;
    }
  };
process.on("uncaughtException", reportCrash("uncaughtException"));
process.on("unhandledRejection", reportCrash("unhandledRejection"));

const discovery = new Discovery(cfg, nodeId, log);
// 在线名单的变化不再写日志（用户要求）：prune 每 5 秒就 emit 一次 change，announce 每 10 秒也来一次，
// 早先那句「在线 N 台」会把控制台和 peer.log 一直刷下去。现在要看人数去页面的内网通里看。

// P4：away 由「最后一次活动」推出来，announce 每 10 秒把当前状态带上。
const activity = new LocalActivity();
discovery.setLocalStatus(() => (cfg.hidden ? "hidden" : activity.status()));

const history = new History(log);
const relations = new Relations(log);
const ignored = new Ignored(log);
const threads = new Threads(log);
const groups = new Groups(log);
const reads = new Reads(log);
const messages = new Messages({
  cfg,
  nodeId,
  discovery,
  history,
  outbox: null as never,
  relations,
  groups,
  reads,
  log,
});
// 回环没注入 outbox 之前先建好：`deliver` 只依赖网络，`settled` 才依赖 outbox 本身。
const outbox = new Outbox({
  log,
  deliver: (item) => messages.deliver(item),
  locate: (peerId) => discovery.byId(peerId),
  settled: (item, verdict) => {
    // 文字与记录包是「一条消息」，要回执（页面靠它画已送达 / 发送失败 + 重发）；
    // 好友请求/接受在通讯录里已经有了自己的状态。记录包以前漏在这里：送达后状态一直是空的。
    if (item.kind !== "text" && item.kind !== "mixed" && item.kind !== "note") {
      if (!verdict.ok) log(`控制消息 ${item.kind} → ${item.addr}:${item.port} 没送到：${verdict.error}`);
      return;
    }
    const status = verdict.ok ? "delivered" : "failed";
    const thread = item.thread ?? item.peerId;
    const msgId = item.msgId ?? item.id;
    if (item.thread && !verdict.ok) {
      // 群：某个人没送到不把整条标红。只有「谁都没送到、也没人在排队了」才记一条失败。
      log(`群消息 ${msgId.slice(0, 8)} → ${item.peerId.slice(0, 8)} 没送到：${verdict.error}`);
      const queued = outbox.pending().some((other) => other.msgId === msgId);
      const delivered = history
        .read(thread, 2000)
        .some((e) => e.kind === "receipt" && e.ack?.id === msgId && e.ack.status === "delivered");
      if (queued || delivered) return;
    }
    history.append(thread, {
      id: uuidv7(),
      at: Date.now(),
      from: { nodeId, nickname: cfg.nickname, port: cfg.port },
      to: item.thread ? { kind: "group", id: thread } : { kind: "node", id: item.peerId },
      kind: "receipt",
      ack: { id: msgId, status, ...(verdict.ok ? {} : { error: verdict.error }) },
    });
    if (!verdict.ok) log(`投递失败 ${item.id.slice(0, 8)} → ${item.addr}:${item.port}：${verdict.error}`);
  },
});
messages.attachOutbox(outbox);

const files = new Files({
  cfg,
  nodeId,
  discovery,
  history,
  log,
  groupMembers: (id) => {
    const group = groups.get(id);
    if (!group || group.left) return null;
    return group.members.map((m) => m.nodeId).filter((m) => m !== nodeId);
  },
  groupAnnounceOnly: (id) => {
    const group = groups.get(id);
    if (!group || group.left) return null;
    return {
      announceOnly: group.announceOnly === true,
      publisher: group.publisher,
      owner: group.owner,
      members: group.members.map((m) => m.nodeId),
    };
  },
});
messages.setMixedFilePending((peerId, fileIds) => files.mixedPendingFor(peerId, fileIds));
files.onMixedReady((fileIds) => outbox.nudgeMixedFiles(fileIds));

const game = new GameService({
  nodeId,
  nickname: () => cfg.nickname,
  discovery,
  messages,
  log,
});
const billiards = new BilliardsService({
  nodeId,
  nickname: () => cfg.nickname,
  discovery,
  messages,
  log,
});
// 别人投过来的成绩（D510）：本机自己不参战也是记在这一台机器上。中八成绩按 kind 分流。
messages.gameResultHook = (payload, from) => {
  if (isBilliardsResult(payload)) billiards.recordResult(payload, from);
  else game.recordResult(payload, from);
};

const server = createPeerServer({
  cfg,
  nodeId,
  discovery,
  history,
  messages,
  relations,
  files,
  ignored,
  threads,
  activity,
  groups,
  game,
  billiards,
  log,
});

server.on("error", (err: NodeJS.ErrnoException) => {
  // 端口被占 = 已经有一份 peer 在跑。直接退出而不是自动换端口：bridge 要能看出「没起来」。
  log(`监听 ${cfg.bind}:${cfg.port} 失败：${err.message}`);
  process.exit(err.code === "EADDRINUSE" ? 2 : 1);
});

initTk27({ port: cfg.port, nickname: () => cfg.nickname, nodeId, stateDir: stateDir(), discovery, log });
server.on("upgrade", (req, socket, head) => {
  if (!handleTk27Upgrade(req, socket, head)) socket.destroy();
});
server.listen(cfg.port, cfg.bind, () => {
  log(`peer ${VERSION} (proto ${PROTO}) — ${cfg.nickname} — ${cfg.bind}:${cfg.port} — state ${stateDir()}`);
  log(`收件目录 ${cfg.inbox}`);
  if (cfg.hidden) log("隐身：只收不发，不会出现在别人的在线列表里");
  discovery.start();
  outbox.start();
  game.start();
  billiards.start();
});

const shutdown = (sig: string): void => {
  log(`收到 ${sig}，退出`);
  game.stop();
  billiards.stop();
  stopTk27();
  discovery.stop();
  outbox.stop();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref();
};
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
