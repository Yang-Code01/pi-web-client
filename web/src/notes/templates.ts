/** 内置笔记模板：新建菜单提供空白 / Bug 排查 / 会议纪要 / 技术调研四档。 */
import { tr } from "../i18n/index.ts";
import type { IconName } from "../icons.ts";
import type { NoteStatus } from "../types.ts";

export interface NoteTemplate {
  id: string;
  icon: IconName;
  label: string;
  hint: string;
  title: string;
  status: NoteStatus;
  tags: string[];
  preferFolder?: string;
  body: string;
}

export function noteTemplates(): NoteTemplate[] {
  return [
    {
      id: "blank",
      icon: "file",
      label: tr("空白笔记"),
      hint: tr("自由写作，不带任务状态"),
      title: "",
      status: "none",
      tags: [],
      body: "<p><br></p>",
    },
    {
      id: "bug",
      icon: "bug",
      label: tr("Bug 排查"),
      hint: tr("复现步骤 + 预期/实际 + 排查清单"),
      title: tr("新 Bug 排查记录"),
      status: "pending",
      tags: ["bug"],
      preferFolder: "bug",
      body: `<h2>${tr("复现步骤")}</h2><p>1. </p><h2>${tr("预期 vs 实际")}</h2><p>${tr("预期：")}</p><p>${tr("实际：")}</p><h2>${tr("排查清单")}</h2><ul data-type="task-list"><li data-checked="false">${tr("定位相关代码入口")}<br></li><li data-checked="false">${tr("确认修复方案与回归用例")}<br></li></ul><p><br></p>`,
    },
    {
      id: "meeting",
      icon: "book",
      label: tr("会议纪要"),
      hint: tr("议题 + 关键结论 + 行动项"),
      title: tr("会议纪要"),
      status: "none",
      tags: [tr("会议")],
      body: `<p><strong>${tr("参与人：")}</strong></p><h2>${tr("关键结论")}</h2><p><br></p><h2>${tr("行动项")}</h2><ul data-type="task-list"><li data-checked="false">${tr("会后跟进事项")}<br></li></ul><p><br></p>`,
    },
    {
      id: "research",
      icon: "sparkle",
      label: tr("技术调研"),
      hint: tr("核心问题 + 方案对比表"),
      title: tr("技术调研记录"),
      status: "none",
      tags: [tr("调研")],
      body: `<aside data-callout="info"><p><strong>${tr("核心问题：")}</strong></p></aside><h2>${tr("候选方案对比")}</h2><table><tbody><tr><th>${tr("方案")}</th><th>${tr("优点")}</th><th>${tr("风险")}</th></tr><tr><td>A</td><td></td><td></td></tr><tr><td>B</td><td></td><td></td></tr></tbody></table><p><br></p>`,
    },
  ];
}
