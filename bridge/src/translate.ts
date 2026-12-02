/**
 * 预览里的翻译对照（D245）。
 *
 * 一次翻译 = 一次 `/api/translate/start`。桥把正文按 `^#{1,2}` 切成「节」——节是左右对照的
 * 对齐锚点；节里的围栏代码原样跳过，其余正文按空行打包成 ~4k 字符的块，逐块交给一个**独立**
 * 的 `pi --mode text` 子进程去翻（不占当前对话的上下文，也不改当前会话的文件）。
 *
 * 结果落 `statePath("translate", …)` 缓存。每节记两条：`gen`（最后一次机器输出，同步回原文时
 * 当作基线）和 `out`（当前展示的译文，用户可能手改过）。于是：
 *   - 原文变了 → 只重翻变了的节（`gen` 当旧译文）；换模型 → 整篇重译；
 *   - 同步回原文 → 只把 `out ≠ gen` 的那几节反向译一遍，再用 diff 精确改原文。
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";

import { piChildEnv, readJson, statePath, writeJson } from "./paths.ts";
import { defaultModelRef } from "./pisettings.ts";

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

/** 整篇上限：再大就不是「预览里顺手翻一下」的场景了。 */
export const MAX_TRANSLATE_BYTES = 512 * 1024;
/**
 * 一块交给模型的正文字符数。**这不是「越大越快」**：总时长 ≈ 块数 × 每个往返的固定成本
 * （起进程 + 首字节 ≈ 2–5 s）+ 总输出字的生成时间，而块内是串行生成的。实测一份 6.7 KB
 * 文档（3 节 / 4 块）里最大的那块一个人拉了 18–25 s，是并发之后仅剩的尾巴 —— 所以
 * 把块切小、让 4 路去吃掉多出来的往返（D392 的补充）。太小会被「每块一次启动」吃掉。
 */
export const CHUNK_CHARS = 1400;
const DEFAULT_TIMEOUT_MS = 180_000;
const MAX_RETRY = 1;

/* ── 分节 / 分块 ───────────────────────────────────────────────────────── */

/**
 * 按一级、二级标题切节。围栏代码里的 `# 注释` 和 `<!-- # -->` 不算标题。
 * 第一行的标题前若有内容，单独成一节（preamble）。
 */
export function splitSections(text: string): string[] {
  return cutSections(text).map((s) => s.text);
}

export interface Cut {
  text: string;
  /** 标题行的原文；preamble 是 ""。用来在「更新」时把没变的节对回去。 */
  heading: string;
}

export function cutSections(text: string): Cut[] {
  const lines = text.split("\n");
  const out: Cut[] = [];
  let cur: string[] = [];
  let heading = "";
  let fence: string | null = null;
  let inComment = false;

  const flush = () => {
    if (!cur.length) return;
    const t = cur.join("\n");
    if (t.length) out.push({ text: t, heading });
    cur = [];
  };

  for (const line of lines) {
    const t = line.trimStart();
    if (!inComment) {
      const f = /^(`{3,}|~{3,})/.exec(t);
      if (fence) {
        if (f && f[1][0] === fence[0] && f[1].length >= fence.length) fence = null;
      } else if (f) {
        fence = f[1];
      } else if (t.startsWith("<!--")) {
        if (!t.includes("-->")) inComment = true;
      }
    } else if (t.includes("-->")) {
      inComment = false;
    }

    if (!fence && !inComment && /^#{1,2}[ \t]+\S/.test(line)) {
      flush();
      heading = line.trim();
    }
    cur.push(line);
  }
  flush();
  return out;
}

/** 把切好的节拼回一整篇：节之间补一个空行（节本身收尾的空行已经算在里面）。 */
export function joinSections(sections: string[]): string {
  return sections
    .map((s) => s.replace(/\n+$/, ""))
    .filter((s) => s.length)
    .join("\n\n");
}

export interface CodePart {
  code: boolean;
  text: string;
}

/** 把一节切成「正文 / 围栏代码」交替的段，拼起来与原文逐字节相同。 */
export function splitCode(text: string): CodePart[] {
  const lines = text.split("\n");
  const parts: CodePart[] = [];
  let buf: string[] = [];
  let fence: string | null = null;

  const push = (code: boolean) => {
    if (!buf.length) return;
    parts.push({ code, text: buf.join("\n") });
    buf = [];
  };

  for (const line of lines) {
    const t = line.trimStart();
    const m = /^(`{3,}|~{3,})/.exec(t);
    if (fence) {
      buf.push(line);
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length) {
        fence = null;
        push(true);
      }
      continue;
    }
    if (m) {
      push(false);
      fence = m[1];
      buf.push(line);
      continue;
    }
    buf.push(line);
  }
  push(fence === null ? false : true);
  return parts;
}

