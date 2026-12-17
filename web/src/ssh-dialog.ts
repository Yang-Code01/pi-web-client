/**
 * SSH 对话框：顶栏 `SSH` 按钮打开的专用窗口（不是终端视图）。
 * 左边服务器清单 / 右边多标签 + 子页（常用动作仪表盘 · 文件 · 监视），全部走 `/api/ssh*`。
 */
import { tr, errText } from "./i18n/index.ts";
import { createEl as el } from "./chat.ts";
import { markSurface, retireOverlay } from "./modal.ts";
import * as api from "./ssh-api.ts";
import { SshApiError } from "./ssh-api.ts";
import { drawSshCharts } from "./ssh-charts.ts";
import { hydrateIcons, setHtml } from "./ssh-dom.ts";
import { joinPath, parentPath } from "./ssh-paths.ts";
import { monitorPageHtml, type SshLogViewState } from "./ssh-monitor-view.ts";
import type {
  SshActivityEntry,
  SshDashboard,
  SshFileEntry,
  SshMonitorSnapshot,
  SshServerInput,
  SshServerView,
} from "./ssh-types.ts";
import {
  addServerModalHtml,
  commandModalHtml,
  confirmModalHtml,
  dashboardHtml,
  editorHtml,
  EMPTY_COMMAND_FORM,
  EMPTY_SERVER_FORM,
  filesHtml,
  heroHtml,
  promptModalHtml,
  resolveSub,
  serverFormFrom,
  sidebarHtml,
  subbarHtml,
  tabsHtml,
  type SshAddForm,
  type SshCommandForm,
  type SshEditorState,
  type SshFileState,
  type SshOutState,
} from "./ssh-views.ts";
import "./ssh.css";

export interface SshDialogHost {
  send: (msg: Record<string, unknown>) => void;
  onClose?: () => void;
}

type ModalState =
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

interface DashState {
  data: SshDashboard | null;
  loading: boolean;
  error: string;
  updatedAt: number;
}

const EMPTY_LOG_VIEW: SshLogViewState = { raw: false, paused: false, folded: false, follow: true };

let current: SshDialog | null = null;

/** 打开 SSH 对话框（重复调用先关旧的）。 */
export function openSshDialog(host: SshDialogHost = { send: () => undefined }): void {
  if (current) {
    current.onClose = null;
    current.close();
  }
  current = new SshDialog(host);
  current.mount();
}

/** 桥推来的 `ssh.monitor` 帧；对话框开着就更新快照，返回是否认领。 */
export function handleSshFrame(msg: unknown): boolean {
  const m = msg && typeof msg === "object" ? (msg as { type?: unknown; snapshot?: unknown }) : null;
  if (m?.type !== "ssh.monitor") return false;
  if (current && m.snapshot && typeof m.snapshot === "object") {
    current.setSnapshot(m.snapshot as SshMonitorSnapshot);
  }
  return true;
}

class SshDialog {
  onClose: (() => void) | null = null;
  private readonly host: SshDialogHost;
  private root: HTMLElement | null = null;
  private servers: SshServerView[] = [];
  private tabs: string[] = [];
  private active = "";
  private sub: Record<string, string> = {};
  private filter = "";
  private dash = new Map<string, DashState>();
  private out = new Map<string, SshOutState>();
  private activity = new Map<string, SshActivityEntry[]>();
  private files = new Map<string, SshFileState>();
  private editor = new Map<string, SshEditorState | null>();
  private logView = new Map<string, SshLogViewState>();
  private detecting = new Set<string>();
  private snapshot: SshMonitorSnapshot | null = null;
  private modal: ModalState | null = null;
  private toastText = "";
  private toastTimer: number | null = null;
  private readonly keyHandler = (ev: KeyboardEvent): void => {
    if (ev.key === "Escape" && this.root) {
      if (this.modal) {
        this.closeModal(null);
        ev.stopPropagation();
      }
    }
  };

  constructor(host: SshDialogHost) {
    this.host = host;
  }

