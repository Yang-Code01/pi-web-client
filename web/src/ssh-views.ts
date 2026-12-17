/** SSH 对话框的 HTML 片段（纯字符串；渲染后由 dialog 调 hydrateIcons 换成 SVG）。 */
import { tr } from "./i18n/index.ts";
import type {
  SshActivityEntry,
  SshCustomCommand,
  SshDashboard,
  SshDashboardDisk,
  SshDashboardMem,
  SshExecResult,
  SshFileEntry,
  SshProc,
  SshServerView,
} from "./ssh-types.ts";
import { esc, svg } from "./ssh-dom.ts";

export interface SshOutState extends SshExecResult {
  at: number;
}

export interface SshFileState {
  path: string;
  entries: SshFileEntry[];
  loading: boolean;
  error: string;
}

export interface SshEditorState {
  path: string;
  content: string;
  mtime: number;
  dirty: boolean;
  conflict: { mtime: number } | null;
  busy: boolean;
}

export interface SshAddForm {
  id?: string;
  name: string;
  host: string;
  user: string;
  port: string;
  os: string;
  auth: string;
  keyPath: string;
  password: string;
  sudoPassword: string;
}

export interface SshCommandForm {
  id?: string;
  label: string;
  cmd: string;
  confirm: boolean;
}

export const EMPTY_SERVER_FORM: SshAddForm = {
  name: "",
  host: "",
  user: "",
  port: "22",
  os: "auto",
  auth: "password",
  keyPath: "",
  password: "",
  sudoPassword: "",
};

export const EMPTY_COMMAND_FORM: SshCommandForm = { label: "", cmd: "", confirm: true };

/** 编辑服务器时把已有视图填进表单（密码字段留空 = 不修改）。 */
export function serverFormFrom(srv: SshServerView): SshAddForm {
  return {
    id: srv.id,
    name: srv.name,
    host: srv.host,
    user: srv.user,
    port: String(srv.port),
    os: srv.os,
    auth: srv.auth,
    keyPath: srv.keyPath,
    password: "",
    sudoPassword: "",
  };
}

/** 这台服务器当前的子页：没选过时 AI 服务器默认「监视」，其余默认「常用动作」。 */
export function resolveSub(srv: SshServerView, chosen: string | undefined): string {
  if (chosen === "monitor" && !srv.monitor) return "actions";
  return chosen ?? (srv.monitor ? "monitor" : "actions");
}

const osLabel = (srv: SshServerView): string =>
  srv.os === "windows" ? "Windows" : srv.os === "auto" ? tr("自动探测") : "Linux";

/** SSH 对话框顶栏（全屏 / 关闭交通灯）。 */
export function dialogHeaderHtml(fullscreen: boolean): string {
  const fullIc = fullscreen ? "collapse" : "expand";
  const fullTitle = fullscreen ? tr("退出全屏") : tr("全屏");
  return `<header class="ssh-head">
    <div class="ssh-title"><span class="ssh-ico" data-ico="ssh" data-ico-size="16"></span><span>SSH</span><span class="ssh-subtitle">${esc(tr("远程服务器"))}</span></div>
    <div class="ssh-head-dots"><button class="ssh-wdot full" data-act="fullscreen" title="${esc(fullTitle)}" aria-label="${esc(fullTitle)}"><span class="ssh-ico" data-ico="${fullIc}" data-ico-size="11"></span></button><button class="ssh-wdot close" data-act="close" title="${esc(tr("关闭"))}" aria-label="${esc(tr("关闭"))}"><span class="ssh-ico" data-ico="close" data-ico-size="11"></span></button></div>
  </header>`;
}

