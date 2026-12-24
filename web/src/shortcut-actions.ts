/**
 * 快捷键动作 id → 具体动作（从 app.ts 的 runAction switch 搬出，保持 app.ts 体积棘轮）。
 * 每个分支与对应顶栏按钮 / 入口的既有处理一致；弹层已开再按只打开 / 聚焦，不做开关。
 */
export interface ShortcutActionHost {
  newSession(): void;
  manage(): void;
  trash(): void;
  togglePane(side: "sessions" | "queue"): void;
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

const HANDLERS: Record<string, (host: ShortcutActionHost) => void> = {
  new: (h) => h.newSession(),
  manage: (h) => h.manage(),
  sessions: (h) => h.togglePane("sessions"),
  queue: (h) => h.togglePane("queue"),
  artifacts: (h) => h.artifacts(),
  files: (h) => h.files(),
  filesearch: (h) => h.fileSearch(),
  notes: (h) => h.notes(),
  scratch: (h) => h.scratch(),
  peer: (h) => h.peer(),
  jira: (h) => h.jira(),
  mail: (h) => h.mail(),
  ssh: (h) => h.ssh(),
  hotdeploy: (h) => h.hotdeploy(),
  trash: (h) => h.trash(),
  look: (h) => h.settings(),
  skills: (h) => h.skills(),
  attach: (h) => h.attach(),
  terminal: (h) => h.terminal(),
  interrupt: (h) => h.interrupt(),
};

export function runShortcutAction(id: string, host: ShortcutActionHost): void {
  HANDLERS[id]?.(host);
}
