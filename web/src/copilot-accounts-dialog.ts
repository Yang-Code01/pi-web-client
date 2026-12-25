/**
 * 设置 → 登录 →「GitHub Copilot」多账号管理弹窗。
 *
 * 只管理 pi 官方 `github-copilot` provider 凭据（`copilotAccounts.*` WS 帧）：
 * - 多账号卡：套餐、AI 积分已用/总额、进度条、超额用量、重置时间、单卡/全部刷新；
 * - 添加方式：弹窗内 OAuth 设备码（支持折叠 Enterprise 域名）、粘贴 token、导入当前 auth.json；
 * - 切换写 `auth.json` 由 bridge 加锁完成，下一次请求即生效（无需重启会话）；
 * - 当前模型不是官方 `github-copilot/*` 时在提示里明示。
 */

import { createEl as el } from "./chat.ts";
import { icon } from "./icons.ts";
import { formatCredits } from "./copilot.ts";
import { tr } from "./i18n/index.ts";
import { markSurface, mountOverlay, pushEscLayer, retireOverlay } from "./modal.ts";
import "./copilot-accounts-dialog.css";

interface PoolAccountView {
  id: string;
  login: string;
  enterpriseUrl?: string;
  addedAt: number;
  lastUsedAt?: number;
  isCurrent: boolean;
}

interface QuotaView {
  entitlement: number | null;
  used: number | null;
  remaining: number | null;
  percentRemaining: number | null;
  resetUtc: string | null;
  plan: string | null;
  unlimited: boolean;
  overagePermitted: boolean;
  at: string;
}

interface UsageItem {
  accountId: string;
  login: string;
  quota: QuotaView | null;
  overageCount: number | null;
  invalidAuth: boolean;
  error?: string;
  fetchedAt: number;
}

interface OAuthPending {
  loginId: string;
  userCode: string;
  verificationUri: string;
  expiresAt: number;
  targetLabel?: string;
}

export interface CopilotAccountsHost {
  send: (msg: unknown) => void;
  act: (run: () => void) => void;
  flash: (text: string, bad?: boolean) => void;
  /** 当前会话正在使用的模型 provider（可带 modelId），用于切换后的轻提示。 */
  currentProvider?: () => string | null;
}

function mkBtn(cls: string, text = ""): HTMLButtonElement {
  const b = document.createElement("button");
  if (cls) b.className = cls;
  b.type = "button";
  if (text) b.textContent = text;
  return b;
}

function strOf(v: unknown): string {
  return typeof v === "string" ? v : typeof v === "number" ? String(v) : "";
}

