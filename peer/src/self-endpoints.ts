/**
 * 「自己」这个联系人与那个会话 —— 不进 `state/peers.json`，也不过网：每次按进程现状现拼。
 *
 * 为什么不合进在线表/关系表：自己不在 discovery 里（`peer/src/discovery.ts` 会丢掉自己的包），
 * 也不是任何一种「关系」；把它写进 peers.json 反而要到处过滤（群成员、附近的人、`/tools/find`）。
 *
 * 拆成模块只为给 `http.ts` 的行数预算让位（D498、`docs/PLAN-app-split.md` §3）。
 */
import os from "node:os";

export interface SelfRow {
  nodeId: string;
  nickname: string;
  hostname: string;
  port: number;
  quick: boolean;
  friend: boolean;
  favorite: boolean;
  incoming: boolean;
  outgoing: boolean;
  ignored: boolean;
  at: number;
  online: boolean;
  addr: string;
  livePort: number;
  avatar: string;
}

export interface SelfRowCtx {
  nodeId: string;
  /** 空的昵称在通讯录里会没有名字，退回主机名。 */
  nickname: string;
  port: number;
  avatar: string;
}

/** 通讯录里那一条：自动好友、永远在线、`127.0.0.1`（页面上会写成「本机 · 在线」）。 */
export function selfRow(ctx: SelfRowCtx): SelfRow {
  return {
    nodeId: ctx.nodeId,
    nickname: ctx.nickname || os.hostname(),
    hostname: os.hostname(),
    port: ctx.port,
    quick: false,
    friend: true,
    favorite: false,
    incoming: false,
    outgoing: false,
    ignored: false,
    at: Date.now(),
    online: true,
    addr: "127.0.0.1",
    livePort: ctx.port,
    avatar: ctx.avatar,
  };
}

/** 会话列表里那一行：`last` 是 null（还没给自己发过东西时也要出现），所以 `history.threads()` 不会给。 */
export function selfThreadRow(row: SelfRow, meta?: { pinned?: boolean; muted?: boolean; draft?: string }) {
  return {
    ...row,
    last: null,
    count: 0,
    status: "online",
    lastSeen: Date.now(),
    unread: 0,
    pinned: meta?.pinned === true,
    muted: meta?.muted === true,
    draft: meta?.draft ?? "",
    lastMine: false,
    sending: false,
    typing: false,
    urgent: false,
    mention: false,
  };
}
