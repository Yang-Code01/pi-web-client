import { tr } from "./i18n/index.ts";

/** #484：桥回的错误码 → 一句人话。 */
export function policyErrorText(error: unknown): string {
  const e = (error ?? {}) as { code?: unknown; field?: unknown; message?: unknown };
  const code = typeof e.code === "string" ? e.code : "";
  const field = typeof e.field === "string" ? e.field : "";
  if (code === "range") {
    return field === "handoff" ? tr("自动交接阈值要在 5% 到 90% 之间") : tr("自动压缩阈值要在 5% 到 90% 之间");
  }
  if (code === "equal") return tr("两条阈值不能相同：同一时间只能执行其中一个");
  if (code === "gap") return tr("两条阈值至少要差 5 个百分点");
  if (code === "skill") return tr("没装 handoff 技能（/skill:handoff）：自动交接用不了");
  if (typeof e.message === "string") return e.message;
  if (typeof error === "string") return error;
  return tr("保存失败");
}
