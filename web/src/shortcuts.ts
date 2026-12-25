/**
 * 快捷键：全局 keydown 按用户在「快捷键」里绑的组合触发动作。
 * 动作表 / 平台默认 / 合法性 / 读写迁移都在 shortcut-model.ts（纯逻辑）；这里是录制状态、
 * 事件监听、弹层与设置页键位板共用的数据源。组合存在 localStorage 的 `pi.keys`（完整映射）。
 */
import { tr } from "./i18n/index.ts";
import { type ChatView, createEl as el } from "./chat.ts";
import { attachWindowGeom } from "./dialoggeom.ts";
import { markSurface } from "./modal.ts";
import { type SheetKind } from "./sheet-host.ts";
import { keyCaptureActive } from "./key-capture.ts";
import {
  actionForCombo,
  bindCombo,
  clearBinding,
  comboFromEvent,
  comboHasCommandModifier,
  comboRejection,
  defaultBindings,
  emptyBindings,
  isMacPlatform,
  isShortcutActionId,
  keyLabel,
  parseBindings,
  serializeBindings,
  SHORTCUT_ACTIONS,
  shortcutAllowed,
  type ShortcutAction,
  type ShortcutActionId,
} from "./shortcut-model.ts";
import { createShortcutBoard, subscribeUntilDetached, type ShortcutBoardApi } from "./shortcut-board.ts";

const PLATFORM: "mac" | "other" =
  typeof navigator !== "undefined" && isMacPlatform(navigator.platform || navigator.userAgent) ? "mac" : "other";

function readStored(): string | null {
  try {
    return localStorage.getItem("pi.keys");
  } catch {
    return null;
  }
}

function saveStored(keys: Record<ShortcutActionId, string>): void {
  try {
    localStorage.setItem("pi.keys", serializeBindings(keys));
  } catch {
    // storage blocked or full: the bindings still work until the next reload
  }
}

export interface ShortcutsHost {
  readonly chat: ChatView;
  closeSheet: () => void;
  runShortcut: (id: ShortcutActionId) => void;
  setSheet: (back: HTMLElement) => void;
  sheetKind: SheetKind | null;
  withdrawBoot: () => void;
}

export class Shortcuts implements ShortcutBoardApi {
  private readonly host: ShortcutsHost;

  constructor(host: ShortcutsHost) {
    this.host = host;
  }

  /** action id → key combo (“ctrl+shift+k”); 未绑是空串，完整映射。 */
  private keys: Record<ShortcutActionId, string> = parseBindings(readStored(), PLATFORM);

  /** action id whose row is waiting for the next key press. */
  private capturing: ShortcutActionId | null = null;

  private readonly listeners = new Set<() => void>();

  /** 录制被拒 / 抢键时的提示，显示在键位板状态行与弹层里，几秒后自动淡出。 */
  private noticeValue = "";
  private noticeTimer: ReturnType<typeof setTimeout> | null = null;

  private stopCaptureListener: (() => void) | null = null;
  private captureAnchor: Element | null = null;
  private captureObserver: MutationObserver | null = null;

  // ---------------------------------------------------------------- shared API
  keyOf(id: ShortcutActionId): string {
    return this.keys[id] ?? "";
  }

  isCapturing(id: ShortcutActionId): boolean {
    return this.capturing === id;
  }

  notice(): string {
    return this.noticeValue;
  }

  private setNotice(text: string): void {
    this.noticeValue = text;
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => {
      this.noticeValue = "";
      this.noticeTimer = null;
      this.notify();
    }, 2800);
    this.notify();
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private notify(): void {
    for (const fn of [...this.listeners]) fn();
  }

  // ---------------------------------------------------------------- shortcuts
  /** One global keydown; what it fires depends on what the user bound in 快捷键. */
  installShortcuts(): void {
    this.paintShortcutTitles();
    window.addEventListener(
      "keydown",
      (ev) => {
        if (this.capturing) this.checkCaptureAnchor();
        if (this.capturing || ev.isComposing || keyCaptureActive()) return;
        const combo = comboFromEvent(ev);
        if (!combo || !shortcutAllowed(combo)) return;
        const act = actionForCombo(this.keys, combo);
        if (!act) return;
        const target = ev.target as HTMLElement | null;
        const typing =
          Boolean(target?.isContentEditable) || target?.tagName === "INPUT" || target?.tagName === "TEXTAREA";
        // A bare F-key is fine anywhere, but a typed character must never turn into a command.
        if (typing && !comboHasCommandModifier(combo)) return;
        ev.preventDefault();
        ev.stopPropagation();
        this.host.runShortcut(act);
      },
      true,
    );
    // #199: 启动期按 Esc = 撤回。冒泡阶段监听，不去抢浮层/补全的 Esc（它们在 document 的 capture
    // 阶段 stopPropagation）；运行态的 Esc 仍然只走「中断」那条绑定，不在这里改语义。
    // #202 / D183: 判据看气泡不看 `starting`（首条已交出时 `starting` 已 false）。
    window.addEventListener("keydown", (ev) => {
      if (ev.isComposing || ev.defaultPrevented || ev.key !== "Escape") return;
      if (this.host.chat.bootingCount() < 1) return;
      ev.preventDefault();
      this.host.withdrawBoot();
    });
  }

