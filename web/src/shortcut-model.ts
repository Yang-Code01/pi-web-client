/**
 * 快捷键的纯策略（无 DOM）：动作表与分组、平台出厂默认、组合键解析/合法性/显示、
 * 冲突转移、绑定读取迁移与保存格式。快捷键模块、设置页键位板和 /hotkeys 弹层都读写这里。
 */
export type ShortcutGroupId = "panel" | "topbar" | "input";

/** 全部可绑动作的稳定 id：与顶栏按钮的 data-act 同名，也用于动作分发表。 */
export type ShortcutActionId =
  | "new"
  | "manage"
  | "trash"
  | "sessions"
  | "queue"
  | "artifacts"
  | "interrupt"
  | "scratch"
  | "notes"
  | "peer"
  | "jira"
  | "mail"
  | "ssh"
  | "terminal"
  | "files"
  | "filesearch"
  | "hotdeploy"
  | "skills"
  | "attach"
  | "look";

export interface ShortcutGroup {
  id: ShortcutGroupId;
  label: string;
}

export interface ShortcutAction {
  id: ShortcutActionId;
  label: string;
  group: ShortcutGroupId;
}

export const SHORTCUT_GROUPS: ShortcutGroup[] = [
  { id: "panel", label: "会话与面板" },
  { id: "topbar", label: "顶栏工具" },
  { id: "input", label: "输入与设置" },
];

/** 全部可绑动作，顺序就是设置页与弹层里的顺序。 */
export const SHORTCUT_ACTIONS: ShortcutAction[] = [
  { id: "new", label: "开新会话", group: "panel" },
  { id: "manage", label: "会话管理（含垃圾箱）", group: "panel" },
  { id: "trash", label: "垃圾箱", group: "panel" },
  { id: "sessions", label: "收起 / 展开左栏", group: "panel" },
  { id: "queue", label: "收起 / 展开右栏", group: "panel" },
  { id: "artifacts", label: "产物列表", group: "panel" },
  { id: "interrupt", label: "中断当前回复", group: "panel" },
  { id: "scratch", label: "随手问", group: "topbar" },
  { id: "notes", label: "笔记", group: "topbar" },
  { id: "peer", label: "内网通", group: "topbar" },
  { id: "jira", label: "Jira", group: "topbar" },
  { id: "mail", label: "邮箱", group: "topbar" },
  { id: "ssh", label: "SSH", group: "topbar" },
  { id: "terminal", label: "打开终端", group: "topbar" },
  { id: "files", label: "文件管理器|顶栏按钮", group: "topbar" },
  { id: "filesearch", label: "Everything|搜索面板", group: "topbar" },
  { id: "hotdeploy", label: "热部署", group: "topbar" },
  { id: "skills", label: "技能面板", group: "input" },
  { id: "attach", label: "附加文件", group: "input" },
  { id: "look", label: "设置：外观 / 连接与设置", group: "input" },
];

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

/** “Ctrl+Shift+K” for a key combo. */
export function keyLabel(combo: string): string {
  return combo
    .split("+")
    .map((part) => (part.length === 1 ? part.toUpperCase() : part.charAt(0).toUpperCase() + part.slice(1)))
    .join("+");
}

export function isMacPlatform(platform: string): boolean {
  return /mac|iphone|ipad/i.test(platform || "");
}

/** id 是不是动作表里的合法动作（动作分发 / 外部字符串进界时用）。 */
export function isShortcutActionId(id: string): id is ShortcutActionId {
  return SHORTCUT_ACTIONS.some((a) => a.id === id);
}

/** 当前平台出厂默认：只有笔记和四条系统式组合键有默认，其余动作留空。 */
export function defaultBindings(platform: "mac" | "other"): Record<ShortcutActionId, string> {
  const out = emptyBindings();
  out.notes = "ctrl+shift+b";
  if (platform === "mac") {
    out.look = "meta+,";
    out.filesearch = "meta+k";
    out.sessions = "ctrl+meta+s";
    out.interrupt = "meta+.";
  } else {
    out.look = "ctrl+,";
    out.filesearch = "ctrl+k";
    out.sessions = "ctrl+alt+s";
    out.interrupt = "ctrl+.";
  }
  return out;
}

