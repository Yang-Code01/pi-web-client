/**
 * 发给模型的那几段话（#872 开题 / 后续提问 / #868 追问 / #871 复述）。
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
 * 格式提要（#877 真跑撞出来的）：**每条线程都是独立会话**，只有开题那一轮见过整份 `spec.md`。
 *
 * 真跑里主干第一问拿到的只有「底稿 + 问题」，模型于是用 markdown 小标题和表格答了一整页 ——
 * 页面按行画 JSON 块的，那一页一个字都画不出来。所以除开题以外的每一轮都带上这份提要：
 * 它比 `spec.md` 短得多（每轮都发），但把「一行一个 JSON 对象」和十一种图的数据形状说全了。
 *
 * 改这里的形状时 `spec.md` 的对应小节要一起改（两边是同一份约定）；`probes/learning-ask.mjs`
 * 断言这份提要真的跟着请求发出去了。
 */
export const FORMAT_BRIEF = [
  "【回答格式】只输出 JSON：一行一个对象，不要代码块、不要在 JSON 前后写别的字，不要 markdown 标题与表格。",
  '{"t":"text","md":"最多四句正文"}（纯文本：不写加粗星号、井号标题、列表、表格这类 markdown 记号，页面不解释它们）',
  '{"t":"view","kind":"draw","title":"这张图在看什么","alt":"一句话","svg":"<svg viewBox=\\"0 0 720 300\\">…</svg>"}（颜色只用 var(--…)，不写 width/height，≤12KB）',
  '{"t":"view","kind":"steps","steps":[{"say":"第 1 页多出来的变化"}],"svg":"…"}：讲有先后的事，见 spec 第一节。',
  "结构化图（只给数据，不要写 svg）：",
  'tree：{"root":{"name":"…","note":"一句大白话","children":[…]}}（≤5 层、每层 ≤10）',
  'web：{"center":{"name":"…"},"links":[{"name":"…","note":"…","rel":"part-of|has|uses|depends-on|causes|prevents|similar-to|contrast|before|instance-of|replaces"}]}（≤10 条）',
  'flow：{"actors":[{"id":"a","name":"甲"}],"steps":[{"from":"a","to":"b","at":"第 1 步","title":"…","body":"…"}]}（≤5 角色、≤10 步）',
  'compare：{"items":[{"name":"甲"},{"name":"乙"}],"rows":[{"aspect":"…","values":["甲的说法","乙的说法"]}],"bottom":"结论"}（2~4 样，values 个数必须等于 items）',
  'layers：{"layers":[{"name":"外层","note":"…"},{"name":"内层"}]}（2~6 层，由外到里）',
  'instance：{"lang":"sql","code":"一整段带换行的代码","marks":[{"line":3,"note":"…"}]} 或 {"rows":[{"label":"端口","value":"1"}]}',
  'timeline：{"events":[{"at":"一开始","title":"…","body":"…"}]}（≤10 件）',
  'scale：{"items":[{"name":"内存读（纳秒）","value":100},{"name":"磁盘读（微秒）","value":4000}]}（2~8 样，value 必须是数字）',
  'cause：{"chain":[{"name":"第一环","note":"…"},{"name":"第二环"}]}（≥2 环）',
  'analogy：{"pairs":[{"left":"索引","right":"字典目录"}],"breaks":"哪里不像（必须写）"}',
  'formula：{"tex":"T = 1 - \\\\frac{1}{N}","parts":[{"sym":"T","means":"什么意思"}],"read":"一句大白话怎么读"}',
  "写完就停：不要总结、不要反问、不重复正文说过的事。",
].join("\n");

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
 * 后续提问：把格式提要与底稿带上，回答不从零开始建上下文。
 *
 * 会话本身是续着的（`--session-id`），但**每条线程的第一问是全新进程**：`main` 不等于 `opening`。
 * 所以格式提要每轮都发（`FORMAT_BRIEF`），底稿也再带一遍是第二道保险（换了进程、会话文件被清掉
 * 之后，第一句仍然知道这个学习台的来龙去脉）。
 */
export function askPrompt(draft: string, files: string[], question: string): string {
  const body = draft.trim();
  const links = files.filter((f) => f.trim());
  return [
    FORMAT_BRIEF,
    "",
    ...(body ? ["【这个学习台的底稿】", body, ""] : []),
    ...(links.length ? ["【资料路径】", ...links, ""] : []),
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
    FORMAT_BRIEF,
    "",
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
    FORMAT_BRIEF,
    "",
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
  ].join("\n");
}
// i18n-ignore-end
