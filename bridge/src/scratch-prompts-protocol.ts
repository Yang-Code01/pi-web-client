/**
 * 随手问输入框「提示词模板」的共享纯规则：桥（存盘 / 校验）与页面（列表 / 命令面板）共用一份。
 *
 * 模板只存桥侧 `scratch-prompts.json`（每项 `{ id, title, text }`）：
 * - 名称留空时自动取正文前 12 字（压缩空白后）；
 * - 模板可原地编辑（`scratch.prompts.update`，含内置模板）、可删、可「恢复默认」；
 * - 模板点选只负责把正文填进输入框，不自动发送（发送由用户在输入框按 Enter）。
 */

export interface PromptTemplate {
  id: string;
  title: string;
  text: string;
}

export const MAX_TEMPLATE_TITLE = 80;
export const MAX_TEMPLATE_TEXT = 4000;
export const MAX_TEMPLATES = 100;

export const DEFAULT_PROMPT_TEMPLATES: readonly { title: string; text: string }[] = [
  { title: "详细讲讲", text: "请详细讲讲：分步骤分析，把每一步用到的概念和依据讲清楚。" },
  { title: "举个例子", text: "请举一个贴近生活的例子来说明上面的要点，帮助我理解。" },
  { title: "一句话总结", text: "请用一句话总结上面的核心结论，控制在 40 字以内。" },
  { title: "用 ELI5 的方式回复", text: "用 5 岁小孩也能听懂的话（ELI5）解释上面的内容，多用生活比方，不用专业术语。" },
  {
    title: "用 ELI15 的方式回复",
    text: "用 15 岁青少年能懂的方式（ELI15）重新解释上面的内容，语言直白、少用术语黑话。",
  },
  { title: "翻译成中文", text: "请把上面的内容准确翻译成中文，专业术语保留英文原词（或中英并列）。" },
  { title: "用表格整理", text: "请把上面的要点整理成一张 Markdown 表格，列清楚关键维度，方便对比和速览。" },
  { title: "优缺点与风险", text: "请客观列出上面方案或观点的主要优点、缺点和潜在风险，每类各不超过 3 条。" },
  {
    title: "出 3 道题考考我",
    text: "根据上面的内容出 3 道由浅入深的小题考考我，先不要给答案，等我回答后再逐题点评。",
  },
  {
    title: "日语敬语翻译校对",
    text: "把上面的内容翻译成日语，要用敬语，检查一下有没有语法错",
  },
];

/** 名称兜底：正文去首尾空白、折叠连续空白后取前 12 字。 */
export function fallbackTemplateTitle(text: string): string {
  return text.trim().replace(/\s+/g, " ").slice(0, 12);
}

export type TemplateValidate =
  { ok: true; title: string; text: string } | { ok: false; code: "empty" | "too-long" | "too-many" };

export function validateTemplateInput(title: unknown, text: unknown): TemplateValidate {
  if (typeof text !== "string" || !text.trim()) return { ok: false, code: "empty" };
  const cleanText = text.trim();
  if (cleanText.length > MAX_TEMPLATE_TEXT) return { ok: false, code: "too-long" };
  const rawTitle = typeof title === "string" ? title.trim() : "";
  if (rawTitle.length > MAX_TEMPLATE_TITLE) return { ok: false, code: "too-long" };
  return { ok: true, title: rawTitle || fallbackTemplateTitle(cleanText), text: cleanText };
}

/** 生成默认模板列表（每条带独立 id）；`makeId` 由调用方给（桥用 randomUUID，测试可给序号）。 */
export function defaultPromptTemplates(makeId: (index: number) => string): PromptTemplate[] {
  return DEFAULT_PROMPT_TEMPLATES.map((item, index) => ({ id: makeId(index), title: item.title, text: item.text }));
}

/** 读盘兜底：非数组（文件不存在 / JSON 坏掉）返回 null 让调用方用默认；数组里剔除坏项并保留空数组。 */
export function parsePromptTemplatesFile(raw: unknown): PromptTemplate[] | null {
  if (!Array.isArray(raw)) return null;
  const out: PromptTemplate[] = [];
  const seen = new Set<string>();
  for (const item of raw.slice(0, MAX_TEMPLATES)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.id !== "string" || !rec.id.trim() || seen.has(rec.id)) continue;
    const checked = validateTemplateInput(rec.title, rec.text);
    if (!checked.ok) continue;
    seen.add(rec.id);
    out.push({ id: rec.id, title: checked.title, text: checked.text });
  }
  return out;
}
