/**
 * 主站 ↔ Learning 子应用之间的跨帧消息（#864 / #865）。
 *
 * 两边同源，所以只认三件事：来源窗口、`origin`、白名单里的 `type`。这里只放**形状与校验**，
 * 不碰 DOM —— 于是它能在 node 里单测（`web/tests/learning-frame-unit.mjs`），不必起浏览器。
 *
 * 现在只有两条：
 * - `learning:init` 主站 → 子应用：界面语言 + 当前工作区（学习台按工作区分开存）。主题与字号倍率
 *   不走这条 —— 同源 `localStorage` 与父窗口的 `zoom` 已经是第二份真相，再送一份就会漂。
 * - `learning:esc` 子应用 → 主站：焦点在 iframe 里时主文档收不到 keydown，由子页面转达「按了 Esc」。
 */

/**
 * 没开会话时的工作区 key（顶栏按钮在没会话的页面上也在）。带上 `~` 就不会撞到任何真实路径，
 * 也不会被 `..` 校验误伤。
 */
export const NO_WORKSPACE = "~no-workspace";

/** 主站 → 子应用的初始化载荷。 */
export interface LearningInit {
  type: "learning:init";
  /** 界面语言：`zh-Hans` / `en` / `ja`。 */
  lang: string;
  /** 当前工作区的 key（归一化 cwd）；没有会话时是 `NO_WORKSPACE`。 */
  ws: string;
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
 * 工作区缺了不算坏消息 —— 「没有会话」本身就是一种合法状态，兜底成 `NO_WORKSPACE`。
 */
export function parseFrame(data: unknown): FrameMessage | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const msg = data as Record<string, unknown>;
  if (msg.type === "learning:esc") return { type: "learning:esc" };
  if (msg.type !== "learning:init") return null;
  const lang = text(msg.lang);
  if (!lang) return null;
  return { type: "learning:init", lang, ws: text(msg.ws) ?? NO_WORKSPACE };
}

/** 主站那边拼初始化消息：语言给空了就用默认，工作区给空了就用 `NO_WORKSPACE`。 */
export function initMessage(lang: string, ws?: string): LearningInit {
  return { type: "learning:init", lang: text(lang) ?? "zh-Hans", ws: text(ws) ?? NO_WORKSPACE };
}
