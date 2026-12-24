/**
 * 设置 →「主题与强调色」里的「快捷键」区块（B 方案 · 分组键位板）：
 * 三组两列卡片，一格一个动作；点亮一格原地录组合键。数据与录制逻辑都在 shortcuts.ts，
 * 这里只画 DOM，并跟随它的订阅刷新。
 */
import { createEl as el } from "./chat.ts";
import { tr } from "./i18n/index.ts";
import { SHORTCUT_ACTIONS, SHORTCUT_GROUPS, keyLabel, type ShortcutActionId } from "./shortcut-model.ts";

export interface ShortcutBoardApi {
  keyOf(id: ShortcutActionId): string;
  isCapturing(id: ShortcutActionId): boolean;
  notice(): string;
  startCapture(id: ShortcutActionId, anchor?: Element): void;
  clearKey(id: ShortcutActionId): void;
  restoreDefaults(): void;
  clearAll(): void;
  subscribe(fn: () => void): () => void;
}

const FIXED_HINT = { label: "逐层关闭弹层", key: "Esc" };

/** 订阅重绘，元素离开 DOM 后自动退订（键位板与弹层同一套样板）。 */
export function subscribeUntilDetached(
  el: HTMLElement,
  subscribe: (fn: () => void) => () => void,
  paint: () => void,
): () => void {
  let unsub: (() => void) | null = null;
  unsub = subscribe(() => {
    if (!el.isConnected) {
      unsub?.();
      unsub = null;
      return;
    }
    paint();
  });
  return () => unsub?.();
}

function buildStatus(api: ShortcutBoardApi, capturing: (typeof SHORTCUT_ACTIONS)[number] | undefined): HTMLElement {
  const bound = SHORTCUT_ACTIONS.filter((a) => api.keyOf(a.id)).length;
  const status = el("div", "keys-board__status");
  status.append(el("span", "", tr("已绑 {p1} / {p2}", { p1: String(bound), p2: String(SHORTCUT_ACTIONS.length) })));
  if (capturing) {
    const line = el("span", "keys-board__rec");
    line.append(el("span", "", tr("正在为「{p1}」录制：按下组合键，Esc 取消", { p1: tr(capturing.label) })));
    if (api.keyOf(capturing.id)) {
      const clear = el("button", "btn ghost small", tr("清除绑定"));
      clear.type = "button";
      clear.onclick = () => api.clearKey(capturing.id);
      line.append(clear);
    }
    status.append(line);
  }
  if (api.notice()) status.append(el("span", "keys-board__notice", api.notice()));
  else if (!capturing) status.append(el("span", "keys-board__tip", tr("点一格再按组合键；Delete 清除该动作的绑定")));
  return status;
}

function tileKeyText(combo: string, cap: boolean): string {
  if (cap) return tr("按下组合键…");
  return combo ? keyLabel(combo) : tr("＋ 设键");
}

function buildTile(a: (typeof SHORTCUT_ACTIONS)[number], api: ShortcutBoardApi, root: HTMLElement): HTMLElement {
  const combo = api.keyOf(a.id);
  const cap = api.isCapturing(a.id);
  const tile = el("button", `keys-tile${combo ? "" : " empty"}${cap ? " capturing" : ""}`);
  tile.type = "button";
  tile.dataset.shortcut = a.id;
  tile.setAttribute("aria-label", `${tr(a.label)} ${combo ? keyLabel(combo) : tr("未设置")}`);
  tile.append(el("span", "keys-tile__name", tr(a.label)), el("span", "keys-tile__key", tileKeyText(combo, cap)));
  tile.onclick = () => api.startCapture(a.id, root);
  return tile;
}

function buildGroup(group: (typeof SHORTCUT_GROUPS)[number], api: ShortcutBoardApi, root: HTMLElement): HTMLElement {
  const sec = el("div", "keys-board__group");
  sec.append(el("div", "keys-board__gt", tr(group.label)));
  const grid = el("div", "keys-board__grid");
  for (const a of SHORTCUT_ACTIONS.filter((x) => x.group === group.id)) grid.append(buildTile(a, api, root));
  if (group.id === "input") {
    const fixed = el("div", "keys-tile fixed");
    fixed.dataset.shortcutFixed = "esc";
    fixed.append(el("span", "keys-tile__name", tr(FIXED_HINT.label)), el("span", "keys-tile__key", FIXED_HINT.key));
    grid.append(fixed);
  }
  sec.append(grid);
  return sec;
}

function buildFoot(api: ShortcutBoardApi): HTMLElement {
  const foot = el("div", "keys-board__foot");
  const restore = el("button", "btn ghost small", tr("恢复默认"));
  restore.type = "button";
  restore.dataset.role = "keys-restore";
  restore.onclick = () => api.restoreDefaults();
  const clearAll = el("button", "btn ghost small", tr("全部清空"));
  clearAll.type = "button";
  clearAll.dataset.role = "keys-clear-all";
  clearAll.onclick = () => api.clearAll();
  foot.append(restore, clearAll);
  return foot;
}

function focusSelector(root: HTMLElement): string | null {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || !root.contains(active)) return null;
  if (active.dataset.shortcut) return `[data-shortcut="${active.dataset.shortcut}"]`;
  if (active.dataset.role) return `[data-role="${active.dataset.role}"]`;
  return null;
}

export function createShortcutBoard(api: ShortcutBoardApi): HTMLElement {
  const root = el("div", "keys-board");
  const paint = (): void => {
    const focusSel = focusSelector(root);
    root.replaceChildren();
    const capturing = SHORTCUT_ACTIONS.find((a) => api.isCapturing(a.id));
    root.append(buildStatus(api, capturing));
    for (const group of SHORTCUT_GROUPS) root.append(buildGroup(group, api, root));
    root.append(buildFoot(api));
    if (focusSel) root.querySelector<HTMLElement>(focusSel)?.focus({ preventScroll: true });
  };
  paint();
  subscribeUntilDetached(root, (fn) => api.subscribe(fn), paint);
  return root;
}
