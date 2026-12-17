/** 「监视」子页（三台 AI 服务器）：AI 模型 / 主机 / 最近请求 / 日志（易读翻译 + 控件）。 */
import { tr } from "./i18n/index.ts";
import { buildLogLines } from "./ssh-log.ts";
import type { SshMonitorServer } from "./ssh-types.ts";
import { esc, hhmmss, svg } from "./ssh-dom.ts";
import { ringHtml } from "./ssh-views.ts";

export interface SshLogViewState {
  raw: boolean;
  paused: boolean;
  folded: boolean;
  follow: boolean;
  /** 点「暂停」时那一刻的日志（暂停期间不随新快照变化）。 */
  pausedLogs?: [number, string][];
}

type Obj = Record<string, unknown>;

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

function fmtNum(n: number | null): string {
  if (n == null) return "—";
  return Math.abs(n) >= 1000
    ? Math.round(n).toLocaleString("en-US")
    : Math.abs(n) >= 100
      ? String(Math.round(n))
      : n.toFixed(1);
}

function fmtSec(n: number | null): string {
  if (n == null) return "—";
  return Math.abs(n) >= 10 ? String(Math.round(n)) : n.toFixed(1);
}

function fmtPctRatio(r: number | null): string {
  return r == null ? "—" : `${(r * 100).toFixed(1)}%`;
}

function fmtB(bytes: number | null, d = 1): string {
  if (bytes == null) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = bytes;
  let i = 0;
  while (Math.abs(v) >= 1024 && i < 4) {
    v /= 1024;
    i += 1;
  }
  return `${v.toFixed(i ? d : 0)} ${units[i]}`;
}

function fmtDur(sec: number | null): string {
  if (sec == null) return "—";
  const s = Math.max(0, Math.round(sec));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d) return `${d}${tr("天")}${h}${tr("时")}`;
  if (h) return `${h}${tr("时")}${m}${tr("分")}`;
  if (m) return `${m}${tr("分")}${s % 60}${tr("秒")}`;
  return `${s}${tr("秒")}`;
}