export function sidebarHtml(servers: SshServerView[], activeId: string, filter: string): string {
  const row = (s: SshServerView): string => {
    const sub = s.monitor ? `${s.user} · ${s.kind ?? ""}` : `${s.user}@${s.host}`;
    const search = `${s.name} ${s.label} ${s.user} ${s.host} ${s.kind ?? ""}`.toLowerCase();
    return `<div class="ssh-srv ${s.monitor ? "ai" : ""} ${s.id === activeId ? "on" : ""}" data-server="${esc(s.id)}" data-kind="srv" data-search="${esc(search)}" title="${esc(`${s.user}@${s.host}:${s.port}`)}">
      <span class="ssh-srv-ic">${svg(s.monitor ? "monitor" : "laptop", 15)}</span>
      <span class="ssh-srv-txt"><span class="ssh-srv-name">${esc(s.name)}</span><span class="ssh-srv-sub">${esc(sub)}</span></span>
      <span class="ssh-dot ${s.monitor ? "on" : ""}"></span>
    </div>`;
  };
  const ai = servers.filter((s) => s.monitor);
  const other = servers.filter((s) => !s.monitor);
  return `<div class="ssh-search">${svg("search", 14)}<input data-field="serverFilter" placeholder="${esc(tr("搜索服务器"))}" value="${esc(filter)}" /></div>
    <div class="ssh-srv-list">
      <div class="ssh-group-label">${esc(tr("AI 服务器"))}<span>${ai.length}</span></div>
      ${ai.map(row).join("")}
      <div class="ssh-group-label">${esc(tr("其他服务器"))}<span>${other.length}</span></div>
      ${other.map(row).join("")}
    </div>
    <button class="ssh-add-btn" data-act="add-server">${svg("plus", 14)} ${esc(tr("添加服务器"))}</button>`;
}

export function tabsHtml(tabs: string[], servers: SshServerView[], activeId: string): string {
  const byId = new Map(servers.map((s) => [s.id, s]));
  const items = tabs
    .map((id) => {
      const s = byId.get(id);
      if (!s) return "";
      return `<div class="ssh-tab ${s.monitor ? "ai" : ""} ${id === activeId ? "on" : ""}" data-tab="${esc(id)}">
        <span class="ssh-tab-dot"></span><span>${esc(s.name)}</span>
        <button class="ssh-tab-x" data-close-tab="${esc(id)}" title="${esc(tr("关闭标签"))}">${svg("close", 10)}</button>
      </div>`;
    })
    .join("");
  return `<div class="ssh-tabs">${items}</div>`;
}

export function heroHtml(srv: SshServerView): string {
  const pills: string[] = [];
  if (srv.label) pills.push(`<span class="ssh-tag">${esc(srv.label)}</span>`);
  pills.push(`<span class="ssh-tag">${svg("laptop", 13)} ${esc(osLabel(srv))}</span>`);
  const auth = srv.auth === "key" ? tr("密钥文件") : srv.hasPassword ? tr("密码已保存") : tr("未保存密码");
  pills.push(`<span class="ssh-tag">${svg("lock", 13)} ${esc(auth)}</span>`);
  if (srv.monitor)
    pills.push(`<span class="ssh-tag ok"><span class="ssh-live"></span>${esc(tr("监视中 · 5 秒"))}</span>`);
  return `<div class="ssh-hero">
    <div class="ssh-hero-main"><h2>${esc(srv.name)} <span class="ssh-addr">${esc(srv.user)}@${esc(srv.host)}:${srv.port}</span>${srv.monitor ? "" : `<button class="ssh-icon-btn ssh-edit-srv" data-act="edit-server" title="${esc(tr("编辑服务器"))}">${svg("pencil", 13)}</button>`}</h2></div>
    <div class="ssh-pills">${pills.join("")}</div>
  </div>`;
}

export function subbarHtml(srv: SshServerView, sub: string): string {
  const button = (id: string, ic: "terminal" | "folder" | "monitor", label: string): string =>
    `<button class="${sub === id ? "on" : ""}" data-sub="${id}">${svg(ic, 14)} ${esc(label)}</button>`;
  const note =
    sub === "monitor"
      ? tr("每 5 秒刷新 · 最近 15 分钟历史")
      : sub === "files"
        ? tr("点文本文件可在线编辑，保存时自动检测冲突")
        : tr("主机仪表盘 · 点「看命令」查看原始输出");
  return `<div class="ssh-subbar">
    <div class="ssh-seg">
      ${button("actions", "terminal", tr("常用动作"))}
      ${button("files", "folder", tr("文件"))}
      ${srv.monitor ? button("monitor", "monitor", tr("监视")) : ""}
    </div>
    <div class="ssh-subbar-note">${esc(note)}</div>
  </div>`;
}

