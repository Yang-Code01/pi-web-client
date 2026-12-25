/**
 * 设置 → 登录·凭据 →「分享」模型配置（内网通）的居中弹窗向导（B 方案）：
 * 摘要 +「同时发送 API key」开关 → 搜索/多选好友与群聊 → 发送结果。
 *
 * 挂载点跟本地模型向导同一套（设置控制台 `.st-console` 内，随字号缩放）；
 * 载荷组装与落盘都在桥端（`/api/peer/provider-share/*`），页面只传 providerId / includeKey / 接收人。
 */
import { createEl as el } from "./chat.ts";
import { tr } from "./i18n/index.ts";
import { mergePeerPeople, peerDisabledReason, peerJson, type PeerContact, type PeerView } from "./peer-directory.ts";

export interface ProviderShareSource {
  id: string;
  name: string;
  customDefined?: boolean;
  stored: "api_key" | "oauth" | null;
  baseUrl?: string | null;
  modelCount?: number;
  shareKey?: { mode: "none" | "env" | "command" | "literal"; ref?: string; source: "models" | "auth" };
  extraKeys?: string[];
}

export interface ProviderShareSheetHost {
  mountTarget(): HTMLElement | null;
}

interface Recipient {
  id: string;
  name: string;
  host: string;
  kind: "friend" | "group";
  online: boolean;
}

interface SendRecipientResult {
  peer: string;
  status: "sent" | "queued" | "failed";
  error?: string;
}

interface PeerGroupRow {
  id: string;
  name: string;
  members?: unknown[];
  left?: boolean;
}

function mergeGroups(rows: PeerGroupRow[]): Recipient[] {
  return rows
    .filter((g) => g.id && g.name && g.left !== true)
    .map((g) => ({
      id: g.id,
      name: g.name,
      host: tr("{p1} 人", { p1: String(Array.isArray(g.members) ? g.members.length : 0) }),
      kind: "group" as const,
      online: true,
    }))
    .sort((a, b) => a.name.localeCompare(b.name, "zh"));
}

export class ProviderShareSheet {
  private readonly host: ProviderShareSheetHost;
  private open = false;
  private root: HTMLElement | null = null;
  private provider: ProviderShareSource | null = null;
  private sel = new Set<string>();
  private includeKey = false;
  private search = "";
  private busy = false;
  private error = "";
  private errorKind: "load" | "send" = "load";
  private phase: "loading" | "pick" | "results" = "loading";
  private people: Recipient[] = [];
  private results: SendRecipientResult[] = [];
  private loadSeq = 0;
  private refreshPicker: (() => void) | null = null;
  private escHandler: ((ev: KeyboardEvent) => void) | null = null;

  constructor(host: ProviderShareSheetHost) {
    this.host = host;
  }

  openFor(p: ProviderShareSource): void {
    this.provider = p;
    this.open = true;
    this.sel = new Set();
    this.includeKey = false;
    this.search = "";
    this.busy = false;
    this.error = "";
    this.results = [];
    this.people = [];
    this.phase = "loading";
    if (!this.escHandler) {
      this.escHandler = (ev: KeyboardEvent) => {
        if (ev.key !== "Escape" || !this.open) return;
        if (!this.root?.isConnected) {
          this.close();
          return;
        }
        if (this.busy) return;
        ev.preventDefault();
        ev.stopPropagation();
        this.close();
      };
      document.addEventListener("keydown", this.escHandler, true);
    }
    this.render();
    void this.loadRecipients();
  }

  render(): void {
    if (this.open && this.root && !this.root.isConnected) this.close();
    const target = this.host.mountTarget();
    if (!this.open || !target || !this.provider) {
      this.unmount();
      return;
    }
    if (this.root?.parentElement !== target) {
      this.unmount();
      this.root = el("div", "ps-overlay-host");
      target.append(this.root);
    }
    this.root.replaceChildren(this.buildBackdrop());
  }