/** 按空行切块（块内保留原有换行，块之间用空行隔开）。 */
export function splitBlocks(text: string): string[] {
  return text
    .split(/\n[ \t]*\n+/)
    .map((b) => b.replace(/^\n+|\n+$/g, ""))
    .filter((b) => b.length);
}

/** 只起分隔作用、模型翻译时经常被整个吞掉的块（`---`、`***` 这类）。 */
function isSeparator(block: string): boolean {
  return /^\s*([-*_])(\s*\1){2,}\s*$/.test(block);
}

/** 整篇是不是日文：看正文（去掉围栏代码）里的假名密度。
 * 只数绝对值（≥3）会被代码里的一句日文、或几个 `・` 带跑 —— 中文稿里夹一段日文引文就整篇被当成日文，
 * 标题写回反被误判。日文正文假名密度通常 ≥30%，夹引文的中文稿远低于此。 */
function isJapaneseDoc(text: string): boolean {
  const prose = splitCode(text)
    .filter((p) => !p.code)
    .map((p) => p.text)
    .join("\n");
  const chars = prose.replace(/\s+/g, "").length;
  return chars > 0 && kana(prose) / chars >= 0.12;
}

/** 尾部空行不算改动：在编辑器里打开再保存一次，这一节就会多出几个换行。 */
const sameSection = (a: string, b: string) => a.replace(/\s+$/, "") === b.replace(/\s+$/, "");

/** 把块打包装进不超过 maxChars 的请求里；单个块超长就按行切。 */
export function packChunks(blocks: string[], maxChars = CHUNK_CHARS): string[] {
  const out: string[] = [];
  let cur: string[] = [];
  let size = 0;
  const flush = () => {
    if (!cur.length) return;
    out.push(cur.join("\n\n"));
    cur = [];
    size = 0;
  };

  for (const b of blocks) {
    if (b.length > maxChars) {
      flush();
      let buf: string[] = [];
      let n = 0;
      for (const line of b.split("\n")) {
        if (n + line.length + 1 > maxChars && buf.length) {
          out.push(buf.join("\n"));
          buf = [];
          n = 0;
        }
        buf.push(line);
        n += line.length + 1;
      }
      if (buf.length) out.push(buf.join("\n"));
      continue;
    }
    if (size + b.length + 2 > maxChars) flush();
    cur.push(b);
    size += b.length + 2;
  }
  flush();
  return out;
}

/* ── 输出校验 ──────────────────────────────────────────────────────────── */

const countPipes = (line: string) => line.replace(/`[^`]*`/g, "").split("|").length - 1;

/**
 * 表格是最容易翻坏的结构（多一列、少一行），而且坏了页面直接散掉。
 * 返回 null = 没问题；否则是给人看的差异说明。
 */
export function tableDiff(src: string, out: string): string | null {
  const srcRows = src.split("\n").filter((l) => /^\s*\|/.test(l));
  if (!srcRows.length) return null;
  const outRows = out.split("\n").filter((l) => /^\s*\|/.test(l));
  if (srcRows.length !== outRows.length) {
    return `表格行数 ${srcRows.length} → ${outRows.length}`;
  }
  for (let i = 0; i < srcRows.length; i++) {
    if (countPipes(srcRows[i]) === countPipes(outRows[i])) continue;
    return `表格第 ${i + 1} 行的 | 数量 ${countPipes(srcRows[i])} → ${countPipes(outRows[i])}`;
  }
  return null;
}

/** 去掉模型偶尔套在最外层的 ``` 围栏和「译文：」前缀。 */
export function cleanOut(raw: string): string {
  let s = raw.trim();
  const f = /^(`{3,})[^\n]*\n([\s\S]*?)\n?\1\s*$/.exec(s);
  if (f && !f[2].includes("```")) s = f[2].trim();
  s = s.replace(/^(译文|翻译|Translation)[ \t]*[:：][ \t]*\n?/i, "");
  return s.trim();
}

/** 假名个数：判断一段文本是不是日文的最省事的办法。 */
const kana = (s: string) => (s.match(/[\u3040-\u30ff]/g) ?? []).length;

/** 日文源翻成别的语言时，译文里不该再出现假名（出现多半是模型偷懒原样抄了）。 */
function looksUntranslated(lang: TrLang, src: string, out: string): string | null {
  if (lang === "ja") return null;
  const srcKana = kana(src);
  if (srcKana < 20) return null;
  if (kana(out) > srcKana * 0.8) return "译文几乎照抄了原文";
  return null;
}

/* ── 调模型 ────────────────────────────────────────────────────────────── */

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

/** `signal`：取消时要立刻停手（杀子进程），别等这一块翻完。 */
export type TrRunner = (chunk: string, o: TrRun, kind: "forward" | "reverse", signal?: CancelSignal) => Promise<string>;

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

/** 一块正文 → 一次独立的 pi 调用。正文走 stdin（不会被命令行长度限制截断）。 */
export function runPiTranslate(
  chunk: string,
  o: TrRun,
  kind: "forward" | "reverse" = "forward",
  signal?: CancelSignal,
): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Aborted());
    const args = translateArgs(o, kind);
    const child = spawn(process.execPath, args, {
      cwd: o.cwd,
      env: piChildEnv(),
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    let out = "";
    let err = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new Error(`模型 ${Math.round((o.timeoutMs ?? DEFAULT_TIMEOUT_MS) / 1000)} 秒没有答完`));
    }, o.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    // 并发之后「取消」不能只在节边界生效：几块同时在飞时，那一等就是几十秒。
    const offAbort = signal?.onAbort?.(() => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill();
      reject(new Aborted());
    });

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d: string) => (out += d));
    child.stderr.on("data", (d: string) => {
      err = (err + d).slice(-2000);
    });
    child.on("error", (e) => {
      offAbort?.();
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code) => {
      offAbort?.();
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0 && !out.trim()) {
        reject(new Error(`pi 退出码 ${code}：${err.trim().split("\n").slice(-3).join(" ")}`));
        return;
      }
      resolve(out);
    });

    const msg = kind === "reverse" ? "把上面的内容还原成原文，只输出 Markdown。" : "翻译上面的内容，只输出译文。";
    child.stdin.write(`${chunk}\n\n${msg}\n`);
    child.stdin.end();
  });
}

