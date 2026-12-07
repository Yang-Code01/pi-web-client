import { normalizeAnnounce, type AnnouncePayload } from "./announce.ts";
import { normalizeInvite, normalizeResult, type GameInvite, type GameResultPayload } from "./game/card.ts";
import { normalizePoolInvite, normalizePoolResult, type PoolInvite, type PoolResultPayload } from "./game/pool/card.ts";

/**
 * 一条文字消息上可以挂的「可选载荷」：更新公告（D451）、斗地主与中八的邀请卡 / 成绩条（D510 / #951）。
 *
 * 为什么要单独一个文件：`peer/src/messages.ts` 在 `size-budget.json` 里是「只许变小」的
 * 巨石文件（D498），这几种载荷的形状校验写进去就超预算。收发两边各转调一次，
 * `messages.ts` 那边只留一行。
 */
export interface MessageExtras {
  announce?: AnnouncePayload;
  game?: GameInvite;
  gameResult?: GameResultPayload;
  pool?: PoolInvite;
  poolResult?: PoolResultPayload;
}

/** 一条消息能挂的全部载荷：收发两边的入参都是这个形状。 */
export interface MessageExtraInput {
  announce?: unknown;
  game?: unknown;
  gameResult?: unknown;
  pool?: unknown;
  poolResult?: unknown;
}

/** 去掉值为 `null` / `undefined` 的那几项：`Entry` 上不写的字段才是「没有」。 */
function compact(e: { [K in keyof MessageExtras]: MessageExtras[K] | null }): MessageExtras {
  return {
    ...(e.announce ? { announce: e.announce } : {}),
    ...(e.game ? { game: e.game } : {}),
    ...(e.gameResult ? { gameResult: e.gameResult } : {}),
    ...(e.pool ? { pool: e.pool } : {}),
    ...(e.poolResult ? { poolResult: e.poolResult } : {}),
  };
}

/** 把一个可选载荷收成 `T | null`，形状不对时按 `strict` 决定是报错（发出去）还是记一笔（收进来）。 */
function pick<T>(
  raw: unknown,
  normalize: (v: unknown) => T | null,
  bad: string,
  onBad: (message: string) => void,
): T | null {
  const value = raw ? normalize(raw) : null;
  if (raw && !value) onBad(bad);
  return value;
}

const strict = (bad: string) => () => {
  throw new Error(bad);
};

/**
 * 发出去时：调用方明确要发、形状却不对，就地报错 —— 不能静默退化成普通文本，
 * 否则发布者以为推了公告 / 邀请卡，对方只看到一句正文（评审 #9）。
 */
export function outgoingExtras(opts: MessageExtraInput): MessageExtras {
  return compact({
    announce: pick(opts.announce, normalizeAnnounce, "公告格式不对，没发出去", strict("公告格式不对，没发出去")),
    game: pick(opts.game, normalizeInvite, "邀请卡格式不对，没发出去", strict("邀请卡格式不对，没发出去")),
    gameResult: pick(opts.gameResult, normalizeResult, "成绩格式不对，没发出去", strict("成绩格式不对，没发出去")),
    pool: pick(opts.pool, normalizePoolInvite, "中八邀请卡格式不对，没发出去", strict("中八邀请卡格式不对，没发出去")),
    poolResult: pick(
      opts.poolResult,
      normalizePoolResult,
      "中八成绩格式不对，没发出去",
      strict("中八成绩格式不对，没发出去"),
    ),
  });
}

/**
 * 收进来时：对端说这是公告 / 邀请，形状却不对 —— 降级成普通文本是兼容老 / 坏客户端，
 * 但别一声不吭（评审 #12）。
 *
 * `onResult` 是成绩条那一条的去处（D510）：本机自己这一份要落盘 + 进成绩列表，而
 * `history` 不认识游戏模块，所以由外面（`GameService`）挂钩子进来。斗地主与中八的成绩条走同一个钩子。
 */
export function incomingExtras(
  /** 对端发来的消息帧（外面是 `any`）：这里先收成 unknown，再逐个字段校验。 */
  raw: unknown,
  log: (message: string) => void,
  onResult?: ((payload: GameResultPayload | PoolResultPayload, from: string) => void) | null,
  /** 发送方的 nodeId（已校验）；成绩条要它才能确认「是不是房主本人发来的」。 */
  from = "",
): MessageExtras {
  const it = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const note = (message: string) => log(message);
  const announce = pick(it.announce, normalizeAnnounce, "收到的公告格式不对，已按普通文本落库", note);
  const game = pick(it.game, normalizeInvite, "收到的斗地主邀请格式不对，已按普通文本落库", note);
  const gameResult = pick(it.gameResult, normalizeResult, "收到的斗地主成绩格式不对，已忽略", note);
  const pool = pick(it.pool, normalizePoolInvite, "收到的中八邀请格式不对，已按普通文本落库", note);
  const poolResult = pick(it.poolResult, normalizePoolResult, "收到的中八成绩格式不对，已忽略", note);
  if (gameResult) onResult?.(gameResult, from);
  if (poolResult) onResult?.(poolResult, from);
  return compact({ announce, game, gameResult, pool, poolResult });
}
