/**
 * 快捷键动作 id → 具体动作的回调表入口（从 app.ts 的 runAction switch 搬出，保持 app.ts 体积棘轮）。
 * 回调由应用侧只建一次（每个动作对应顶栏按钮的既有处理）；弹层已开再按只打开 / 聚焦，不做开关。
 */
import { isShortcutActionId, type ShortcutActionId } from "./shortcut-model.ts";

export function runShortcutAction(id: string, handlers: Record<ShortcutActionId, () => void>): void {
  if (isShortcutActionId(id)) handlers[id]();
}
