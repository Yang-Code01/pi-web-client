/** 翻译子进程的标量类型、系统提示词与 argv（从 `translate.ts` 拆出：那个文件顶在体积棘轮上）。 */
import { nativeCatalogPath } from "./pi.ts";

export type TrLang = "zh" | "en" | "ja" | "ko";
export const TR_LANGS: TrLang[] = ["zh", "en", "ja", "ko"];
export const TR_LANG_NAME = {
  zh: "简体中文",
  en: "英语",
  ja: "日语",
  ko: "韩语",
} satisfies Record<TrLang, string>;

export function isTrLang(v: unknown): v is TrLang {
  return typeof v === "string" && (TR_LANGS as string[]).includes(v);
}

export interface TrRun {
  /** `resolvePi().cli`：bundle 里 cli.js 的绝对路径。 */
  cli: string;
  cwd: string;
  lang: TrLang;
  provider: string;
  model: string;
  /** 模型出现在 fast 目录里 → 加 `-ne` 省掉扩展加载（实测快 12–15 秒）。 */
  fast: boolean;
  timeoutMs?: number;
  /** 撞限流的退避基数（毫秒）。测试里传 0，别让用例真的睡。 */
  backoffMs?: number;
}

const RULES = [
  "你是一个只做翻译的引擎，不做任何解释。",
  "输出必须是可直接替换原文的 Markdown，因此：",
  "1. 只输出译文本身，不要前缀、不要结束语、不要用代码围栏包住整段。",
  "2. 保留 Markdown 结构：标题级别、列表符号与缩进、表格的行数与每行的 `|` 数量、链接、图片、HTML 标签、行内代码。",
  "3. 不要翻译：代码、命令、变量名、类名、消息 ID、文件路径、URL、占位符（如 {番号}）。",
  "4. 单元格里的 <br>、<br/> 原样保留。",
  "5. 原文中已经是目标语言的部分保持不动。",
  "6. 表格外的短标签（如 ID 列表）按原文保留大小写。",
];

const SYS_FORWARD = (lang: TrLang) => [...RULES, `7. 目标语言是${TR_LANG_NAME[lang]}。`].join("\n");

const SYS_REVERSE = (lang: TrLang) =>
  [
    "你是一个只做翻译的引擎，不做任何解释。",
    `把用户给的 Markdown 译文还原成${TR_LANG_NAME[lang]}原文。`,
    "要求：",
    "1. 只输出还原后的 Markdown，不要前缀、不要结束语、不要用代码围栏包住整段。",
    "2. 保留 Markdown 结构：标题级别、列表符号与缩进、表格的行数与每行的 `|` 数量、链接、图片、HTML 标签、行内代码。",
    "3. 代码、命令、变量名、类名、消息 ID、文件路径、URL、占位符（如 {番号}）原样保留。",
    "4. 如果给的原文也一并附上，就以原文为准：只把译文里被改过的地方体现回去，措辞、标点、换行尽量跟原文一致。",
    "5. 输出必须用【原文】的语言写：原文是日文就写日文（假名不能少），是中文就写中文，是英文就写英文。【改后的译文】只用来判断「意思改在哪里」，绝不能整段抄进结果。",
  ].join("\n");

export function translateArgs(o: TrRun, kind: "forward" | "reverse" = "forward"): string[] {
  const args = [
    o.cli,
    "--mode",
    "text",
    "--no-session",
    "--no-tools",
    "--no-context-files",
    "--no-skills",
    "--no-prompt-templates",
    "--no-mcp",
    // 评审/翻译只读别人的目录，不需要项目配置：信任它会在启动时执行项目指定的命令（npmCommand / packages）。
    // 显式 --no-approve，连 trust.json 存过「信任」的目录也不加载（D648 的例外）。
    "--no-approve",
    // fast 那路关了扩展、用户也可能停用了全局那份：Copilot 的 direct 凭据只有它认得（缺了就 401）。
    "-e",
    nativeCatalogPath(),
    "--thinking",
    "off",
    "--provider",
    o.provider,
    "--model",
    o.model,
    "--system-prompt",
    kind === "reverse" ? SYS_REVERSE(o.lang) : SYS_FORWARD(o.lang),
  ];
  if (o.fast) args.push("--no-extensions");
  return args;
}
