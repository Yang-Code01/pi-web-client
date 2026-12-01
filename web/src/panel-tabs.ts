/**
 * 右栏那排页签的可见性（与 `chrome.ts` 同一套三态）。
 *
 * 用户 2026-11-30 定的规则：需要你 / 执行常驻，不能在设置里关；浏览器默认不显示，
 * 代码评审与工作流默认显示；三颗可关的页签都写进 `ui.json` 的 `panelTabs`，跨设备同步。
 *
 * 桥端的白名单在 `bridge/src/extmgr.ts`，两边要一致。
 */

/** 写进状态 / 协议里的稳定 id（不是文案）。顺序就是页签从左到右的顺序。 */
export const PANEL_TAB_IDS = ["needs", "exec", "browser", "review", "workflow"] as const;
export type PanelTabId = (typeof PANEL_TAB_IDS)[number];

/** 三态：键缺失 = 默认行为，false = 隐藏，true = 显式显示。 */
export type PanelTabState = Partial<Record<PanelTabId, boolean>>;

/** 常驻页签：`panelTabs` 里即使写了 false 也不生效。 */
export const PANEL_TAB_REQUIRED: readonly PanelTabId[] = ["needs", "exec"];

/** 默认不显示的页签。三态不变 —— 键缺失按这里的默认，true 才画出来。 */
export const DEFAULT_HIDDEN: readonly PanelTabId[] = ["browser"];

export function isPanelTabRequired(id: PanelTabId | string): boolean {
  return (PANEL_TAB_REQUIRED as readonly string[]).includes(id);
}

export function isPanelTabDefaultHidden(id: PanelTabId | string): boolean {
  return (DEFAULT_HIDDEN as readonly string[]).includes(id);
}

/**
 * 这一颗页签画不画。`id` 收 `string` 是为了容忍桥带来的更新版本 id：不认识的不画，
 * 否则旧页面会把新页签画成一个点不动的空按钮。
 */
export function isPanelTabVisible(id: PanelTabId | string, tabs: PanelTabState | null | undefined): boolean {
  if (!(PANEL_TAB_IDS as readonly string[]).includes(id)) return false;
  if (isPanelTabRequired(id)) return true;
  const choice = tabs?.[id as PanelTabId];
  if (choice === false) return false;
  if (choice === true) return true;
  return !isPanelTabDefaultHidden(id);
}

/** 页面收到 `hello.ui.panelTabs` / `ui.ui.panelTabs` 时归一：未知 id 与非布尔值都不进页面状态。 */
export function panelTabsFrom(value: unknown): PanelTabState {
  const out: PanelTabState = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  for (const id of PANEL_TAB_IDS) {
    if (isPanelTabRequired(id)) continue;
    const choice = (value as Record<string, unknown>)[id];
    if (typeof choice === "boolean") out[id] = choice;
  }
  return out;
}

/** 当前页签被关掉时回落到常驻的第一颗（需要你）。 */
export function visiblePanelTab(id: PanelTabId, tabs: PanelTabState | null | undefined): PanelTabId {
  return isPanelTabVisible(id, tabs) ? id : "needs";
}