  private close(): void {
    this.open = false;
    if (this.escHandler) {
      document.removeEventListener("keydown", this.escHandler, true);
      this.escHandler = null;
    }
    this.phase = "loading";
    this.people = [];
    this.results = [];
    this.refreshPicker = null;
    this.unmount();
  }

  private unmount(): void {
    this.root?.remove();
    this.root = null;
  }

  private async loadRecipients(): Promise<void> {
    const seq = ++this.loadSeq;
    this.phase = "loading";
    this.error = "";
    this.errorKind = "load";
    this.render();
    try {
      const view = await peerJson<PeerView>("/api/peer");
      if (!view.enabled) throw new Error(peerDisabledReason(view));
      const [contacts, groups] = await Promise.all([
        peerJson<{ contacts: PeerContact[] }>("/api/peer/contacts").catch(() => ({ contacts: [] })),
        peerJson<{ ok: boolean; groups: PeerGroupRow[] }>("/api/peer/groups").catch(() => ({ ok: false, groups: [] })),
      ]);
      if (seq !== this.loadSeq || !this.open) return;
      const friends: Recipient[] = mergePeerPeople(view, contacts.contacts ?? []).map((p) => ({
        id: p.nodeId,
        name: p.nickname,
        host: p.hostname,
        kind: "friend" as const,
        online: p.online,
      }));
      this.people = [...friends, ...mergeGroups(groups.groups ?? [])];
      this.phase = "pick";
    } catch (err) {
      if (seq !== this.loadSeq || !this.open) return;
      this.error = (err as Error).message;
      this.phase = "pick";
    }
    this.render();
  }

  private isBuiltin(p: ProviderShareSource): boolean {
    return !p.customDefined && p.stored === "api_key";
  }

  private keyMode(p: ProviderShareSource): "none" | "env" | "command" | "literal" {
    return p.shareKey?.mode ?? "none";
  }

  private blocked(p: ProviderShareSource): boolean {
    return this.isBuiltin(p) && (!this.includeKey || this.keyMode(p) !== "literal");
  }

  private buildBackdrop(): HTMLElement {
    const back = el("div", "ps-backdrop");
    const modal = el("div", "lm-modal ps-modal");
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.setAttribute("aria-label", tr("分享模型配置"));
    const head = el("div", "lm-modal__head");
    head.append(el("span", "lm-modal__title", tr("分享模型配置")));
    const close = el("button", "btn ghost", tr("关闭"));
    close.type = "button";
    close.disabled = this.busy;
    close.onclick = () => this.close();
    head.append(close);
    modal.append(head);
    if (this.phase === "loading") {
      const body = el("div", "lm-modal__body ps-body");
      body.append(el("div", "ps-loading", tr("正在读内网通联系人…")));
      modal.append(body);
    } else if (this.phase === "results") {
      this.appendResults(modal);
    } else {
      this.appendPick(modal);
    }
    back.append(modal);
    return back;
  }

  private keyHint(p: ProviderShareSource): string {
    const mode = this.keyMode(p);
    const ref = p.shareKey?.ref ?? "";
    if (mode === "env") return tr("apiKey 是环境变量引用（{p1}）：只带变量名，不读取也不发送它的值", { p1: ref });
    if (mode === "command") return tr("apiKey 是命令引用（{p1}）：只带引用文本，不在本机执行", { p1: ref });
    if (mode === "none") {
      return this.isBuiltin(p)
        ? tr("未配置 API key，无法分享内置 provider")
        : tr("未配置密钥：只分享定义，对方导入后自己填");
    }
    if (this.isBuiltin(p)) {
      return this.includeKey
        ? tr("将明文附带本机 auth.json 里的 API key")
        : tr("内置 provider：打开此开关才能发送（对方导入时写入 auth.json）");
    }
    return this.includeKey
      ? tr("将明文附带当前 API key（会留在双方聊天记录里）")
      : tr("默认不带；打开后明文附带 API key（会留在双方聊天记录里）");
  }