function fmtCtx(n: number | null): string {
  if (n == null) return "—";
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function gbOf(bytes: number | null): number {
  return (bytes ?? 0) / 1024 ** 3;
}

function fmtRate(bytes: number | null): string {
  if (bytes == null) return "—";
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB/s`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB/s`;
  return `${Math.round(bytes)} B/s`;
}

function fmtUptime(sec: number | null): string {
  if (sec == null) return "—";
  return `${Math.floor(sec / 86400)} ${tr("天")} ${Math.floor((sec % 86400) / 3600)} ${tr("时")}`;
}

function phaseLabel(phase: string): string {
  if (phase === "prefill") return tr("读取提示词中");
  if (phase === "decode") return tr("生成中");
  if (phase === "idle") return tr("空闲");
  return phase;
}

function modelState(md: Obj, running: number): { label: string; cls: string } {
  if (md.ok === false) return { label: tr("API 不可用"), cls: "bad" };
  if (md.ready === false) return { label: tr("未就绪"), cls: "" };
  const phase = str(md.phase) || (running > 0 ? "decode" : "idle");
  return { label: phaseLabel(phase), cls: running > 0 || phase !== "idle" ? "ok" : "" };
}

function modelMeta(md: Obj): string {
  const p = (md.proc ?? {}) as Obj;
  const started = num(md.started);
  const up = started != null ? Date.now() / 1000 - started : null;
  const cpu = num(p.cpu);
  const rss = num(p.rss);
  return [
    up != null ? tr("服务已运行 {p1}", { p1: fmtDur(up) }) : "",
    rss ? tr("进程内存 {p1}", { p1: fmtB(rss) }) : "",
    cpu != null ? tr("CPU {p1}%", { p1: String(cpu) }) : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

function modelKv(md: Obj): string {
  const args = (md.args ?? {}) as Obj;
  const extra = (md.extra ?? {}) as Obj;
  const kv = str(args["kv-dtype"]) || str(extra.kv);
  return kv;
}

function modelHead(md: Obj, running: number): string {
  const chips = [
    `<span class="ssh-chip accent"><b>${esc(str(md.id) || "—")}</b></span>`,
    `<span class="ssh-chip">${esc(str(md.engine) || str(md.kind) || "—")}</span>`,
  ];
  if (str(md.spec)) chips.push(`<span class="ssh-chip">${esc(tr("投机"))} ${esc(str(md.spec))}</span>`);
  if (str(md.file)) chips.push(`<span class="ssh-chip">${esc(str(md.file))}</span>`);
  if (modelKv(md)) chips.push(`<span class="ssh-chip">KV ${esc(modelKv(md))}</span>`);
  chips.push(`<span class="ssh-chip">${esc(tr("上下文"))} ${esc(fmtCtx(num(md.ctx_max)))}</span>`);
  const st = modelState(md, running);
  const meta = md.ok === false && str(md.err) ? tr("API 不可用：{p1}", { p1: str(md.err) }) : modelMeta(md);
  return `<div class="ssh-card-head ssh-model-head">
    <div class="ssh-card-title"><span class="ssh-ci">${svg("monitor", 14)}</span>${esc(tr("AI 模型"))}</div>
    ${chips.join("")}
    ${meta ? `<span class="ssh-card-note ssh-model-meta">${esc(meta)}</span>` : ""}
    <span class="ssh-tag ${st.cls}">${esc(st.label)}</span>
  </div>`;
}

function kpiGrid(md: Obj, running: number): string {
  const items: [string, string, string][] = [
    [tr("生成速度"), fmtNum(num(md.decode_tps)), "tok/s"],
    [tr("预填充速度"), fmtNum(num(md.prefill_tps)), "tok/s"],
    [tr("并发"), `${running}/${num(md.max_conc) ?? "—"}`, tr("运行 / 上限")],
    [tr("排队"), String(num(md.waiting) ?? 0), tr("个请求")],
    [tr("首字延迟 TTFT"), fmtSec(num(md.ttft_avg)), "s"],
    [tr("平均耗时"), fmtSec(num(md.dur_avg)), "s"],
    [tr("解码接受率"), fmtPctRatio(num(md.accept)), ""],
    [tr("前缀缓存复用"), fmtPctRatio(num(md.cache_rate)), ""],
  ];
  return `<div class="ssh-kpi-grid">${items
    .map(
      ([k, v, u]) =>
        `<div class="ssh-kpi"><div class="ssh-kk">${esc(k)}</div><div class="ssh-kv">${esc(v)}${u ? `<small>${esc(u)}</small>` : ""}</div></div>`,
    )
    .join("")}</div>`;
}

function poolsHtml(md: Obj): string {
  const pools = Array.isArray(md.pools) ? (md.pools as Obj[]) : [];
  if (!pools.length) return "";
  const items = pools
    .map((p) => {
      const used = num(p.used);
      const total = num(p.total);
      const known = used != null && total != null && total > 0;
      const pct = known ? Math.min(100, (used / total) * 100) : 100;
      const right = known
        ? `${gbOf(used).toFixed(1)} / ${gbOf(total).toFixed(1)} GB · ${Math.round(pct)}%`
        : `${str(p.note)} · ${gbOf(total).toFixed(0)} GB`;
      return `<div class="ssh-pool"><div class="ssh-pl"><b>${esc(str(p.name))}</b><span>${esc(right)}</span></div><div class="ssh-pbar"><i style="width:${pct}%"></i></div></div>`;
    })
    .join("");
  return `<div class="ssh-pools">${items}</div>`;
}

function miniCharts(md: Obj, hist: SshMonitorServer["hist"]): string {
  const lastDec =
    [...hist]
      .reverse()
      .map((x) => x.dec)
      .find((v) => v != null && v > 0) ?? num(md.decode_tps);
  const lastPre =
    [...hist]
      .reverse()
      .map((x) => x.pre)
      .find((v) => v != null && v > 0) ?? num(md.prefill_tps);
  return `<div class="ssh-mini-charts">
    <div class="ssh-mini-chart"><div class="ssh-mc-head"><b>${svg("terminal", 12)} ${esc(tr("生成 tok/s"))}</b><span>${esc(fmtNum(lastDec))} tok/s</span></div><canvas data-chart="dec"></canvas></div>
    <div class="ssh-mini-chart"><div class="ssh-mc-head"><b>${svg("chevron", 12)} ${esc(tr("预填充 tok/s"))}</b><span>${esc(fmtNum(lastPre))} tok/s</span></div><canvas data-chart="pre"></canvas></div>
  </div>`;
}

function modelCard(ms: SshMonitorServer): string {
  const md = (ms.model ?? {}) as Obj;
  const running = num(md.running) ?? 0;
  if (!ms.model || Object.keys(md).length === 0) {
    return `<section class="ssh-card"><div class="ssh-card-head"><div class="ssh-card-title"><span class="ssh-ci">${svg("monitor", 14)}</span>${esc(tr("AI 模型"))}</div><span class="ssh-card-note">${esc(tr("未配置模型"))}</span></div></section>`;
  }
  return `<section class="ssh-card">
    ${modelHead(md, running)}
    ${kpiGrid(md, running)}
    ${poolsHtml(md)}
    ${miniCharts(md, ms.hist)}
  </section>`;
}

function shortGpuName(gpu: Obj): string {
  return str(gpu.name).replace(/^NVIDIA\s+(GeForce\s+)?/i, "");
}

function gpuSpec(gpus: Obj[]): string {
  return gpus.length ? `${gpus.length}× ${shortGpuName(gpus[0])}` : "—";
}

function vramSpec(gpus: Obj[]): string {
  const gb = gpus.length ? Math.round((num(gpus[0].memT) ?? 0) / 1024) : 0;
  return gb ? `${gb} GB` : "—";
}

function coreSpec(st: Obj): string {
  const mhz = num(st.mhz_max);
  const base = `${num(st.cores) ?? "—"} ${tr("核")} / ${num(st.threads) ?? "—"} ${tr("线程")}`;
  return mhz ? `${base} · ${(mhz / 1000).toFixed(1)} GHz` : base;
}

function memSpec(sy: Obj): string {
  const t = num(sy.memT);
  return t ? `${gbOf(t).toFixed(0)} GB` : "—";
}

function diskSpec(sy: Obj): string {
  const disk0 = Array.isArray(sy.disks) ? (sy.disks as Obj[])[0] : null;
  return disk0 ? `${gbOf(num(disk0.used)).toFixed(0)} GB / ${gbOf(num(disk0.total)).toFixed(0)} GB` : "—";
}

function specsOf(st: Obj, sy: Obj, gpus: Obj[]): [string, string][] {
  return [
    [tr("处理器"), str(st.cpu) || "—"],
    [tr("核心 / 线程"), coreSpec(st)],
    [tr("内存"), memSpec(sy)],
    [tr("显卡"), gpuSpec(gpus)],
    [tr("显存"), vramSpec(gpus)],
    [tr("驱动 / CUDA"), `${str(st.driver) || "—"} / ${str(st.cuda) || "—"}`],
    [tr("系统"), str(st.os) || "—"],
    [tr("内核"), str(st.kernel) || "—"],
    [tr("磁盘"), diskSpec(sy)],
  ];
}

function gaugesHtml(sy: Obj, gpus: Obj[]): string {
  const memT = num(sy.memT);
  const memA = num(sy.memA);
  const memPct = memT && memA != null ? (1 - memA / memT) * 100 : 0;
  const loads = Array.isArray(sy.load) ? (sy.load as unknown[]) : [];
  const out: string[] = [];
  out.push(ringHtml(num(sy.cpu) ?? 0, "CPU", `${tr("负载")} ${(num(loads[0]) ?? 0).toFixed(2)}`));
  out.push(
    ringHtml(memPct, tr("内存"), `${gbOf((memT ?? 0) - (memA ?? 0)).toFixed(1)} GB / ${gbOf(memT).toFixed(0)} GB`),
  );
  gpus.forEach((g, i) =>
    out.push(
      ringHtml(num(g.util) ?? 0, gpus.length > 1 ? `GPU${i} ${tr("负载")}` : tr("GPU 负载"), `${num(g.temp) ?? "—"}°C`),
    ),
  );
  const vramPct = gpus.length
    ? gpus.reduce((a, g) => a + (num(g.memT) ? ((num(g.memU) ?? 0) / (num(g.memT) ?? 1)) * 100 : 0), 0) / gpus.length
    : 0;
  const vramSub =
    gpus.length > 1
      ? gpus.map((g) => ((num(g.memU) ?? 0) / 1024).toFixed(1)).join(" / ") + " GB"
      : gpus.length
        ? `${((num(gpus[0].memU) ?? 0) / 1024).toFixed(1)} GB / ${((num(gpus[0].memT) ?? 0) / 1024).toFixed(0)} GB`
        : "—";
  out.push(ringHtml(vramPct, gpus.length > 1 ? tr("显存（平均）") : tr("GPU 显存"), vramSub));
  return `<div class="ssh-gauges">${out.join("")}</div>`;
}

function gpuLines(gpus: Obj[]): string {
  if (!gpus.length) return "";
  return `<div class="ssh-gpu-lines">${gpus
    .map(
      (g, i) =>
        `<div class="ssh-gpu-line"><b>GPU${i}</b><span class="ssh-nm">${esc(str(g.name))}</span><span>${esc(tr("功耗"))} ${Math.round(num(g.pow) ?? 0)} / ${num(g.powL) ?? 0} W</span><span>${esc(tr("风扇"))} ${num(g.fan) ?? 0}%</span><span>${esc(tr("核心"))} ${num(g.clk) ?? 0} MHz</span><span>${esc(tr("温度"))} ${num(g.temp) ?? 0}°C</span></div>`,
    )
    .join("")}</div>`;
}

function hostCard(ms: SshMonitorServer): string {
  const st = (ms.sys_static ?? {}) as Obj;
  const sy = (ms.sys ?? {}) as Obj;
  const gpus = Array.isArray(ms.gpus) ? (ms.gpus as Obj[]) : [];
  const specs = specsOf(st, sy, gpus)
    .map(
      ([k, v]) =>
        `<div class="ssh-spec"><div class="ssh-sk">${esc(k)}</div><div class="ssh-sv" title="${esc(v)}">${esc(v)}</div></div>`,
    )
    .join("");
  const loads = Array.isArray(sy.load) ? (sy.load as unknown[]).map((x) => (num(x) ?? 0).toFixed(2)).join(" / ") : "—";
  const swapUsed = gbOf((num(sy.swapT) ?? 0) - (num(sy.swapF) ?? 0));
  const swapTotal = gbOf(num(sy.swapT));
  return `<section class="ssh-card">
    <div class="ssh-card-head"><div class="ssh-card-title"><span class="ssh-ci">${svg("laptop", 14)}</span>${esc(tr("主机"))}</div>
      <span class="ssh-card-note">${esc(str(st.host) || ms.host)} · ${esc(tr("已运行"))} ${esc(fmtUptime(num(sy.uptime)))}</span></div>
    <div class="ssh-spec-grid">${specs}</div>
    ${gaugesHtml(sy, gpus)}
    ${gpuLines(gpus)}
    <div class="ssh-sys-mini">
      <span>${esc(tr("负荷"))} <b>${esc(loads)}</b></span>
      <span>Swap <b>${swapUsed.toFixed(1)} GB / ${swapTotal.toFixed(0)} GB</b></span>
      <span>${esc(tr("网络"))} <b>↑ ${esc(fmtRate(num(sy.tx)))} · ↓ ${esc(fmtRate(num(sy.rx)))}</b></span>
    </div>
    <div class="ssh-hist-card"><div class="ssh-hist-head">
      <div class="ssh-legend"><span>CPU</span><span>${esc(tr("内存"))}</span><span>GPU</span><span>${esc(tr("显存"))}</span></div>
      <span class="ssh-card-note">${esc(tr("最近 15 分钟"))}</span>
    </div><canvas data-chart="hist"></canvas></div>
  </section>`;
}

function recentCard(ms: SshMonitorServer): string {
  const md = (ms.model ?? {}) as Obj;
  const recent = Array.isArray(md.recent) ? (md.recent as Obj[]).slice(0, 6) : [];
  const rows = recent
    .map((r) => {
      const ts = str(r.ts).slice(11, 19);
      const ttft = num(r.ttft_ms);
      const total = num(r.total_ms);
      const fmtMs = (v: number | null): string =>
        v == null ? "—" : v >= 1000 ? `${(v / 1000).toFixed(1)} s` : `${Math.round(v)} ms`;
      return `<tr><td class="ssh-dim">${esc(ts)}</td><td>${Math.round(num(r.prompt) ?? 0).toLocaleString("en-US")} → ${Math.round(num(r.output) ?? 0).toLocaleString("en-US")}</td><td class="ssh-dim">${num(r.cache_pct) == null ? "—" : `${num(r.cache_pct)}%`}</td><td class="ssh-dim">${esc(fmtMs(ttft))}</td><td class="ssh-dim">${esc(fmtMs(total))}</td><td>${esc(fmtNum(num(r.decode_tps)))}</td></tr>`;
    })
    .join("");
  return `<section class="ssh-card ssh-list-card">
    <div class="ssh-card-head"><div class="ssh-card-title"><span class="ssh-ci">${svg("table", 14)}</span>${esc(tr("最近请求"))}</div><span class="ssh-chip">${esc(tr("最新 {p1} 条", { p1: recent.length }))}</span></div>
    <div class="ssh-req-scroll"><table class="ssh-table"><thead><tr><th>${esc(tr("时间"))}</th><th>${esc(tr("输入 → 输出"))}</th><th>${esc(tr("缓存"))}</th><th>${esc(tr("首字"))}</th><th>${esc(tr("总耗时"))}</th><th>${esc(tr("生成 tok/s"))}</th></tr></thead><tbody>${rows}</tbody></table></div>
  </section>`;
}

const LOG_CLS: Record<string, string> = { ok: "ok", go: "go", warn: "warn", err: "err", dim: "dim", "": "plain" };

function logLines(ms: SshMonitorServer, view: SshLogViewState): string {
  const entries = view.paused && view.pausedLogs ? view.pausedLogs : ms.logs;
  const lines = buildLogLines(entries);
  return lines
    .map((x) => {
      const cls = view.raw
        ? x.h.cls === "err" || x.h.cls === "warn"
          ? x.h.cls
          : "plain"
        : (LOG_CLS[x.h.cls] ?? "plain");
      const text = view.raw ? esc(x.raw) : esc(x.h.txt);
      return `<div class="ssh-ln ${cls}" title="${view.raw ? "" : esc(x.raw)}"><span class="ssh-t">${esc(hhmmss(x.t))}</span>${text}</div>`;
    })
    .join("");
}

function logCard(ms: SshMonitorServer, view: SshLogViewState): string {
  const cls = ["ssh-card", "ssh-list-card", view.folded ? "folded" : ""].join(" ");
  return `<section class="${cls}">
    <div class="ssh-card-head"><div class="ssh-card-title"><span class="ssh-ci">${svg("fileText", 14)}</span>${esc(tr("日志"))}</div>
      <div class="ssh-log-actions">
        <button class="ssh-log-btn" data-log-raw>${esc(view.raw ? tr("看易读") : tr("看原文"))}</button>
        <button class="ssh-log-btn" data-log-pause>${esc(view.paused ? tr("继续") : tr("暂停"))}</button>
        <button class="ssh-log-btn" data-log-fold>${esc(view.folded ? tr("展开") : tr("折叠"))}</button>
        <label class="ssh-log-follow"><input type="checkbox" data-field="logFollow" ${view.follow ? "checked" : ""}/>${esc(tr("自动滚动"))}</label>
      </div>
    </div>
    <div class="ssh-log-terminal ${view.paused ? "off" : ""}">${logLines(ms, view)}</div>
  </section>`;
}

export function monitorPageHtml(ms: SshMonitorServer | null, view: SshLogViewState): string {
  if (!ms || ms.status === "init" || ms.status === "connecting") {
    return `<div class="ssh-monitor-page"><div class="ssh-card ssh-loading">${svg("monitor", 16)} ${esc(tr("正在连接监视…"))}</div></div>`;
  }
  if (ms.status === "down") {
    return `<div class="ssh-monitor-page"><div class="ssh-card ssh-error-card">${svg("alert", 16)}<span>${esc(tr("监视断开："))} ${esc(ms.err || tr("连接结束"))} (${esc(tr("自动重连中…"))})</span></div></div>`;
  }
  return `<div class="ssh-monitor-page">
    ${modelCard(ms)}
    ${hostCard(ms)}
    <div class="ssh-mon-row">${recentCard(ms)}${logCard(ms, view)}</div>
  </div>`;
}