/* ── 一节 / 一篇 ──────────────────────────────────────────────────────── */

export interface TrSection {
  /** 节的标题行（preamble 为 ""），更新时用来配对。 */
  heading: string;
  /** 机器最后一次给出的译文。同步回原文的基线。 */
  gen: string;
  /** 当前展示的译文（用户可能改过）。 */
  out: string;
  /** 这一节的原文快照，用来判断「原文变了没有」。 */
  src: string;
  /** 机器这一节没翻成（调用失败，或输出不合格）：out 里摆的是原文，「更新」时要重翻。 */
  failed?: boolean;
}

/* ── 并发调度：块是派活的单位，节是落盘与对齐的单位（D392） ──────── */

/** 取消信号。页面点「取消」时桥置 `aborted`，并立刻杀掉在飞的子进程。 */
export interface CancelSignal {
  aborted: boolean;
  /** 登记「取消时要立刻做的事」，返回反注册函数。 */
  onAbort?: (fn: () => void) => () => void;
}

/** 取消是用户按的，不是「这块翻坏了」：不重试、不告警、不保留原文。 */
export class Aborted extends Error {
  constructor() {
    super("已取消");
    this.name = "Aborted";
  }
}

const errText = (e: unknown) => String((e as Error)?.message ?? e);

/** 429 / 限流：不是坏块，是「这一路先别问了」。 */
export function isRateLimit(msg: string): boolean {
  return /429|rate.?limit|RateLimitExceeded|RPM/i.test(msg);
}

/** 默认同时几块。并发是这条链上唯一能真把「一分多钟」压下去的手段：
 * 每个往返的固定成本（1.7 s 启动 + 5–10 s 首字节）跟正文长短无关，叠起来才快。 */
export const TR_CONCURRENCY = 4;
export const TR_CONCURRENCY_MAX = 8;
/** 撞一次限流退避多久，之后翻倍。RPM 窗口是按分钟算的，所以这个数不能小 ——
 * 实测限流后 1.5 s 就重发只会再吃一次 429（每次重发本身还要先起进程）。 */
export const TR_RATE_BACKOFF_MS = 3000;
/** 限流最多重发几次。它**不**占 `MAX_RETRY` 的名额 —— 那个是给「翻坏了」用的。 */
export const TR_RATE_RETRY = 5;
/** 单次退避的上限。 */
const TR_RATE_BACKOFF_MAX = 60_000;

