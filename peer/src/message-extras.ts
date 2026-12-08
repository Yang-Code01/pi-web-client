import { normalizeAnnounce, type AnnouncePayload } from "./announce.ts";
import { normalizeInvite, normalizeResult, type GameInvite, type GameResultPayload } from "./game/card.ts";

/**
 * 一条文字消息上可以挂的「可选载荷」：更新公告（D451）、斗地主邀请卡 / 成绩条（D510）。
 *
 * 为什么要单独一个文件：`peer/src/messages.ts` 在 `size-budget.json` 里是「只许变小」的
 * 巨石文件（D498），这几种载荷的形状校验写进去就超预算。收发两边各转调一次，
 * `messages.ts` 那边只留一行。
 */
export interface MessageExtras {
  announce?: AnnouncePayload;
  game?: GameInvite;
  gameResult?: GameResultPayload;
}

/** 去掉值为 `null` / `undefined` 的那几项：`Entry` 上不写的字段才是「没有」。 */
function compact(e: { [K in keyof MessageExtras]: MessageExtras[K] | null }): MessageExtras {
  return {
    ...(e.announce ? { announce: e.announce } : {}),
    ...(e.game ? { game: e.game } : {}),
    ...(e.gameResult ? { gameResult: e.gameResult } : {}),
  };
}

/**
 * 发出去时：调用方明确要发、形状却不对，就地报错 —— 不能静默退化成普通文本，
 * 否则发布者以为推了公告 / 邀请卡，对方只看到一句正文（评审 #9）。
 */
export function outgoingExtras(opts: { announce?: unknown; game?: unknown; gameResult?: unknown }): MessageExtras {
  const announce = opts.announce ? normalizeAnnounce(opts.announce) : null;
  if (opts.announce && !announce) throw new Error("公告格式不对，没发出去");
  const game = opts.game ? normalizeInvite(opts.game) : null;
  if (opts.game && !game) throw new Error("邀请卡格式不对，没发出去");
  const gameResult = opts.gameResult ? normalizeResult(opts.gameResult) : null;
  if (opts.gameResult && !gameResult) throw new Error("成绩格式不对，没发出去");
  return compact({ announce, game, gameResult });
}

/** 一条成绩帧：认不出就降级成普通文本，但要说清是哪种成绩（中八 / 斗地主）。 */
function incomingResult(raw: unknown, log: (message: string) => void): GameResultPayload | null {
  if (!raw) return null;
  const rec = normalizeResult(raw);
  if (rec) return rec;
  const kind = (raw as { kind?: unknown }).kind;
  log(kind === "billiards" ? "收到的中八成绩格式不对，已忽略" : "收到的斗地主成绩格式不对，已忽略");
  return null;
}

/**
 * 收进来时：对端说这是公告 / 邀请，形状却不对 —— 降级成普通文本是兼容老 / 坏客户端，
 * 但别一声不吭（评审 #12）。
 *
 * `onResult` 是成绩条那一条的去处（D510）：本机自己这一份要落盘 + 进成绩列表，而
 * `history` 不认识游戏模块，所以由外面（`GameService`）挂钩子进来。
 */
export function incomingExtras(
  /** 对端发来的消息帧（外面是 `any`）：这里先收成 unknown，再逐个字段校验。 */
  raw: unknown,
  log: (message: string) => void,
  onResult?: ((payload: GameResultPayload, from: string) => void) | null,
  /** 发送方的 nodeId（已校验）；成绩条要它才能确认「是不是房主本人发来的」。 */
  from = "",
): MessageExtras {
  const it = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const announce = it.announce ? normalizeAnnounce(it.announce) : null;
  if (it.announce && !announce) log("收到的公告格式不对，已按普通文本落库");
  const game = it.game ? normalizeInvite(it.game) : null;
  if (it.game && !game) log("收到的斗地主邀请格式不对，已按普通文本落库");
  const gameResult = incomingResult(it.gameResult, log);
  if (gameResult) onResult?.(gameResult, from);
  return compact({ announce, game, gameResult });
}
