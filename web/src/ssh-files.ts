/** SSH 对话框「文件」子页：仿 chat 文件弹层的路径面包屑 / 盘符列表 / 勾选引用 / 预览表格。 */
import { tr, errText } from "./i18n/index.ts";
import { defaultRemotePath, joinPath, parentPath } from "./ssh-paths.ts";
import type { SshDrive, SshFileEntry, SshServerView } from "./ssh-types.ts";
import { esc, svg } from "./ssh-dom.ts";
import type { IconName } from "./icons.ts";
import * as api from "./ssh-api.ts";
import { SshApiError } from "./ssh-api.ts";
import { editorHtml, type SshEditorState } from "./ssh-views.ts";

export interface SshPick {
  path: string;
  name: string;
  dir: boolean;
}

export interface SshFileState {
  path: string;
  entries: SshFileEntry[];
  drives: SshDrive[];
  loading: boolean;
  error: string;
  filter: string;
}

export const emptyFileState = (path = ""): SshFileState => ({
  path,
  entries: [],
  drives: [],
  loading: true,
  error: "",
  filter: "",
});

export function crumbOf(os: string, path: string): { label: string; path: string }[] {
  const root = { label: tr("此电脑"), path: "" };
  if (!path) return [root];
  const out = [root];
  if (os === "windows") {
    const m = /^([A-Za-z]:)[\\/]?/.exec(path);
    if (!m) return [...out, { label: path, path }];
    let acc = `${m[1]}\\`;
    out.push({ label: m[1], path: acc });
    for (const part of path.slice(m[0].length).split(/[\\/]/).filter(Boolean)) {
      acc = acc.endsWith("\\") ? acc + part : `${acc}\\${part}`;
      out.push({ label: part, path: acc });
    }
    return out;
  }
  const parts = path.split("/").filter(Boolean);
  if (!parts.length) return [...out, { label: "/", path: "/" }];
  let acc = "";
  for (const part of parts) {
    acc = `${acc}/${part}`;
    out.push({ label: part, path: acc });
  }
  return out;
}

/** 往输入框里引用的服务器路径写法：`user@host:绝对路径`（多个用空格隔开，跟 scp 目标一致）。 */
export function remoteRef(srv: SshServerView, path: string): string {
  return `${srv.user}@${srv.host}:${path}`;
}

export function filterEntries(entries: SshFileEntry[], filter: string): SshFileEntry[] {
  const q = filter.trim().toLowerCase();
  if (!q) return entries;
  return entries.filter((e) => e.name.toLowerCase().includes(q));
}