export function clampConcurrency(n: unknown): number {
  const v = Math.round(Number(n));
  if (!Number.isFinite(v)) return TR_CONCURRENCY;
  return Math.min(TR_CONCURRENCY_MAX, Math.max(1, v));
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** 有上限的在飞任务表；撞限流时可以临时把上限砍半。 */
class Pool {
  private limit: number;
  private waiting: (() => void)[] = [];
  private onChange?: (n: number) => void;
  active = 0;
  constructor(limit: number, onChange?: (n: number) => void) {
    this.limit = limit;
    this.onChange = onChange;
  }
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.limit) await new Promise<void>((r) => this.waiting.push(r));
    else this.active++;
    this.onChange?.(this.active);
    try {
      return await fn();
    } finally {
      this.active--;
      const next = this.waiting.shift();
      if (next) {
        this.active++;
        next();
      }
      this.onChange?.(this.active);
    }
  }
  halve(): void {
    this.limit = Math.max(1, Math.floor(this.limit / 2));
  }
}

/** 一节的骶架：围栏代码原样保留，正文段切成块（块 = 一次模型调用的单位）。 */
type Seg = { code: true; text: string } | { code: false; lead: string; trail: string; chunks: string[] };

function planSection(text: string): Seg[] {
  return splitCode(text).map((part): Seg => {
    if (part.code) return { code: true, text: part.text };
    // 代码段是独立 part，文本 part 的首尾空行要原样留住，否则围栏会粘到上一段上
    // （后果：块的划分和原文对不上，同步时会退化成整节重译）。
    return {
      code: false,
      lead: /^\s*/.exec(part.text)?.[0] ?? "",
      trail: /\s*$/.exec(part.text)?.[0] ?? "",
      chunks: packChunks(splitBlocks(part.text)),
    };
  });
}

/** 按原位置把块拼回一节；代码段原样。段与段之间用一个换行接上（与重构前 `res.join("\n")` 一致）。 */
function assemble(segs: Seg[], outs: (string[] | null)[]): string {
  return segs
    .map((s, i) => {
      if (s.code) return s.text;
      const got = outs[i];
      return s.lead + (got?.length ? got.join("\n\n") : "") + s.trail;
    })
    .join("\n");
}

interface ChunkOut {
  out: string;
  warnings: string[];
  failures: string[];
}

/**
 * 一块正文 → 译文。翻坏了（表格散架 / 照抄原文）重问一次，还坏就保留原文并记一条失败；
 * 撞上限流则降并发、退避重发，不占重试名额 —— 这两件事的后果完全不同：
 * 前者是「这块没翻成」，后者是「这一路先歇会儿」。
 */
async function translateChunk(
  chunk: string,
  o: TrRun,
  run: TrRunner,
  signal: CancelSignal | undefined,
  onRateLimit: () => void,
): Promise<ChunkOut> {
  const warnings: string[] = [];
  let attempt = 0;
  let rate = 0;
  for (;;) {
    if (signal?.aborted) throw new Aborted();
    let got = "";
    try {
      got = cleanOut(await run(chunk, o, "forward", signal));
    } catch (e) {
      if (e instanceof Aborted || signal?.aborted) throw new Aborted();
      const msg = errText(e);
      warnings.push(msg);
      if (isRateLimit(msg) && rate < TR_RATE_RETRY) {
        rate++;
        onRateLimit();
        await sleep(Math.min(TR_RATE_BACKOFF_MAX, (o.backoffMs ?? TR_RATE_BACKOFF_MS) * 2 ** (rate - 1)));
        continue;
      }
      // 连接抖动这类瞬时错误值得再问一次；重试也耗尽了才把这一块记成「没翻成」。
      if (attempt >= MAX_RETRY) return { out: chunk, warnings, failures: [msg] };
      attempt++;
      continue;
    }
    const bad = tableDiff(chunk, got) ?? looksUntranslated(o.lang, chunk, got);
    if (!bad) return { out: got || chunk, warnings, failures: [] };
    if (attempt >= MAX_RETRY) {
      const msg = `${bad}；这一段保留原文`;
      warnings.push(msg);
      return { out: chunk, warnings, failures: [msg] };
    }
    attempt++;
  }
}

/** 翻一节（串行）。`translateDoc` 现在按块并发，这个入口留给单节调用与测试。 */
export async function translateSection(
  text: string,
  o: TrRun,
  run: TrRunner,
  hooks: { onChunk?: () => void; onFailure?: (msg: string) => void; signal?: CancelSignal } = {},
): Promise<{ out: string; warnings: string[] }> {
  const segs = planSection(text);
  const outs: (string[] | null)[] = segs.map((s) => (s.code ? null : []));
  const warnings: string[] = [];

  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    if (seg.code) continue;
    const got = outs[i] as string[];
    for (const chunk of seg.chunks) {
      const r = await translateChunk(chunk, o, run, hooks.signal, () => {});
      warnings.push(...r.warnings);
      if (r.failures.length) hooks.onFailure?.(r.failures[0]);
      got.push(r.out);
      hooks.onChunk?.();
    }
  }
  return { out: assemble(segs, outs), warnings };
}

