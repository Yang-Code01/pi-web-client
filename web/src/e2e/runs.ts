/**
 * 右栏的「最近结果」：结果按钮 + 最近 5 次（D563 说列表只显最近一次，右栏才列全部）。
 *
 * 单独一个模块是为了让 `panel.ts` 留在 800 行内（D498）；这里只有 DOM，状态与回包都在面板里。
 */
import { createEl as el } from "../chat.ts";
import { fmtDate, fmtMonthDay, fmtTime, tr } from "../i18n/index.ts";
import type { E2eRun } from "./panel.ts";

/** 结果标签在用的时候才过 `tr()`：模块加载时 `bootLang()` 还没跑，做成常量会永远停在中文（D110）。 */
const RESULT_KEY: Record<E2eRun["result"], string> = { pass: "通过", fail: "失败", blocked: "受阻" };
const resultLabel = (r: E2eRun["result"]): string => tr(RESULT_KEY[r]);

/** 时间戳 → 「2026/12/8 14:03」这类（本机时区，按当前语言格式化）。日期与时刻走 i18n 的两个格式化，不手拼（`docs/I18N.md`）。 */
export function timeText(at: number): string {
  if (!at) return "";
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return "";
  return `${fmtDate(d)} ${fmtTime(d)}`;
}

/** 按钮里的短时间：`12/13 23:23`。年份不写 —— 「最近 5 次」都是近期；完整时间在 title 与执行弹窗里（D584）。 */
export function shortTimeText(at: number): string {
  if (!at) return "";
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return "";
  return `${fmtMonthDay(d)} ${fmtTime(d)}`;
}

/** 一颗结果按钮：标题行那颗与「最近结果」里的是同一个组件，点击都打开那一次的执行计划（D584）。 */
export function resultButton(run: E2eRun, opts: { title?: string } = {}): HTMLButtonElement {
  const btn = el("button", `e2e-badge ${run.result} is-btn`, resultLabel(run.result));
  btn.type = "button";
  const short = shortTimeText(run.at);
  if (short) btn.append(el("span", "e2e-badge-at", short));
  btn.title = opts.title ?? tr("查看这次执行的详细计划与日志");
  return btn;
}

export interface RunsOpts {
  runs: E2eRun[];
  /** 点击履历里的结果按钮：弹开当时自动执行时的执行计划弹窗。 */
  inspect: (run: E2eRun) => void;
}

export function viewerRuns(o: RunsOpts): HTMLElement {
  const box = el("div", "e2e-runs");
  const head = el("div", "e2e-col-h");
  head.append(el("span", "", tr("最近结果")));
  box.append(head);
  if (!o.runs.length) box.append(el("div", "e2e-empty", tr("还没跑过")));
  for (const r of o.runs) {
    const row = el("div", `e2e-run ${r.result}`);
    const badge = resultButton(r, { title: `${timeText(r.at)} · ${tr("查看这次执行的详细计划与日志")}` });
    badge.onclick = () => o.inspect(r);
    row.append(badge, el("span", "e2e-run-note", r.note || ""));
    box.append(row);
  }
  return box;
}

/** 标题行上那颗：最近一次的结果，和履历里第一颗是同一颗按钮（点击打开那次执行）。 */
export function lastResultButton(run: E2eRun | undefined, inspect: (run: E2eRun) => void): HTMLElement | null {
  if (!run) return null;
  const btn = resultButton(run, { title: tr("最近一次：{p1}", { p1: timeText(run.at) }) });
  btn.onclick = () => inspect(run);
  return btn;
}
