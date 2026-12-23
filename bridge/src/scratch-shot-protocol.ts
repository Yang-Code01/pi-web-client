/**
 * 截屏问（随手问的截屏链路，#1111）的共享纯规则：桥与页面都 import 这一份。
 *
 * 只放「前后端必须认同同一口径」的东西：默认值、热键语法 / 规范化 / 回退链、
 * 默认提示词校验、坏配置兜底，以及快照与帧的形状。不碰磁盘、DOM 或桥的状态。
 */

export interface ScratchShotConfig {
  enabled: boolean;
  hotkey: string;
  prompt: string;
}

export interface ScratchShotImage {
  /** base64 正文（无 data: 前缀）。 */
  data: string;
  mimeType: string;
}

export interface ScratchShotPendingView {
  id: string;
  text: string;
  images: ScratchShotImage[];
}

export type ScratchShotState = "off" | "starting" | "running" | "error";

export interface ScratchShotStatus {
  state: ScratchShotState;
  /** 助手实际注册成功的全局热键（回退后可能不是首选）。 */
  actualHotkey: string | null;
  error: string;
}

export interface ScratchShotSnapshot {
  config: ScratchShotConfig;
  platformSupported: boolean;
  status: ScratchShotStatus;
  pending: ScratchShotPendingView[];
}

export const DEFAULT_HOTKEY = "Ctrl+Shift+U";
export const DEFAULT_PROMPT = "识别截图内容，然后向用户提问下一步指定。";
export const HOTKEY_FALLBACKS: readonly string[] = ["Ctrl+Alt+U", "Ctrl+Shift+Y"];
export const MAX_PROMPT_LENGTH = 4000;

export const DEFAULT_CONFIG: ScratchShotConfig = {
  enabled: false,
  hotkey: DEFAULT_HOTKEY,
  prompt: DEFAULT_PROMPT,
};

export type HotkeyFailure = "empty" | "format" | "modifier" | "key" | "single-key" | "reserved";

export type HotkeyResult = { ok: true; hotkey: string } | { ok: false; code: HotkeyFailure };

export type PromptFailure = "empty" | "too-long";
export type PromptResult = { ok: true; prompt: string } | { ok: false; code: PromptFailure };

const MODIFIER_ALIASES: Record<string, "Ctrl" | "Alt" | "Shift"> = {
  ctrl: "Ctrl",
  control: "Ctrl",
  alt: "Alt",
  option: "Alt",
  shift: "Shift",
};
const RESERVED_MODIFIERS = new Set(["win", "meta", "super", "cmd", "command"]);
const MODIFIER_ORDER = ["Ctrl", "Alt", "Shift"] as const;

const SPECIAL_KEYS: Record<string, string> = {
  " ": "Space",
  space: "Space",
  up: "Up",
  arrowup: "Up",
  down: "Down",
  arrowdown: "Down",
  left: "Left",
  arrowleft: "Left",
  right: "Right",
  arrowright: "Right",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pgup: "PageUp",
  pagedown: "PageDown",
  pgdn: "PageDown",
  insert: "Insert",
  delete: "Delete",
  del: "Delete",
};

/** 把单个主键名规范化；不认识返回 null。 */
function normalizeMainKey(token: string): string | null {
  const lower = token.toLowerCase();
  if (SPECIAL_KEYS[lower]) return SPECIAL_KEYS[lower];
  if (/^[a-z0-9]$/.test(lower)) return lower.toUpperCase();
  const fn = /^f([1-9]|1[0-9]|2[0-4])$/.exec(lower);
  if (fn) return `F${fn[1]}`;
  return null;
}

/** 把 `KeyboardEvent.key` 映射成规范主键名；修饰键 / 不支持的键返回 null。 */
export function keyFromKeyboardEvent(key: string): string | null {
  return normalizeMainKey(key);
}

/**
 * 校验并规范化一个全局热键（`Ctrl+Shift+U` 这种）。
 * 规则：至少一个修饰键 + 恰好一个主键；Win/Meta 系与系统保留组合一律拒绝。
 */
type Modifier = "Ctrl" | "Alt" | "Shift";

type HotkeySplit = { ok: true; mods: Set<Modifier>; mains: string[] } | { ok: false; code: HotkeyFailure };

function splitHotkeyTokens(tokens: string[]): HotkeySplit {
  const mods = new Set<Modifier>();
  const mains: string[] = [];
  for (const token of tokens) {
    const lower = token.toLowerCase();
    if (RESERVED_MODIFIERS.has(lower)) return { ok: false, code: "reserved" };
    const mod = MODIFIER_ALIASES[lower];
    if (mod) {
      if (mods.has(mod)) return { ok: false, code: "format" };
      mods.add(mod);
      continue;
    }
    mains.push(token);
  }
  return { ok: true, mods, mains };
}

function isReservedCombo(mods: Set<Modifier>, key: string): boolean {
  if (mods.has("Alt") && (key === "F4" || key === "Space")) return true;
  return mods.has("Ctrl") && mods.has("Alt") && key === "Delete";
}

/**
 * 校验并规范化一个全局热键（`Ctrl+Shift+U` 这种）。
 * 规则：至少一个修饰键 + 恰好一个主键；Win/Meta 系与系统保留组合一律拒绝。
 */
export function normalizeHotkey(raw: unknown): HotkeyResult {
  if (typeof raw !== "string" || !raw.trim()) return { ok: false, code: "empty" };
  const tokens = raw.split("+").map((t) => t.trim());
  if (tokens.some((t) => !t)) return { ok: false, code: "format" };
  const split = splitHotkeyTokens(tokens);
  if (!split.ok) return { ok: false, code: split.code };
  if (split.mods.size === 0) return { ok: false, code: "modifier" };
  if (split.mains.length === 0) return { ok: false, code: "key" };
  if (split.mains.length > 1) return { ok: false, code: "single-key" };
  const key = normalizeMainKey(split.mains[0]);
  if (!key) return { ok: false, code: "key" };
  if (isReservedCombo(split.mods, key)) return { ok: false, code: "reserved" };
  const ordered = MODIFIER_ORDER.filter((m) => split.mods.has(m));
  return { ok: true, hotkey: [...ordered, key].join("+") };
}

/** 首选在前，回退候选在后；去重且不改回退链的固定顺序。 */
export function hotkeyCandidates(preferred: string): string[] {
  const first = normalizeHotkey(preferred);
  const head = first.ok ? first.hotkey : DEFAULT_HOTKEY;
  return [head, ...HOTKEY_FALLBACKS.filter((candidate) => candidate !== head)];
}

/** 默认提示词校验：去首尾空白（中间换行保留），空 / 超长拒绝。 */
export function normalizePrompt(raw: unknown): PromptResult {
  if (typeof raw !== "string") return { ok: false, code: "empty" };
  const prompt = raw.trim();
  if (!prompt) return { ok: false, code: "empty" };
  if (prompt.length > MAX_PROMPT_LENGTH) return { ok: false, code: "too-long" };
  return { ok: true, prompt };
}

/** 读盘 / 跨版本：坏形状与坏字段一律退回默认值，绝不抛。 */
export function parseScratchShotConfig(raw: unknown): ScratchShotConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...DEFAULT_CONFIG };
  const rec = raw as Record<string, unknown>;
  const hotkey = normalizeHotkey(rec.hotkey);
  const prompt = normalizePrompt(rec.prompt);
  return {
    enabled: rec.enabled === true,
    hotkey: hotkey.ok ? hotkey.hotkey : DEFAULT_HOTKEY,
    prompt: prompt.ok ? prompt.prompt : DEFAULT_PROMPT,
  };
}
