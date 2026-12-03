/**
 * 页面侧两条「消息形态」的规则（用户 2026-12-03 ②③）。都只算数据、不碰 DOM。
 *
 * 为什么单独成模块：`main.ts` 顶到 D498 的行数预算了，这两条规则又各自都有清楚的入口 ——
 * 一条决定「这次发送走混合消息还是普通消息」，一条决定「消息流里画哪些条目」。
 */

// ---------------------------------------------------------------- ① 混合消息的判据

/**
 * 这次发送算不算**混合消息**（一条里既有字又有附件）。
 *
 * 后端的 `/send/mixed` 要求至少两个片段（`normalizeMixedParts` 与 `Messages.sendMixed` 都
 * 卡 `length < 2`），所以「只有一件附件、一个字没打」必须走普通文件发送 —— 以前页面靠
 * 「输入框里有附件胶囊」就判成混合，后端当场回 400：用户看到的是「选好图按发送什么也没发生」。
 * 只发图片时走普通文件消息，图片消息照样画成图片气泡。
 */
export function isMixedSend(fileCount: number, hasText: boolean): boolean {
  return fileCount + (hasText ? 1 : 0) >= 2;
}

// ---------------------------------------------------------------- ② 消息流画哪些条目

/** 只要「对齐到了哪条文件」，不关心截图的名字 / 大小（那些是 `main.ts` 的 `NoteShotInfo`）。 */
export interface StreamShot {
  entryId?: string | null;
}

export interface StreamEntry {
  id: string;
  kind: string;
  /** 视图字段：比最近一页更早、只因为被固定才带回来的那条。 */
  outside?: boolean;
  note?: { shots?: readonly StreamShot[] };
}

/** 这些不是聊天气泡：回执 / 撤回 / 回应 / 固定 / 页外的固定消息。 */
const HIDDEN = new Set(["receipt", "recall", "react", "pin"]);

/** 被记录卡认领的文件条目 id。 */
export function claimedShotIds(entries: readonly StreamEntry[]): Set<string> {
  const claimed = new Set<string>();
  for (const entry of entries) {
    if (entry.kind !== "note") continue;
    for (const shot of entry.note?.shots ?? []) if (shot.entryId) claimed.add(shot.entryId);
  }
  return claimed;
}

/**
 * 消息流里真正要画的那几条（顺序不变）。
 *
 * 记录包（`kind:"note"`）的截图本体是**逐张走文件通道**的（#507），所以每次「提交给好友」
 * 都会在历史里落下 N 条 `kind:"file"`。记录卡自己已经把这几张画成缩略图了 —— 再在下面列一遍
 * 截图气泡，看着就像「卡片里一张、外面又额外发了一遍」。这里把「已经被某条记录卡的
 * `shots[].entryId` 认领过的文件条目」摘掉。
 *
 * 只影响**画**：历史、接受导入（`bridge/src/peer-notes.ts` 的 `resolveNoteShots`）、预览、
 * 传输列表都还按原样看得到这些文件。判断「画不画」和记录卡对齐截图用的是同一份 `entryId`，
 * 所以卡片上还写着「还差 N 张图」时，那几张的条目照样画得出来。
 */
export function streamEntries<T extends StreamEntry>(entries: readonly T[]): T[] {
  const claimed = claimedShotIds(entries);
  return entries.filter(
    (entry) => !HIDDEN.has(entry.kind) && !entry.outside && !(entry.kind === "file" && claimed.has(entry.id)),
  );
}
