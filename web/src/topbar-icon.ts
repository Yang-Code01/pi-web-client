/** 顶栏宽按钮的图标表。从 app.ts 原样搬出（docs/PLAN-app-split.md），App 与终端浮窗都用。 */
import { type IconName } from "./icons.ts";

/**
 * 顶栏那几颗宽按钮的图标（D138 的「图标与文字分开包」不变，只是图标从文案里搬到了这张表）。
 * 文案里不再带 emoji，所以窄屏「收成方块」那套拆法不必再在第一个空格处切字符串。
 */
export const TOPBAR_ICON = {
  artifacts: "layers",
  terminal: "terminal",
  files: "folder",
  notes: "notebook",
  peer: "users",
  learning: "book",
  scratch: "bubble",
  jira: "lozenge",
  mail: "mail",
  filesearch: "search",
  ssh: "ssh",
} satisfies Record<string, IconName>;
