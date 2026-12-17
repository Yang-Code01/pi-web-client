/**
 * 会话时间统计弹窗（方案 A · 耗时榜 · 双栏）：
 * 从「上下文」弹窗头部按钮进入，取 `/api/session/stats` 后画 KPI、逐条工具调用耗时榜、
 * 模型生成块、按类型聚合与 bash 按程序聚合；「交给 agent 优化分析」= 新开同工作区会话并预填
 * 摘要 + 转录路径（newSessionWith，只填不发）。
 */
import "./session-stats.css";
import { req } from "./api.ts";
import { createEl as el } from "./chat.ts";
import { attachWindowGeom } from "./dialoggeom.ts";
import { tr } from "./i18n/index.ts";
import { type SurfaceKind, type SurfaceOpts } from "./modal.ts";
import {
  buildSessionStatsPrompt,
  computeSessionStatsView,
  fmtStatDuration,
  formatClock,
  statPct,
  type SessionStatsPayload,
  type SessionStatsRange,
  type SessionStatsView,
  type StatCallView,
  type StatGroup,
} from "./session-stats.ts";
import { type SheetKind } from "./sheet-host.ts";
import { type SessionState } from "./types.ts";

export interface SessionStatsHost {
  readonly currentId: string | null;
  readonly session: SessionState | null;
  closeSheet(): void;
  setSheet(back: HTMLElement): void;
  sheetKind: SheetKind | null;
  overlay(node: HTMLElement, kind?: SurfaceKind, opts?: SurfaceOpts): void;
  newSessionWith(text: string, name?: string): void;
}

type StatFilter = "all" | "failed" | "repeat";

interface ViewState {
  payload: SessionStatsPayload | null;
  loading: boolean;
  error: string;
  range: SessionStatsRange;
  filter: StatFilter;
}

function btn(cls: string, text: string): HTMLButtonElement {
  return el("button", cls, text);
}

function badge(text: string, cls: string, title?: string): HTMLElement {
  const node = el("span", `ss-badge ${cls}`, text);
  if (title) node.title = title;
  return node;
}

function kpiCard(label: string, value: string, sub: string): HTMLElement {
  const box = el("div", "ss-kpi");
  box.append(el("div", "ss-kpi-k", label), el("div", "ss-kpi-v", value), el("div", "ss-kpi-s", sub));
  return box;
}

function kpis(view: SessionStatsView): HTMLElement {
  const box = el("div", "ss-kpis");
  box.append(
    kpiCard(tr("会话跨度"), fmtStatDuration(view.spanMs), tr("首条消息 → 末次活动")),
    kpiCard(tr("AI 活跃耗时"), fmtStatDuration(view.activeMs), tr("模型 + 工具执行")),
    kpiCard(
      tr("工具合计"),
      fmtStatDuration(view.toolMs),
      tr("{p1} 次调用 · {p2}", { p1: String(view.calls.length), p2: statPct(view.toolMs, view.activeMs) }),
    ),
    kpiCard(
      tr("模型合计"),
      fmtStatDuration(view.modelMs),
      tr("{p1} 次请求 · {p2}", { p1: String(view.models.length), p2: statPct(view.modelMs, view.activeMs) }),
    ),
  );
  return box;
}

function rowBadges(c: StatCallView): HTMLElement[] {
  const out: HTMLElement[] = [];
  if (c.status === "error") out.push(badge(tr("失败"), "fail", c.error));
  if (c.status === "running") out.push(badge(tr("进行中"), "run"));
  if (c.repeat)
    out.push(
      badge(tr("重复 ×{p1}", { p1: String(c.ord) }), "rep", tr("同一操作共出现 {p1} 次", { p1: String(c.total) })),
    );
  return out;
}

function callRow(c: StatCallView, rank: number, maxDur: number): HTMLElement {
  const row = el("div", "ss-row");
  row.title = c.error ? `${c.label}\n${c.error}` : c.label;
  row.append(el("span", "ss-rank", String(rank)), el("span", "ss-tool", c.name));
  const desc = el("div", "ss-desc");
  desc.append(el("div", "ss-label", c.label));
  const meta = el("div", "ss-meta");
  for (const b of rowBadges(c)) meta.append(b);
  desc.append(meta);
  const track = el("div", "ss-bar");
  const fill = el("div", c.status === "error" ? "ss-bar-fill bad" : "ss-bar-fill");
  fill.style.width = `${Math.max(2, Math.round(((c.durationMs ?? 0) / maxDur) * 100))}%`;
  track.append(fill);
  desc.append(track);
  row.append(
    desc,
    el("span", "ss-dur", fmtStatDuration(c.durationMs)),
    el("span", "ss-time", c.ts == null ? "—" : formatClock(c.ts)),
  );
  return row;
}