function fmtReset(iso: string | null): string {
  if (!iso) return "—";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "—";
  const d = new Date(t);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function fmtTime(at: number): string {
  const d = new Date(at);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export class CopilotAccountsDialog {
  private readonly host: CopilotAccountsHost;
  private root: HTMLElement | null = null;
  private body: HTMLElement | null = null;
  private footNote: HTMLElement | null = null;
  private esc: (() => void) | null = null;
  private accounts: PoolAccountView[] | null = null;
  private hasUnmanaged = false;
  private usage = new Map<string, UsageItem>();
  private refreshingIds = new Set<string>();
  private refreshingAll = false;
  private busy = false;
  private oauth: OAuthPending | null = null;
  private oauthStarting = false;
  private domainDraft = "";
  private showDomain = false;
  private showTokenForm = false;
  private tokenDraft = "";
  private confirmDelete: PoolAccountView | null = null;
  private banner = "";
  private bannerBad = false;
  private tickTimer: number | null = null;

  constructor(host: CopilotAccountsHost) {
    this.host = host;
  }

  get isOpen(): boolean {
    return Boolean(this.root);
  }

  open(): void {
    if (this.root) return;
    // dialog-geom: Copilot 账号管理居中模态窗（固定宽，内容滚动，不需拖拽与记忆位置）
    const root = markSurface(el("div", "caa-mask"), "window");
    const dlg = el("div", "caa-dialog");
    dlg.setAttribute("role", "dialog");
    dlg.setAttribute("aria-modal", "true");
    dlg.setAttribute("aria-label", tr("GitHub Copilot 多账号管理"));

    const head = el("header", "caa-head");
    const titleWrap = el("div", "caa-title-wrap");
    titleWrap.append(el("div", "caa-title", tr("GitHub Copilot 多账号管理")));
    const sub = el(
      "div",
      "caa-sub",
      tr("管理 pi 官方 github-copilot 凭据；切换后下一轮请求即生效（仅影响使用官方 Copilot 模型的会话）"),
    );
    titleWrap.append(sub);
    const headActs = el("div", "caa-head-acts");
    const refBtn = mkBtn("btn ghost caa-icon-btn");
    refBtn.title = tr("全部刷新额度");
    refBtn.append(icon("refresh", { size: 14 }));
    refBtn.onclick = () => this.refreshUsage(undefined, true);
    const closeBtn = mkBtn("btn ghost caa-icon-btn");
    closeBtn.title = tr("关闭");
    closeBtn.append(icon("close", { size: 14 }));
    closeBtn.onclick = () => this.close();
    headActs.append(refBtn, closeBtn);
    head.append(titleWrap, headActs);

    this.body = el("div", "caa-body");
    const foot = el("footer", "caa-foot");
    this.footNote = el(
      "span",
      "caa-foot-note",
      tr("凭据只保存在本机 bridge 状态目录与 pi 的 auth.json，界面不回显 token。"),
    );
    foot.append(this.footNote);

    dlg.append(head, this.body, foot);
    root.append(dlg);
    mountOverlay(root);
    this.root = root;
    this.esc = pushEscLayer({
      el: root,
      onEsc: () => {
        if (this.confirmDelete) {
          this.confirmDelete = null;
          this.paintBody();
        } else if (this.oauth) {
          this.cancelOAuth();
        } else {
          this.close();
        }
      },
    });
    this.tickTimer = window.setInterval(() => {
      if (this.oauth) this.paintBody();
    }, 1000);
    this.paintBody();
    this.host.send({ type: "copilotAccounts.list" });
    void this.refreshUsage(undefined, false);
  }

  close(): void {
    if (!this.root) return;
    if (this.oauth)
      this.host.act(() => this.host.send({ type: "copilotAccounts.oauth.cancel", loginId: this.oauth?.loginId }));
    this.esc?.();
    this.esc = null;
    if (this.tickTimer !== null) window.clearInterval(this.tickTimer);
    this.tickTimer = null;
    retireOverlay(this.root);
    this.root = null;
    this.body = null;
    this.footNote = null;
    this.oauth = null;
  }

  handleMsg(msg: Record<string, unknown>): boolean {
    if (typeof msg.type !== "string" || !msg.type.startsWith("copilotAccounts.")) return false;
    switch (msg.type) {
      case "copilotAccounts.state":
        this.onStateMsg(msg);
        return true;
      case "copilotAccounts.usage.result":
        this.onUsageMsg(msg);
        return true;
      case "copilotAccounts.oauth.started":
        this.onOAuthStarted(msg);
        return true;
      case "copilotAccounts.oauth.start.error":
        this.oauthStarting = false;
        this.showBanner(strOf(msg.error) || tr("发起登录失败"), true);
        return true;
      case "copilotAccounts.oauth.done":
        this.onOAuthDone(msg);
        return true;
      case "copilotAccounts.action.result":
        this.onActionResult(msg);
        return true;
      default:
        return true;
    }
  }

  private onStateMsg(msg: Record<string, unknown>): void {
    this.accounts = Array.isArray(msg.accounts) ? (msg.accounts as PoolAccountView[]) : [];
    this.hasUnmanaged = Boolean(msg.hasUnmanagedCurrent);
    if (this.root && this.usage.size === 0 && this.accounts.length) this.refreshUsage(undefined, false);
    this.paintBody();
  }

  private onUsageMsg(msg: Record<string, unknown>): void {
    for (const item of Array.isArray(msg.items) ? (msg.items as UsageItem[]) : []) {
      this.usage.set(item.accountId, item);
      this.refreshingIds.delete(item.accountId);
    }
    this.refreshingAll = false;
    this.paintBody();
  }

  private onOAuthStarted(msg: Record<string, unknown>): void {
    this.oauthStarting = false;
    this.oauth = {
      loginId: strOf(msg.loginId),
      userCode: strOf(msg.userCode),
      verificationUri: strOf(msg.verificationUri),
      expiresAt: Number(msg.expiresAt ?? Date.now() + 600_000),
      targetLabel: this.oauthTargetLabel,
    };
    this.paintBody();
  }

  private onOAuthDone(msg: Record<string, unknown>): void {
    this.oauthStarting = false;
    if (this.oauth && strOf(msg.loginId) !== this.oauth.loginId) return;
    this.oauth = null;
    this.oauthTargetLabel = undefined;
    if (msg.ok) {
      const login = strOf(msg.login);
      this.showBanner(
        msg.replaced
          ? tr("已更新 {p1} 的授权凭据", { p1: login })
          : tr("已把 {p1} 加入账号池（尚未切换当前账号）", { p1: login }),
      );
      this.host.send({ type: "copilotAccounts.list" });
      this.refreshUsage(undefined, true);
    } else {
      this.showBanner(strOf(msg.error) || tr("登录未完成"), true);
    }
    this.paintBody();
  }

  private onActionResult(msg: Record<string, unknown>): void {
    this.busy = false;
    this.confirmDelete = null;
    if (!msg.ok) {
      this.showBanner(strOf(msg.error) || tr("操作失败"), true);
      return;
    }
    if (msg.action === "switch") {
      const login = strOf(msg.login);
      this.host.send({ type: "copilotAccounts.list" });
      this.host.send({ type: "auth.list" });
      this.onSwitchDone(login);
      return;
    }
    this.showBanner(
      msg.action === "remove"
        ? tr("已从账号池移除")
        : msg.action === "importCurrent"
          ? tr("已导入当前 auth.json 凭据")
          : tr("已导入 token"),
    );
    this.tokenDraft = "";
    this.showTokenForm = false;
    this.host.send({ type: "copilotAccounts.list" });
    this.refreshUsage(undefined, false);
  }

  private oauthTargetLabel: string | undefined;

  private showBanner(text: string, bad = false): void {
    this.banner = text;
    this.bannerBad = bad;
    this.host.flash(text, bad);
    this.paintBody();
  }

  private onSwitchDone(login: string): void {
    const prov = this.host.currentProvider?.();
    if (prov === "github-copilot") {
      this.showBanner(tr("已切换为 {p1}，下一轮请求生效（对正在运行的官方 Copilot 会话也立即生效）", { p1: login }));
    } else {
      this.showBanner(
        tr("已把当前凭据切换为 {p1}。注意：当前会话用的模型不是官方 github-copilot（{p2}），不会走这份凭据。", {
          p1: login,
          p2: prov ?? "—",
        }),
      );
    }
  }

  private refreshUsage(accountIds?: string[], force = false): void {
    if (force || !accountIds) {
      if (!accountIds) {
        this.refreshingAll = true;
        if (this.accounts) for (const a of this.accounts) this.refreshingIds.add(a.id);
      } else {
        for (const id of accountIds) this.refreshingIds.add(id);
      }
    }
    this.host.send({ type: "copilotAccounts.usage", accountIds, refresh: force });
    this.paintBody();
  }

  private cancelOAuth(): void {
    if (this.oauth)
      this.host.act(() => this.host.send({ type: "copilotAccounts.oauth.cancel", loginId: this.oauth?.loginId }));
    this.oauth = null;
    this.oauthStarting = false;
    this.oauthTargetLabel = undefined;
    this.paintBody();
  }

  // ---------------------------------------------------------------- 渲染

  private paintBody(): void {
    const body = this.body;
    if (!body) return;
    body.replaceChildren();

    if (this.banner) {
      const bar = el("div", `caa-banner${this.bannerBad ? " bad" : ""}`, this.banner);
      const close = mkBtn("caa-link-btn", tr("关闭"));
      close.onclick = () => {
        this.banner = "";
        this.paintBody();
      };
      bar.append(close);
      body.append(bar);
    }

    body.append(this.renderAddPanel());

    if (this.hasUnmanaged) {
      const note = el("div", "caa-unmanaged");
      const txt = el(
        "div",
        "caa-unmanaged-text",
        tr("当前 auth.json 里已登录一个 Copilot 账号，但还没收进多账号池。导入后可在此快速切回。"),
      );
      const btn = mkBtn("btn", tr("导入当前凭据"));
      btn.disabled = this.busy;
      btn.onclick = () => {
        this.busy = true;
        this.host.act(() => this.host.send({ type: "copilotAccounts.importCurrent" }));
        this.paintBody();
      };
      note.append(txt, btn);
      body.append(note);
    }

    const listHead = el("div", "caa-list-head");
    const countText =
      this.accounts === null
        ? tr("读取中…")
        : tr("共 {p1} 个账号 · 当前生效：{p2}", {
            p1: String(this.accounts.length),
            p2: this.accounts.find((a) => a.isCurrent)?.login ?? tr("未匹配池内账号"),
          });
    listHead.append(el("span", "caa-list-title", countText));
    const allRefresh = mkBtn("btn", tr("全部刷新额度"));
    allRefresh.disabled = this.refreshingAll || this.accounts === null || this.accounts.length === 0;
    if (this.refreshingAll) allRefresh.textContent = tr("正在刷新…");
    allRefresh.onclick = () => this.refreshUsage(undefined, true);
    listHead.append(allRefresh);
    body.append(listHead);

    if (this.accounts === null) {
      body.append(el("div", "caa-empty", tr("正在读取账号池…")));
      return;
    }
    if (!this.accounts.length && !this.hasUnmanaged) {
      body.append(
        el(
          "div",
          "caa-empty",
          tr("还没有账号。可在上方通过 OAuth 登录、粘贴 token，或在登录官方 Copilot 后点「导入当前凭据」。"),
        ),
      );
      return;
    }
    const grid = el("div", "caa-grid");
    for (const acc of this.accounts) grid.append(this.renderCard(acc));
    body.append(grid);
  }

  private renderAddPanel(): HTMLElement {
    const box = el("section", "caa-add");
    const row = el("div", "caa-add-row");
    const oauthBtn = mkBtn("btn primary", tr("OAuth 登录新账号"));
    oauthBtn.disabled = this.oauthStarting || Boolean(this.oauth);
    if (this.oauthStarting) oauthBtn.textContent = tr("正在获取设备码…");
    oauthBtn.onclick = () => this.startOAuth(undefined, undefined);

    const tokenToggle = mkBtn("btn", this.showTokenForm ? tr("收起粘贴 token") : tr("粘贴 token"));
    tokenToggle.onclick = () => {
      this.showTokenForm = !this.showTokenForm;
      this.paintBody();
    };

    const domainBtn = mkBtn("caa-link-btn", this.showDomain ? tr("收起企业版域名") : tr("企业版域名（可选）"));
    domainBtn.onclick = () => {
      this.showDomain = !this.showDomain;
      this.paintBody();
    };

    row.append(oauthBtn, tokenToggle, domainBtn);
    box.append(row);

    if (this.showDomain) {
      const domRow = el("div", "caa-inline-row");
      const input = document.createElement("input");
      input.className = "ns-input";
      input.placeholder = tr("GitHub Enterprise 域名，留空 = github.com（如 company.ghe.com）");
      input.value = this.domainDraft;
      input.oninput = () => {
        this.domainDraft = input.value;
      };
      domRow.append(el("span", "settings-hint", tr("下次 OAuth 登录生效")), input);
      box.append(domRow);
    }

    if (this.showTokenForm) {
      const tokRow = el("div", "caa-inline-row");
      const input = document.createElement("input");
      input.className = "ns-input mono";
      input.type = "password";
      input.autocomplete = "new-password";
      input.placeholder = "gho_… / github_pat_…";
      input.value = this.tokenDraft;
      const submit = mkBtn("btn primary", tr("导入"));
      submit.disabled = this.busy || this.tokenDraft.trim().length < 8;
      input.oninput = () => {
        this.tokenDraft = input.value;
        submit.disabled = this.busy || this.tokenDraft.trim().length < 8;
      };
      const doImport = () => {
        const val = input.value.trim();
        if (!val) return;
        this.tokenDraft = "";
        input.value = "";
        this.busy = true;
        this.host.act(() => this.host.send({ type: "copilotAccounts.importToken", token: val }));
        this.paintBody();
      };
      submit.onclick = doImport;
      input.onkeydown = (ev) => {
        if (ev.key === "Enter" && !ev.isComposing) doImport();
      };
      tokRow.append(input, submit);
      box.append(tokRow);
    }

    if (this.oauth) box.append(this.renderOAuthBox(this.oauth));
    return box;
  }

  private renderOAuthBox(p: OAuthPending): HTMLElement {
    const box = el("div", "caa-oauth-box");
    box.dataset.testid = "caa-oauth-box";
    const line1 = el("div", "caa-oauth-line");
    line1.append(
      el(
        "span",
        "",
        p.targetLabel ? tr("{p1} 重新授权中，设备码：", { p1: p.targetLabel }) : tr("请打开验证页并输入设备码："),
      ),
      el("code", "caa-code", p.userCode),
    );
    const copy = mkBtn("btn", tr("复制"));
    copy.onclick = () => {
      void navigator.clipboard?.writeText(p.userCode).catch(() => undefined);
      this.host.flash(tr("已复制设备码"));
    };
    const openBtn = mkBtn("btn primary", tr("打开 GitHub 验证页"));
    openBtn.onclick = () => window.open(p.verificationUri, "_blank", "noopener");
    line1.append(copy, openBtn);

    const line2 = el("div", "caa-oauth-sub");
    const leftSec = Math.max(0, Math.floor((p.expiresAt - Date.now()) / 1000));
    line2.append(el("span", "", `${p.verificationUri} · ${tr("{p1} 秒后过期", { p1: String(leftSec) })}`));
    const cancel = mkBtn("btn ghost", tr("取消"));
    cancel.onclick = () => this.cancelOAuth();
    line2.append(cancel);
    box.append(line1, line2);
    return box;
  }

  private renderCard(acc: PoolAccountView): HTMLElement {
    const card = el("div", `caa-card${acc.isCurrent ? " current" : ""}`);
    card.dataset.accountId = acc.id;
    card.append(this.renderCardHead(acc), this.renderQuota(acc), this.renderCardActions(acc));
    this.appendCardOverlays(card, acc);
    return card;
  }

  private renderCardHead(acc: PoolAccountView): HTMLElement {
    const head = el("div", "caa-card-head");
    const nameBox = el("div", "caa-card-namebox");
    const nameRow = el("div", "caa-card-namerow");
    nameRow.append(el("span", "caa-card-login", acc.login));
    if (acc.isCurrent) nameRow.append(el("span", "lm-pill ok", tr("当前使用")));
    if (acc.enterpriseUrl) nameRow.append(el("span", "lm-pill info", "Enterprise"));
    nameBox.append(nameRow);
    const plan = this.usage.get(acc.id)?.quota?.plan;
    nameBox.append(
      el(
        "div",
        "caa-card-sub",
        plan
          ? tr("套餐：{p1}", { p1: plan })
          : acc.lastUsedAt
            ? tr("上次切换：{p1}", { p1: fmtTime(acc.lastUsedAt) })
            : tr("已加入账号池"),
      ),
    );
    head.append(nameBox);
    const ref = mkBtn("btn ghost caa-icon-btn");
    ref.title = tr("刷新此账号额度");
    ref.append(icon("refresh", { size: 14 }));
    ref.disabled = this.refreshingIds.has(acc.id);
    ref.onclick = () => this.refreshUsage([acc.id], true);
    head.append(ref);
    return head;
  }

  private renderCardActions(acc: PoolAccountView): HTMLElement {
    const acts = el("div", "caa-card-acts");
    const sw = mkBtn(acc.isCurrent ? "btn" : "btn primary", acc.isCurrent ? tr("已在使用") : tr("切换"));
    sw.disabled = acc.isCurrent || this.busy;
    sw.dataset.act = "switch";
    sw.onclick = () => {
      this.busy = true;
      this.host.act(() => this.host.send({ type: "copilotAccounts.switch", accountId: acc.id }));
      this.paintBody();
    };
    const relogin = mkBtn("btn", tr("重新授权"));
    relogin.disabled = this.oauthStarting || Boolean(this.oauth);
    relogin.title = tr("通过 OAuth 重新给这个账号授权（覆盖这张卡的凭据）");
    relogin.onclick = () => {
      this.oauthTargetLabel = acc.login;
      this.startOAuth(acc.enterpriseUrl ?? "", acc.id);
    };
    const tokenBtn = mkBtn("btn ghost", tr("换 token"));
    tokenBtn.title = tr("粘贴新 token 覆盖这张卡");
    tokenBtn.onclick = () => {
      this.reauthTokenFor = this.reauthTokenFor === acc.id ? undefined : acc.id;
      this.paintBody();
    };
    const del = mkBtn("btn ghost caa-danger-btn", tr("移除"));
    del.dataset.act = "remove";
    del.onclick = () => {
      if (acc.isCurrent) {
        this.confirmDelete = acc;
      } else {
        this.busy = true;
        this.host.act(() => this.host.send({ type: "copilotAccounts.remove", accountId: acc.id, clearAuth: false }));
      }
      this.paintBody();
    };
    acts.append(sw, relogin, tokenBtn, del);
    return acts;
  }

  private appendCardOverlays(card: HTMLElement, acc: PoolAccountView): void {
    if (this.reauthTokenFor === acc.id) {
      const row = el("div", "caa-inline-row");
      const input = document.createElement("input");
      input.className = "ns-input mono";
      input.type = "password";
      input.autocomplete = "new-password";
      input.placeholder = tr("粘贴新的 GitHub token 覆盖此卡");
      const ok = mkBtn("btn primary", tr("确定"));
      ok.disabled = this.busy;
      input.onkeydown = (ev) => {
        if (ev.key === "Enter" && !ev.isComposing) ok.click();
      };
      ok.onclick = () => {
        const val = input.value.trim();
        input.value = "";
        if (!val) return;
        this.reauthTokenFor = undefined;
        this.busy = true;
        this.host.act(() => this.host.send({ type: "copilotAccounts.importToken", token: val, accountId: acc.id }));
        this.paintBody();
      };
      row.append(input, ok);
      card.append(row);
    }

    if (this.confirmDelete?.id === acc.id) {
      const box = el("div", "caa-confirm");
      box.append(
        el(
          "div",
          "caa-confirm-text",
          tr("{p1} 是当前正在生效的凭据。从池里移除并同时清掉 auth.json 中的 github-copilot 凭据？", { p1: acc.login }),
        ),
      );
      const btns = el("div", "caa-confirm-btns");
      const cancel = mkBtn("btn", tr("取消"));
      cancel.onclick = () => {
        this.confirmDelete = null;
        this.paintBody();
      };
      const onlyPool = mkBtn("btn", tr("只从池移除"));
      onlyPool.onclick = () => this.removeAccount(acc, false);
      const both = mkBtn("btn caa-danger-btn", tr("确认移除并登出"));
      both.onclick = () => this.removeAccount(acc, true);
      btns.append(cancel, onlyPool, both);
      box.append(btns);
      card.append(box);
    }
  }

  private removeAccount(acc: PoolAccountView, clearAuth: boolean): void {
    this.confirmDelete = null;
    this.busy = true;
    this.host.act(() => this.host.send({ type: "copilotAccounts.remove", accountId: acc.id, clearAuth }));
    this.paintBody();
  }

  private reauthTokenFor: string | undefined;

  private startOAuth(domain: string | undefined, accountId: string | undefined): void {
    this.oauthStarting = true;
    this.oauth = null;
    const payload: Record<string, unknown> = { type: "copilotAccounts.oauth.start" };
    const d = (domain ?? this.domainDraft).trim();
    if (d) payload.domain = d;
    if (accountId) payload.accountId = accountId;
    this.host.send(payload);
    this.paintBody();
  }

  private renderQuota(acc: PoolAccountView): HTMLElement {
    const wrap = el("div", "caa-quota");
    const item = this.usage.get(acc.id);
    if (!item) {
      wrap.append(
        el("div", "caa-quota-placeholder", this.refreshingIds.has(acc.id) ? tr("正在查询额度…") : tr("尚未查询额度")),
      );
      return wrap;
    }
    if (item.quota) {
      const q = item.quota;
      const line = el("div", "caa-quota-line");
      if (q.unlimited) {
        line.append(el("span", "caa-quota-num", tr("额度不限")));
      } else {
        line.append(
          el("span", "caa-quota-num", `${formatCredits(q.used)} / ${formatCredits(q.entitlement)}`),
          el(
            "span",
            "caa-quota-pct",
            tr("剩余 {p1}%", {
              p1: q.percentRemaining !== null ? String(Math.round(q.percentRemaining * 10) / 10) : "—",
            }),
          ),
        );
      }
      wrap.append(line);
      const bar = el("div", "caa-bar");
      const fill = el("div", `caa-bar-fill${(q.percentRemaining ?? 100) < 10 ? " low" : ""}`);
      const pct = q.unlimited ? 100 : Math.max(0, Math.min(100, q.percentRemaining ?? 0));
      fill.style.width = `${pct}%`;
      bar.append(fill);
      wrap.append(bar);
      const meta = el(
        "div",
        "caa-quota-meta",
        `${tr("超额已用 {p1}", { p1: formatCredits(item.overageCount ?? 0) })}${q.overagePermitted ? ` · ${tr("允许超额")}` : ""} · ${tr("重置 {p1}", { p1: fmtReset(q.resetUtc) })}`,
      );
      wrap.append(meta);
    } else if (item.error) {
      wrap.append(el("div", `caa-quota-err${item.invalidAuth ? " bad" : ""}`, item.error));
    } else {
      wrap.append(el("div", "caa-quota-placeholder", tr("暂无额度信息")));
    }
    wrap.append(
      el(
        "div",
        "caa-quota-at",
        `${tr("更新于 {p1}", { p1: fmtTime(item.fetchedAt) })}${this.refreshingIds.has(acc.id) ? ` · ${tr("刷新中…")}` : ""}`,
      ),
    );
    return wrap;
  }
}
