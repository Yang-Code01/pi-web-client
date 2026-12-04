/**
 * 发给模型的那两段话（#872）：开题与后续提问。
 *
 * 提示词**只放在前端一份**（`spec.md`，`?raw` 内联，与渲染管线同版本）—— 计划 §11 定的：桥不读这份文件，
 * 拼好的 prompt 由页面放进请求体。于是改格式只有一个地方，页面画什么、模型就按什么写。
 *
 * 这几段中文是**发给模型的指令**，不是界面文案（D206 的先例）：不随界面语言变，也不进词典，
 * 所以用 `i18n-ignore` 圈起来（`web/i18n-check.mjs` 会认这两行）。
 */
import spec from "./spec.md?raw";

// i18n-ignore-start 发给模型的指令：不随界面语言变
/**
 * 开题：给这个学习台起标题、写底稿、列资料路径、想三个起步问题。
 *
 * 底稿会跟着之后**每一轮**提问一起发过去，所以这里明确说「短」——不然每一轮都变贵。
 */
export function openingPrompt(ask: string): string {
  return [
    spec.trim(),
    "【这一轮：开题】",
    "用户刚开了一个学习台，还没问具体问题。按 spec 第三节来：先给一个 `title`，再写底稿（最多两段文字），" +
      "然后给 `files`（最多五条），最后给 `start`（恰好三个起步问题）。",
    "这一轮不要画图，也不要展开长篇讲解 —— 底稿是之后每一轮都会带上的上下文，越短越好。",
    `学习者想学的是：${ask.trim()}`,
  ].join("\n\n");
}

/**
 * 后续提问：把底稿与资料路径带上，回答不从零开始建上下文。
 *
 * 会话本身是续着的（`--session-id`），这里再带一遍底稿是**第二道保险**：换了进程、
 * 或者会话文件被清掉之后，第一句仍然知道这个学习台的来龙去脉。
 */
export function askPrompt(draft: string, files: string[], question: string): string {
  const body = draft.trim();
  if (!body) return question.trim();
  const links = files.filter((f) => f.trim());
  return [
    "【这个学习台的底稿】",
    body,
    ...(links.length ? ["", "【资料路径】", ...links] : []),
    "",
    "【这一次的问题】",
    question.trim(),
  ].join("\n");
}
// i18n-ignore-end
