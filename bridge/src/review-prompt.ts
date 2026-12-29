/**
 * 评审的「两块文本」：交给 ocr 的 argv、交给 pi 子进程的 argv 与提示词（D519 拆出来）。
 *
 * 从 `review.ts` 拆出来的理由和 `review-stall.ts` 一样：那个文件在体积棘轮上（`size-budget.json`）。
 * 这里没有 IO、没有状态：同样的入参永远拼出同样的字符串，所以单测直接断言字面量。
 */
import { nativeCatalogPath } from "./pi.ts";
import type { Preview, PreviewTarget, ReviewHistoryItem } from "./review.ts";

export type { PreviewTarget };

/** `ocr delegate preview` 的 argv（不含 ocr 自身）。四种模式一一对应。 */
export function previewArgs(t: PreviewTarget): string[] {
  const args = ["delegate", "preview"];
  if (t.mode === "range" || t.mode === "pr" || t.mode === "worktree") {
    args.push("--from", String(t.base ?? "").trim() || "HEAD", "--to", String(t.target ?? "").trim() || "HEAD");
  } else if (t.mode === "commit") {
    args.push("-c", String(t.commit ?? "").trim() || "HEAD");
  }
  args.push("--format", "json");
  return args;
}

/** 提示词里给 agent 的那条取 diff 的命令：要求它与 ocr 的分片口径一致。 */
export function diffCommandFor(p: Preview, file: string): string {
  const target = p.to || "HEAD";
  if (p.mode === "commit") return `git --no-pager diff ${target === "HEAD" ? "HEAD" : target}~1 ${target} -- ${file}`;
  if (p.mode === "range" || p.mode === "pr" || p.mode === "worktree") {
    const base = p.mergeBase || p.from || "HEAD";
    return `git --no-pager diff ${base}..${target} -- ${file}`;
  }
  return `git --no-pager diff HEAD -- ${file}`;
}

export const LANG_NAME = { zh: "中文", en: "English", ja: "日本語" } as const;
export type ReviewLang = keyof typeof LANG_NAME;

const PROTOCOL = `你是代码评审员。只按下面给的规则与文件清单工作，不去改任何文件。

输出协议（必须严格遵守）：
- 最后**只输出一个 JSON 对象**，不要解释、不要寒暄；可以用一个 \`\`\`json 围栏包住。
- 形状：
  {"findings":[{"path":"相对路径","content":"一句话说清问题与影响","start_line":12,"end_line":14,"category":"bug|security|performance|maintainability|test|style|documentation|other","severity":"critical|high|medium|low","existing_code":"命中的原文片段（必须逐字来自文件）","suggestion_code":"可选的修改片段"}],"reviewed":["已评无问题的相对路径"],"skipped":[{"path":"相对路径","reason":"为什么没评"}]}
- 清单里的**每一个文件**都要交代，路径逐字照抄：有问题写入 findings，已评无问题的路径写入 reviewed；确实未评的才放 skipped 并写 reason。
- 例如只评 a.ts 和 b.ts 且都没发现问题，返回 {"findings":[],"reviewed":["a.ts","b.ts"],"skipped":[]}。不要用空数组代替已评文件清单。
- 先看 diff（git --no-pager diff / git show）。只有光看 diff 判断不了时才读整个文件，**不要**在整个仓库里检索无关代码 —— 那些 token 不会让意见变准。
- 定位必须指向改动的那几行；找不到确切行就给 start_line: 0，不要编行号。
- 只报真问题：没有缺陷就别硬凑，findings 允许是空数组。
- 不报风格偏好、不报「建议加注释」这类空话；说不清影响的不报。`;

/**
 * 「前几轮已经判定过的」那一段（D476）：自动评审换模型时不带记忆，新的一家会把同一件事再提一遍。
 * 单独成函数也是给 `buildPrompt` 降复杂度用的 —— 它已经贴着 15 的线。
 */