export function ringHtml(pct: number, label: string, sub: string): string {
  const p = Math.max(0, Math.min(100, Number.isFinite(pct) ? pct : 0));
  const cls = p >= 90 ? "danger" : p >= 70 ? "warn" : "ok";
  return `<div class="ssh-gauge">
    <div class="ssh-gauge-ring">
      <svg viewBox="0 0 80 80" aria-hidden="true"><circle class="ssh-ring-track" cx="40" cy="40" r="32"/><circle class="ssh-ring-fill ${cls}" cx="40" cy="40" r="32" pathLength="100" stroke-dasharray="100" stroke-dashoffset="${100 - p}"/></svg>
      <span class="ssh-gauge-val">${Math.round(p)}%</span>
    </div>
    <div class="ssh-gauge-label">${esc(label)}</div>
    <div class="ssh-gauge-sub">${esc(sub)}</div>
  </div>`;
}

function cardHead(iconName: Parameters<typeof svg>[0], title: string, id: string, updated: string): string {
  return `<div class="ssh-card-head">
    <div class="ssh-card-title"><span class="ssh-ci">${svg(iconName, 14)}</span>${esc(title)}</div>
    <div class="ssh-card-tools"><span class="ssh-updated">${esc(tr("更新于 {p1}", { p1: updated }))}</span><button class="ssh-link-btn" data-dash-refresh="${id}">${esc(tr("重新取数"))}</button><button class="ssh-link-btn" data-show-out="${id}">${esc(tr("看命令"))}</button></div>
  </div>`;
}

function overviewCard(d: SshDashboard, updated: string): string {
  const specs: [string, string][] = [
    [tr("主机名"), d.overview.host],
    [tr("操作系统"), d.overview.os],
    [tr("内核版本"), d.overview.kernel],
    [tr("运行时间"), d.overview.uptime],
  ];
  const cells = specs
    .map(
      ([k, v]) =>
        `<div class="ssh-spec"><div class="ssh-sk">${esc(k)}</div><div class="ssh-sv" title="${esc(v)}">${esc(v)}</div></div>`,
    )
    .join("");
  return `<section class="ssh-card ssh-span2">${cardHead("laptop", tr("系统概况"), "sys", updated)}<div class="ssh-spec-grid">${cells}</div></section>`;
}

function diskCard(disks: SshDashboardDisk[], updated: string): string {
  const rows = disks.length
    ? disks
        .map(
          (x) =>
            `<div class="ssh-disk-row"><div class="ssh-dtop"><b>${esc(x.mount)}</b><span>${x.usedGb.toFixed(1)} / ${Math.round(x.totalGb)} GB · ${Math.round(x.pct)}%</span></div><div class="ssh-pbar"><i style="width:${Math.max(2, Math.min(100, x.pct))}%"></i></div></div>`,
        )
        .join("")
    : `<div class="ssh-empty">${esc(tr("没有磁盘信息"))}</div>`;
  return `<section class="ssh-card">${cardHead("table", tr("磁盘空间"), "disk", updated)}<div class="ssh-disk-list">${rows}</div></section>`;
}

function memCard(mem: SshDashboardMem, updated: string): string {
  const memPct = mem.totalGb ? (mem.usedGb / mem.totalGb) * 100 : 0;
  const swapPct = mem.swapTotalGb ? (mem.swapUsedGb / mem.swapTotalGb) * 100 : 0;
  return `<section class="ssh-card">${cardHead("monitor", tr("内存"), "mem", updated)}<div class="ssh-gauges">
    ${ringHtml(memPct, tr("内存"), `${mem.usedGb.toFixed(1)} GB / ${mem.totalGb.toFixed(0)} GB`)}
    ${ringHtml(swapPct, "Swap", `${mem.swapUsedGb.toFixed(1)} GB / ${mem.swapTotalGb.toFixed(0)} GB`)}
  </div></section>`;
}

function procCard(procs: SshProc[], updated: string): string {
  const rows = procs
    .map(
      (p) =>
        `<tr><td>${esc(p.user)}</td><td class="ssh-mono">${p.pid}</td><td class="ssh-mono">${p.cpu.toFixed(1)}%</td><td class="ssh-mono">${p.mem.toFixed(1)}%</td><td class="ssh-mono ssh-ellipsis" title="${esc(p.cmd)}">${esc(p.cmd)}</td></tr>`,
    )
    .join("");
  return `<section class="ssh-card">${cardHead("terminal", tr("进程 TOP"), "proc", updated)}<table class="ssh-table"><thead><tr><th>${esc(tr("用户"))}</th><th>PID</th><th>CPU</th><th>${esc(tr("内存"))}</th><th>${esc(tr("命令"))}</th></tr></thead><tbody>${rows}</tbody></table></section>`;
}