export function emptyBindings(): Record<ShortcutActionId, string> {
  return Object.fromEntries(SHORTCUT_ACTIONS.map((a) => [a.id, ""])) as Record<ShortcutActionId, string>;
}

interface KeyEventLike {
  key: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

/** “ctrl+shift+k” for a keydown, or null for a bare modifier press. */
export function comboFromEvent(ev: KeyEventLike): string | null {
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

/** 输入框聚焦时：只有带 Ctrl / Alt / 元键 的组合才当命令，纯字符或裸 F 键不触发。 */
export function comboHasCommandModifier(combo: string): boolean {
  const parts = combo.split("+");
  parts.pop();
  return parts.some((p) => p === "ctrl" || p === "alt" || p === "meta");
}

/** Modifier combos, plus bare F2–F10 — the one bare-key class this page accepts. */
export function shortcutAllowed(combo: string): boolean {
  if (RESERVED_KEYS.has(combo)) return false;
  const parts = combo.split("+");
  if (parts.length > 1) return true;
  return /^f([2-9]|10)$/.test(parts[0] ?? "");
}

/** 不合法组合被拒的原因：浏览器保留键、或少键（裸键 / 不带 Ctrl/Alt/Shift）；合法返回 null。 */
export function comboRejection(combo: string): "reserved" | "key" | null {
  if (shortcutAllowed(combo)) return null;
  return RESERVED_KEYS.has(combo) ? "reserved" : "key";
}

/** 把 combo 绑给动作 id；同一 combo 若已被别的动作占用就搬过来。非法 combo 或未知动作原样返回。 */
export function bindCombo(
  keys: Record<ShortcutActionId, string>,
  id: ShortcutActionId,
  combo: string,
): Record<ShortcutActionId, string> {
  if (!(id in keys) || !shortcutAllowed(combo)) return keys;
  const next = { ...keys };
  for (const other of Object.keys(next) as ShortcutActionId[]) {
    if (other !== id && next[other] === combo) next[other] = "";
  }
  next[id] = combo;
  return next;
}

/** 清掉一个动作的绑定（清掉就是空，不回落到任何默认）。 */
export function clearBinding(
  keys: Record<ShortcutActionId, string>,
  id: ShortcutActionId,
): Record<ShortcutActionId, string> {
  if (!(id in keys) || keys[id] === "") return keys;
  return { ...keys, [id]: "" };
}

export function actionForCombo(keys: Record<ShortcutActionId, string>, combo: string): ShortcutActionId | null {
  for (const id of Object.keys(keys) as ShortcutActionId[]) if (keys[id] === combo) return id;
  return null;
}

/** 完整映射（每个动作都有键，空串 = 未绑）—— 这样「全部清空」与「没改过」可区分。 */
export function serializeBindings(keys: Record<ShortcutActionId, string>): string {
  const out = emptyBindings();
  for (const a of SHORTCUT_ACTIONS) {
    const v = keys[a.id];
    if (typeof v === "string" && shortcutAllowed(v)) out[a.id] = v;
  }
  return JSON.stringify(out);
}

/**
 * 读 `pi.keys`：新格式是完整映射（有每个动作 id），原样采信；旧格式只有用户改过的几项，
 * 与当前平台的出厂默认合并做迁移；没存过 / 坏数据用出厂默认。
 */
export function parseBindings(raw: string | null, platform: "mac" | "other"): Record<ShortcutActionId, string> {
  const defaults = defaultBindings(platform);
  if (!raw) return defaults;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return defaults;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return defaults;
  const src = parsed as Record<string, unknown>;
  // 旧版「全部清空」存的是 {}（没有动作 id）：按全空迁移，别把默认键复活。
  if (Object.keys(src).length === 0) return emptyBindings();
  const complete = SHORTCUT_ACTIONS.every((a) => Object.prototype.hasOwnProperty.call(src, a.id));
  const out = complete ? emptyBindings() : { ...defaults };
  for (const a of SHORTCUT_ACTIONS) {
    if (!Object.prototype.hasOwnProperty.call(src, a.id)) continue;
    const value = src[a.id];
    if (typeof value === "string" && (value === "" || shortcutAllowed(value))) out[a.id] = value;
    else if (complete) out[a.id] = "";
  }
  return out;
}
