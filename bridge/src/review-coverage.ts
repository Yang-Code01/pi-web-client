import { setTimeout as delay } from "node:timers/promises";
import type {
  ChildResult,
  Finding,
  ParsedFindings,
  Preview,
  PreviewFile,
  ReviewFallback,
  ReviewHistoryItem,
  ReviewRun,
  ReviewSkip,
} from "./review.ts";
import { buildPrompt, type ReviewLang } from "./review-prompt.ts";

function reviewedPath(item: unknown): string {
  const path = typeof item === "object" && item && "path" in item ? item.path : item;
  return typeof path === "string" ? path.trim() : "";
}

export function readReceipt(body: string) {
  try {
    const obj = JSON.parse(body) as Record<string, unknown> | null;
    if (!obj || ![obj.findings, obj.skipped, obj.reviewed].some(Array.isArray)) return null;
    const reviewed = Array.isArray(obj.reviewed) ? obj.reviewed.map(reviewedPath).filter(Boolean) : [];
    return { findings: obj.findings, skipped: obj.skipped, reviewed };
  } catch {
    return null;
  }
}

export function unaccounted(
  preview: Preview | null,
  reported: ReviewSkip[],
  findings: readonly Finding[],
  reviewed: Iterable<string> = [],
): ReviewSkip[] {
  const out = [...(preview?.skipped ?? [])];
  const handled = new Set([...reviewed, ...out.map((s) => s.path), ...findings.map((f) => f.path)]);
  for (const item of reported) {
    if (!handled.has(item.path)) out.push(item);
    handled.add(item.path);
  }
  for (const file of preview?.files ?? []) {
    if (!handled.has(file.path)) out.push({ path: file.path, reason: "not_reported" });
    handled.add(file.path);
  }
  return out;
}

/** 两个 worker 不能互等。只有孪生方等主评审；主评审失联时按自己的缺口补，不推定另一家已经覆盖。 */
async function peerGaps(read: () => ReviewRun | undefined, signal: AbortSignal) {
  const until = Date.now() + 120_000;
  let run = read();
  while (run?.status === "running" && Date.now() < until && !signal.aborted) {
    await delay(1000, undefined, { signal }).catch(() => undefined);
    run = read();
  }
  if (run?.status !== "done") return null;
  return new Set(run.skipped.filter((s) => s.reason === "not_reported").map((s) => s.path));
}

interface Options {
  preview: Preview;
  groups: PreviewFile[][];
  lang: ReviewLang;
  rules: string;
  history?: ReviewHistoryItem[];
  signal: AbortSignal;
  fallback?: ReviewFallback;
  primary?: () => ReviewRun | undefined;
  note: (text: string, group?: number) => void;
  parse: (raw: string) => ParsedFindings;
  child: (prompt: string, override?: ReviewFallback) => Promise<ChildResult>;
}

export class ReviewCoverage {
  readonly paths = new Set<string>();
  readonly findings: Finding[] = [];
  private readonly options: Options;
  constructor(options: Options) {
    this.options = options;
  }

  /** 只接受本次清单中的路径，保留同一文件的多条意见。明确跳过不等于评过。 */
  accept(raw: string, files: PreviewFile[], group: number) {
    const { parse, note } = this.options;
    const parsed = parse(raw);
    const allowed = new Set(files.map((f) => f.path));
    const findings = parsed.findings.filter((f) => allowed.has(f.path));
    for (const f of findings) {
      this.findings.push({ ...f, group });
      this.paths.add(f.path);
    }
    for (const path of parsed.reviewed) if (allowed.has(path)) this.paths.add(path);
    const missing = files.filter((f) => !this.paths.has(f.path));
    if (missing.length) {
      const why = parsed.invalid
        ? "回执 JSON 无法解析"
        : `未覆盖 ${missing.length} 个文件（明确跳过 ${parsed.skipped.filter((s) => allowed.has(s.path)).length} 个）`;
      note(`第 ${group} 组${why}`, group);
    }
    return findings.length;
  }

  async repair(update: (group: number, added: number) => void) {
    const { groups, signal, primary, fallback } = this.options;
    if (signal.aborted || (fallback && !primary) || this.paths.size === this.options.preview.files.length) return;
    const gaps = primary ? await peerGaps(primary, signal) : null;
    for (const [index, files] of groups.entries()) {
      const missing = files.filter((f) => !this.paths.has(f.path) && (!gaps || gaps.has(f.path)));
      if (!missing.length || signal.aborted) continue;
      await this.retry(missing, index + 1, update);
    }
  }

  private async retry(files: PreviewFile[], group: number, update: (group: number, added: number) => void) {
    const { signal, child, preview, lang, rules, groups, history, fallback, note } = this.options;
    for (const override of fallback ? [undefined, fallback] : [undefined]) {
      const remaining = files.filter((f) => !this.paths.has(f.path));
      if (!remaining.length || signal.aborted) return;
      note(`第 ${group} 组${override ? "换模型" : ""}补评 ${remaining.length} 个文件`, group);
      const prompt = buildPrompt(
        { ...preview, files: remaining },
        lang,
        rules,
        { index: group, total: groups.length },
        history,
      );
      const res = await child(prompt, override);
      if (signal.aborted || res.aborted) return;
      if (res.code !== 0 || res.error) {
        note(`第 ${group} 组补评失败，保留已有结果`, group);
        continue;
      }
      update(group, this.accept(res.text, remaining, group));
    }
  }
}