  mount(): void {
    // dialog-geom: 不装抓手 —— SSH 对话框固定尺寸居中（和本机管理控制台同形），不支持拖拽改大小
    this.root = markSurface(el("div", "ssh-back"), "window");
    setHtml(this.root, `<div class="ssh-win"></div>`);
    (document.getElementById("app") ?? document.body).append(this.root);
    document.addEventListener("keydown", this.keyHandler, true);
    this.root.addEventListener("click", (ev) => this.onClick(ev));
    this.root.addEventListener("input", (ev) => this.onInput(ev));
    this.host.send({ type: "ssh.monitor", on: true });
    void this.bootstrap();
  }

  close(): void {
    if (this.toastTimer) window.clearTimeout(this.toastTimer);
    document.removeEventListener("keydown", this.keyHandler, true);
    this.host.send({ type: "ssh.monitor", on: false });
    const root = this.root;
    this.root = null;
    if (root) retireOverlay(root);
    if (current === this) current = null;
    this.onClose?.();
  }

  setSnapshot(snap: SshMonitorSnapshot): void {
    this.snapshot = snap;
    if (!this.root) return;
    const srv = this.server();
    if (srv && this.currentSub(srv) === "monitor" && !this.modal) this.render();
  }

  private async bootstrap(): Promise<void> {
    try {
      const [servers, snapshot] = await Promise.all([
        api.listSshServers(),
        api.fetchSshMonitorSnapshot().catch(() => null),
      ]);
      this.servers = servers;
      if (snapshot) this.snapshot = snapshot;
      if (!this.tabs.length && servers.length) {
        const first = servers.find((s) => s.id === "ai-73") ?? servers[0];
        this.openServer(first.id);
      }
    } catch (err) {
      this.toast(`${tr("读取服务器列表失败：")}${errText(err)}`);
    }
    this.render();
  }

  private server(id = this.active): SshServerView | null {
    return this.servers.find((s) => s.id === id) ?? null;
  }

  private currentSub(srv: SshServerView): string {
    return resolveSub(srv, this.sub[srv.id]);
  }

  private defaultPath(srv: SshServerView): string {
    return srv.os === "windows" ? "C:\\" : "/";
  }