  private buildSummary(p: ProviderShareSource): HTMLElement {
    const sum = el("div", "ps-sum");
    const title = el("div", "ps-sum__title");
    title.append(el("span", "", p.name));
    if (p.id !== p.name) title.append(el("span", "ps-sum__id mono", p.id));
    if (this.isBuiltin(p)) title.append(el("span", "lm-pill", tr("内置 provider")));
    sum.append(title);
    sum.append(el("div", "ps-sum__sub mono", p.baseUrl ?? tr("（无 baseUrl）")));
    sum.append(
      el(
        "div",
        "ps-sum__sub",
        this.isBuiltin(p)
          ? tr("模型定义由 pi 自带 · 导入只写 auth.json")
          : tr("{p1} 个模型", { p1: String(p.modelCount ?? 0) }),
      ),
    );
    return sum;
  }

  private buildKeyRow(p: ProviderShareSource): HTMLElement {
    const mode = this.keyMode(p);
    const enabled = mode === "literal";
    const wrap = el("div", "ps-key");
    const label = el("label", "lm-chk ps-key__label");
    const cb = el("input");
    cb.type = "checkbox";
    cb.checked = enabled && this.includeKey;
    cb.disabled = !enabled || this.busy;
    cb.onchange = () => {
      this.includeKey = cb.checked;
      this.render();
    };
    label.append(cb, el("span", "", tr("同时发送 API key")));
    wrap.append(label);
    const warn = (this.isBuiltin(p) && this.blocked(p)) || mode === "command";
    wrap.append(el("div", `ps-hint${warn ? " warn" : ""}`, this.keyHint(p)));
    return wrap;
  }

  private buildPickSummary(p: ProviderShareSource): HTMLElement {
    const box = el("div", "ps-stack");
    if (this.error) {
      const alert = el("div", "lm-alert warn");
      const msg =
        this.errorKind === "send"
          ? tr("发送失败：{p1}", { p1: this.error })
          : tr("读不到内网通：{p1}", { p1: this.error });
      alert.append(el("span", "", msg));
      const retry = el("button", "btn", tr("重试"));
      retry.type = "button";
      retry.onclick = () => void (this.errorKind === "send" ? this.send() : this.loadRecipients());
      alert.append(retry);
      box.append(alert);
    }
    box.append(this.buildSummary(p), this.buildKeyRow(p));
    if (!this.isBuiltin(p) && p.extraKeys?.includes("headers")) {
      box.append(el("div", "ps-hint warn", tr("这个配置带有 headers，会原样发给对方（可能包含其他令牌）。")));
    }
    return box;
  }

  private personRow(r: Recipient): HTMLButtonElement {
    const on = this.sel.has(r.id);
    const row = el("button", `ps-person${on ? " on" : ""}`);
    row.type = "button";
    const main = el("span", "ps-person__main");
    main.append(el("span", "ps-pname", r.name), el("span", "ps-phost", r.host));
    let tag = tr("离线");
    if (r.kind === "group") tag = tr("群聊");
    else if (r.online) tag = tr("在线");
    row.append(el("span", "ps-check", on ? "✓" : ""), main, el("span", "ps-ptag", tag));
    row.onclick = () => {
      if (this.busy) return;
      if (this.sel.has(r.id)) this.sel.delete(r.id);
      else this.sel.add(r.id);
      this.refreshPicker?.();
    };
    return row;
  }