function serviceCard(d: SshDashboard, updated: string): string {
  const rows = d.services.length
    ? d.services
        .map(
          (s) =>
            `<div class="ssh-svc-row"><span class="ssh-dot on"></span><span class="ssh-sname">${esc(s.name)}</span><span class="ssh-sdesc">${esc(s.desc)}</span></div>`,
        )
        .join("")
    : `<div class="ssh-empty">${esc(tr("没有服务信息"))}</div>`;
  return `<section class="ssh-card">${cardHead("shield", tr("服务状态"), "svc", updated)}<div class="ssh-svc-list">${rows}</div></section>`;
}

function portCard(d: SshDashboard, updated: string): string {
  const rows = d.ports.length
    ? d.ports
        .map(
          (p) =>
            `<div class="ssh-port-row"><span class="ssh-proto">${esc(p.proto)}</span><span class="ssh-mono">${esc(p.addr)}</span><span class="ssh-pproc">${esc(p.proc)}</span></div>`,
        )
        .join("")
    : `<div class="ssh-empty">${esc(tr("没有端口信息"))}</div>`;
  return `<section class="ssh-card">${cardHead("box", tr("端口监听"), "port", updated)}<div class="ssh-port-list">${rows}</div></section>`;
}

const DASH_CLS: Record<string, string> = { error: "ssh-le", warn: "ssh-lw", info: "ssh-li" };

function logCard(d: SshDashboard, updated: string): string {
  const rows = d.logs.length
    ? d.logs
        .map(
          (l) =>
            `<div class="ssh-ln ${DASH_CLS[l.level] ?? "ssh-li"}"><span class="ssh-lt">${esc(l.t)}</span>${esc(l.text)}</div>`,
        )
        .join("")
    : `<div class="ssh-empty">${esc(tr("没有日志"))}</div>`;
  return `<section class="ssh-card">${cardHead("fileText", tr("最近日志"), "log", updated)}<div class="ssh-dash-log">${rows}</div></section>`;
}

function activityCard(entries: SshActivityEntry[], updated: string): string {
  if (!entries.length) return "";
  const rows = entries
    .slice(-8)
    .reverse()
    .map(
      (e) =>
        `<div class="ssh-act-row"><span class="ssh-dot ${e.ok ? "on" : "bad"}"></span><span class="ssh-mono">${esc(new Date(e.at).toTimeString().slice(0, 8))}</span><span>${esc(e.tool)}</span><span class="ssh-sdesc" title="${esc(e.detail)}">${esc(e.detail)}</span></div>`,
    )
    .join("");
  return `<section class="ssh-card ssh-span2"><div class="ssh-card-head"><div class="ssh-card-title"><span class="ssh-ci">${svg("robot", 14)}</span>${esc(tr("AI 操作记录"))}</div><div class="ssh-card-tools"><span class="ssh-updated">${esc(tr("更新于 {p1}", { p1: updated }))}</span></div></div><div class="ssh-svc-list">${rows}</div></section>`;
}

function outConsole(out: SshOutState | null): string {
  if (!out) return "";
  return `<div class="ssh-out-card">
    <div class="ssh-out-head">
      <span class="ssh-out-dots"><i></i><i></i><i></i></span>
      <span class="ssh-out-title">${esc(out.label)}</span>
      <code>$ ${esc(out.cmd)}</code>
      <button class="ssh-icon-btn ssh-out-copy" data-act="out-copy" title="${esc(tr("复制输出"))}">${svg("layers", 14)}</button>
      <button class="ssh-icon-btn" data-act="out-close" title="${esc(tr("关闭"))}">${svg("close", 14)}</button>
    </div>
    <div class="ssh-out-body"><pre>${esc(out.output)}${out.exitCode ? `\n\n[exit ${out.exitCode}]` : ""}</pre></div>
  </div>`;
}

