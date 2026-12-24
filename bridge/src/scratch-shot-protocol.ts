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
  /** 「截图后选择提示词」开关（默认关）：开启后框选完先在桌面弹命令面板选提示词。 */
  pickPrompt: boolean;
  /** 可选附加提示词列表（只存正文；默认提示词 `prompt` 置顶，不在本数组里重复存）。 */
  prompts: string[];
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
export const MAX_SHOT_PROMPTS = 50;

/** 截图提示词默认附加项（不含置顶默认提示词 `DEFAULT_PROMPT`）。 */
export const DEFAULT_EXTRA_PROMPTS: readonly string[] = [
  "把截图的内容翻译成中文，保留原有格式与代码不翻译。",
  "提取截图中的所有文字，按原有段落和结构原样输出，不要遗漏或自行改写。",
  "解释截图中的报错或异常信息：用直白的话说明原因，并给出按顺序可执行的解决步骤。",
  "把截图里的数据、清单或对比项整理成 Markdown 表格输出；如果图里不是表格内容，就先说明再按要点归纳。",
  "用 3–5 个要点总结截图的核心内容，并在最后给出 2–3 个我建议接下来可以问你的方向。",
];

export const DEFAULT_CONFIG: ScratchShotConfig = {
  enabled: false,
  hotkey: DEFAULT_HOTKEY,
  prompt: DEFAULT_PROMPT,
  pickPrompt: false,
  prompts: [...DEFAULT_EXTRA_PROMPTS],
};

export type HotkeyFailure = "empty" | "format" | "modifier" | "key" | "single-key" | "reserved";

export type HotkeyResult = { ok: true; hotkey: string } | { ok: false; code: HotkeyFailure };

export type PromptFailure = "empty" | "too-long" | "too-many";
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

/** 常用标点主键（`+` 是分隔符不能当主键；反引号单独列避开字符串转义混淆）。 */
const PUNCT_KEYS = new Set([",", ".", "/", ";", "'", "[", "]", "\\", "`", "-", "="]);

/** 把单个主键名规范化；不认识返回 null。 */
function normalizeMainKey(token: string): string | null {
  const lower = token.toLowerCase();
  if (SPECIAL_KEYS[lower]) return SPECIAL_KEYS[lower];
  if (PUNCT_KEYS.has(token)) return token;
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

/**
 * 附加提示词列表校验（补丁用）：必须是字符串数组、逐条过 `normalizePrompt`、总条数不超上限。
 * 去重保序（保留先出现的那条）；空数组合法（用户把可选项删光了）。
 */
export function normalizeShotPrompts(
  raw: unknown,
): { ok: true; prompts: string[] } | { ok: false; code: PromptFailure } {
  if (!Array.isArray(raw)) return { ok: false, code: "empty" };
  if (raw.length > MAX_SHOT_PROMPTS) return { ok: false, code: "too-many" };
  const out: string[] = [];
  for (const item of raw) {
    const checked = normalizePrompt(item);
    if (!checked.ok) return checked;
    if (!out.some((p) => p.toLowerCase() === checked.prompt.toLowerCase())) out.push(checked.prompt);
  }
  return { ok: true, prompts: out };
}

/** 读盘 / 跨版本：坏形状与坏字段一律退回默认值，绝不抛。 */
export function parseScratchShotConfig(raw: unknown): ScratchShotConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    return { ...DEFAULT_CONFIG, prompts: [...DEFAULT_EXTRA_PROMPTS] };
  const rec = raw as Record<string, unknown>;
  const hotkey = normalizeHotkey(rec.hotkey);
  const prompt = normalizePrompt(rec.prompt);
  const prompts = normalizeShotPrompts(rec.prompts);
  return {
    enabled: rec.enabled === true,
    hotkey: hotkey.ok ? hotkey.hotkey : DEFAULT_HOTKEY,
    prompt: prompt.ok ? prompt.prompt : DEFAULT_PROMPT,
    pickPrompt: rec.pickPrompt === true,
    prompts: prompts.ok ? prompts.prompts : [...DEFAULT_EXTRA_PROMPTS],
  };
}