  private paintPeopleList(list: HTMLElement): void {
    list.replaceChildren();
    const q = this.search.trim().toLowerCase();
    const visible = this.people.filter((r) => !q || `${r.name} ${r.host}`.toLowerCase().includes(q));
    if (!visible.length) {
      list.append(el("div", "empty ps-empty", q ? tr("没有匹配的人 / 群") : tr("内网通里还没有联系人")));
      return;
    }
    const friends = visible.filter((r) => r.kind === "friend");
    const groups = visible.filter((r) => r.kind === "group");
    if (friends.length) {
      list.append(el("div", "ps-sec", tr("好友")));
      for (const r of friends) list.append(this.personRow(r));
    }
    if (groups.length) {
      list.append(el("div", "ps-sec", tr("群聊")));
      for (const r of groups) list.append(this.personRow(r));
    }
  }

  private appendPick(modal: HTMLElement): void {
    const p = this.provider;
    if (!p) return;
    const body = el("div", "lm-modal__body ps-body");
    body.append(this.buildPickSummary(p));
    body.append(el("div", "ps-sec", tr("发给谁（好友可多选，群聊也可选）")));
    const search = el("input", "ns-input ps-search");
    search.placeholder = tr("按昵称或主机名搜索…");
    search.type = "search";
    search.value = this.search;
    body.append(search);
    const list = el("div", "ps-people");
    body.append(list);
    const foot = el("div", "lm-modal__foot");
    const countEl = el("span", "ps-count");
    foot.append(countEl, el("span", "grow"));
    const cancel = el("button", "btn ghost", tr("取消"));
    cancel.type = "button";
    cancel.disabled = this.busy;
    cancel.onclick = () => this.close();
    const send = el("button", "btn primary", tr("发送"));
    send.type = "button";
    send.onclick = () => void this.send();
    foot.append(cancel, send);
    const refresh = (): void => {
      this.paintPeopleList(list);
      countEl.textContent = this.sel.size ? tr("已选 {p1} 个", { p1: String(this.sel.size) }) : tr("还没选接收人");
      send.disabled = this.busy || this.sel.size === 0 || this.blocked(p);
      send.textContent = this.busy ? tr("发送中…") : tr("发送");
    };
    this.refreshPicker = refresh;
    search.oninput = () => {
      this.search = search.value;
      refresh();
    };
    refresh();
    modal.append(body, foot);
  }

  private appendResults(modal: HTMLElement): void {
    const body = el("div", "lm-modal__body ps-body");
    body.append(el("div", "ps-sec", tr("发送结果")));
    for (const r of this.results) {
      const who = this.people.find((x) => x.id === r.peer);
      const row = el("div", "ps-res");
      let whoText = r.peer;
      if (who) whoText = who.kind === "group" ? `${tr("群 · ")}${who.name}` : who.name;
      row.append(el("span", "", whoText));
      let text = tr("失败：{p1}", { p1: r.error ?? tr("未知原因") });
      if (r.status === "sent") text = tr("已发送");
      else if (r.status === "queued") text = tr("离线，已排队");
      row.append(el("span", `ps-res__${r.status}`, text));
      body.append(row);
    }
    body.append(el("div", "ps-hint", tr("卡片已出现在内网通会话里。")));
    const foot = el("div", "lm-modal__foot");
    foot.append(el("span", "grow"));
    const done = el("button", "btn primary", tr("完成"));
    done.type = "button";
    done.onclick = () => this.close();
    foot.append(done);
    modal.append(body, foot);
  }

  private async send(): Promise<void> {
    const p = this.provider;
    if (!p || this.busy) return;
    if (!this.sel.size || this.blocked(p)) return;
    this.busy = true;
    this.error = "";
    this.errorKind = "send";
    this.render();
    try {
      const data = await peerJson<{ recipients: SendRecipientResult[] }>("/api/peer/provider-share/send", {
        method: "POST",
        body: JSON.stringify({ providerId: p.id, includeKey: this.includeKey, recipients: [...this.sel] }),
      });
      this.results = Array.isArray(data.recipients) ? data.recipients : [];
      this.sel = new Set();
      this.phase = "results";
    } catch (err) {
      this.error = (err as Error).message;
    }
    this.busy = false;
    this.render();
  }
}