export interface TranslateHooks {
  /** `done` 是**已经翻好几节**（可以有空洞，不再要求从前往后）。 */
  onProgress?: (done: number, total: number, note: string) => void;
  /** 每翻完一节就回调一次；传的是**整份数组**，没翻到的节是空壳（`out === ""`）。 */
  onSection?: (sections: TrSection[]) => void;
  /** 正在翻的块数，供页面写「正在翻 N 块」。 */
  onInflight?: (n: number) => void;
  signal?: CancelSignal;
  /** 同时最多几块；缺省 `TR_CONCURRENCY`。 */
  limit?: number;
  /** 先翻哪一节（视口所在的那一节）：派活顺序从这里往后绕一圈。 */
  from?: number;
}

/** 只翻想要的节；`keep` 里给出旧节（原文没变就沿用旧译文）。 */
export async function translateDoc(
  text: string,
  o: TrRun,
  run: TrRunner,
  hooks: TranslateHooks & { keep?: Map<string, TrSection> } = {},
): Promise<{ sections: TrSection[]; warnings: string[]; failures: string[] }> {
  const cuts = cutSections(text);
  const total = cuts.length;
  if (!total) return { sections: [], warnings: [], failures: [] };

  const segs = cuts.map((c) => planSection(c.text));
  const outs: (string[] | null)[][] = segs.map((s) => s.map((seg) => (seg.code ? null : [])));
  const secWarn: string[][] = cuts.map(() => []);
  const secFail: string[][] = cuts.map(() => []);
  /**
   * 缓存里那份「节」的数组：**长度永远等于原文的节数**，没翻到的节是空壳（`out === ""`）。
   * 这样页面上能按节画骨架、视口优先才有意义（D392 修订）。旧缓存是「连续前缀」，
   * 读回来照样合法 —— 只是后面几节不在数组里。
   */
  const slots: TrSection[] = cuts.map((c) => ({ heading: c.heading, src: c.text, gen: "", out: "" }));
  /** 这一节还剩几块没回来；0 = 这一节完了（空壳不算完）。 */
  const left = segs.map((s) => s.reduce((n, seg) => n + (seg.code ? 0 : seg.chunks.length), 0));
  /** 已经翻好几节（含复用的、整节都是代码的）。 */
  let finished = 0;

  const make = (si: number): TrSection => {
    const out = assemble(segs[si], outs[si]);
    const sec: TrSection = { heading: cuts[si].heading, gen: out, out, src: cuts[si].text };
    if (secFail[si].length) sec.failed = true;
    return sec;
  };
  const report = (si: number) => {
    finished++;
    hooks.onSection?.(slots.slice());
    hooks.onProgress?.(finished, total, cuts[si].heading || "开头");
  };

  // 没变的节直接沿用旧译文：不调模型，也不去抢并发名额。
  for (let si = 0; si < total; si++) {
    const old = hooks.keep?.get(keyOf(cuts[si]));
    // 失败节（含旧缓存里 out === src 的坏结果）绝不复用，否则「更新」会一直把原文摆回来；
    // 但人已经接手改过的译文（out !== gen）以人写的为准，别再让机器覆盖掉。
    if (old && old.src === cuts[si].text && old.out && old.out !== old.src && (!old.failed || old.out !== old.gen)) {
      slots[si] = { ...old, heading: cuts[si].heading };
      left[si] = 0;
      finished++;
    }
  }
  // 整节都是代码（或只有空白）：没有块要翻，直接算完成。
  for (let si = 0; si < total; si++) {
    if (slots[si].out) continue;
    if (!left[si]) {
      slots[si] = make(si);
      finished++;
    }
  }
  // 先把整份骨架落一次盘（页面立刻知道总共有几节、哪些还空着），再把已复用的节报出去。
  hooks.onSection?.(slots.slice());
  hooks.onProgress?.(finished, total, "开头");

  const tasks: { si: number; seg: number; ci: number; chunk: string }[] = [];
  for (let si = 0; si < total; si++) {
    if (slots[si].out) continue;
    segs[si].forEach((seg, i) => {
      if (seg.code) return;
      seg.chunks.forEach((chunk, ci) => tasks.push({ si, seg: i, ci, chunk }));
    });
  }

  // 视口优先：从 `from` 那一节开始往后派活，绕一圈回到开头。只影响**派的顺序**，
  // 不影响落盘（每节翻完就写，谁先好了谁先显示）。
  if (typeof hooks.from === "number" && total > 1) {
    const from = Math.min(total - 1, Math.max(0, Math.round(hooks.from)));
    const rank = (si: number) => (si >= from ? si - from : total - from + si);
    tasks.sort((a, b) => rank(a.si) - rank(b.si) || a.si - b.si);
  }

  const pool = new Pool(clampConcurrency(hooks.limit), (n) => hooks.onInflight?.(n));
  await Promise.all(
    tasks.map((t) =>
      pool.run(async () => {
        if (hooks.signal?.aborted) throw new Aborted();
        const r = await translateChunk(t.chunk, o, run, hooks.signal, () => pool.halve());
        (outs[t.si][t.seg] as string[])[t.ci] = r.out;
        secWarn[t.si].push(...r.warnings);
        secFail[t.si].push(...r.failures);
        if (--left[t.si] === 0) {
          slots[t.si] = make(t.si);
          report(t.si);
        }
      }),
    ),
  );
  hooks.onInflight?.(0);

  return {
    sections: slots,
    warnings: secWarn.flat(),
    failures: secFail.flat(),
  };
}