function formatSize(n: number): string {
  if (!n) return "—";
  if (n >= 1024 * 1024 * 1024) return `${(n / 1024 ** 3).toFixed(1)} GB`;
  if (n >= 1024 * 1024) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

function formatMtime(sec: number): string {
  if (!sec) return "—";
  const d = new Date(sec * 1000);
  const p = (n: number): string => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function fileIcon(name: string): IconName {
  const ext = name.includes(".") ? name.slice(name.lastIndexOf(".")).toLowerCase() : "";
  if (/\.(png|jpe?g|gif|webp|bmp|svg|ico|avif)$/.test(ext)) return "fileImage";
  if (/\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|c|cc|cpp|h|cs|json|ya?ml|toml|sh|bat|ps1|xml|css|html?)$/.test(ext))
    return "fileCode";
  if (/\.(md|markdown|txt|log|ini|conf|csv|tsv)$/.test(ext)) return "fileText";
  return "file";
}

function gbText(n: number | undefined): string {
  return n == null ? "—" : `${n.toFixed(0)} GB`;
}

function rowActions(srv: SshServerView, e: SshFileEntry): string {
  const name = esc(e.name);
  const btn = (act: string, label: string, cls = ""): string =>
    `<button class="ssh-row-btn ${cls}" data-file-act="${act}" data-name="${name}">${esc(label)}</button>`;
  const out = [btn("quote", tr("引用"))];
  if (!e.dir) out.push(btn("preview", tr("预览")), btn("edit", tr("编辑")), btn("download", tr("下载")));
  out.push(btn("rename", tr("重命名")));
  if (!e.dir && srv.os !== "windows") out.push(btn("chmod", tr("权限")));
  out.push(btn("delete", tr("删除"), "danger"));
  return out.join("");
}

function crumbsHtml(os: string, path: string): string {
  const parts = crumbOf(os, path);
  return parts
    .map((c, i) => {
      const on = c.path === path ? "on" : "";
      return `<button class="ssh-crumb${i === 0 ? " root" : ""} ${on}" data-crumb="${esc(c.path)}" title="${esc(tr("跳到 {p1}", { p1: c.path || tr("此电脑") }))}">${esc(c.label)}</button>`;
    })
    .join(`<span class="ssh-crumb-sep">›</span>`);
}

function drivesHtml(st: SshFileState): string {
  if (st.loading) return `<div class="ssh-empty">${esc(tr("正在读取盘符…"))}</div>`;
  if (st.error) return `<div class="ssh-empty">${esc(st.error)}</div>`;
  if (!st.drives.length) return `<div class="ssh-empty">${esc(tr("没有找到盘符"))}</div>`;
  const rows = st.drives
    .map((d) => {
      const total = d.usedGb != null && d.freeGb != null ? `${gbText(d.usedGb + d.freeGb)}` : "";
      return `<button class="ssh-drive" data-drive-open="${esc(d.path)}"><span class="ssh-drive-ic">${svg("box", 18)}</span><span class="ssh-drive-txt"><b>${esc(d.name)}</b><span>${esc(d.usedGb != null ? `${tr("已用 {p1}", { p1: gbText(d.usedGb) })} / ${total}` : d.path)}</span></span></button>`;
    })
    .join("");
  return `<div class="ssh-drives">${rows}</div>`;
}

function tableHtml(srv: SshServerView, st: SshFileState, picked: Map<string, SshPick>): string {
  if (st.loading) return `<div class="ssh-empty">${esc(tr("正在读取目录…"))}</div>`;
  if (st.error) {
    return `<div class="ssh-empty">${svg("alert", 14)} ${esc(st.error)} <button class="ssh-btn" data-act="file-refresh">${esc(tr("重试"))}</button></div>`;
  }
  const visible = filterEntries(st.entries, st.filter);
  const rows = visible
    .map((e) => {
      const abs = joinPath(srv.os, st.path, e.name);
      const checked = picked.has(abs);
      const icon = e.dir ? "folder" : fileIcon(e.name);
      return `<tr data-entry="${esc(e.name)}">
        <td class="ssh-fc-checkcol"><input type="checkbox" class="ssh-fc-cb" data-field="fileCheck" data-name="${esc(e.name)}" ${checked ? "checked" : ""} aria-label="${esc(tr("勾选 {p1}", { p1: e.name }))}" /></td>
        <td class="ssh-fc-name"><button class="ssh-fname-btn ${e.dir ? "dir" : ""}" data-file-open="${esc(e.name)}">${svg(icon, 15)}<span>${esc(e.name)}</span></button></td>
        <td class="ssh-fmeta">${e.dir ? "—" : esc(formatSize(e.size))}</td>
        <td class="ssh-fmeta">${esc(formatMtime(e.mtime))}</td>
        <td class="ssh-fmeta">${esc(e.dir ? "—" : e.perm || "—")}</td>
        <td><div class="ssh-facts">${rowActions(srv, e)}</div></td>
      </tr>`;
    })
    .join("");
  if (!visible.length)
    return `<div class="ssh-empty">${esc(st.filter.trim() ? tr("没有匹配的文件") : tr("这个目录是空的"))}</div>`;
  const allChecked = visible.every((e) => picked.has(joinPath(srv.os, st.path, e.name)));
  return `<table class="ssh-table ssh-fc-table">
    <thead><tr>
      <th class="ssh-fc-checkcol"><input type="checkbox" class="ssh-fc-cb" data-field="fileAll" ${allChecked ? "checked" : ""} title="${esc(tr("全选当前目录"))}" aria-label="${esc(tr("全选当前目录"))}" /></th>
      <th>${esc(tr("名称"))}</th><th>${esc(tr("大小"))}</th><th>${esc(tr("修改时间"))}</th><th>${esc(tr("权限"))}</th><th></th>
    </tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

export function filesHtml(srv: SshServerView, st: SshFileState, picked: Map<string, SshPick>): string {
  const onDrives = st.path === "";
  const upOff = onDrives ? "disabled" : "";
  const bar = picked.size
    ? `<div class="ssh-pick-bar">${svg("checklist", 14)}<span>${esc(tr("已选 {p1} 项", { p1: picked.size }))}</span><span class="ssh-spacer"></span><button class="ssh-btn" data-act="picked-clear">${esc(tr("清空"))}</button><button class="ssh-btn primary" data-act="picked-quote">${esc(tr("引用 {p1} 项", { p1: picked.size }))}</button></div>`
    : "";
  return `<div class="ssh-files-page"><div class="ssh-card ssh-file-card">
    <div class="ssh-fc-head">
      <div class="ssh-crumbs">${crumbsHtml(srv.os, st.path)}</div>
      <div class="ssh-file-actions">
        <button class="ssh-btn" data-act="file-up" ${upOff}>${esc(tr("上级"))}</button>
        <button class="ssh-btn" data-act="file-mkdir">${esc(tr("新建文件夹"))}</button>
        <button class="ssh-btn" data-act="file-upload">${esc(tr("上传"))}</button>
        <button class="ssh-btn" data-act="file-refresh">${esc(tr("刷新"))}</button>
      </div>
    </div>
    <div class="ssh-fc-sub">
      <div class="ssh-fc-jump">
        <input class="ssh-input ssh-fc-pathbox" data-field="filePath" value="${esc(st.path)}" placeholder="${esc(tr("输入路径后按 Enter 跳转（如 C:\\Users 或 /home）"))}" spellcheck="false" />
        <button class="ssh-btn" data-act="path-go">${esc(tr("跳转"))}</button>
      </div>
      <div class="ssh-fc-filterwrap">${svg("search", 14)}<input class="ssh-input ssh-fc-filter" data-field="fileFilter" value="${esc(st.filter)}" placeholder="${esc(tr("筛选当前目录"))}" /></div>
    </div>
    <div class="ssh-file-wrap">${onDrives ? drivesHtml(st) : tableHtml(srv, st, picked)}</div>
    ${bar}
  </div></div>`;
}

/* ---------------------------------------------------------------- 状态与交互控制 */

export interface SshFilesHost {
  root(): HTMLElement | null;
  server(): SshServerView | null;
  render(): void;
  toast(text: string): void;
  prompt(title: string, label: string, value: string, okLabel: string): Promise<string | null>;
  confirm(title: string, message: string): Promise<boolean>;
  preview(localPath: string): Promise<boolean>;
  quote(text: string): boolean;
  close(): void;
  savedPath(serverId: string, fallback: string): string;
  rememberPath(serverId: string, path: string): void;
}

/** 「文件」子页的全部状态与事件：浏览 / 盘符、勾选引用、预览、编辑器、上传与文件操作。 */
export class SshFileController {
  private readonly host: SshFilesHost;
  private readonly files = new Map<string, SshFileState>();
  private readonly picks = new Map<string, Map<string, SshPick>>();
  private readonly editors = new Map<string, SshEditorState | null>();
  private readonly seq = new Map<string, number>();

  constructor(host: SshFilesHost) {
    this.host = host;
  }

  defaultPath(srv: SshServerView): string {
    return defaultRemotePath(srv.os);
  }

  viewHtml(srv: SshServerView): string {
    const ed = this.editors.get(srv.id);
    if (ed) return editorHtml(srv, ed);
    const st = this.files.get(srv.id) ?? emptyFileState(this.initialPath(srv));
    return filesHtml(srv, st, this.picksOf(srv.id));
  }

  private initialPath(srv: SshServerView): string {
    return this.host.savedPath(srv.id, this.defaultPath(srv));
  }

  async ensure(srv: SshServerView): Promise<void> {
    const cur = this.files.get(srv.id);
    await this.load(srv, cur ? cur.path : this.initialPath(srv));
  }

  async load(srv: SshServerView, path: string, force = false): Promise<void> {
    const id = srv.id;
    const prev = this.files.get(id);
    if (!force && this.cached(prev, path)) return;
    const base = prev?.path === path ? prev : emptyFileState(path);
    const next: SshFileState = {
      ...base,
      path,
      loading: true,
      error: "",
      entries: base.entries,
      drives: base.drives,
      filter: base.filter,
    };
    this.files.set(id, next);
    const token = (this.seq.get(id) ?? 0) + 1;
    this.seq.set(id, token);
    if (this.host.server()?.id === id) this.host.render();
    const { filled, error } = await this.fetchListing(id, path);
    if (this.seq.get(id) !== token) return;
    if (!error) this.host.rememberPath(id, filled.path);
    const cur = this.files.get(id) ?? next;
    this.files.set(id, { ...cur, ...filled, loading: false, error });
    if (this.host.server()?.id === id) this.host.render();
  }

  private async fetchListing(
    id: string,
    path: string,
  ): Promise<{ filled: Pick<SshFileState, "path" | "entries" | "drives">; error: string }> {
    try {
      if (path === "") {
        return { filled: { path: "", drives: await api.listSshDrives(id), entries: [] }, error: "" };
      }
      const res = await api.listSshFiles(id, path);
      return { filled: { path: res.path, entries: res.entries, drives: [] }, error: "" };
    } catch (err) {
      return { filled: { path, entries: [], drives: [] }, error: errText(err) };
    }
  }

  private cached(prev: SshFileState | undefined, path: string): boolean {
    if (!prev) return false;
    if (prev.path !== path || prev.error) return false;
    return prev.entries.length > 0 || (path === "" && prev.drives.length > 0);
  }

  private picksOf(id: string): Map<string, SshPick> {
    let m = this.picks.get(id);
    if (!m) {
      m = new Map();
      this.picks.set(id, m);
    }
    return m;
  }

  /** 文件子页里由控制器认领的 data-act 动作。 */
  ownsAction(act: string): boolean {
    return act.startsWith("file-") || act === "path-go" || act === "picked-quote" || act === "picked-clear";
  }

  async runAction(act: string, srv: SshServerView): Promise<void> {
    if (act === "picked-clear") {
      this.picksOf(srv.id).clear();
      this.host.render();
      return;
    }
    if (act === "picked-quote") {
      this.quotePaths(srv, [...this.picksOf(srv.id).values()]);
      return;
    }
    if (act === "path-go") {
      this.goPath(srv);
      return;
    }
    if (act === "file-refresh") return this.load(srv, this.currentPath(srv), true);
    if (act === "file-up") {
      const p = this.currentPath(srv);
      if (p !== "") await this.load(srv, parentPath(srv.os, p), true);
      return;
    }
    if (act === "file-mkdir") return this.mkdir(srv);
    if (act === "file-upload") return this.pickUpload(srv);
  }

  private currentPath(srv: SshServerView): string {
    return this.files.get(srv.id)?.path ?? this.initialPath(srv);
  }

  private goPath(srv: SshServerView): void {
    const raw = this.host.root()?.querySelector<HTMLInputElement>('[data-field="filePath"]')?.value.trim() ?? "";
    if (!raw) {
      void this.load(srv, "", true);
      return;
    }
    const p = srv.os === "windows" ? raw.replaceAll("/", "\\") : raw;
    void this.load(srv, p, true);
  }

  private needsDir(srv: SshServerView): SshFileState | null {
    const st = this.files.get(srv.id);
    if (st && st.path !== "") return st;
    this.host.toast(tr("先进入一个目录"));
    return null;
  }

  private async mkdir(srv: SshServerView): Promise<void> {
    const st = this.needsDir(srv);
    if (!st) return;
    const name = await this.host.prompt(tr("新建文件夹"), tr("文件夹名字"), "", tr("创建"));
    if (name) await this.fileOp(srv, () => api.mkdirSsh(srv.id, joinPath(srv.os, st.path, name)));
  }

  private pickUpload(srv: SshServerView): void {
    const st = this.needsDir(srv);
    if (!st) return;
    const input = document.createElement("input");
    input.type = "file";
    input.onchange = () => {
      const file = input.files?.[0];
      if (file) void this.uploadPicked(srv, st, file);
    };
    input.click();
  }

  private async uploadPicked(srv: SshServerView, st: SshFileState, file: File): Promise<void> {
    if (st.entries.some((e) => !e.dir && e.name === file.name)) {
      const ok = await this.host.confirm(
        tr("覆盖上传"),
        tr("服务器上已有同名文件 {p1}，要覆盖吗？", { p1: file.name }),
      );
      if (!ok) return;
    }
    this.host.toast(tr("正在上传 {p1}…", { p1: file.name }));
    try {
      await api.uploadSshFile(srv.id, joinPath(srv.os, st.path, file.name), file);
      this.host.toast(tr("已上传"));
      await this.load(srv, st.path, true);
    } catch (err) {
      this.host.toast(errText(err));
    }
  }

  private quotePaths(srv: SshServerView, items: SshPick[]): void {
    if (!items.length) return;
    if (!this.host.quote(items.map((p) => remoteRef(srv, p.path)).join(" "))) {
      this.host.toast(tr("当前环境不能引用到输入框"));
      return;
    }
    this.host.close();
  }

  private async previewRemote(srv: SshServerView, path: string): Promise<void> {
    try {
      this.host.toast(tr("正在准备预览…"));
      const res = await api.cacheSshPreview(srv.id, path);
      const opened = await this.host.preview(res.localPath);
      if (opened) return;
      this.host.toast(tr("没有打开的会话，无法打开预览"));
    } catch (err) {
      this.host.toast(errText(err));
    }
    this.host.render();
  }

  /* -------------------------------------------------------------- 点击 / 事件委托 */

  handleClick(target: Element): boolean {
    const srv = this.host.server();
    if (!srv || !target.closest(".ssh-files-page, .ssh-editor-card")) return false;
    if (this.handleEditorClick(target, srv)) return true;
    const crumb = target.closest<HTMLElement>("[data-crumb]");
    if (crumb) {
      void this.load(srv, crumb.dataset.crumb ?? "", true);
      return true;
    }
    const drive = target.closest<HTMLElement>("[data-drive-open]");
    if (drive) {
      void this.load(srv, drive.dataset.driveOpen ?? "", true);
      return true;
    }
    const actEl = target.closest<HTMLElement>("[data-file-act]");
    if (actEl) {
      void this.onRowAction(srv, actEl.dataset.fileAct ?? "", actEl.dataset.name ?? "");
      return true;
    }
    const openEl = target.closest<HTMLElement>("[data-file-open]");
    if (openEl) {
      void this.onOpenEntry(srv, openEl.dataset.fileOpen ?? "");
      return true;
    }
    return false;
  }

  private async onOpenEntry(srv: SshServerView, name: string): Promise<void> {
    const st = this.files.get(srv.id);
    const entry = st?.entries.find((e) => e.name === name);
    if (!st || !entry) return;
    const path = joinPath(srv.os, st.path, name);
    if (entry.dir) await this.load(srv, path, true);
    else await this.previewRemote(srv, path);
  }

  handleChange(ev: Event): boolean {
    const t = ev.target as HTMLElement | null;
    const srv = this.host.server();
    const field = t?.dataset.field ?? "";
    if (!t || !srv || (field !== "fileCheck" && field !== "fileAll")) return false;
    const st = this.files.get(srv.id);
    if (!st || st.path === "") return false;
    const picks = this.picksOf(srv.id);
    if (field === "fileCheck") this.togglePick(srv, t.dataset.name ?? "", (t as HTMLInputElement).checked, picks);
    else this.setAllPicks(srv, (t as HTMLInputElement).checked, picks);
    this.host.render();
    return true;
  }

  private togglePick(srv: SshServerView, name: string, on: boolean, picks: Map<string, SshPick>): void {
    const st = this.files.get(srv.id);
    const entry = st?.entries.find((e) => e.name === name);
    if (!st || !entry) return;
    const path = joinPath(srv.os, st.path, name);
    if (on) picks.set(path, { path, name, dir: entry.dir });
    else picks.delete(path);
  }

  private setAllPicks(srv: SshServerView, on: boolean, picks: Map<string, SshPick>): void {
    const st = this.files.get(srv.id);
    if (!st) return;
    for (const e of filterEntries(st.entries, st.filter)) {
      const path = joinPath(srv.os, st.path, e.name);
      if (on) picks.set(path, { path, name: e.name, dir: e.dir });
      else picks.delete(path);
    }
  }

  handleKey(ev: KeyboardEvent): boolean {
    const t = ev.target as HTMLElement | null;
    const srv = this.host.server();
    if (ev.key !== "Enter" || t?.dataset.field !== "filePath" || !srv) return false;
    ev.preventDefault();
    this.goPath(srv);
    return true;
  }

  handleFilterInput(ev: Event): boolean {
    const t = ev.target as HTMLElement | null;
    const srv = this.host.server();
    if (t?.dataset.field !== "fileFilter" || !srv) return false;
    const value = (t as HTMLInputElement).value;
    const st = this.files.get(srv.id);
    if (st) st.filter = value;
    const q = value.trim().toLowerCase();
    for (const row of this.host.root()?.querySelectorAll<HTMLElement>("[data-entry]") ?? []) {
      row.hidden = Boolean(q) && !(row.dataset.entry ?? "").toLowerCase().includes(q);
    }
    return true;
  }

  handleEditorInput(target: HTMLElement): boolean {
    const srv = this.host.server();
    if (!srv || !target.matches("textarea[data-ed-text]")) return false;
    const ed = this.editors.get(srv.id);
    if (ed) {
      ed.content = (target as HTMLTextAreaElement).value;
      ed.dirty = true;
    }
    return true;
  }

  /* -------------------------------------------------------------- 行操作 / 编辑器 */

  private async onRowAction(srv: SshServerView, action: string, name: string): Promise<void> {
    const st = this.files.get(srv.id);
    if (!st || st.path === "") return;
    const path = joinPath(srv.os, st.path, name);
    const entry = st.entries.find((e) => e.name === name);
    if (action === "quote") return this.quotePaths(srv, [{ path, name, dir: Boolean(entry?.dir) }]);
    if (action === "preview") return this.previewRemote(srv, path);
    if (action === "edit") {
      if (entry) await this.openEditor(srv, path);
      return;
    }
    await this.fileCommand(srv, action, name, path, st.path);
  }

  private async fileCommand(
    srv: SshServerView,
    action: string,
    name: string,
    path: string,
    dir: string,
  ): Promise<void> {
    if (action === "download") {
      const a = document.createElement("a");
      a.href = api.sshDownloadUrl(srv.id, path);
      a.download = name;
      a.click();
    } else if (action === "rename") {
      const next = await this.host.prompt(tr("重命名"), tr("新名字"), name, tr("重命名"));
      if (next && next !== name) await this.fileOp(srv, () => api.renameSsh(srv.id, path, joinPath(srv.os, dir, next)));
    } else if (action === "chmod") {
      const mode = await this.host.prompt(tr("修改权限"), tr("权限（如 644 / 755）"), "644", tr("确定"));
      if (mode) await this.fileOp(srv, () => api.chmodSsh(srv.id, path, mode));
    } else if (action === "delete") {
      const ok = await this.host.confirm(tr("删除文件"), tr("确定要删除 {p1} 吗？", { p1: path }));
      if (ok) await this.fileOp(srv, () => api.deleteSshFile(srv.id, path));
    }
  }

  private async openEditor(srv: SshServerView, path: string): Promise<void> {
    try {
      const res = await api.readSshFile(srv.id, path);
      this.editors.set(srv.id, {
        path,
        content: res.content,
        mtime: res.mtime,
        dirty: false,
        conflict: null,
        busy: false,
      });
    } catch (err) {
      this.host.toast(errText(err));
    }
    this.host.render();
  }

  private async fileOp(srv: SshServerView, op: () => Promise<void>): Promise<void> {
    try {
      await op();
    } catch (err) {
      this.host.toast(errText(err));
    }
    await this.load(srv, this.currentPath(srv), true);
  }

  private handleEditorClick(target: Element, srv: SshServerView): boolean {
    const ed = this.editors.get(srv.id);
    if (!ed) return false;
    if (target.closest("[data-ed-close]")) {
      this.editors.set(srv.id, null);
      this.host.render();
      return true;
    }
    if (target.closest("[data-ed-save]")) {
      void this.saveEditor(srv, ed);
      return true;
    }
    const conflict = target.closest<HTMLElement>("[data-ed-conflict]");
    if (conflict) {
      void this.resolveConflict(srv, ed, conflict.dataset.edConflict ?? "");
      return true;
    }
    return false;
  }

  private async saveEditor(srv: SshServerView, ed: SshEditorState, force = false): Promise<void> {
    ed.busy = true;
    this.host.render();
    try {
      const res = await api.writeSshFile(srv.id, ed.path, ed.content, force ? undefined : ed.mtime);
      ed.mtime = res.mtime;
      ed.dirty = false;
      ed.conflict = null;
      this.host.toast(tr("已保存"));
    } catch (err) {
      if (err instanceof SshApiError && err.code === "conflict") ed.conflict = { mtime: Number(err.data.mtime) || 0 };
      else this.host.toast(errText(err));
    }
    ed.busy = false;
    this.host.render();
  }

  private async resolveConflict(srv: SshServerView, ed: SshEditorState, action: string): Promise<void> {
    if (action === "reload") {
      try {
        const res = await api.readSshFile(srv.id, ed.path);
        ed.content = res.content;
        ed.mtime = res.mtime;
        ed.dirty = false;
        ed.conflict = null;
      } catch (err) {
        this.host.toast(errText(err));
      }
      this.host.render();
    } else if (action === "overwrite") {
      await this.saveEditor(srv, ed, true);
    }
  }
}