function callList(view: SessionStatsView, filter: StatFilter): HTMLElement {
  const ranks = new Map(view.calls.map((c, i) => [c.id, i + 1]));
  const rows = view.calls.filter((c) => {
    if (filter === "failed") return c.status === "error";
    if (filter === "repeat") return c.repeat;
    return true;
  });
  const wrap = el("div", "ss-list");
  if (!rows.length) {
    wrap.append(el("div", "ss-empty", tr("当前过滤条件没有匹配的操作")));
    return wrap;
  }
  const maxDur = view.calls[0]?.durationMs ?? 1;
  for (const c of rows) wrap.append(callRow(c, ranks.get(c.id) ?? 0, maxDur || 1));
  return wrap;
}

function modelRows(view: SessionStatsView): HTMLElement {
  const wrap = el("div", "ss-models");
  if (!view.models.length) {
    wrap.append(el("div", "ss-empty", tr("本范围没有模型请求")));
    return wrap;
  }
  view.models.forEach((m, i) => {
    const row = el("div", "ss-mrow");
    row.append(el("span", "ss-seq", `#${i + 1}`), el("span", "ss-mname", m.model || tr("未知模型")));
    const meta = m.outputTokens == null ? "—" : tr("输出 {p1} tok", { p1: String(m.outputTokens) });
    row.append(el("span", "ss-mmeta", meta), el("span", "ss-dur", fmtStatDuration(m.durationMs)));
    row.append(el("span", "ss-time", m.ts == null ? "—" : formatClock(m.ts)));
    wrap.append(row);
  });
  return wrap;
}

function aggGroups(groups: StatGroup[], totalMs: number, emptyText: string): HTMLElement {
  const box = el("div", "ss-agg");
  if (!groups.length) {
    box.append(el("div", "ss-empty", emptyText));
    return box;
  }
  for (const g of groups) {
    const row = el("div", "ss-agg-row");
    row.append(el("span", "ss-agg-name", `${g.name} ×${g.n}`), el("span", "ss-agg-total", fmtStatDuration(g.ms)));
    const track = el("div", "ss-bar");
    const fill = el("div", "ss-bar-fill");
    fill.style.width = `${Math.max(2, Math.round((g.ms / (totalMs || 1)) * 100))}%`;
    track.append(fill);
    row.append(track);
    const avg = g.n ? fmtStatDuration(Math.round(g.ms / g.n)) : "—";
    row.append(el("span", "ss-agg-sub", tr("{p1} · 均 {p2}", { p1: statPct(g.ms, totalMs), p2: avg })));
    box.append(row);
  }
  return box;
}

function aggCard(title: string, right: string, body: HTMLElement): HTMLElement {
  const card = el("div", "ss-card");
  const head = el("div", "ss-card-title");
  head.append(el("span", "", title), el("span", "ss-card-right", right));
  card.append(head, body);
  return card;
}

function rail(view: SessionStatsView, onHandoff: () => void): HTMLElement {
  const side = el("aside", "ss-rail");
  side.append(
    aggCard(
      tr("按类型聚合"),
      tr("工具合计 {p1}", { p1: fmtStatDuration(view.toolMs) }),
      aggGroups(view.byTool, view.toolMs, tr("本范围没有工具调用")),
    ),
    aggCard(
      tr("bash 按程序"),
      tr("{p1} 次", { p1: String(view.bashProgs.reduce((n, g) => n + g.n, 0)) }),
      aggGroups(view.bashProgs, view.toolMs, tr("本范围没有 bash 调用")),
    ),
  );
  const cta = el("div", "ss-cta");
  const go = btn("ss-primary", tr("交给 agent 优化分析"));
  go.dataset.act = "ss-handoff";
  go.onclick = onHandoff;
  cta.append(go, el("div", "ss-cta-hint", tr("新开同工作区会话，把耗时摘要 + 转录路径预填进输入框，不自动发送")));
  side.append(cta);
  return side;
}

function mainColumn(view: SessionStatsView, state: ViewState, repaint: () => void): HTMLElement {
  const main = el("div", "ss-main");
  main.append(kpis(view));
  if (view.truncated) main.append(el("div", "ss-note", tr("会话文件过大：只统计了后半段（文件头部被截掉）")));
  const tools = el("div", "ss-tools");
  const filt = el("div", "ss-filt");
  for (const [id, label, n] of [
    ["all", tr("全部"), view.calls.length],
    ["failed", tr("失败"), view.failed.length],
    ["repeat", tr("重复"), view.repeated.length],
  ] as const) {
    const chip = btn(`ss-chip${state.filter === id ? " on" : ""}`, `${label} ${n}`);
    chip.dataset.ssFilter = id;
    chip.onclick = () => {
      state.filter = id;
      repaint();
    };
    filt.append(chip);
  }
  tools.append(filt, el("span", "ss-tools-note", tr("按单次耗时降序")));
  main.append(tools, callList(view, state.filter));
  const sec = el("div", "ss-sec");
  sec.append(
    el("span", "", tr("模型生成")),
    el(
      "span",
      "ss-sec-right",
      tr("{p1} 次 · {p2} · 按耗时降序", { p1: String(view.models.length), p2: fmtStatDuration(view.modelMs) }),
    ),
  );
  main.append(sec, modelRows(view));
  return main;
}