const keyOf = (c: Cut) => c.heading || "\u0000preamble";

/* ── 同步回原文 ───────────────────────────────────────────────────────── */

export interface SyncEdit {
  /** 原文里要被替换的那一段。 */
  before: string;
  after: string;
}

export interface SyncResult {
  edits: SyncEdit[];
  warnings: string[];
}

export interface ReverseIn {
  /** 原文这一块（机器翻译时的样子）。 */
  src: string;
  /** 机器给的译文基线。 */
  gen: string;
  /** 现在展示的译文（可能被人改过）。 */
  out: string;
  /** 整篇原文是日文（靠全文假名判断）：写回的标题也得是日文。 */
  docJa?: boolean;
}

/** 结果是模型给的但内容不对（不是调用失败）：这种才值得重试一次。 */
class BadOutput extends Error {}

/**
 * 反向写回最常见的翻车：模型把「改后的译文」整段抄回去 —— 看着写成功了，
 * 原文里却混进了译文的语言（中文标题盖到日文原文上）。只校验结构拦不住，
 * 还得看「结果是不是原文那一套字」。
 */
function reverseDrift(src: string, gen: string, nextText: string, editedOut: string, docJa = false): string | null {
  // 「把译文抄回去」只在原文与基线译文本来就不同时才算错：同语言（或本来就是照抄回原文）时抄了也对。
  if (editedOut.trim() === nextText.trim() && src.trim() !== gen.trim()) return "模型直接抄了改后的译文";
  const latin = (s: string) => (s.match(/[A-Za-z]/g) ?? []).length;
  const chars = (s: string) => s.replace(/\s+/g, "").length || 1;
  const srcKana = kana(src);
  const outKana = kana(nextText);
  const strongJa = srcKana >= 3;
  // 「这一块是不是日文」看整篇：日文文稿里的短块（假名只有一两个）也是日文。
  // 只按这一块的假名数判断，会把「## 本文の中国語訳」「## 練習」这类短块当成中文，
  // 于是写回的日文反被判成「写回的是日文，原文不是」。
  const srcJa = strongJa || (docJa && srcKana >= 1);
  // 标题没有代码也没有 ID，永远是原文那一套字：整篇是日文就写日文。
  // 这一条专门拦「标题被改成中文、又被原样写回文件」——源里的标题已经被人写坏了也能救回来。
  // 但「写回的跟原文一模一样」只是没改动，不算跑偏（全汉字日文标题本来就没有假名），
  // 判完标题也要就此返回，别再落进下面「原文不是日文」那条分支。
  if (docJa && /^#{1,6}\s/.test(src)) {
    if (nextText.trim() === src.trim()) return null;
    if (outKana < 1) return "写回的是中文，这一篇原文是日文：标题也得写成日文";
    return null;
  }
  if (srcJa) {
    // 原文是日文：结果必须还是日文。纯汉字或一大片拉丁字母都算跑偏。
    const minKana = strongJa ? Math.max(2, Math.floor(srcKana * 0.3)) : 1;
    if (outKana < minKana) return "写回的不是日文（几乎没有假名）";
    return null;
  }
  if (outKana > 4) return "写回的是日文，原文不是";
  if (latin(src) / chars(src) > 0.6 && latin(nextText) / chars(nextText) < 0.3)
    return "写回的不是原文的语言（英文字母没了）";
  return null;
}

/** 一块译文 → 原文。把「原文这一块」和「改后的译文这一块」一起给模型，
 * 并要求它只把改过的地方体现回原文：表里改了一个单元格，就只有那一格变，
 * 其余措辞、标点、换行照抄原文 —— 写回去的 diff 才小到能读。 */