function customCard(commands: SshCustomCommand[]): string {
  const tiles = commands
    .map(
      (c) =>
        `<div class="ssh-act-tile-wrap"><button class="ssh-act-tile" data-run-cmd="${esc(c.id)}"><span class="ssh-tile-ic">${svg("terminal", 15)}</span><span class="ssh-tile-txt"><span class="ssh-tile-name">${esc(c.label)}${c.confirm ? ` <span class="ssh-warn-tag">${esc(tr("需确认"))}</span>` : ""}</span><span class="ssh-tile-desc" title="${esc(c.cmd)}">${esc(c.cmd)}</span></span></button><button class="ssh-icon-btn ssh-tile-edit" data-cmd-edit="${esc(c.id)}" title="${esc(tr("编辑命令"))}">${svg("pencil", 13)}</button></div>`,
    )
    .join("");
  return `<section class="ssh-card ssh-span2">
    <div class="ssh-card-head"><div class="ssh-card-title"><span class="ssh-ci">${svg("terminal", 14)}</span>${esc(tr("自定义命令"))}</div><div class="ssh-card-tools"><span class="ssh-updated">${esc(tr("点一下执行，结果显示在下方"))}</span><button class="ssh-link-btn" data-cmd-add>${esc(tr("添加命令"))}</button></div></div>
    <div class="ssh-act-tiles">${tiles}${commands.length ? "" : `<div class="ssh-empty">${esc(tr("还没有自定义命令，点「添加命令」加一条"))}</div>`}</div>
  </section>`;
}

export interface DashboardViewOpts {
  dash: SshDashboard | null;
  loading: boolean;
  error: string;
  updatedAt: number;
  out: SshOutState | null;
  activity: SshActivityEntry[];
  commands: SshCustomCommand[];
}

export function dashboardHtml(opts: DashboardViewOpts): string {
  const updated = opts.updatedAt ? new Date(opts.updatedAt).toTimeString().slice(0, 8) : tr("刚刚");
  let body: string;
  if (opts.loading && !opts.dash) {
    body = `<div class="ssh-card ssh-loading">${esc(tr("正在读取主机概况…"))}</div>`;
  } else if (opts.error && !opts.dash) {
    body = `<div class="ssh-card ssh-error-card">${svg("alert", 16)}<span>${esc(opts.error)}</span><button class="ssh-btn" data-dash-refresh="all">${esc(tr("重试"))}</button></div>`;
  } else if (!opts.dash) {
    body = `<div class="ssh-card ssh-loading">${esc(tr("还没有数据"))}</div>`;
  } else {
    const d = opts.dash;
    body = `<div class="ssh-dash-grid">
      ${overviewCard(d, updated)}${diskCard(d.disks, updated)}${memCard(d.mem, updated)}${procCard(d.procs, updated)}
      ${serviceCard(d, updated)}${portCard(d, updated)}${logCard(d, updated)}${customCard(opts.commands)}${activityCard(opts.activity, updated)}
    </div>`;
  }
  return `<div class="ssh-actions-page"><div class="ssh-dash-scroll">${body}</div>${outConsole(opts.out)}</div>`;
}

function rowActions(srv: SshServerView, e: SshFileEntry): string {
  if (e.dir) return "";
  const chmod =
    srv.os === "windows"
      ? ""
      : `<button class="ssh-row-btn" data-file-act="chmod" data-name="${esc(e.name)}">${esc(tr("权限"))}</button>`;
  return `<button class="ssh-row-btn" data-file-act="download" data-name="${esc(e.name)}">${esc(tr("下载"))}</button><button class="ssh-row-btn" data-file-act="rename" data-name="${esc(e.name)}">${esc(tr("重命名"))}</button>${chmod}<button class="ssh-row-btn danger" data-file-act="delete" data-name="${esc(e.name)}">${esc(tr("删除"))}</button>`;
}

