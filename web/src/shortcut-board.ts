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
  startCapture(id: ShortcutActionId): void;
  clearKey(id: ShortcutActionId): void;
  restoreDefaults(): void;
  clearAll(): void;
  subscribe(fn: () => void): () => void;
}

const FIXED_HINT = { label: "逐层关闭弹层", key: "Esc" };

export function createShortcutBoard(api: ShortcutBoardApi): HTMLElement {
  const root = el("div", "keys-board");
  let unsubscribe: (() => void) | null = null;

  const paint = (): void => {
    root.replaceChildren();
    const bound = SHORTCUT_ACTIONS.filter((a) => api.keyOf(a.id)).length;
    const status = el("div", "keys-board__status");
    status.append(el("span", "", tr("已绑 {p1} / {p2}", { p1: String(bound), p2: String(SHORTCUT_ACTIONS.length) })));
    const capturing = SHORTCUT_ACTIONS.find((a) => api.isCapturing(a.id));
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
    } else if (api.notice()) {
      status.append(el("span", "keys-board__notice", api.notice()));
    } else {
      status.append(el("span", "keys-board__tip", tr("点一格再按组合键；Delete 清除该动作的绑定")));
    }
    root.append(status);

    for (const group of SHORTCUT_GROUPS) {
      const sec = el("div", "keys-board__group");
      sec.append(el("div", "keys-board__gt", tr(group.label)));
      const grid = el("div", "keys-board__grid");
      for (const a of SHORTCUT_ACTIONS.filter((x) => x.group === group.id)) {
        const combo = api.keyOf(a.id);
        const cap = api.isCapturing(a.id);
        const tile = el("button", `keys-tile${combo ? "" : " empty"}${cap ? " capturing" : ""}`);
        tile.type = "button";
        tile.dataset.shortcut = a.id;
        tile.setAttribute("aria-label", `${tr(a.label)} ${combo ? keyLabel(combo) : tr("未设置")}`);
        tile.append(
          el("span", "keys-tile__name", tr(a.label)),
          el("span", "keys-tile__key", cap ? tr("按下组合键…") : combo ? keyLabel(combo) : tr("＋ 设键")),
        );
        tile.onclick = () => api.startCapture(a.id);
        grid.append(tile);
      }
      if (group.id === "input") {
        const fixed = el("div", "keys-tile fixed");
        fixed.dataset.shortcutFixed = "esc";
        fixed.append(el("span", "keys-tile__name", tr(FIXED_HINT.label)), el("span", "keys-tile__key", FIXED_HINT.key));
        grid.append(fixed);
      }
      sec.append(grid);
      root.append(sec);
    }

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
    root.append(foot);
  };

  paint();
  unsubscribe = api.subscribe(() => {
    if (!root.isConnected) {
      unsubscribe?.();
      unsubscribe = null;
      return;
    }
    paint();
  });
  return root;
}
