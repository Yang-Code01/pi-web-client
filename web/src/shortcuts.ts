/**
 * 快捷键：一个全局 keydown 按用户在「快捷键」面板里绑的组合触发动作，外加 Mac 风格的兜底组合（⌘, / ⌘K …）。
 * 面板本身（录入、清除、全部清空）和按钮 tooltip 上的组合提示也在这里；组合存在 localStorage 的 `pi.keys`。
 *
 * 从 app.ts 拆出（docs/PLAN-app-split.md 第 1 阶段）。只搬代码不改逻辑：动作本身（`runAction`）仍在 App，
 * 这里通过 `ShortcutsHost` 调它。
 */
import { tr } from "./i18n/index.ts";
import { type ChatView, createEl as el } from "./chat.ts";
import { attachWindowGeom } from "./dialoggeom.ts";
import { type SheetKind } from "./sheet-host.ts";
import { keyCaptureActive } from "./key-capture.ts";

/** Everything a shortcut can fire, in the order the 快捷键 sheet lists it. */
const SHORTCUTS: { id: string; label: string }[] = [
  { id: "new", label: tr("开新会话") },
  { id: "manage", label: tr("会话管理（含垃圾箱）") },
  { id: "sessions", label: tr("收起 / 展开左栏") },
  { id: "queue", label: tr("收起 / 展开右栏") },
  { id: "artifacts", label: tr("产物列表") },
  { id: "files", label: tr("文件管理器|顶栏按钮") },
  { id: "filesearch", label: tr("Everything|搜索面板") },
  { id: "notes", label: tr("bug 记录") },
  { id: "look", label: tr("设置：外观 / 连接与设置") },
  { id: "skills", label: tr("技能面板") },
  { id: "attach", label: tr("附加文件") },
  { id: "terminal", label: tr("打开终端") },
  { id: "interrupt", label: tr("中断当前回复") },
];

/** Mac 风格主题的兜底快捷键（`macKeyAction`）：⌘ 与 Ctrl 两份都登记。 */
const MAC_KEYS: Record<string, string> = {
  "meta+,": "look",
  "ctrl+,": "look",
  "meta+k": "filesearch",
  "ctrl+k": "filesearch",
  "ctrl+meta+s": "sessions",
  "ctrl+alt+s": "sessions",
  "meta+.": "interrupt",
  "ctrl+.": "interrupt",
};

/** 出厂就带的组合键；用户改过的以 localStorage 里的为准。 */
const DEFAULT_KEYS: Record<string, string> = { notes: "ctrl+shift+b", filesearch: "ctrl+shift+f" };

/** The browser owns these; a page must never swallow them. */
const RESERVED_KEYS = new Set([
  "ctrl+w",
  "ctrl+r",
  "ctrl+t",
  "ctrl+n",
  "ctrl+l",
  "ctrl+p",
  "ctrl+s",
  "ctrl+o",
  "ctrl+shift+i",
  "ctrl+shift+j",
  "ctrl+shift+c",
  "ctrl+shift+delete",
  "meta+w",
  "meta+r",
  "meta+t",
  "meta+n",
  "meta+l",
  "meta+q",
  "alt+f4",
  "alt+left",
  "alt+right",
  "f1",
  "f5",
  "f11",
  "f12",
]);

const MOD_KEY_NAMES = new Set(["control", "shift", "alt", "meta", "os", "altgraph"]);

/** “ctrl+shift+k” for a keydown, or null for a bare modifier press. */
function comboOf(ev: KeyboardEvent): string | null {
  const raw = ev.key;
  if (!raw || MOD_KEY_NAMES.has(raw.toLowerCase())) return null;
  const parts: string[] = [];
  if (ev.ctrlKey) parts.push("ctrl");
  if (ev.altKey) parts.push("alt");
  if (ev.shiftKey) parts.push("shift");
  if (ev.metaKey) parts.push("meta");
  parts.push(raw === " " ? "space" : raw.toLowerCase());
  return parts.join("+");
}

/** Modifier combos, plus bare F2–F10 — the one bare-key class this page accepts. */
function shortcutAllowed(combo: string): boolean {
  if (RESERVED_KEYS.has(combo)) return false;
  const parts = combo.split("+");
  if (parts.length > 1) return true;
  return /^f([2-9]|10)$/.test(parts[0] ?? "");
}

/** “Ctrl+Shift+K” for display. */
function keyLabel(combo: string): string {
  return combo
    .split("+")
    .map((part) => (part.length === 1 ? part.toUpperCase() : part.charAt(0).toUpperCase() + part.slice(1)))
    .join("+");
}

function loadKeys(): Record<string, string> {
  try {
    const raw = localStorage.getItem("pi.keys");
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, string> = {};
    for (const { id } of SHORTCUTS) {
      const value = (parsed as Record<string, unknown>)[id];
      if (typeof value === "string" && shortcutAllowed(value)) out[id] = value;
    }
    return out;
  } catch {
    return {};
  }
}

function saveKeys(keys: Record<string, string>): void {
  try {
    localStorage.setItem("pi.keys", JSON.stringify(keys));
  } catch {
    // storage blocked or full: the bindings still work until the next reload
  }
}

export interface ShortcutsHost {
  readonly chat: ChatView;
  closeSheet: () => void;
  runAction: (id: string) => void;
  setSheet: (back: HTMLElement) => void;
  sheetKind: SheetKind | null;
  withdrawBoot: () => void;
}