function formatSize(n: number): string {
  if (!n) return "—";
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

function formatMtime(sec: number): string {
  if (!sec) return "";
  const d = new Date(sec * 1000);
  const p = (n: number): string => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function filesHtml(srv: SshServerView, st: SshFileState): string {
  const rows = st.entries
    .map((e) => {
      const meta = e.dir ? tr("文件夹") : `${formatSize(e.size)} · ${e.perm || "—"} · ${formatMtime(e.mtime)}`;
      return `<tr><td><span class="ssh-fname ${e.dir ? "dir" : ""}" data-file="${esc(e.name)}">${svg(e.dir ? "folder" : "file", 15)}<span>${esc(e.name)}</span></span></td><td class="ssh-fmeta">${esc(meta)}</td><td><div class="ssh-facts">${rowActions(srv, e)}</div></td></tr>`;
    })
    .join("");
  const body = st.loading
    ? `<div class="ssh-empty">${esc(tr("正在读取目录…"))}</div>`
    : st.error
      ? `<div class="ssh-empty">${esc(st.error)}</div>`
      : `<table class="ssh-table"><thead><tr><th>${esc(tr("名称"))}</th><th>${esc(tr("大小 / 权限 / 修改时间"))}</th><th></th></tr></thead><tbody>${rows}</tbody></table>`;
  return `<div class="ssh-files-page"><div class="ssh-card ssh-file-card">
    <div class="ssh-file-bar">
      <div class="ssh-path-chip">${svg("folder", 14)}<span>${esc(st.path)}</span></div>
      <div class="ssh-file-actions">
        <button class="ssh-btn" data-act="file-up">${esc(tr("上级"))}</button>
        <button class="ssh-btn" data-act="file-upload">${esc(tr("上传"))}</button>
        <button class="ssh-btn" data-act="file-mkdir">${esc(tr("新建文件夹"))}</button>
        <button class="ssh-btn" data-act="file-refresh">${esc(tr("刷新"))}</button>
      </div>
    </div>
    <div class="ssh-file-wrap">${body}</div>
  </div></div>`;
}

export function editorHtml(srv: SshServerView, ed: SshEditorState): string {
  const bar = ed.conflict
    ? `<div class="ssh-conflict-bar">${svg("alert", 14)}<span>${esc(tr("服务器上的文件已被别人修改，直接保存会覆盖它"))}</span><span class="ssh-spacer"></span><button class="ssh-btn" data-ed-conflict="reload">${esc(tr("载入服务器版本"))}</button><button class="ssh-btn danger-solid" data-ed-conflict="overwrite">${esc(tr("强制覆盖"))}</button></div>`
    : "";
  return `<div class="ssh-files-page ${srv.os}"><div class="ssh-card ssh-editor-card">
    <div class="ssh-editor-head">
      <button class="ssh-btn" data-ed-close>${esc(tr("文件列表"))}</button>
      <div class="ssh-editor-path">${svg("fileText", 14)}<span>${esc(ed.path)}</span></div>
      <button class="ssh-btn primary" data-ed-save ${ed.busy ? "disabled" : ""}>${svg("save", 14)} ${esc(tr("保存"))}</button>
    </div>
    ${bar}
    <textarea data-ed-text spellcheck="false">${esc(ed.content)}</textarea>
  </div></div>`;
}

export function promptModalHtml(title: string, label: string, value: string, okLabel: string): string {
  return `<div class="ssh-modal-veil"><div class="ssh-modal">
    <h3>${esc(title)}</h3><p>${esc(label)}</p>
    <input class="ssh-input" data-modal-input value="${esc(value)}" />
    <div class="ssh-modal-actions"><button class="ssh-btn" data-modal="cancel">${esc(tr("取消"))}</button><button class="ssh-btn primary" data-modal="ok">${esc(okLabel)}</button></div>
  </div></div>`;
}

export function confirmModalHtml(title: string, message: string): string {
  return `<div class="ssh-modal-veil"><div class="ssh-modal">
    <h3>${esc(title)}</h3><p>${esc(message)}</p>
    <div class="ssh-modal-actions"><button class="ssh-btn" data-modal="cancel">${esc(tr("取消"))}</button><button class="ssh-btn danger-solid" data-modal="ok">${esc(tr("确定"))}</button></div>
  </div></div>`;
}

function formField(label: string, name: string, value: string, type = "text", placeholder = ""): string {
  return `<label class="ssh-field"><span>${esc(label)}</span><input class="ssh-input" name="${name}" type="${type}" value="${esc(value)}" placeholder="${esc(placeholder)}" /></label>`;
}

function passwordField(label: string, name: string, value: string, placeholder = ""): string {
  const labelText = tr("显示密码");
  return `<label class="ssh-field"><span>${esc(label)}</span><span class="ssh-pwd-wrap"><input class="ssh-input" name="${name}" type="password" value="${esc(value)}" placeholder="${esc(placeholder)}" /><button type="button" class="ssh-pwd-eye" data-pwd-toggle title="${esc(labelText)}" aria-label="${esc(labelText)}">${svg("eye", 14)}</button></span></label>`;
}

export type SshModalState =
  | { kind: "add"; form: SshAddForm; editing: boolean; error: string }
  | { kind: "command"; form: SshCommandForm; editing: boolean; error: string }
  | {
      kind: "prompt";
      title: string;
      label: string;
      value: string;
      okLabel: string;
      resolve: (v: string | null) => void;
    }
  | { kind: "confirm"; title: string; message: string; resolve: (ok: boolean) => void };

export function commandModalHtml(form: SshCommandForm, editing: boolean, error: string): string {
  return `<div class="ssh-modal-veil"><div class="ssh-modal wide ssh-command-form">
    <h3>${esc(editing ? tr("编辑命令") : tr("添加自定义命令"))}</h3>
    <label class="ssh-field"><span>${esc(tr("名称"))}</span><input class="ssh-input" name="label" value="${esc(form.label)}" placeholder="${esc(tr("如：重启服务"))}" /></label>
    <label class="ssh-field"><span>${esc(tr("命令"))}</span><textarea class="ssh-input ssh-cmd-text" name="cmd" spellcheck="false" rows="3">${esc(form.cmd)}</textarea></label>
    <label class="ssh-check-row"><input type="checkbox" name="confirm" ${form.confirm ? "checked" : ""} /><span>${esc(tr("执行前确认（推荐）"))}</span></label>
    ${error ? `<p class="ssh-form-error">${esc(error)}</p>` : ""}
    <div class="ssh-modal-actions">
      ${editing ? `<button class="ssh-btn danger" data-modal="cmd-delete">${esc(tr("删除"))}</button>` : ""}
      <span class="ssh-spacer"></span>
      <button class="ssh-btn" data-modal="cancel">${esc(tr("取消"))}</button>
      <button class="ssh-btn primary" data-modal="cmd-ok">${esc(tr("保存"))}</button>
    </div>
  </div></div>`;
}

export function dialogModalHtml(m: SshModalState | null): string {
  if (!m) return "";
  if (m.kind === "add") {
    return `${addServerModalHtml(m.form, m.editing)}${m.error ? `<div class="ssh-form-error">${m.error}</div>` : ""}`;
  }
  if (m.kind === "command") return commandModalHtml(m.form, m.editing, m.error);
  if (m.kind === "prompt") return promptModalHtml(m.title, m.label, m.value, m.okLabel);
  return confirmModalHtml(m.title, m.message);
}

export function addServerModalHtml(form: SshAddForm, editing: boolean): string {
  return `<div class="ssh-modal-veil"><div class="ssh-modal wide ssh-server-form">
    <h3>${esc(editing ? tr("编辑服务器") : tr("添加服务器"))}</h3>
    <div class="ssh-form-grid">
      ${formField(tr("显示名（可选）"), "name", form.name)}
      ${formField(tr("地址"), "host", form.host, "text", "10.6.8.21")}
      ${formField(tr("端口"), "port", form.port)}
      ${formField(tr("用户名"), "user", form.user)}
      <label class="ssh-field"><span>${esc(tr("系统"))}</span><select class="ssh-input" name="os">
        <option value="auto" ${form.os === "auto" ? "selected" : ""}>${esc(tr("自动探测"))}</option>
        <option value="linux" ${form.os === "linux" ? "selected" : ""}>Linux</option>
        <option value="windows" ${form.os === "windows" ? "selected" : ""}>Windows</option>
      </select></label>
      <label class="ssh-field"><span>${esc(tr("认证方式"))}</span><select class="ssh-input" name="auth">
        <option value="password" ${form.auth === "password" ? "selected" : ""}>${esc(tr("密码"))}</option>
        <option value="key" ${form.auth === "key" ? "selected" : ""}>${esc(tr("私钥文件"))}</option>
      </select></label>
      ${formField(tr("私钥文件（可选）"), "keyPath", form.keyPath, "text", "~/.ssh/gpu_monitor_key")}
      ${passwordField(tr("密码"), "password", form.password, editing ? tr("留空不修改") : "")}
      ${passwordField(tr("sudo 密码（可选）"), "sudoPassword", form.sudoPassword, editing ? tr("留空不修改") : "")}
    </div>
    <p class="ssh-form-hint">${esc(tr("密码用本机 DPAPI 加密保存；主机密钥不校验。"))}</p>
    <div class="ssh-modal-actions">
      ${editing ? `<button class="ssh-btn danger" data-modal="delete">${esc(tr("删除"))}</button>` : ""}
      <span class="ssh-spacer"></span>
      <button class="ssh-btn" data-modal="cancel">${esc(tr("取消"))}</button>
      <button class="ssh-btn primary" data-modal="ok">${esc(tr("保存"))}</button>
    </div>
  </div></div>`;
}
