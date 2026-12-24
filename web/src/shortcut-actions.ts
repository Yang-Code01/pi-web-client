/**
 * 快捷键动作 id → 具体动作（从 app.ts 的 runAction switch 搬出，保持 app.ts 体积棘轮）。
 * 每个分支与对应顶栏按钮的既有处理一致（顶栏按钮现在也直接调 runAction，两处不会各长各的）；
 * 弹层已开再按只打开 / 聚焦，不做开关。
 */
import { isShortcutActionId, type ShortcutActionId } from "./shortcut-model.ts";

export interface ShortcutActionHost {
  newSession(): void;
  manage(): void;
  trash(): void;
  toggleSessions(): void;
  toggleQueue(): void;
  artifacts(): void;
  files(): void;
  fileSearch(): void;
  notes(): void;
  scratch(): void;
  peer(): void;
  jira(): void;
  mail(): void;
  ssh(): void;
  hotdeploy(): void;
  settings(): void;
  skills(): void;
  attach(): void;
  terminal(): void;
  interrupt(): void;
}

const HANDLER_METHOD: Record<ShortcutActionId, keyof ShortcutActionHost> = {
  new: "newSession",
  manage: "manage",
  trash: "trash",
  sessions: "toggleSessions",
  queue: "toggleQueue",
  artifacts: "artifacts",
  interrupt: "interrupt",
  scratch: "scratch",
  notes: "notes",
  peer: "peer",
  jira: "jira",
  mail: "mail",
  ssh: "ssh",
  terminal: "terminal",
  files: "files",
  filesearch: "fileSearch",
  hotdeploy: "hotdeploy",
  skills: "skills",
  attach: "attach",
  look: "settings",
};

export function runShortcutAction(id: string, host: ShortcutActionHost): void {
  if (!isShortcutActionId(id)) return;
  host[HANDLER_METHOD[id]]();
}
