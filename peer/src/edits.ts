import type { Entry, MixedPart, NotePayload, PeerIdentity } from "./history.ts";
import { MAX_TEXT_BYTES } from "./limits.ts";
import { normalizeMixedParts } from "./mixed-message.ts";
import { normalizeNote } from "./note.ts";

/**
 * 编辑一条已发消息（D499）。
 *
 * 和撤回同一套形状：历史是 append-only 的，编辑本身也是一行 `kind:"edit"`，指向被改的那条；
 * `foldEntries` 折叠时把它盖上去（看 `history.ts`），原文永远留在 JSONL 里。协议侧只做三件事：
 *
 * - **能力协商**：announce / hello 里声明 `edit-message-v1`，旧对端不认识就不发（否则他会回
 *   `400 unknown kind` 把这条丢掉，两边静默分叉）；
 * - **白名单重建**：外来 patch 一律按原消息的种类逐字段校验，形状不对就 400，绝不原样进历史；
 * - **能改什么**：文字消息改正文、混合消息改文字段（附件与顺序不动）、文件卡改显示名、
 *   记录包改标题 / 正文 / 分类 / 状态（截图清单沿用原样）。
 */
export const EDIT_CAPABILITY = "edit-message-v1";

/** 文件名上限：卡片上放得下、也挡住有人拿它当正文用。 */
export const MAX_FILE_NAME = 120;

/** 一条编辑能盖上去的东西：与 `Entry` 同名字段，缺哪个就是不打算改哪个。 */
export type EditPatch = Pick<Entry, "text" | "parts" | "name" | "note">;

/**
 * 把外来（或页面来的）patch 按原消息重建。
 *
 * `original` 在接收侧可能找不到（历史只读尾段 2000 条）：那时按 patch 里出现的字段校验形状，
 * 折不上就算了 —— 为一条改不动的老消息回 400，只会让发送侧补投队列打转。
 */
export function normalizeEdit(original: Entry | null, raw: unknown): EditPatch {
  const value = raw as Record<string, unknown> | null;
  if (!value || typeof value !== "object") throw new Error("编辑内容不对");
  if (original && !editable(original)) throw new Error("这条消息不能编辑");
  switch (original?.kind) {
    case "text":
      return { text: normText(value.text) };
    case "mixed":
      return { parts: patchMixedParts(original.parts ?? null, value.parts) };
    case "file":
      return { name: normName(value.name) };
    case "note":
      return { note: patchNote(original.note ?? null, value.note) };
    default:
      break;
  }
  // 接收侧找不到原消息（历史只读尾段）：按 patch 里出现的字段判形状。混合消息必须有原文才改得动，
  // 所以那一支会自己抛错。
  if (value.parts !== undefined) return { parts: patchMixedParts(null, value.parts) };
  if (value.note !== undefined) return { note: patchNote(null, value.note) };
  if (value.name !== undefined) return { name: normName(value.name) };
  return { text: normText(value.text) };
}

function normText(raw: unknown): string {
  const text = typeof raw === "string" ? raw.replace(/\s+$/, "") : "";
  if (!text.trim()) throw new Error("空消息");
  if (Buffer.byteLength(text, "utf8") > MAX_TEXT_BYTES) throw new Error("太长（上限 32 KB）：改用文件发");
  return text;
}

function normName(raw: unknown): string {
  const name = typeof raw === "string" ? raw.trim() : "";
  if (!name) throw new Error("文件名不能是空的");
  if (name.length > MAX_FILE_NAME) throw new Error(`文件名太长（上限 ${MAX_FILE_NAME} 字）`);
  if (/[\r\n]/.test(name)) throw new Error("文件名不能换行");
  return name;
}

/** 记录包：截图清单不在编辑范围内（字节已经在对端了），只认标题 / 正文 / 分类 / 状态。 */
function patchNote(original: NotePayload | null, raw: unknown): NotePayload {
  const value = (raw ?? {}) as Record<string, unknown>;
  const base: NotePayload = original ?? {
    title: "",
    body: "",
    kind: "change",
    status: "pending",
    shots: [],
  };
  // 先铺原文、再盖 patch，最后由 `normalizeNote` 一处校验（白名单也在那里）。
  const note = normalizeNote({ ...base, ...value, shots: base.shots });
  // 记录包的「什么时候建的」跟着原来那条走：编辑不是重新提交一份记录。
  if (base.noteCreatedAt === undefined) return note;
  return { ...note, noteCreatedAt: base.noteCreatedAt };
}

/**
 * 混合消息：只许改文字段。
 *
 * 附件按 `fileId` 的**原有顺序**逐件对回去，少一件、多一件、换位置都拒 —— 页面上那串
 * `[[peer-file:…]]` token 允许被删掉，但删了就说明用户在动附件，而这一版不做附件增删。
 */
function patchMixedParts(original: MixedPart[] | null, raw: unknown): MixedPart[] {
  if (!Array.isArray(original)) throw new Error("找不到这条混合消息的原文，改不了");
  const parts = normalizeMixedParts(raw);
  if (!parts) throw new Error("混合消息至少要有两段内容");
  const before = original.flatMap((part) => (part.kind === "file" ? [part.fileId] : []));
  const after = parts.flatMap((part) => (part.kind === "file" ? [part.fileId] : []));
  if (before.length !== after.length || before.some((id, i) => id !== after[i]))
    throw new Error("附件不能增删或挪位置");
  const known = new Map(original.flatMap((part) => (part.kind === "file" ? [[part.fileId, part] as const] : [])));
  return parts.map((part) => {
    if (part.kind === "text") {
      if (Buffer.byteLength(part.text, "utf8") > MAX_TEXT_BYTES) throw new Error("太长（上限 32 KB）");
      return part;
    }
    // 附件的 name / size / mime / sha256 / 宽高一律用**原消息那一份**：patch 里带什么都不认，
    // 否则改一次就能把对端卡片的描述改成跟字节对不上（评审 #847）。
    return known.get(part.fileId) ?? part;
  });
}

/** 这条消息能不能改：撤回过的、系统灰条、回执 / 回应 / 固定这些控制行都不行。 */
export function editable(entry: Entry): boolean {
  if (entry.kind !== "text" && entry.kind !== "mixed" && entry.kind !== "file" && entry.kind !== "note") return false;
  return true;
}

/** 收到的 `kind:"edit"` 信封：`control` 是消息体，`group` 是群快照（与其它控制消息同形）。 */
export interface EditControl {
  from?: PeerIdentity;
  id?: string;
  target?: string;
  at?: number;
  edit?: unknown;
  group?: string;
}

/**
 * 信封拆成定型的两块：`readBody` 给回来的可能是 `null`（JSON 就是 `null`），全当缺参数。
 * `accept()` 那边传的是整个 body，控制消息在 `control` 里。
 */
export function editEnvelope(raw: unknown): { control: EditControl; group?: unknown } {
  const envelope = (raw ?? {}) as { control?: EditControl; group?: unknown };
  return { control: envelope.control ?? {}, group: envelope.group };
}

/** `/edit` 路由的入参：同样挡掉 `null` body，别把内部 TypeError 当 400 回给页面。 */
export function editArgs(raw: unknown): { peer: string; id: string; patch: unknown } {
  const body = (raw ?? {}) as { peer?: string; id?: string; edit?: unknown };
  return { peer: String(body.peer ?? ""), id: String(body.id ?? ""), patch: body.edit };
}
