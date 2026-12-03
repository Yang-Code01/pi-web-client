/**
 * 主站 ↔ Learning 子应用之间的跨帧消息（#864）。
 *
 * 两边同源，所以只认三件事：来源窗口、`origin`、白名单里的 `type`。这里只放**形状与校验**，
 * 不碰 DOM —— 于是它能在 node 里单测（`web/tests/learning-frame-unit.mjs`），不必起浏览器。
 *
 * 现在只有初始化一条（主题 / 界面语言 / 字号倍率）。以后加「开模型窗」那条时，工作号 `reqId`
 * 也要在这里校验：一次性、必须能对上当前挂起的那次请求。
 */

/** 主站发来的消息都带这个前缀，避免跟页面里别的 postMessage 混。 */
export const FRAME_PREFIX = "learning:";

/** 主站 → 子应用的初始化载荷。 */
export interface LearningInit {
  type: "learning:init";
  /** 主题 id（`data-theme`）：`mac-light` / `mac-dark` / `mac-midnight`。 */
  theme: string;
  /** 界面语言：`zh-Hans` / `en` / `ja`。 */
  lang: string;
  /** 字号倍率。父窗口的 `zoom` 会连 iframe 一起缩放，这里只作参考、不再叠一层。 */
  scale: number;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

/**
 * 把一条 `MessageEvent` 的 `data` 归一成已知消息；不认识的返回 `null`（调用方直接丢）。
 *
 * 只做形状校验：来源与窗口的比对需要 DOM，留在调用处（那里才有 `iframe.contentWindow`）。
 */
export function parseFrame(data: unknown): LearningInit | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const msg = data as Record<string, unknown>;
  if (msg.type !== "learning:init") return null;
  const theme = text(msg.theme);
  const lang = text(msg.lang);
  if (!theme || !lang) return null;
  const scale = typeof msg.scale === "number" && Number.isFinite(msg.scale) && msg.scale > 0 ? msg.scale : 1;
  return { type: "learning:init", theme, lang, scale };
}

/** 主站那边的入口：读一眼页面现在的偏好，拼成初始化消息。 */
export function initMessage(theme: string, lang: string, scale: number): LearningInit {
  return { type: "learning:init", theme: text(theme) ?? "mac-light", lang: text(lang) ?? "zh-Hans", scale };
}
