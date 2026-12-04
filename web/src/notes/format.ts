/**
 * 记录面板里与 DOM 无关的那几件事：状态文案、时间戳、字节数、交出去时的会话名、复制用的 Markdown。
 *
 * 单独一份的理由是体积（D498）：`notesheet.ts` 已在 `size-budget.json` 里登记，只许变小。
 * 这些全是纯函数，搬出来既能给面板用，也能被单测直接挑。
 */
import type { Note, NoteStatus } from "../types.ts";
import { tr } from "../i18n/index.ts";
import { richToMarkdown } from "./rich.ts";

export const STATUS_LABEL: Record<NoteStatus, string> = {
  pending: tr("待处理"),
  done: tr("已处理"),
  dropped: tr("已忽略"),
};
export const STATUS_GLYPH: Record<NoteStatus, string> = { pending: "○", done: "✓", dropped: "−" };

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

/** 完整时间戳：复制出去、元数据行用。 */
export function stamp(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 列表 / 正文头上那个「多久没动」：今天只看时分，旧的不带年份（跟文件浏览器一个口径）。 */
export function shortTime(at: number): string {
  const d = new Date(at);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (d.getFullYear() === now.getFullYear()) return `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 附件体积（内网通那条 200 KB 的护栏也按 1000 进算）。 */
export function kb(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** 交给 agent / 复制出去的正文：标题、原话（Markdown）、截图绝对路径。 */
export function noteMarkdown(note: Note): string {
  const head = `${STATUS_LABEL[note.status]} · ${stamp(note.createdAt)}`;
  const body = note.body ? richToMarkdown(note.body) : "";
  const lines = [`## ${note.title}`, head, "", body];
  if (note.shots.length) lines.push("", ...note.shots.map((s) => `![](${s})`));
  return lines.join("\n");
}

/**
 * 「交给 agent → 新开一个会话」时预填进名字框的那个名字。
 *
 * 笔记直接用标题（用户报的就是这条：交出去时名字框该是标题，不该是空的）；「AI 出错记录」那份正文
 * 没有单独的标题，取第一行有内容的（去掉 `##` 记号，剩下「某工具失败 · 3 次」这种）。
 *
 * 不在这里截长度：笔记标题上限 200（`bridge/src/notes.ts:54`），新会话名字框按 120 个 UTF-16 码元
 * 截（`app.ts` 的 `nameField.maxLength`，桥 `sessions.ts:1409` 也是 `name.length > 120` 就拒）；
 * 切点正好落在代理对中间时那边少收一个，不会留半个 emoji。桥只在「没给名字、自己从首条消息
 * 取」时才 `slice(0, 40)`（`bridge/src/sessions.ts:1183`），显式传进来的 name 不截。
 */
export function handoffSessionName(title: string | null | undefined, text: string): string {
  const own = (title ?? "").trim();
  if (own) return own;
  return (
    text
      .split("\n")
      .map((line) => line.replace(/^#+\s*/, "").trim())
      .find(Boolean) ?? ""
  );
}
