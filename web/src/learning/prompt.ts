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
/**
 * 追问链里的问一句（#868）：只回答选中的那一段，不展开整页。
 *
 * 卡片里放不下整页那么长的回答，也不该放：用户是从一整段里挑了一句没看懂的来问，他要的是那一句的答案。
 * 所以这里把「最多两句」「不要 `steps`」「图要小」写死进提示词 —— 靠 CSS 夹高度只会把字切掉。
 *
 * 为什么要带上底稿：链是一条独立会话，第一句就得知道这个学习台在讲什么。
 */
export function chainPrompt(draft: string, files: string[], quoted: string, question: string): string {
  const body = draft.trim();
  const links = files.filter((f) => f.trim());
  return [
    ...(body ? ["【这个学习台的底稿】", body, ""] : []),
    ...(links.length ? ["【资料路径】", ...links, ""] : []),
    "【只回答这一段】",
    quoted.trim(),
    "",
    "【这一次的问题】",
    question.trim(),
    "",
    "【篇幅】这是卡片里的一轮追问：正文最多两句，不要开场、不要总结、不要回顾整页。",
    "需要画就画一张小的 `draw`（viewBox 宽 480 以内、不超过 6KB）；不要用 `steps`，卡片里没地方翻页。",
  ].join("\n");
}

/**
 * 复述（#871）：用户凭记忆讲一遍，模型拿原文对照着画两张图。
 *
 * 原文**必须带上**（模型要拿它对比），但页面上不显示 —— 那条「看不到原回答」是页面的事，
 * 不是提示词的事。提示词的硬约定（标红 / 虚线空框 / 黄圈 / 全对时不硬找错）写在 `spec.md` 第六节。
 */
export function retellPrompt(input: {
  draft: string;
  files: string[];
  question: string;
  answer: string;
  recap: string;
}): string {
  const body = input.draft.trim();
  const links = input.files.filter((f) => f.trim());
  return [
    ...(body ? ["【这个学习台的底稿】", body, ""] : []),
    ...(links.length ? ["【资料路径】", ...links, ""] : []),
    "【用户刚才问的】",
    input.question.trim(),
    "",
    "【原本的回答（用户看不到，只有你看得到）】",
    input.answer.trim(),
    "",
    "【用户凭记忆的复述】",
    input.recap.trim(),
    "",
    "【这一轮：复述】按 spec 第六节来：先画「你讲的模型」（照他的说法画，讲错的标红并写一句对的，漏掉的画虚线空框），" +
      "再画「改过来的模型」（在他那张上改，改动处用黄圈描出来）。他要是全讲对了，只画一张，说清讲到了哪几点，别硬找错。",
  ].join(String.fromCharCode(10));
}
// i18n-ignore-end