/** 热键录制器收到的一次键盘事件（前端 `KeyboardEvent` 投影成纯数据，方便单测）。 */
export interface HotkeyRecordEvent {
  kind: "down" | "up";
  key: string;
  /** 物理键 id（`KeyboardEvent.code` 或 key），用来区分按下/松开配对。 */
  id: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  repeat?: boolean;
}

export interface HotkeyRecordState {
  mods: string[];
  /** 当前仍按住的物理键 id。 */
  held: string[];
  /** 本轮按下的主键（去重、按按下顺序）。 */
  seen: string[];
  /** 首个主键按下时锁定的组合；keyup 提交它，避免松键顺序把已按下的键漏掉。 */
  combo: string;
  error: HotkeyFailure | null;
}

export interface HotkeyRecordStep {
  state: HotkeyRecordState;
  /** 校验通过且用户松开应提交的组合时给出。 */
  submit?: string;
}

export function initialHotkeyRecord(): HotkeyRecordState {
  return { mods: [], held: [], seen: [], combo: "", error: null };
}

function modsOf(ev: HotkeyRecordEvent): string[] {
  const mods: string[] = [];
  if (ev.ctrlKey) mods.push("Ctrl");
  if (ev.altKey) mods.push("Alt");
  if (ev.shiftKey) mods.push("Shift");
  if (ev.metaKey) mods.push("Meta");
  return mods;
}

function recordError(seen: string[], combo: string): HotkeyFailure | null {
  if (seen.length > 1) return "single-key";
  if (!combo) return null;
  const checked = normalizeHotkey(combo);
  return checked.ok ? null : checked.code;
}

function recordDown(
  s: HotkeyRecordState,
  ev: HotkeyRecordEvent,
  mods: string[],
  main: string | null,
): HotkeyRecordState {
  const fresh = s.held.length === 0;
  const held = s.held.includes(ev.id) ? s.held : [...s.held, ev.id];
  if (!main)
    return { mods, held, seen: fresh ? [] : s.seen, combo: fresh ? "" : s.combo, error: fresh ? null : s.error };
  const seen = fresh ? [main] : s.seen.includes(main) ? s.seen : [...s.seen, main];
  const combo = fresh ? [...mods, main].join("+") : s.combo || [...mods, main].join("+");
  return { mods, held, seen, combo, error: recordError(seen, combo) };
}

/**
 * 热键录制器状态机（keydown + keyup 都喂进来）：
 * - 按住修饰键时 live 显示修饰键；第一个主键锁定 `combo`，继续按别的键只追加 `seen` 并报 `single-key`；
 * - 唯一主键且校验通过时，松开主键或松开全部修饰键即提交规范热键并重置；
 * - 校验失败（无修饰键 / 多键 / 保留组合）不提交，错误保留显示，直到全部松开重按后重算。
 */
export function reduceHotkeyRecord(s: HotkeyRecordState, ev: HotkeyRecordEvent): HotkeyRecordStep {
  const mods = modsOf(ev);
  const main = keyFromKeyboardEvent(ev.key);
  if (ev.kind === "down") {
    if (ev.repeat) return { state: { ...s, mods } };
    return { state: recordDown(s, ev, mods, main) };
  }
  const held = s.held.filter((id) => id !== ev.id);
  const submitReady = Boolean(s.combo) && s.error === null && (main !== null || mods.length === 0);
  if (submitReady) {
    const checked = normalizeHotkey(s.combo);
    if (checked.ok) return { state: initialHotkeyRecord(), submit: checked.hotkey };
  }
  const cleared = held.length === 0;
  return {
    state: {
      mods: cleared ? [] : mods,
      held,
      seen: cleared ? [] : s.seen,
      combo: cleared ? "" : s.combo,
      error: s.error,
    },
  };
}

/** 录制中实时预览文本（如 `Ctrl`、`Ctrl+U`、`Ctrl+U+V`）。 */
export function hotkeyRecordLive(s: HotkeyRecordState): string {
  return [...s.mods, ...s.seen.filter((key) => !s.mods.includes(key))].join("+");
}
