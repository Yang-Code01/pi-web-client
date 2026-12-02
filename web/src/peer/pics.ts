/**
 * 会话里「能看的图」的收集（看图器打开时那张左右翻的画廊清单）。
 *
 * 从 `main.ts` 搬出来的（D498 行数棘轮）：这边只管「哪些片段算图、用哪个 id 取字节」。
 * 要紧的一条：混合消息（D499）的附件挂在 `parts[].fileId` 上，**不是**消息 id —— 只按
 * 消息 id 收图的话，点混合消息里的图会找不到自己、画廊落到第 0 张（打开的是会话里
 * 最早那张图）。
 *
 * 页面那边的 `Entry` 结构上满足这里的 `PicMessage`。
 */

/** 这里只关心「是不是图、叫什么、取字节用哪个 id」用得上的那几个字段。 */
export interface PicFile {
  name: string;
  mime: string;
  w?: number;
  h?: number;
}

export type PicPart = { kind: "text"; text: string } | { kind: "file"; fileId: string; file: PicFile };

export interface PicMessage {
  id: string;
  kind: string;
  recalled?: boolean;
  file?: PicFile;
  parts?: PicPart[];
}

/** 画廊里的一张图：`id` 是**取字节**用的那个 id（普通图片消息 = 消息 id，混合消息的图片 = `fileId`）。 */
export interface PicRef<M extends PicMessage = PicMessage> {
  id: string;
  /** 它属于哪条消息：「转发」「在聊天里定位」按消息 id 找。 */
  message: M;
  file: PicFile;
}

/**
 * 这份文件是不是图：`"pic"` / `"gif"` / `null`（D305）。
 *
 * QQ 把图片、动图、表情做成三种元素（`PicMsgElem` / `GiphyMsgElem` / `FaceMsgElem`）；
 * 我们只有一种 `kind:"file"`，所以按 mime 分派 —— 分成三种 kind 会把回执、撤回、未读、
 * 折叠那一套全都要跟着分叉，不值当。
 */
export function picKindOf(file: PicFile | undefined): "gif" | "pic" | null {
  if (!file) return null;
  const mime = (file.mime || "").toLowerCase();
  if (mime === "image/gif" || /\.gif$/i.test(file.name)) return "gif";
  if (mime.startsWith("image/") || /\.(png|jpe?g|webp|bmp|avif)$/i.test(file.name)) return "pic";
  return null;
}

/** 这条消息**本身**是张图吗：混合消息不算，它的图在 `parts` 里（走 `picRefs`）。 */
export function picKind(m: PicMessage): "gif" | "pic" | null {
  return m.kind === "file" ? picKindOf(m.file) : null;
}

/** 这个会话里所有能看的图（普通图片消息 + 混合消息里的图片片段），按聊天顺序。 */
export function picRefs<M extends PicMessage>(msgs: readonly M[]): PicRef<M>[] {
  const out: PicRef<M>[] = [];
  for (const m of msgs) {
    if (m.recalled) continue;
    if (picKind(m) && m.file) {
      out.push({ id: m.id, message: m, file: m.file });
      continue;
    }
    if (m.kind !== "mixed") continue;
    for (const part of m.parts ?? [])
      if (part.kind === "file" && picKindOf(part.file)) out.push({ id: part.fileId, message: m, file: part.file });
  }
  return out;
}