export async function reverseBlock(input: ReverseIn, o: TrRun, run: TrRunner): Promise<string> {
  return reverseWithGuard(input, o, run, false);
}

/** 结构对不齐时的退路：整节重译。 */
async function reverseWhole(input: ReverseIn, o: TrRun, run: TrRunner): Promise<string> {
  return reverseWithGuard(input, o, run, true);
}

async function reverseAttempt(
  input: ReverseIn,
  o: TrRun,
  run: TrRunner,
  extra: string,
  whole: boolean,
): Promise<string> {
  const { src, gen: oldOut, out: nextOut } = input;
  const ask = whole
    ? "把改过的地方体现回原文，只输出结果。"
    : "把【改后的译文】里改过的地方体现回【原文】，其余部分照抄【原文】，只输出结果。";
  const body = [
    input.docJa ? "【说明】整篇原文是日文，写回结果必须也是日文（标题、表格、列表都一样）。" : "",
    `【原文】\n${src}`,
    oldOut && oldOut !== nextOut ? `【原译文】\n${oldOut}` : "",
    `【改后的译文】\n${nextOut}`,
    "",
    ask,
  ]
    .filter((s) => s !== "")
    .join("\n\n");
  const text = cleanOut(await run(body + extra, o, "reverse"));
  if (!text.trim()) throw new BadOutput("模型没有给出可用的原文");
  const bad = tableDiff(src, text);
  if (bad) throw new BadOutput(`${bad}；这一块没有写回`);
  const drift = reverseDrift(src, oldOut, text, nextOut, input.docJa);
  if (drift) throw new BadOutput(`${drift}；这一块没有写回`);
  return text;
}

/** 内容不合格就带着理由再问一次；还不行就把错误抛上去（上层保留原文并告警，不写脏东西）。 */
async function reverseWithGuard(input: ReverseIn, o: TrRun, run: TrRunner, whole: boolean): Promise<string> {
  try {
    return await reverseAttempt(input, o, run, "", whole);
  } catch (e) {
    if (!(e instanceof BadOutput)) throw e;
    const extra = `\n\n（上一次的结果被退回：${e.message}。结果必须用【原文】的语言写，不要把【改后的译文】照抄过来。）`;
    return await reverseAttempt(input, o, run, extra, whole);
  }
}

/**
 * 译文 → 原文的改动清单。只处理「译文 ≠ 机器基线」的块；
 * 块对齐不上（人把段落合并/拆开了）就整节重译，并留一条警告。
 */
export async function planSync(
  doc: TrDoc,
  o: TrRun,
  run: TrRunner,
  hooks: { onProgress?: (done: number, total: number) => void } = {},
): Promise<SyncResult> {
  const edits: SyncEdit[] = [];
  const warnings: string[] = [];
  const todo: { sec: TrSection; before: string; gen: string; out: string }[] = [];
  // 整篇的语言：日文文稿里，标题这类不该出现别的语言的地方要按日文校验。
  const docJa = isJapaneseDoc(doc.sections.map((s) => s.src).join("\n"));

  for (const sec of doc.sections) {
    if (sameSection(sec.out, sec.gen)) continue;
    // 模型翻译时会把 `---` 这类分隔块吞掉（有时又留着），那不算「段落结构变了」：
    // 三边都把分隔块摘掉再比对，否则每次同步都会把整节拎去重译（又贵又容易漂移）。
    const src = splitBlocks(sec.src).filter((b) => !isSeparator(b));
    const gen = splitBlocks(sec.gen).filter((b) => !isSeparator(b));
    const out = splitBlocks(sec.out).filter((b) => !isSeparator(b));
    if (src.length !== gen.length || gen.length !== out.length) {
      // 整节重译是最后的手段，也可能失败：别让一节抛错把已经算好的块级改动全丢掉。
      try {
        const after = await reverseWhole({ src: sec.src, gen: sec.gen, out: sec.out, docJa }, o, run);
        warnings.push(`${sec.heading || "开头"}：段落结构变了，这一节整节重译`);
        edits.push({ before: sec.src, after });
      } catch (e) {
        warnings.push(`${sec.heading || "开头"}：${(e as Error).message}`);
      }
      continue;
    }
    for (let i = 0; i < out.length; i++)
      if (out[i] !== gen[i]) todo.push({ sec, before: src[i], gen: gen[i], out: out[i] });
  }

  let done = 0;
  for (const t of todo) {
    done++;
    hooks.onProgress?.(done, todo.length);
    try {
      edits.push({
        before: t.before,
        after: await reverseBlock({ src: t.before, gen: t.gen, out: t.out, docJa }, o, run),
      });
    } catch (e) {
      warnings.push(`${t.sec.heading || "开头"}：${(e as Error).message}`);
    }
  }
  return { edits, warnings };
}

