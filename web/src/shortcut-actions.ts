/**
 * 快捷键动作 id → 回调表入口（单测 / 旧接线用；打开与开 ↔ 关的逻辑在 shortcut-toggle.ts）。
 */
import { isShortcutActionId, type ShortcutActionId } from "./shortcut-model.ts";

export function runShortcutAction(id: string, handlers: Record<ShortcutActionId, () => void>): void {
  if (isShortcutActionId(id)) handlers[id]();
}
