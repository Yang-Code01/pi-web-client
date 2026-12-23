/**
 * 「页面里正有组件在录入组合键」的轻量登记处。
 *
 * 主界面快捷键（`shortcuts.ts` 的 Ctrl+, 打开设置、Ctrl+K 搜索…）挂在 window capture 阶段；
 * 别的录制器（截屏问热键录制器）如果在自己的 keydown 监听里才把 `recording` 置真，
 * 两个 window capture 监听谁后注册谁后跑 —— 光靠 `stopPropagation` 拦不住同一目标上的其它监听。
 * 所以录制器开始时登记 token、结束 / 取消 / 抽屉关闭时注销；主界面快捷键先查这里，命中直接放行不触发动作。
 */
const activeTokens = new Set<symbol>();

export function setKeyCaptureActive(token: symbol, active: boolean): void {
  if (active) activeTokens.add(token);
  else activeTokens.delete(token);
}

export function keyCaptureActive(): boolean {
  return activeTokens.size > 0;
}