/** 把改动清单按顺序落到原文上。`before` 找不到 = 文件在别处被改过，跳过并报出来。 */
export function applySync(
  fileText: string,
  edits: SyncEdit[],
): { text: string; applied: SyncEdit[]; missing: SyncEdit[] } {
  let cur = fileText;
  let cursor = 0;
  const applied: SyncEdit[] = [];
  const missing: SyncEdit[] = [];
  for (const e of edits) {
    const at = cur.indexOf(e.before, cursor);
    if (at < 0) {
      missing.push(e);
      continue;
    }
    cur = cur.slice(0, at) + e.after + cur.slice(at + e.before.length);
    cursor = at + e.after.length;
    applied.push(e);
  }
  return { text: cur, applied, missing };
}

/* ── 缓存 ─────────────────────────────────────────────────────────────── */

export interface TrDoc {
  abs: string;
  lang: TrLang;
  provider: string;
  model: string;
  /** 生成这份译文时原文的 mtime / size，用来判断过期。 */
  mtime: number;
  size: number;
  startedAt: number;
  warnings: string[];
  sections: TrSection[];
}

export function cacheFile(abs: string, lang: TrLang): string {
  const h = createHash("sha1").update(`${abs.toLowerCase()}|${lang}`).digest("hex").slice(0, 16);
  const base = path
    .basename(abs)
    .replace(/[^\w.\-\u4e00-\u9fff]+/g, "_")
    .slice(0, 40);
  return statePath("translate", `${base}.${h}.json`);
}

/** 缓存文件由我们自己写，但版本可能比代码旧：缺字段一律当作没有。 */
export function readDoc(abs: string, lang: TrLang): TrDoc | null {
  const raw = readJson<TrDoc | null>(cacheFile(abs, lang), null);
  if (!raw || !Array.isArray(raw.sections) || !raw.sections.length) return null;
  // D392 修订：允许**空洞**（`src` 在、`out` 还是空串）—— 视口优先时先翻中间几节，
  // 前面的晚点回来。旧缓存是「连续前缀」，读回来同样合法。
  const sections = raw.sections.filter((s) => s?.src).map((s) => ({ ...s, gen: s.gen ?? "", out: s.out ?? "" }));
  // 一节都没翻成（整份都是空壳）时仍然当「没有译文」：否则页面会显示一排空骨架、
  // 却没有任何任务在跑，看起来像卡死了。
  if (!sections.some((s) => s.out)) return null;
  return { ...raw, sections, warnings: raw.warnings ?? [] };
}

export function writeDoc(doc: TrDoc): void {
  writeJson(cacheFile(doc.abs, doc.lang), doc);
}

/**
 * 翻译用的默认模型（D245 / D392）：**跟随 pi 的全局设置**（`defaultProvider` + `defaultModel`），
 * 不再写死 copilot —— 写死那个值在没登 copilot 的机器上就是个“一定跑不了”的默认。
 * 读的是文件、不 spawn pi；拿不到就返回空串，页面让用户自己挑一次（选择会记住）。
 */
export const trDefaultModel = (): string => defaultModelRef();

export interface TrPrefs {
  /** "provider/id"；空串表示「还没设过」，页面按 pi 全局设置的默认模型去解析。 */
  model: string;
  /** 同时翻几块（1–8，缺省 `TR_CONCURRENCY`）：D392 那只旋钮。 */
  concurrency: number;
}

const PREFS_FILE = (): string => statePath("translate", "prefs.json");

export function readTrPrefs(): TrPrefs {
  const raw = readJson<Partial<TrPrefs> | null>(PREFS_FILE(), null);
  const model = typeof raw?.model === "string" ? raw.model.trim() : "";
  return { model, concurrency: clampConcurrency(raw?.concurrency ?? TR_CONCURRENCY) };
}

/** 只认 `provider/id` 这一种形状：别的写法存进去只会让下次解析不出来。 */
export function writeTrPrefs(patch: { model?: string; concurrency?: number }): TrPrefs {
  const cur = readTrPrefs();
  const model = typeof patch.model === "string" ? patch.model.trim() : cur.model;
  const ok = /^[^/\s]+\/[^/\s]+$/.test(model);
  const next: TrPrefs = {
    model: ok ? model : cur.model,
    concurrency: typeof patch.concurrency === "number" ? clampConcurrency(patch.concurrency) : cur.concurrency,
  };
  writeJson(PREFS_FILE(), next);
  return next;
}

// 两份译文/原文都不变时不算变化；同步回原文只关心这台机器。
export const __test = { cutSections, looksUntranslated };
