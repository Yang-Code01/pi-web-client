/** 齿轮设置的两大类与各自的子类（顺序就是左栏顺序）。从 `display-sheet.ts` 拆出来的（D498 行数棘轮）。 */
import { tr } from "./i18n/index.ts";
import type { Prefs } from "./prefs.ts";

export interface DisplayGroup {
  tab: Prefs["settingsTab"];
  label: string;
  items: { sec: string; label: string; sub: string }[];
}

/** 「连接与设置」里工具排第一，最常用。现取现译：换界面语言后重画就是新的。 */
export function displayGroups(): DisplayGroup[] {
  return [
    {
      tab: "look",
      label: tr("外观"),
      items: [
        { sec: "lang", label: tr("语言与字号"), sub: tr("界面语言与整页缩放；改了立即生效") },
        { sec: "chat", label: tr("对话"), sub: tr("「重讲」那一行、超长消息的卡片") },
        { sec: "theme", label: tr("主题与强调色"), sub: tr("三套 macOS 观感，加一组强调色") },
        { sec: "layout", label: tr("工作区"), sub: tr("工作区布局与标签行") },
        { sec: "chrome", label: tr("界面元素"), sub: tr("顶栏、输入框下沿与右栏页签；点预览里的按钮就收起 / 放回") },
      ],
    },
    {
      tab: "conn",
      label: tr("连接与设置"),
      items: [
        { sec: "tools", label: tr("工具"), sub: tr("pi 设置、本机管理、热部署、上下文洞察") },
        { sec: "storage", label: tr("存储位置"), sub: tr("数据放在哪块盘：看占用、搬走、搬回来") },
        { sec: "chan", label: tr("通道"), sub: tr("Web Push 与公网隧道") },
        { sec: "about", label: tr("关于"), sub: tr("版本与会话目录；点一下复制") },
      ],
    },
  ];
}
