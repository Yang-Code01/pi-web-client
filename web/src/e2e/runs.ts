/**
 * 右栏的「最近结果」：三颗记账按钮 + 最近 5 次（D557 说列表只显最近一次，右栏才列全部）。
 *
 * 单独一个模块是为了让 `panel.ts` 留在 800 行内（D498）；这里只有 DOM，状态与回包都在面板里。
 */
import { createEl as el } from "../chat.ts";
import { tr } from "../i18n/index.ts";
import type { E2eRun } from "./panel.ts";

/** 结果标签在用的时候才过 `tr()`：模块加载时 `bootLang()` 还没跑，做成常量会永远停在中文（D110）。 */
const RESULT_KEY: Record<E2eRun["result"], string> = { pass: "通过", fail: "失败", blocked: "受阻" };
const resultLabel = (r: E2eRun["result"]): string => tr(RESULT_KEY[r]);

/** 时间戳 → 「12-08 14:03」（本机时区，够看清先后；列表里不占地方）。 */
export function timeText(at: number): string {
  if (!at) return "";
  const d = new Date(at);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export interface RunsOpts {
  group: string;
  name: string;
  runs: E2eRun[];
  /** 记一笔：面板把这一帧发给桥。 */
  record: (result: E2eRun["result"]) => void;
}

export function viewerRuns(o: RunsOpts): HTMLElement {
  const box = el("div", "e2e-runs");
  const head = el("div", "e2e-col-h");
  head.append(el("span", "", tr("最近结果")), el("span", "spacer"));
  for (const r of ["pass", "fail", "blocked"] as const) {
    const b = el("button", `btn ghost e2e-rec ${r}`, resultLabel(r));
    b.type = "button";
    b.title = tr("把最近一次结果记成「{p1}」", { p1: resultLabel(r) });
    b.onclick = () => o.record(r);
    head.append(b);
  }
  box.append(head);
  if (!o.runs.length) box.append(el("div", "e2e-empty", tr("还没跑过")));
  for (const r of o.runs) {
    const row = el("div", `e2e-run ${r.result}`);
    row.append(
      el("span", `e2e-badge ${r.result}`, resultLabel(r.result)),
      el("span", "e2e-run-at", timeText(r.at)),
      el("span", "e2e-run-note", r.note || ""),
    );
    box.append(row);
  }
  return box;
}

/** 一条用例最近一次结果的徽标（标题行上那颗）。 */
export function lastBadge(run: E2eRun | undefined): HTMLElement | null {
  if (!run) return null;
  const badge = el("span", `e2e-badge ${run.result}`, resultLabel(run.result));
  badge.title = tr("最近一次：{p1}", { p1: timeText(run.at) });
  return badge;
}
