import type { Entry, ViewEntry } from "./history.ts";

/**
 * 把一条 `kind:"edit"` 盖到原消息上（`foldEntries` 调它，D499）。
 *
 * 单独放在这个文件里，是为了让 `peer/test` 能直接测：`history.ts` / `groups.ts` 里的类用了
 * 参数属性，`node --test` 的 strip-only 模式一 import 就报 `ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX`。
 * 这里只有两个类型（`import type` 会被擦掉）和一段纯逻辑。
 */
export function applyEdit(
  target: Pick<ViewEntry, "text" | "parts" | "file" | "note" | "edited" | "editedVia">,
  edit: Pick<Entry, "text" | "parts" | "name" | "note" | "via">,
): void {
  if (typeof edit.text === "string") target.text = edit.text;
  if (Array.isArray(edit.parts)) target.parts = edit.parts;
  // 文件卡只换显示名：size / mime / sha256 跟着原来那份走。
  if (typeof edit.name === "string" && target.file) target.file = { ...target.file, name: edit.name };
  if (edit.note) target.note = edit.note;
  target.edited = true;
  if (edit.via === "pi") target.editedVia = "pi";
  else delete target.editedVia;
}