  private toast(text: string): void {
    this.toastText = text;
    if (this.toastTimer) window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.toastText = "";
      this.render();
    }, 2600);
  }

  /* ------------------------------------------------------------ 数据加载 */

  private openServer(id: string): void {
    const srv = this.server(id);
    if (!srv) return;
    if (!this.tabs.includes(id)) this.tabs.push(id);
    this.active = id;
    if (!this.sub[id]) this.sub[id] = srv.monitor ? "monitor" : "actions";
    this.render();
    void this.ensureCurrent(srv);
    if (srv.os === "auto") void this.detectOs(srv);
  }

  /** 系统类型为「自动探测」的服务器：首次打开时连上去 `uname -s` 判一下并落库。 */
  private async detectOs(srv: SshServerView): Promise<void> {
    if (this.detecting.has(srv.id)) return;
    this.detecting.add(srv.id);
    try {
      await api.detectSshOs(srv.id);
      this.servers = await api.listSshServers();
    } catch (err) {
      this.toast(`${tr("系统探测失败：")}${errText(err)}`);
    } finally {
      this.detecting.delete(srv.id);
    }
    if (this.root) this.render();
  }

  private async ensureCurrent(srv: SshServerView): Promise<void> {
    const sub = this.currentSub(srv);
    if (sub === "actions") await this.loadDashboard(srv.id);
    else if (sub === "files") await this.loadFiles(srv.id, this.files.get(srv.id)?.path ?? this.defaultPath(srv));
  }

  private async loadDashboard(id: string, force = false): Promise<void> {
    const prev = this.dash.get(id);
    if (prev?.loading || (prev?.data && !force)) return;
    this.dash.set(id, { data: prev?.data ?? null, loading: true, error: "", updatedAt: prev?.updatedAt ?? 0 });
    if (id === this.active) this.render();
    await this.fetchDashboardInto(id, prev);
    if (id === this.active) this.render();
  }

  private async fetchDashboardInto(id: string, prev: DashState | undefined): Promise<void> {
    try {
      const [res, acts] = await Promise.all([api.fetchSshDashboard(id), api.listSshActivity(id).catch(() => [])]);
      this.dash.set(id, { data: res.dashboard, loading: false, error: "", updatedAt: res.updatedAt });
      this.activity.set(id, acts);
    } catch (err) {
      this.dash.set(id, {
        data: prev?.data ?? null,
        loading: false,
        error: errText(err),
        updatedAt: prev?.updatedAt ?? 0,
      });
    }
  }

  private async loadFiles(id: string, path: string, force = false): Promise<void> {
    const prev = this.files.get(id);
    if (!force && prev?.path === path && !prev.error && prev.entries.length) return;
    this.files.set(id, { path, entries: prev?.path === path ? prev.entries : [], loading: true, error: "" });
    if (id === this.active) this.render();
    try {
      const res = await api.listSshFiles(id, path);
      this.files.set(id, { path: res.path, entries: res.entries, loading: false, error: "" });
    } catch (err) {
      this.files.set(id, { path, entries: [], loading: false, error: errText(err) });
    }
    if (id === this.active) this.render();
  }

  private logViewOf(id: string): SshLogViewState {
    return this.logView.get(id) ?? EMPTY_LOG_VIEW;
  }

  /* ------------------------------------------------------------ 渲染 */

  private render(): void {
    if (!this.root) return;
    const win = this.root.querySelector<HTMLElement>(".ssh-win");
    if (!win) return;
    const srv = this.server();
    const monitor = Boolean(srv && this.currentSub(srv) === "monitor");
    const prevTop = win.querySelector<HTMLElement>(".ssh-log-terminal")?.scrollTop ?? 0;
    setHtml(win, `${this.headerHtml()}${this.bodyHtml(srv)}${this.modalHtml()}${this.toastHtml()}`);
    hydrateIcons(win);
    if (monitor && srv) {
      const ms = this.snapshot?.servers.find((s) => s.id === srv.id) ?? null;
      drawSshCharts(win, ms);
      this.restoreLogScroll(win, srv, prevTop);
    }
  }

  /** 日志区的滚动：跟流时贴底；暂停或关掉跟流时保持重绘前的位置。 */
  private restoreLogScroll(win: HTMLElement, srv: SshServerView, prevTop: number): void {
    const term = win.querySelector<HTMLElement>(".ssh-log-terminal");
    if (!term) return;
    const lv = this.logViewOf(srv.id);
    term.scrollTop = lv.follow && !lv.paused ? term.scrollHeight : prevTop;
  }

  private headerHtml(): string {
    return `<header class="ssh-head">
      <div class="ssh-title"><span class="ssh-ico-wrap" data-ico="ssh" data-ico-size="16"></span><span>SSH</span><span class="ssh-subtitle">${tr("远程服务器")}</span></div>
      <div class="ssh-head-dots"><span class="ssh-wdot ok"></span><button class="ssh-wdot close" data-act="close" title="${tr("关闭")}"><span class="ssh-ico-wrap" data-ico="close" data-ico-size="10"></span></button></div>
    </header>`;
  }

  private bodyHtml(srv: SshServerView | null): string {
    const side = sidebarHtml(this.servers, this.active, this.filter);
    const main = srv
      ? this.mainHtml(srv)
      : `<div class="ssh-empty-main">${tr("左侧选一台服务器，或者添加一台新的")}</div>`;
    return `<div class="ssh-body"><aside class="ssh-side">${side}</aside><section class="ssh-main">${main}</section></div>`;
  }

  private mainHtml(srv: SshServerView): string {
    const sub = this.currentSub(srv);
    let content: string;
    if (sub === "actions") content = this.actionsHtml(srv);
    else if (sub === "files") content = this.filesOrEditorHtml(srv);
    else content = monitorPageHtml(this.snapshot?.servers.find((s) => s.id === srv.id) ?? null, this.logViewOf(srv.id));
    return `${tabsHtml(this.tabs, this.servers, this.active)}${heroHtml(srv)}${subbarHtml(srv, sub)}<div class="ssh-content">${content}</div>`;
  }

  private actionsHtml(srv: SshServerView): string {
    const d = this.dash.get(srv.id);
    return dashboardHtml({
      dash: d?.data ?? null,
      loading: d?.loading ?? true,
      error: d?.error ?? "",
      updatedAt: d?.updatedAt ?? 0,
      out: this.out.get(srv.id) ?? null,
      activity: this.activity.get(srv.id) ?? [],
      commands: srv.commands ?? [],
    });
  }

  private filesOrEditorHtml(srv: SshServerView): string {
    const ed = this.editor.get(srv.id);
    if (ed) return editorHtml(srv, ed);
    const st = this.files.get(srv.id) ?? { path: this.defaultPath(srv), entries: [], loading: true, error: "" };
    return filesHtml(srv, st);
  }

  private modalHtml(): string {
    const m = this.modal;
    if (!m) return "";
    if (m.kind === "add") {
      return `${addServerModalHtml(m.form, m.editing)}${m.error ? `<div class="ssh-form-error">${m.error}</div>` : ""}`;
    }
    if (m.kind === "command") return commandModalHtml(m.form, m.editing, m.error);
    if (m.kind === "prompt") return promptModalHtml(m.title, m.label, m.value, m.okLabel);
    return confirmModalHtml(m.title, m.message);
  }

  private toastHtml(): string {
    return this.toastText ? `<div class="ssh-toast" role="status">${this.toastText}</div>` : "";
  }

  /* ------------------------------------------------------------ 弹窗 */

  private closeModal(result: string | null): void {
    const m = this.modal;
    this.modal = null;
    if (!m) return;
    if (m.kind === "prompt") m.resolve(result);
    else if (m.kind === "confirm") m.resolve(result === "ok");
    this.render();
  }

  private prompt(title: string, label: string, value: string, okLabel: string): Promise<string | null> {
    return new Promise((resolve) => {
      this.modal = { kind: "prompt", title, label, value, okLabel, resolve };
      this.render();
    });
  }

  private confirm(title: string, message: string): Promise<boolean> {
    return new Promise((resolve) => {
      this.modal = { kind: "confirm", title, message, resolve };
      this.render();
    });
  }

  private formOf(modal: HTMLElement): SshAddForm {
    const val = (name: string): string => {
      const input = modal.querySelector<HTMLInputElement>(`[name="${name}"]`);
      return input ? input.value.trim() : "";
    };
    return {
      id: this.modal?.kind === "add" ? this.modal.form.id : undefined,
      name: val("name"),
      host: val("host"),
      user: val("user"),
      port: val("port"),
      os: val("os"),
      auth: val("auth"),
      keyPath: val("keyPath"),
      password: modal.querySelector<HTMLInputElement>('[name="password"]')?.value ?? "",
      sudoPassword: modal.querySelector<HTMLInputElement>('[name="sudoPassword"]')?.value ?? "",
    };
  }

  private async saveServerModal(): Promise<void> {
    if (this.modal?.kind !== "add") return;
    const modalEl = this.root?.querySelector<HTMLElement>(".ssh-server-form");
    if (!modalEl) return;
    const form = this.formOf(modalEl);
    const input: SshServerInput = {
      id: form.id,
      name: form.name || undefined,
      host: form.host,
      user: form.user,
      port: Number(form.port) || 22,
      os: form.os,
      auth: form.auth,
      keyPath: form.keyPath || undefined,
      password: form.password || undefined,
      sudoPassword: form.sudoPassword || undefined,
    };
    try {
      const saved = await api.saveSshServer(input);
      this.servers = await api.listSshServers();
      this.modal = null;
      if (!this.tabs.includes(saved.id)) this.tabs.push(saved.id);
      this.active = saved.id;
      this.toast(tr("已保存服务器"));
      void this.ensureCurrent(saved);
    } catch (err) {
      this.modal = { kind: "add", form, editing: Boolean(form.id), error: errText(err) };
    }
    this.render();
  }

  private async deleteServerModal(): Promise<void> {
    if (this.modal?.kind !== "add") return;
    const id = this.modal.form.id;
    if (!id) return;
    try {
      await api.deleteSshServer(id);
      this.servers = await api.listSshServers();
      this.tabs = this.tabs.filter((t) => t !== id);
      if (this.active === id) this.active = "";
      this.modal = null;
      this.toast(tr("已删除服务器"));
    } catch (err) {
      this.toast(errText(err));
    }
    this.render();
  }

  private async saveCommandModal(): Promise<void> {
    if (this.modal?.kind !== "command") return;
    const prevId = this.modal.form.id;
    const srv = this.server();
    const formEl = this.root?.querySelector<HTMLElement>(".ssh-command-form");
    if (!srv || !formEl) return;
    const label = formEl.querySelector<HTMLInputElement>('[name="label"]')?.value ?? "";
    const cmd = formEl.querySelector<HTMLTextAreaElement>('[name="cmd"]')?.value ?? "";
    const confirm = formEl.querySelector<HTMLInputElement>('[name="confirm"]')?.checked ?? true;
    try {
      await api.saveSshCommand(srv.id, { id: prevId, label, cmd, confirm });
      this.servers = await api.listSshServers();
      this.modal = null;
      this.toast(tr("已保存命令"));
    } catch (err) {
      this.modal = {
        kind: "command",
        form: { id: prevId, label, cmd, confirm },
        editing: Boolean(prevId),
        error: errText(err),
      };
    }
    this.render();
  }

  private async deleteCommandModal(): Promise<void> {
    if (this.modal?.kind !== "command") return;
    const srv = this.server();
    const id = this.modal.form.id;
    if (!srv || !id) return;
    try {
      await api.deleteSshCommand(srv.id, id);
      this.servers = await api.listSshServers();
      this.modal = null;
      this.toast(tr("已删除命令"));
    } catch (err) {
      this.toast(errText(err));
    }
    this.render();
  }

  /* ------------------------------------------------------------ 事件 */

  private onClick(ev: MouseEvent): void {
    const target = ev.target as Element | null;
    if (!target || !this.root) return;
    if (this.handleModalClick(target)) return;
    if (this.handleNavClick(target)) return;
    if (this.handleActionClick(target)) return;
    if (this.handleDashClick(target)) return;
    if (this.handleFileClick(target)) return;
    if (this.handleEditorClick(target)) return;
    if (this.handleMonitorClick(target)) return;
  }

  private handleModalClick(target: Element): boolean {
    const btn = target.closest("[data-modal]");
    if (!btn || !this.modal) return false;
    this.runModalAction((btn as HTMLElement).dataset.modal ?? "");
    return true;
  }

  private runModalAction(action: string): void {
    if (action === "cancel") this.closeModal(null);
    else if (action === "delete") void this.deleteServerModal();
    else if (action === "cmd-delete") void this.deleteCommandModal();
    else if (action === "cmd-ok") void this.saveCommandModal();
    else if (action === "ok") this.confirmModalOk();
  }

  private confirmModalOk(): void {
    const m = this.modal;
    if (!m) return;
    if (m.kind === "add") void this.saveServerModal();
    else if (m.kind === "prompt")
      this.closeModal(this.root?.querySelector<HTMLInputElement>("[data-modal-input]")?.value ?? "");
    else if (m.kind === "confirm") this.closeModal("ok");
  }

  private handleNavClick(target: Element): boolean {
    const closeTab = target.closest<HTMLElement>("[data-close-tab]");
    if (closeTab) {
      const id = closeTab.dataset.closeTab ?? "";
      this.tabs = this.tabs.filter((t) => t !== id);
      if (this.active === id) this.active = this.tabs[this.tabs.length - 1] ?? "";
      const next = this.server();
      if (next) void this.ensureCurrent(next);
      this.render();
      return true;
    }
    const tab = target.closest<HTMLElement>("[data-tab]");
    if (tab) {
      this.active = tab.dataset.tab ?? this.active;
      this.render();
      const srv = this.server();
      if (srv) void this.ensureCurrent(srv);
      return true;
    }
    const srvEl = target.closest<HTMLElement>("[data-server]");
    if (srvEl) {
      this.openServer(srvEl.dataset.server ?? "");
      return true;
    }
    const sub = target.closest<HTMLElement>("[data-sub]");
    if (sub) {
      const srv = this.server();
      if (srv && sub.dataset.sub) {
        this.sub[srv.id] = sub.dataset.sub;
        this.render();
        void this.ensureCurrent(srv);
      }
      return true;
    }
    return false;
  }

  private handleActionClick(target: Element): boolean {
    const actEl = target.closest<HTMLElement>("[data-act]");
    if (!actEl) return false;
    const act = actEl.dataset.act ?? "";
    const srv = this.server();
    if (act === "close") this.close();
    else if (act === "out-close") this.closeOutput(srv);
    else if (act === "out-copy") this.copyOutput(srv);
    else if (act === "add-server") this.openServerModal(null);
    else if (act === "edit-server") this.openServerModal(srv);
    else if (srv && act.startsWith("file-")) void this.onFileAction(act);
    return true;
  }

  private closeOutput(srv: SshServerView | null): void {
    if (srv) this.out.delete(srv.id);
    this.render();
  }

  private copyOutput(srv: SshServerView | null): void {
    const out = srv ? this.out.get(srv.id) : null;
    if (out) void navigator.clipboard?.writeText(out.output).catch(() => undefined);
    this.toast(tr("已复制输出"));
  }

  private openServerModal(srv: SshServerView | null): void {
    if (srv?.monitor) return;
    const form = srv ? serverFormFrom(srv) : { ...EMPTY_SERVER_FORM };
    this.modal = { kind: "add", form, editing: Boolean(srv), error: "" };
    this.render();
  }

  private handleDashClick(target: Element): boolean {
    const showOut = target.closest<HTMLElement>("[data-show-out]");
    const refresh = target.closest<HTMLElement>("[data-dash-refresh]");
    const srv = this.server();
    if (!srv) return false;
    if (this.handleCommandClick(target, srv)) return true;
    if (showOut) {
      void this.runAction(srv, showOut.dataset.showOut ?? "");
      return true;
    }
    if (refresh) {
      if ((refresh.dataset.dashRefresh ?? "") === "all" || this.dash.get(srv.id)?.error) this.dash.delete(srv.id);
      void this.loadDashboard(srv.id, true);
      return true;
    }
    return false;
  }

  private handleCommandClick(target: Element, srv: SshServerView): boolean {
    const editEl = target.closest<HTMLElement>("[data-cmd-edit]");
    if (editEl) {
      const c = (srv.commands ?? []).find((x) => x.id === editEl.dataset.cmdEdit);
      if (c)
        this.modal = {
          kind: "command",
          form: { id: c.id, label: c.label, cmd: c.cmd, confirm: c.confirm },
          editing: true,
          error: "",
        };
      this.render();
      return true;
    }
    if (target.closest("[data-cmd-add]")) {
      this.modal = { kind: "command", form: { ...EMPTY_COMMAND_FORM }, editing: false, error: "" };
      this.render();
      return true;
    }
    const runEl = target.closest<HTMLElement>("[data-run-cmd]");
    if (runEl) {
      void this.runCustom(srv, runEl.dataset.runCmd ?? "");
      return true;
    }
    return false;
  }

  private async runCustom(srv: SshServerView, id: string): Promise<void> {
    const c = (srv.commands ?? []).find((x) => x.id === id);
    if (!c) return;
    if (c.confirm) {
      const ok = await this.confirm(tr("执行自定义命令"), `${c.label}\n$ ${c.cmd}`);
      if (!ok) return;
    }
    try {
      const res = await api.runSshSavedCommand(srv.id, id);
      this.out.set(srv.id, { ...res, at: Date.now() });
    } catch (err) {
      this.toast(errText(err));
    }
    this.render();
  }

  private async runAction(srv: SshServerView, actionId: string): Promise<void> {
    try {
      const res = await api.runSshAction(srv.id, actionId);
      this.out.set(srv.id, { ...res, at: Date.now() });
    } catch (err) {
      this.toast(errText(err));
    }
    this.render();
  }

  private handleFileClick(target: Element): boolean {
    const fileAct = target.closest<HTMLElement>("[data-file-act]");
    const srv = this.server();
    if (fileAct && srv) {
      void this.onRowAction(srv, fileAct.dataset.fileAct ?? "", fileAct.dataset.name ?? "");
      return true;
    }
    const fileEl = target.closest<HTMLElement>("[data-file]");
    if (fileEl && srv) {
      const name = fileEl.dataset.file ?? "";
      const st = this.files.get(srv.id);
      const entry: SshFileEntry | undefined = st?.entries.find((e) => e.name === name);
      if (entry?.dir && st) void this.loadFiles(srv.id, joinPath(srv.os, st.path, name), true);
      else if (entry && st) void this.openEditor(srv, st, entry);
      return true;
    }
    return false;
  }

  private async openEditor(srv: SshServerView, st: SshFileState, entry: SshFileEntry): Promise<void> {
    const path = joinPath(srv.os, st.path, entry.name);
    try {
      const res = await api.readSshFile(srv.id, path);
      this.editor.set(srv.id, {
        path,
        content: res.content,
        mtime: res.mtime,
        dirty: false,
        conflict: null,
        busy: false,
      });
    } catch (err) {
      this.toast(errText(err));
    }
    this.render();
  }

  private async onRowAction(srv: SshServerView, action: string, name: string): Promise<void> {
    const st = this.files.get(srv.id);
    if (!st) return;
    const path = joinPath(srv.os, st.path, name);
    if (action === "download") {
      const a = document.createElement("a");
      a.href = api.sshDownloadUrl(srv.id, path);
      a.download = name;
      a.click();
    } else if (action === "rename") {
      const next = await this.prompt(tr("重命名"), tr("新名字"), name, tr("重命名"));
      if (next && next !== name)
        await this.fileOp(srv, () => api.renameSsh(srv.id, path, joinPath(srv.os, st.path, next)));
    } else if (action === "chmod") {
      const mode = await this.prompt(tr("修改权限"), tr("权限（如 644 / 755）"), "644", tr("确定"));
      if (mode) await this.fileOp(srv, () => api.chmodSsh(srv.id, path, mode));
    } else if (action === "delete") {
      const ok = await this.confirm(tr("删除文件"), tr("确定要删除 {p1} 吗？", { p1: path }));
      if (ok) await this.fileOp(srv, () => api.deleteSshFile(srv.id, path));
    }
  }

  private async fileOp(srv: SshServerView, op: () => Promise<void>): Promise<void> {
    try {
      await op();
    } catch (err) {
      this.toast(errText(err));
    }
    const st = this.files.get(srv.id);
    if (st) await this.loadFiles(srv.id, st.path, true);
    this.render();
  }

  private async onFileAction(act: string): Promise<void> {
    const srv = this.server();
    if (!srv) return;
    const st = this.files.get(srv.id) ?? { path: this.defaultPath(srv), entries: [], loading: false, error: "" };
    if (act === "file-refresh") await this.loadFiles(srv.id, st.path, true);
    else if (act === "file-up") await this.loadFiles(srv.id, parentPath(srv.os, st.path), true);
    else if (act === "file-mkdir") {
      const name = await this.prompt(tr("新建文件夹"), tr("文件夹名字"), "", tr("创建"));
      if (name) await this.fileOp(srv, () => api.mkdirSsh(srv.id, joinPath(srv.os, st.path, name)));
    } else if (act === "file-upload") {
      const input = document.createElement("input");
      input.type = "file";
      input.onchange = () => {
        const file = input.files?.[0];
        if (file) void this.uploadPicked(srv, st, file);
      };
      input.click();
    }
    this.render();
  }

  /** 上传：同名文件先确认覆盖，上传中/成功/失败都给一句提示。 */
  private async uploadPicked(srv: SshServerView, st: SshFileState, file: File): Promise<void> {
    const existing = st.entries.find((e) => !e.dir && e.name === file.name);
    if (existing) {
      const ok = await this.confirm(tr("覆盖上传"), tr("服务器上已有同名文件 {p1}，要覆盖吗？", { p1: file.name }));
      if (!ok) return;
    }
    this.toast(tr("正在上传 {p1}…", { p1: file.name }));
    try {
      await api.uploadSshFile(srv.id, joinPath(srv.os, st.path, file.name), file);
      this.toast(tr("已上传"));
      await this.loadFiles(srv.id, st.path, true);
    } catch (err) {
      this.toast(errText(err));
    }
  }

  private handleEditorClick(target: Element): boolean {
    const srv = this.server();
    const ed = srv ? this.editor.get(srv.id) : null;
    if (!srv || !ed) return false;
    if (target.closest("[data-ed-close]")) {
      this.editor.set(srv.id, null);
      this.render();
      return true;
    }
    if (target.closest("[data-ed-save]")) {
      void this.saveEditor(srv, ed);
      return true;
    }
    const conflict = target.closest<HTMLElement>("[data-ed-conflict]");
    if (conflict) {
      void this.resolveConflict(srv, conflict.dataset.edConflict ?? "");
      return true;
    }
    return false;
  }

  private async saveEditor(srv: SshServerView, ed: SshEditorState, force = false): Promise<void> {
    ed.busy = true;
    this.render();
    try {
      const res = await api.writeSshFile(srv.id, ed.path, ed.content, force ? undefined : ed.mtime);
      ed.mtime = res.mtime;
      ed.dirty = false;
      ed.conflict = null;
      this.toast(tr("已保存"));
    } catch (err) {
      if (err instanceof SshApiError && err.code === "conflict") {
        ed.conflict = { mtime: Number(err.data.mtime) || 0 };
      } else this.toast(errText(err));
    }
    ed.busy = false;
    this.render();
  }

  private async resolveConflict(srv: SshServerView, action: string): Promise<void> {
    const ed = this.editor.get(srv.id);
    if (!ed) return;
    if (action === "reload") {
      try {
        const res = await api.readSshFile(srv.id, ed.path);
        ed.content = res.content;
        ed.mtime = res.mtime;
        ed.dirty = false;
        ed.conflict = null;
      } catch (err) {
        this.toast(errText(err));
      }
      this.render();
    } else if (action === "overwrite") {
      await this.saveEditor(srv, ed, true);
    }
  }

  private handleMonitorClick(target: Element): boolean {
    const srv = this.server();
    if (!srv) return false;
    const lv = { ...this.logViewOf(srv.id) };
    if (target.closest("[data-log-raw]")) lv.raw = !lv.raw;
    else if (target.closest("[data-log-pause]")) {
      lv.paused = !lv.paused;
      const ms = this.snapshot?.servers.find((s) => s.id === srv.id) ?? null;
      lv.pausedLogs = lv.paused && ms ? ms.logs.map(([t, line]) => [t, line] as [number, string]) : undefined;
    } else if (target.closest("[data-log-fold]")) lv.folded = !lv.folded;
    else return false;
    this.logView.set(srv.id, lv);
    this.render();
    return true;
  }

  private onInput(ev: Event): void {
    const t = ev.target as HTMLElement | null;
    if (!t) return;
    if (t.dataset.field === "serverFilter") {
      this.filter = (t as HTMLInputElement).value;
      const q = this.filter.trim().toLowerCase();
      for (const node of this.root?.querySelectorAll<HTMLElement>("[data-kind='srv']") ?? []) {
        node.hidden = Boolean(q) && !(node.dataset.search ?? "").includes(q);
      }
      return;
    }
    const srv = this.server();
    if (!srv) return;
    if (t.dataset.field === "logFollow") {
      const lv = { ...this.logViewOf(srv.id), follow: (t as HTMLInputElement).checked };
      this.logView.set(srv.id, lv);
      return;
    }
    if (t.matches("textarea[data-ed-text]")) {
      const ed = this.editor.get(srv.id);
      if (ed) {
        ed.content = (t as HTMLTextAreaElement).value;
        ed.dirty = true;
      }
    }
  }
}