  /** Buttons carrying data-act get their combo appended to the tooltip. */
  private paintShortcutTitles(): void {
    for (const node of document.querySelectorAll<HTMLElement>("[data-act]")) {
      const id = node.dataset.act ?? "";
      if (!isShortcutActionId(id)) continue;
      const base = node.dataset.baseTitle ?? node.title;
      node.dataset.baseTitle = base;
      const combo = this.keys[id];
      const hint = combo ? tr("　〔{p1}〕", { p1: keyLabel(combo) }) : "";
      if (base) node.title = `${base}${hint}`;
      else if (combo) node.title = keyLabel(combo);
    }
  }

  /** 改绑定后统一落盘、刷 tooltip 并通知键位板 / 弹层。 */
  private commitKeys(next: Record<ShortcutActionId, string>): void {
    this.keys = next;
    saveStored(this.keys);
    this.paintShortcutTitles();
    this.notify();
  }

  clearKey(id: ShortcutActionId): void {
    if (this.capturing === id) this.finishCapture();
    this.commitKeys(clearBinding(this.keys, id));
  }

  restoreDefaults(): void {
    this.commitKeys(defaultBindings(PLATFORM));
  }

  clearAll(): void {
    this.commitKeys(emptyBindings());
  }

  openKeysSheet(): void {
    this.host.closeSheet();
    this.host.sheetKind = "keys";
    const back = markSurface(el("div", "sheet-back"), "window");
    const sheet = el("div", "sheet keys-sheet");
    const head = el("div", "sheet-head");
    head.append(el("div", "sheet-title", tr("快捷键")));
    const close = el("button", "btn ghost", tr("关闭"));
    close.onclick = () => this.host.closeSheet();
    head.append(close);
    sheet.append(head);
    sheet.append(
      el(
        "div",
        "hint",
        tr(
          "点右边的键钮再按下组合键。组合要带 Ctrl / Alt / Shift，F2–F10 可以单独用；浏览器自己占的键（Ctrl+W、F5…）不收。点已设好的键钮可以清除。",
        ),
      ),
    );
    const noticeEl = el("div", "hint keys-notice");
    const list = el("div", "keys-list");
    const paint = (): void => {
      list.replaceChildren();
      for (const act of SHORTCUT_ACTIONS) list.append(this.sheetRow(act, list));
      noticeEl.textContent = this.noticeValue;
      noticeEl.hidden = !this.noticeValue;
    };
    sheet.append(noticeEl, list);
    paint();
    subscribeUntilDetached(list, (fn) => this.subscribe(fn), paint);
    const foot = el("div", "sheet-foot");
    const restore = el("button", "btn ghost", tr("恢复默认"));
    restore.onclick = () => this.restoreDefaults();
    const clearAll = el("button", "btn ghost", tr("全部清空"));
    clearAll.onclick = () => this.clearAll();
    const done = el("button", "btn primary", tr("完成"));
    done.onclick = () => this.host.closeSheet();
    foot.append(restore, clearAll, done);
    sheet.append(foot);
    back.append(sheet);
    // 这扇一直是直接挂 body 的（不进 `#app`，也就不跟字号缩放）—— 几何模块实测量出来是 1:1，
    // 不用交代缩放；哪天把它改挂进 `#app`，这里什么都不用动。
    attachWindowGeom("keys", { back, panel: sheet });
    this.host.setSheet(back);
    document.body.append(back);
  }