function historyBlockOf(history: readonly ReviewHistoryItem[]): string {
  if (!history.length) return "";
  return [
    "",
    "## 前几轮已经判定过的（不要重开）",
    "",
    "下面是之前几轮里逐条的判定与理由，评的是同一份 PR 的早期版本。",
    "只有当①这次的改动引入了新问题，或②那条判定事实上错了，才再提；提之前先写清是哪一条、错在哪。",
    "原样重提、换个说法再提一遍，都算噪声。",
    "",
    ...history.map(
      (h) =>
        `- ${h.path}:${h.line || "-"} · ${h.category || "other"}${h.round ? ` · 第 ${h.round} 轮` : ""} · ${h.verdict || "judged"}：${h.why}${h.content ? `（原意见：${h.content}）` : ""}`,
    ),
  ].join("\n");
}

/** 「本次范围」那句话：按模式说清评的是什么、对照哪一端。 */
function rangeText(p: Preview): string {
  switch (p.mode) {
    case "commit":
      return `这次评的是单个提交 ${p.to || "HEAD"}。`;
    case "pr":
      return `这次评的是一个 GitHub PR：${p.from || "?"} 到 ${p.to || "HEAD"}（合并基准 ${p.mergeBase || "未知"}）。`;
    case "range":
      return `这次评的是 ${p.from || "?"} 到 ${p.to || "HEAD"} 的改动（合并基准 ${p.mergeBase || "未知"}）。`;
    case "worktree":
      return `这次评的是一份本地检出（git worktree）：${p.from || "?"} 到 ${p.to || "HEAD"}（合并基准 ${p.mergeBase || "未知"}）。`;
    default:
      return "这次评的是工作区里未提交的改动。";
  }
}

/** 一次评审的提示词。规则来自 `ocr delegate rule`（可能为空），语言跟着界面走。 */
export function buildPrompt(
  p: Preview,
  lang: ReviewLang,
  rules: string,
  group?: { index: number; total: number },
  history: readonly ReviewHistoryItem[] = [],
): string {
  const files = p.files.map((f) => `- ${f.path}${f.status ? `（${f.status}）` : ""}`).join("\n");
  const cmd = diffCommandFor(p, "<文件>");
  const range = rangeText(p);
  const rulesBlock = rules.trim() ? `\n## 这个仓库命中的规则\n\n${rules.trim()}\n` : "";
  const historyBlock = historyBlockOf(history);
  return [
    PROTOCOL,
    "",
    group && group.total > 1
      ? `## 分组\n\n这次评审分了 ${group.total} 组，你只负责第 ${group.index} 组：只评下面这些文件，评完就把 JSON 交回来，不要去看别的文件。\n`
      : "",
    `## 本次范围\n\n${range}`,
    "",
    `取 diff 的命令（把 <文件> 换成清单里的路径）：\`${cmd}\``,
    "需要更多上下文时，可以读整个文件、也可以在仓库里检索；不要改文件、不要跑测试、不要提交。",
    rulesBlock,
    historyBlock,
    `## 要评的文件\n\n${files}`,
    "",
    `## 语言\n\ncontent / reason 用${LANG_NAME[lang]}写；existing_code 与 suggestion_code 必须是原文代码，不翻译。`,
  ].join("\n");
}

/**
 * 评审子进程的 argv（不含 node 与 pi 的 cli 路径）。
 *
 * `--tools` 是**整份替换**默认工具：只留 read/bash/grep/find/ls，`edit`/`write` 根本不存在，
 * 所以「评审进程改不了工作区」是 argv 保证的，不是提示词求它别改。`-ne` 让扩展一个都不加载，
 * `-nc` 不读 AGENTS.md（评审口径只认 OCR 的规则，不认本仓库的自述）。
 */
export function reviewArgs(o: { model?: string; provider?: string; thinking?: string }): string[] {
  const args = [
    "--mode",
    "json",
    "--print",
    "--no-session",
    "--tools",
    "read,bash,grep,find,ls",
    "--no-context-files",
    "--no-skills",
    "--no-prompt-templates",
    "--no-mcp",
    // 评审/翻译只读别人的目录，不需要项目配置：信任它会在启动时执行项目指定的命令（npmCommand / packages）。
    // 显式 --no-approve，连 trust.json 存过「信任」的目录也不加载（D649 的例外）。
    "--no-approve",
    "-ne",
    // `-ne` 把扩展全关了，Copilot 的 direct 凭据只有这个扩展认得（不带就 401）。
    "-e",
    nativeCatalogPath(),
    "--thinking",
    o.thinking ?? "low",
  ];
  if (o.provider) args.push("--provider", o.provider);
  if (o.model) args.push("--model", o.model);
  return args;
}
