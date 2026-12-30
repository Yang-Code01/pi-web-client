/** 提示词模板的两处入口（随手问命令面板、技能面板的模板视图）共用的过滤与错误文案。 */
import { tr } from "./i18n/index.ts";
import { MAX_TEMPLATE_TEXT, type PromptTemplate } from "../../bridge/src/scratch-prompts-protocol.ts";

export interface TemplateEntry {
  kind: "item" | "create";
  id?: string;
  title: string;
  text: string;
}

/** 按名称与正文过滤；搜索词非空且没有完全命中时，末尾多一条「新建」。 */
export function templateEntries(templates: PromptTemplate[], query: string): TemplateEntry[] {
  const raw = query.trim();
  const q = raw.toLowerCase();
  const out: TemplateEntry[] = [];
  for (const t of templates) {
    if (!q || t.title.toLowerCase().includes(q) || t.text.toLowerCase().includes(q)) {
      out.push({ kind: "item", id: t.id, title: t.title, text: t.text });
    }
  }
  const exact = templates.some((t) => t.title.toLowerCase() === q || t.text.toLowerCase() === q);
  if (raw && !exact) out.push({ kind: "create", title: raw, text: raw });
  return out;
}

export function createEntryLabel(title: string): string {
  return tr("＋ 新建模板并填入：{p1}", { p1: title.length > 28 ? `${title.slice(0, 28)}…` : title });
}

export function templateErrorText(code: string, failedCreate = false): string {
  const reason =
    code === "public-forbidden"
      ? tr("公网连接不能修改提示词模板（仍可点选填入）")
      : code === "too-long"
        ? tr("提示词模板太长（正文最多 {p1} 字）", { p1: MAX_TEMPLATE_TEXT })
        : code === "too-many"
          ? tr("提示词模板数量已达上限")
          : tr("模板内容不能为空");
  // 新建失败时正文已填入输入框（或本次未填入），在提示里把「没存进列表」说清楚。
  return failedCreate ? tr("未能保存到模板库（已仅填入本次输入）：{p1}", { p1: reason }) : reason;
}
