/**
 * 自动评审的「同一处连续两轮还在」（D530 取代 D462 第 6 条的第二条熔断）。
 *
 * 以前这件事撞线就 `pause("repeat")`：评审停下来等人点「继续」，而**这一轮的意见根本不会发给
 * 会话**（`completeReview` 在 `injectFix` 之前就 return 了）。实测它是误判多于真打转 —— 主题键
 * （文件 + 类别 + 十行一档的行号桶，±1 桶算同一处）会把「上一轮修 A 时带出来的、紧挨着 A 的新问题」
 * 和 A 算成一件事：#898 第 1 轮修 `main.ts:5664` 的 Esc 顺序、第 2 轮评 `main.ts:5654` 的层带判据，
 * 两处相距 10 行，熔断当场撞线；点「继续」后同一份 sha 重评，结论就变了。
 *
 * 现在的口径：**只提示，不停**。撞线的意见照常交给会话修，提示里带上「上一轮在同一处提过什么、
 * 上一轮怎么处理的」，让 agent 自己分清「没修好」还是「新问题」。真死循环由轮数上限（`maxRounds`）
 * 兜底 —— 那条熔断没动。
 *
 * 这里全是纯函数（与 `reviewauto-rounds.ts` 同一个理由：主文件在体积棘轮上，只能变小）。
 */
import type { ReviewFinding } from "./frames.ts";

/** 主题键里的行号分桶：同一件事挪了几行仍算同一件。 */
export const THEME_BUCKET = 10;

/** 只需要「轮次状态 + 字面键 + 主题键」的那部分轮次。 */
export interface ThemeRound {
  status: string;
  keys: readonly string[];
  themes?: readonly string[];
}

/** 只需要「能算出主题 / 字面键」的那部分意见。 */
export type ThemeFinding = Pick<ReviewFinding, "key" | "path" | "category" | "startLine" | "content">;

/**
 * 一条意见的「主题」：**文件 + 类别 + 行号桶**。
 *
 * 与 `findingKey` 的区别是它不含命中的原文片段 —— 那一段一改，key 就变了，跨轮就对不上了
 * （#778 的 22 对相邻意见轮里，`findingKey` 的交集是 0）。主题键的用途只有一个：
 * 判「这轮说的还是上轮那件事」，以及给下一家模型看的历史（D476）。标记 / 合并仍用 `findingKey`。
 */
export function themeOf(f: Pick<ReviewFinding, "path" | "category" | "startLine">): string {
  const line = Math.floor(Number(f.startLine) || 0);
  // 行号 ≤ 0 是「定位不到行」（提示词允许），它跟 1–9 行不是同一处：单独一档，别混进 0 号桶。
  const bucket = line > 0 ? Math.floor(line / THEME_BUCKET) : -1;
  return `${String(f.path ?? "")}\0${String(f.category ?? "")}\0${bucket}`;
}

function themeHead(t: string): { head: string; n: number } {
  const parts = String(t ?? "").split("\0");
  const n = Number(parts.pop()) || 0;
  return { head: parts.join("\0"), n };
}

/**
 * 「同一处」的容差，**只在这里定义**：同一个文件 + 同一个类别，行号桶取本档与上下各一档
 * （两处最多相距 19 行 —— 第 10 行与第 29 行分在相邻两档）。判重（`themeNear`）与提示
 * （`repeatPairs`）都走这一个函数，改桶宽或容差只改这里，不会出现「判重说不是同一处、提示说同一处」。
 */
function nearThemes(t: string): string[] {
  const { head, n } = themeHead(t);
  // 定位不到行的（n < 0）只跟同样定位不到的认「同一处」，不参与 ±1 桶的容差。
  const buckets = n < 0 ? [-1] : [n - 1, n, n + 1].filter((i) => i >= 0);
  return buckets.map((i) => `${head}\0${i}`);
}

/** 同一个文件、同一个类别、行号桶相邻（含本档）就算「同一处」—— 见 `nearThemes`。 */
export function themeNear(set: ReadonlySet<string>, t: string): boolean {
  return nearThemes(t).some((k) => set.has(k));
}