function paintContent(content: HTMLElement, state: ViewState, host: SessionStatsHost, repaint: () => void): void {
  content.textContent = "";
  if (state.loading) {
    content.append(el("div", "ss-loading", tr("正在统计…")));
    return;
  }
  if (state.error || !state.payload) {
    content.append(el("div", "ss-empty", state.error || tr("读不到会话统计")));
    return;
  }
  const view = computeSessionStatsView(state.payload, state.range);
  const layout = el("div", "ss-layout");
  const onHandoff = (): void => {
    const current = computeSessionStatsView(state.payload!, state.range);
    const prompt = buildSessionStatsPrompt(state.payload!, current, host.session?.name ?? "");
    host.newSessionWith(prompt, tr("耗时优化"));
  };
  layout.append(mainColumn(view, state, repaint), rail(view, onHandoff));
  content.append(layout);
}

/** 打开「会话时间统计」弹窗；数据取不到时显示空态，不打断会话。 */
export function openSessionStatsSheet(host: SessionStatsHost): void {
  const id = host.currentId;
  if (!id) return;
  host.closeSheet();
  host.sheetKind = "session-stats";

  const state: ViewState = { payload: null, loading: true, error: "", range: "all", filter: "all" };
  const back = el("div", "sheet-back");
  const sheet = el("div", "sheet settings-sheet session-stats-sheet");
  const head = el("div", "sheet-head");
  const title = el("div", "sheet-title", tr("会话时间统计"));
  const sub = el("div", "ss-sub");
  const cutoff = el("div", "ss-cutoff");
  cutoff.hidden = true;
  const actions = el("div", "sheet-actions");
  const seg = el("div", "ss-seg");
  const allBtn = btn("ss-seg-btn", tr("整条会话"));
  const recentBtn = btn("ss-seg-btn", tr("仅最近一轮"));
  allBtn.dataset.ssRange = "all";
  recentBtn.dataset.ssRange = "recent";
  seg.append(allBtn, recentBtn);
  const close = el("button", "btn ghost", tr("关闭"));
  close.onclick = () => host.closeSheet();
  actions.append(seg, close);
  head.append(title, sub, cutoff, actions);

  const body = el("div", "settings-body ss-body");
  const content = el("div", "ss-content");
  body.append(content);
  sheet.append(head, body);
  back.append(sheet);

  const paint = (): void => {
    allBtn.classList.toggle("on", state.range === "all");
    recentBtn.classList.toggle("on", state.range === "recent");
    seg.hidden = state.loading || !state.payload;
    const sessionName = host.session?.name.trim() ?? "";
    const name = sessionName.length ? sessionName : id.slice(0, 8);
    const view = state.payload ? computeSessionStatsView(state.payload, state.range) : null;
    sub.textContent = view
      ? tr("{p1} · {p2} 次工具调用 / {p3} 次模型请求", {
          p1: name,
          p2: String(view.calls.length),
          p3: String(view.models.length),
        })
      : name;
    const running = state.payload?.running === true;
    cutoff.hidden = !running;
    if (running && state.payload) {
      cutoff.textContent = tr("会话仍在进行 · 统计截至 {p1}", { p1: formatClock(state.payload.now) });
    }
    paintContent(content, state, host, paint);
  };

  seg.addEventListener("click", (ev) => {
    const target = ev.target instanceof Element ? ev.target.closest<HTMLElement>("[data-ss-range]") : null;
    if (!target) return;
    state.range = target.dataset.ssRange === "recent" ? "recent" : "all";
    state.filter = "all";
    paint();
  });

  attachWindowGeom("session-stats", { back, panel: sheet, min: [560, 420] });
  host.overlay(back, "window", { enter: "drawer" });
  host.setSheet(back);
  paint();

  void req<SessionStatsPayload>(`/api/session/stats?id=${encodeURIComponent(id)}`)
    .then((data) => {
      if (!back.isConnected) return;
      state.payload = data;
      state.loading = false;
      paint();
    })
    .catch(() => {
      if (!back.isConnected) return;
      state.loading = false;
      state.error = tr("读不到会话统计");
      paint();
    });
}
