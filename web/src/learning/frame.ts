/**
 * 主站 ↔ Learning 子应用之间的跨帧消息（#864）。
 *
 * 两边同源，所以只认三件事：来源窗口、`origin`、白名单里的 `type`。这里只放**形状与校验**，
 * 不碰 DOM —— 于是它能在 node 里单测（`web/tests/learning-frame-unit.mjs`），不必起浏览器。
 *
 * 现在只有两条：
 * - `learning:init` 主站 → 子应用：界面语言（主题与字号倍率不走这条，见 `learning-sheet.ts`）。
 * - `learning:esc` 子应用 → 主站：焦点在 iframe 里时主文档收不到 keydown，由子页面转达「按了 Esc」。
 */

/** 主站 → 子应用的初始化载荷。 */
export interface LearningInit {
  type: "learning:init";
  /** 界面语言：`zh-Hans` / `en` / `ja`。 */
  lang: string;
}

/** 子应用 → 主站：这一下 Esc 该关窗。 */
export interface LearningEsc {
  type: "learning:esc";
}

export type FrameMessage = LearningInit | LearningEsc;

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

/**
 * 把一条 `MessageEvent` 的 `data` 归一成已知消息；不认识的返回 `null`（调用方直接丢）。
 *
 * 只做形状校验：来源与窗口的比对需要 DOM，留在调用处（那里才有 `iframe.contentWindow`）。
 */
export function parseFrame(data: unknown): FrameMessage | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const msg = data as Record<string, unknown>;
  if (msg.type === "learning:esc") return { type: "learning:esc" };
  if (msg.type !== "learning:init") return null;
  const lang = text(msg.lang);
  if (!lang) return null;
  return { type: "learning:init", lang };
}

/** 主站那边拼初始化消息：语言给空了就用默认。 */
export function initMessage(lang: string): LearningInit {
  return { type: "learning:init", lang: text(lang) ?? "zh-Hans" };
}