export class Shortcuts {
  private readonly host: ShortcutsHost;

  constructor(host: ShortcutsHost) {
    this.host = host;
  }

  /** action id → key combo (“ctrl+shift+k”); only what the user set in 快捷键 lives here. */
  private keys: Record<string, string> = { ...DEFAULT_KEYS, ...loadKeys() };

  /** action id whose row is waiting for the next key press. */
  private capturing: string | null = null;

  // ---------------------------------------------------------------- shortcuts
  /** One global keydown; what it fires depends on what the user bound in 快捷键. */
  installShortcuts(): void {
    this.paintShortcutTitles();
    window.addEventListener(
      "keydown",
      (ev) => {
        if (this.capturing || ev.isComposing || keyCaptureActive()) return;
        const combo = comboOf(ev);
        if (!combo || !shortcutAllowed(combo)) return;
        const act = Object.keys(this.keys).find((id) => this.keys[id] === combo) ?? this.macKeyAction(combo);
        if (!act) return;
        const target = ev.target as HTMLElement | null;
        const typing =
          Boolean(target?.isContentEditable) || target?.tagName === "INPUT" || target?.tagName === "TEXTAREA";
        // A bare F-key is fine anywhere, but a typed character must never turn into a command.
        if (typing && !/^(ctrl|alt|meta)(\+|$)/.test(combo)) return;
        ev.preventDefault();
        ev.stopPropagation();
        this.host.runAction(act);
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

  /**
   * 系统式快捷键（⌘, 设置、⌘K 搜索、⌃⌘S 侧栏、⌘. 中断）。⌘ 与 Ctrl 都认，
   * Windows 上照样用 Ctrl。用户自己绑过同一个组合时上面那次查找已经先命中了，这里只做兜底。
   */
  private macKeyAction(combo: string): string | null {
    return MAC_KEYS[combo] ?? null;
  }

  /** Buttons carrying data-act get their combo appended to the tooltip. */
  private paintShortcutTitles(): void {
    for (const node of document.querySelectorAll<HTMLElement>("[data-act]")) {
      const id = node.dataset.act ?? "";
      const base = node.dataset.baseTitle ?? node.title;
      node.dataset.baseTitle = base;
      const combo = this.keys[id];
      const hint = combo ? tr("　〔{p1}〕", { p1: keyLabel(combo) }) : "";
      if (base) node.title = `${base}${hint}`;
      else if (combo) node.title = keyLabel(combo);
    }
  }

  openKeysSheet(): void {
    this.host.closeSheet();
    this.host.sheetKind = "keys";
    const back = el("div", "sheet-back");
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
    const list = el("div", "keys-list");
    const paint = (): void => {
      list.replaceChildren();
      for (const act of SHORTCUTS) {
        const row = el("div", "keys-row");
        row.append(el("div", "keys-name", act.label));
        const combo = this.keys[act.id];
        const button = el(
          "button",
          `keys-chip${combo ? "" : " empty"}`,
          this.capturing === act.id ? tr("按下组合键…") : combo ? keyLabel(combo) : tr("未设置"),
        ) as HTMLButtonElement;
        button.onclick = () => {
          if (combo) {
            delete this.keys[act.id];
            saveKeys(this.keys);
            this.paintShortcutTitles();
            paint();
            return;
          }
          this.startCapture(act.id, paint);
        };
        row.append(button);
        if (combo) {
          const clear = el("button", "btn ghost small", tr("清除"));
          clear.onclick = () => {
            delete this.keys[act.id];
            saveKeys(this.keys);
            this.paintShortcutTitles();
            paint();
          };
          row.append(clear);
        }
        list.append(row);
      }
    };
    paint();
    sheet.append(list);
    const foot = el("div", "sheet-foot");
    const clearAll = el("button", "btn ghost", tr("全部清空"));
    clearAll.onclick = () => {
      this.keys = {};
      saveKeys(this.keys);
      this.paintShortcutTitles();
      paint();
    };
    const done = el("button", "btn primary", tr("完成"));
    done.onclick = () => this.host.closeSheet();
    foot.append(clearAll, done);
    sheet.append(foot);
    back.append(sheet);
    // 这扇一直是直接挂 body 的（不进 `#app`，也就不跟字号缩放）—— 几何模块实测量出来是 1:1，
    // 不用交代缩放；哪天把它改挂进 `#app`，这里什么都不用动。
    attachWindowGeom("keys", { back, panel: sheet });
    this.host.setSheet(back);
    document.body.append(back);
  }

  /** Waits for one key press; Escape cancels, a taken combo moves to the new action. */
  private startCapture(id: string, repaint: () => void): void {
    this.capturing = id;
    repaint();
    const stop = (ev: KeyboardEvent): void => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        this.capturing = null;
        window.removeEventListener("keydown", stop, true);
        repaint();
        return;
      }
      const combo = comboOf(ev);
      // Ctrl / Shift / Alt on their own are part of the next press, not an answer by themselves.
      if (!combo) return;
      ev.preventDefault();
      ev.stopPropagation();
      this.capturing = null;
      window.removeEventListener("keydown", stop, true);
      if (shortcutAllowed(combo)) {
        for (const other of Object.keys(this.keys)) if (this.keys[other] === combo) delete this.keys[other];
        this.keys[id] = combo;
        saveKeys(this.keys);
        this.paintShortcutTitles();
      }
      repaint();
    };
    window.addEventListener("keydown", stop, true);
  }
}
