import { normalizeAnnounce, type AnnouncePayload } from "./announce.ts";
import {
  isBilliardsInvite,
  isBilliardsResult,
  normalizeBilliardsInvite,
  normalizeBilliardsResult,
  type BilliardsInvite,
  type BilliardsResultPayload,
} from "./billiards/card.ts";
import { normalizeInvite, normalizeResult, type GameInvite, type GameResultPayload } from "./game/card.ts";
import { normalizeSessionShare, type SessionSharePayload } from "./session-share.ts";

/**
 * 一条文字消息上可以挂的「可选载荷」：更新公告（D451）、斗地主邀请卡 / 成绩条（D510）。
 *
 * 为什么要单独一个文件：`peer/src/messages.ts` 在 `size-budget.json` 里是「只许变小」的
 * 巨石文件（D498），这几种载荷的形状校验写进去就超预算。收发两边各转调一次，
 * `messages.ts` 那边只留一行。
 */
export interface SendExtras {
  priority?: unknown;
  topic?: unknown;
  announce?: unknown;
  game?: unknown;
  gameResult?: unknown;
  sessionShare?: unknown;
}

export interface MessageExtras {
  announce?: AnnouncePayload;
  game?: GameInvite | BilliardsInvite;
  gameResult?: GameResultPayload | BilliardsResultPayload;
  sessionShare?: SessionSharePayload;
}

function normalizeGameInvite(raw: unknown): GameInvite | BilliardsInvite | null {
  if (isBilliardsInvite(raw)) {
    try {
      return normalizeBilliardsInvite(raw);
    } catch {
      return null;
    }
  }
  return normalizeInvite(raw);
}

function normalizeGameResult(raw: unknown): GameResultPayload | BilliardsResultPayload | null {
  if (isBilliardsResult(raw)) {
    try {
      return normalizeBilliardsResult(raw);
    } catch {
      return null;
    }
  }
  return normalizeResult(raw);
}

/** 去掉值为 `null` / `undefined` 的那几项：`Entry` 上不写的字段才是「没有」。 */
function compact(e: { [K in keyof MessageExtras]: MessageExtras[K] | null }): MessageExtras {
  return {
    ...(e.announce ? { announce: e.announce } : {}),
    ...(e.game ? { game: e.game } : {}),
    ...(e.gameResult ? { gameResult: e.gameResult } : {}),
    ...(e.sessionShare ? { sessionShare: e.sessionShare } : {}),
  };
}

/**
 * 发出去时：调用方明确要发、形状却不对，就地报错 —— 不能静默退化成普通文本，
 * 否则发布者以为推了公告 / 邀请卡，对方只看到一句正文（评审 #9）。
 */
export function outgoingExtras(opts: SendExtras): MessageExtras {
  const announce = opts.announce ? normalizeAnnounce(opts.announce) : null;
  if (opts.announce && !announce) throw new Error("公告格式不对，没发出去");
  const game = opts.game ? normalizeGameInvite(opts.game) : null;
  if (opts.game && !game) throw new Error("邀请卡格式不对，没发出去");
  const gameResult = opts.gameResult ? normalizeGameResult(opts.gameResult) : null;
  if (opts.gameResult && !gameResult) throw new Error("成绩格式不对，没发出去");
  const sessionShare = opts.sessionShare ? normalizeSessionShare(opts.sessionShare) : null;
  if (opts.sessionShare && !sessionShare) throw new Error("会话分享格式不对，没发出去");
  return compact({ announce, game, gameResult, sessionShare });
}

/**
 * 收进来时：对端说这是公告 / 邀请，形状却不对 —— 降级成普通文本是兼容老 / 坏客户端，
 * 但别一声不吭（评审 #12）。
 *
 * `onResult` 是成绩条那一条的去处（D510）：本机自己这一份要落盘 + 进成绩列表，而
 * `history` 不认识游戏模块，所以由外面（`GameService`）挂钩子进来。
 */
function readAnnounce(it: Record<string, unknown>, log: (message: string) => void): AnnouncePayload | null {
  const out = it.announce ? normalizeAnnounce(it.announce) : null;
  if (it.announce && !out) log("收到的公告格式不对，已按普通文本落库");
  return out;
}

function readGame(it: Record<string, unknown>, log: (message: string) => void): GameInvite | BilliardsInvite | null {
  const out = it.game ? normalizeGameInvite(it.game) : null;
  if (it.game && !out) log("收到的游戏邀请格式不对，已按普通文本落库");
  return out;
}

function readResult(
  it: Record<string, unknown>,
  log: (message: string) => void,
  onResult: ((payload: GameResultPayload | BilliardsResultPayload, from: string) => void) | null | undefined,
  from: string,
): GameResultPayload | BilliardsResultPayload | null {
  const out = it.gameResult ? normalizeGameResult(it.gameResult) : null;
  if (it.gameResult && !out) log("收到的游戏成绩格式不对，已忽略");
  if (out) onResult?.(out, from);
  return out;
}

function readShare(it: Record<string, unknown>, log: (message: string) => void): SessionSharePayload | null {
  const out = it.sessionShare ? normalizeSessionShare(it.sessionShare) : null;
  if (it.sessionShare && !out) log("收到的会话分享格式不对，已按普通文本落库");
  return out;
}

export function incomingExtras(
  /** 对端发来的消息帧（外面是 `any`）：这里先收成 unknown，再逐个字段校验。 */
  raw: unknown,
  log: (message: string) => void,
  onResult?: ((payload: GameResultPayload | BilliardsResultPayload, from: string) => void) | null,
  /** 发送方的 nodeId（已校验）；成绩条要它才能确认「是不是房主本人发来的」。 */
  from = "",
): MessageExtras {
  const it = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const announce = readAnnounce(it, log);
  const game = readGame(it, log);
  const gameResult = readResult(it, log, onResult, from);
  const sessionShare = readShare(it, log);
  return compact({ announce, game, gameResult, sessionShare });
}

/** 会话分享卡：`/send` 的 body 里只认 `sessionShare`，与文字消息共用 file+extras 的通道。 */
export function sessionShareExtra(body: unknown): { sessionShare?: unknown } {
  const v = (body as Record<string, unknown> | undefined)?.sessionShare;
  return v ? { sessionShare: v } : {};
}