  /**
   * 弹层里的一行：键帽按钮点空位开始录制、点已设的直接清除。
   * 未绑文案弹层沿用「未设置」，设置页键位板按 B 方案写「＋ 设键」（D622）。
   */
  private sheetRow(act: ShortcutAction, list: HTMLElement): HTMLElement {
    const row = el("div", "keys-row");
    row.dataset.shortcut = act.id;
    row.append(el("div", "keys-name", tr(act.label)));
    const combo = this.keys[act.id];
    const cap = this.capturing === act.id;
    const button = el(
      "button",
      `keys-chip${combo ? "" : " empty"}`,
      cap ? tr("按下组合键…") : combo ? keyLabel(combo) : tr("未设置"),
    ) as HTMLButtonElement;
    button.type = "button";
    button.onclick = () => {
      if (cap) return;
      if (combo) this.clearKey(act.id);
      else this.startCapture(act.id, list);
    };
    row.append(button);
    if (combo) {
      const clear = el("button", "btn ghost small", tr("清除"));
      clear.onclick = () => this.clearKey(act.id);
      row.append(clear);
    }
    return row;
  }

  /** 设置页的「快捷键」区块（分组键位板），与弹层共用同一份录制与存储。 */
  createSettingsBoard(): HTMLElement {
    return createShortcutBoard(this);
  }

  /** Waits for one key press; Escape cancels, Delete clears, a taken combo moves to the new action. */
  startCapture(id: ShortcutActionId, anchor?: Element): void {
    if (this.capturing === id) {
      this.endCapture();
      return;
    }
    this.finishCapture();
    this.noticeValue = "";
    this.capturing = id;
    this.captureAnchor = anchor ?? null;
    this.watchCaptureAnchor();
    this.notify();
    const stop = (ev: KeyboardEvent): void => this.handleCaptureKey(ev, id);
    this.stopCaptureListener = () => {
      window.removeEventListener("keydown", stop, true);
      this.stopCaptureListener = null;
    };
    window.addEventListener("keydown", stop, true);
  }

  private handleCaptureKey(ev: KeyboardEvent, id: ShortcutActionId): void {
    this.checkCaptureAnchor();
    if (this.capturing !== id) return;
    if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      this.endCapture();
      return;
    }
    if (ev.key === "Delete" || ev.key === "Backspace") {
      ev.preventDefault();
      ev.stopPropagation();
      this.finishCapture();
      this.commitKeys(clearBinding(this.keys, id));
      return;
    }
    const combo = comboFromEvent(ev);
    // Ctrl / Shift / Alt on their own are part of the next press, not an answer by themselves.
    if (!combo) return;
    ev.preventDefault();
    ev.stopPropagation();
    const rejected = comboRejection(combo);
    if (rejected === "key") {
      this.setNotice(tr("组合要带 Ctrl / Alt / Shift，或单独的 F2–F10：{p1}", { p1: keyLabel(combo) }));
      return;
    }
    this.finishCapture();
    if (rejected === "reserved") {
      this.setNotice(tr("浏览器占用的组合键不能绑：{p1}", { p1: keyLabel(combo) }));
      return;
    }
    this.bindCaptured(id, combo);
  }

  private bindCaptured(id: ShortcutActionId, combo: string): void {
    const holder = actionForCombo(this.keys, combo);
    if (holder && holder !== id) {
      const moved = SHORTCUT_ACTIONS.find((a) => a.id === holder);
      const now = SHORTCUT_ACTIONS.find((a) => a.id === id);
      this.setNotice(
        tr("{p1} 原属「{p2}」，已移给「{p3}」", {
          p1: keyLabel(combo),
          p2: tr(moved?.label ?? holder),
          p3: tr(now?.label ?? id),
        }),
      );
    }
    this.commitKeys(bindCombo(this.keys, id, combo));
  }

  /** 录制锚点（键位板根节点 / 弹层列表）藏着或离开 DOM 时立刻结束录制，别吞下一次按键。 */
  private watchCaptureAnchor(): void {
    this.captureObserver?.disconnect();
    this.captureObserver = null;
    const anchor = this.captureAnchor;
    if (!anchor || typeof MutationObserver === "undefined") return;
    this.captureObserver = new MutationObserver(() => this.checkCaptureAnchor());
    this.captureObserver.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["hidden"],
    });
  }

  private checkCaptureAnchor(): void {
    const anchor = this.captureAnchor;
    if (!this.capturing || !anchor) return;
    if (!anchor.isConnected || anchor.closest("[hidden]")) this.endCapture();
  }

  private finishCapture(): void {
    this.stopCaptureListener?.();
    this.stopCaptureListener = null;
    this.captureObserver?.disconnect();
    this.captureObserver = null;
    this.captureAnchor = null;
    this.capturing = null;
  }

  private endCapture(): void {
    this.finishCapture();
    this.notify();
  }
}