/** 最近两轮「有阻塞意见」的轮次里，字面键重复的那些。 */
export function repeatedKeys(rounds: readonly ThemeRound[]): string[] {
  const done = rounds.filter((r) => r.status === "findings");
  if (done.length < 2) return [];
  const prev = new Set(done[done.length - 2].keys);
  return done[done.length - 1].keys.filter((k) => prev.has(k));
}

/** 同一处（见 `themeOf`）连续两轮还在 —— 换了说法、挪了几行也算。 */
export function repeatedThemes(rounds: readonly ThemeRound[]): string[] {
  const done = rounds.filter((r) => r.status === "findings");
  if (done.length < 2) return [];
  const prev = new Set(done[done.length - 2].themes ?? []);
  return (done[done.length - 1].themes ?? []).filter((t) => themeNear(prev, t));
}

/**
 * 这一轮里「上一轮在同一处已经提过」的意见，配上上一轮那一条。
 * 字面键相同，或主题键相邻（见 `nearThemes`）。找不到上一轮时返回空数组。
 */
export function repeatPairs<T extends ThemeFinding>(cur: readonly T[], prev: readonly T[]): { cur: T; prev: T }[] {
  if (!prev.length) return [];
  const keys = new Map<string, T>();
  const themes = new Map<string, T>();
  for (const f of prev) {
    const k = String(f.key ?? "");
    if (k && !keys.has(k)) keys.set(k, f);
    const t = themeOf(f);
    if (!themes.has(t)) themes.set(t, f);
  }
  const out: { cur: T; prev: T }[] = [];
  for (const f of cur) {
    const k = String(f.key ?? "");
    let hit = k ? keys.get(k) : undefined;
    if (!hit) {
      for (const near of nearThemes(themeOf(f))) {
        const at = themes.get(near);
        if (at) {
          hit = at;
          break;
        }
      }
    }
    if (hit) out.push({ cur: f, prev: hit });
  }
  return out;
}

/** 提示里一条意见最多带多少字：原文可能是一整段，带全了会把修复指令撑成几千 token。 */
const CLIP = 400;

function clip(s: unknown): string {
  // `content` / `note` 正常是字符串；不是字符串（脏数据 / 手改过的状态文件）就整个丢掉，别 stringify。
  const text = (typeof s === "string" ? s : "").replace(/\s+/g, " ").trim();
  return text.length > CLIP ? `${text.slice(0, CLIP)}…` : text;
}

/** 提示里的「上一轮」段落：只陈述事实，让 agent 自己分清「没修好」还是「新问题」。 */
export function priorLines(o: {
  prevRound: number;
  repeats: readonly { cur: ThemeFinding; prev: ThemeFinding }[];
  prevNote: string;
}): string[] {
  if (!o.repeats.length) return [];
  const lines: string[] = [];
  lines.push(
    `上一轮（第 ${o.prevRound} 轮）在同一处已经提过意见，这轮又出现了（同一处 = 同一个文件、同一个类别、行号落在相邻的十行档里，最多相距 19 行）：`,
  );
  const seen = new Set<string>();
  for (const { cur, prev } of o.repeats) {
    // 同一对只说一次：上一轮一条对应当前多条时，重复列同一个位置只会让提示变长。
    const at = `${String(prev.path ?? "")}:${Number(prev.startLine) || 0}`;
    if (seen.has(at)) continue;
    seen.add(at);
    const head = prev.startLine ? `${prev.path}:${prev.startLine}` : String(prev.path);
    const now = cur.startLine ? `${cur.path}:${cur.startLine}` : String(cur.path);
    lines.push(`- 上一轮：${head} · ${prev.category ?? ""} — ${clip(prev.content)}`);
    lines.push(`  这轮：${now} · ${cur.category ?? ""} — ${clip(cur.content)}`);
  }
  const note = clip(o.prevNote);
  lines.push(note ? `上一轮的处理：${note}` : "上一轮的处理：没有记录。");
  lines.push(
    "先判断这是哪一种：上一轮没修好（那就修彻底），还是上一轮修的时候带出来的新问题（照样修，在回执里说明是新问题）。两种都照常处理，不要因为「上一轮提过」就跳过。",
  );
  return lines;
}
