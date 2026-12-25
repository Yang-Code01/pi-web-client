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
import { fmtTime, tr } from "./i18n/index.ts";
import { markSurface, mountOverlay, pushEscLayer, retireOverlay } from "./modal.ts";
import {
  appendAccountBadges,
  fmtResetDate,
  formatCliSyncBanner,
  mkBtn,
  strOf,
  trustedGithubUrl,
  type PoolAccountView,
} from "./copilot-accounts-helpers.ts";
import "./copilot-accounts-dialog.css";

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
  currentProvider?: () => string | null;
  currentSessionId?: () => string | null;
}

const ACTION_TIMEOUT_MS = 15_000;
const SYNC_TIMEOUT_MS = 45_000;

export class CopilotAccountsDialog {
  private readonly host: CopilotAccountsHost;
  private root: HTMLElement | null = null;
  private body: HTMLElement | null = null;
  private esc: (() => void) | null = null;
  private accounts: PoolAccountView[] | null = null;
  private hasUnmanaged = false;
  private usage = new Map<string, UsageItem>();
  private refreshingIds = new Set<string>();
  private busy = false;
  private busyTimer: ReturnType<typeof setTimeout> | null = null;
  private oauth: OAuthPending | null = null;
  private oauthStarting = false;
  private oauthCancelled = false;
  private oauthCountdown: HTMLElement | null = null;
  private domainDraft = "";
  private showDomain = false;
  private showTokenForm = false;
  private showReauthToken: string | undefined;
  private confirmDelete: PoolAccountView | null = null;
  private banner = "";
  private bannerBad = false;
  private tickTimer: ReturnType<typeof setInterval> | null = null;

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
    titleWrap.append(
      el(
        "div",
        "caa-sub",
        tr("管理 pi 官方 github-copilot 凭据；切换后下一轮请求即生效（仅影响使用官方 Copilot 模型的会话）"),
      ),
    );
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
    foot.append(
      el("span", "caa-foot-note", tr("凭据只保存在本机 bridge 状态目录与 pi 的 auth.json，界面不回显 token。")),
    );
    dlg.append(head, this.body, foot);
    root.append(dlg);
    mountOverlay(root);
    this.root = root;
    this.esc = pushEscLayer({ el: root, onEsc: () => this.onEscape() });
    // 倒计时只更新文本节点（不重建整棵 DOM，避免输入框丢焦点），并顺带检测口令弹窗取消后的 busy 解锁
    this.tickTimer = setInterval(() => this.tick(), 1000);
    this.paintBody();
    this.host.send({ type: "copilotAccounts.list", autoSync: true });
    // 两段式拉额度：先把 bridge 缓存（或本弹窗内存里的上次快照）画出来，再强制拉最新覆盖
    this.refreshUsage(undefined, false);
    setTimeout(() => {
      if (this.root) this.refreshUsage(undefined, true);
    }, 80);
  }

  close(): void {
    if (!this.root) return;
    // 取消当前连接上所有在飞的 OAuth（包括 oauth.started 还没回来的 oauthStarting 阶段）
    this.host.send({ type: "copilotAccounts.oauth.cancelAll" });
    this.oauthCancelled = true;
    this.esc?.();
    this.esc = null;
    if (this.tickTimer !== null) clearInterval(this.tickTimer);
    this.clearBusyTimer();
    this.tickTimer = null;
    retireOverlay(this.root);
    this.root = null;
    this.body = null;
    this.oauthCountdown = null;
    this.oauth = null;
    this.oauthStarting = false;
    this.busy = false;
  }

  private onEscape(): void {
    if (this.confirmDelete) {
      this.confirmDelete = null;
      this.paintBody();
    } else if (this.oauth || this.oauthStarting) {
      this.cancelOAuth();
    } else {
      this.close();
    }
  }

  private tick(): void {
    if (this.oauthCountdown && this.oauth) {
      const left = Math.max(0, Math.floor((this.oauth.expiresAt - Date.now()) / 1000));
      this.oauthCountdown.textContent = `${tr("{p1} 秒后过期", { p1: String(left) })}`;
    }
  }

  // ---------------------------------------------------------------- WS 帧处理

  private readonly frameHandlers: Record<string, (msg: Record<string, unknown>) => void> = {
    "copilotAccounts.state": (msg) => {
      const next = Array.isArray(msg.accounts) ? (msg.accounts as PoolAccountView[]) : [];
      this.accounts = next;
      this.hasUnmanaged = Boolean(msg.hasUnmanagedCurrent);
      if (!this.root) return;
      const missing = next.filter((a) => !this.usage.has(a.id) && !this.refreshingIds.has(a.id)).map((a) => a.id);
      if (missing.length) this.refreshUsage(missing, false);
      else this.paintBody();
    },
    "copilotAccounts.sync.result": (msg) => {
      if (!this.root) return;
      const res = formatCliSyncBanner(msg, msg.auto === true);
      this.showBanner(res.text, res.bad);
    },
    "copilotAccounts.usage.result": (msg) => this.onUsageResult(msg),
    "copilotAccounts.oauth.started": (msg) => this.onOAuthStarted(msg),
    "copilotAccounts.oauth.start.error": (msg) => {
      this.oauthStarting = false;
      if (this.root) this.showBanner(strOf(msg.error) || tr("发起登录失败"), true);
    },
    "copilotAccounts.oauth.done": (msg) => this.onOAuthDone(msg),
    "copilotAccounts.action.result": (msg) => this.onActionResult(msg),
  };

  handleMsg(msg: Record<string, unknown>): boolean {
    if (msg.type === "need-stepup") {
      this.releaseBusy();
      this.showBanner(tr("口令验证已过期，刚才的操作没有执行，请重试"), true);
      return false;
    }
    if (typeof msg.type !== "string" || !msg.type.startsWith("copilotAccounts.")) return false;
    const handler = this.frameHandlers[msg.type];
    if (!handler) return false;
    handler(msg);
    return true;
  }

  private onOAuthStarted(msg: Record<string, unknown>): void {
    if (!this.root || this.oauthCancelled) {
      this.host.send({ type: "copilotAccounts.oauth.cancel", loginId: strOf(msg.loginId) });
      return;
    }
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

  private onUsageResult(msg: Record<string, unknown>): void {
    const items = Array.isArray(msg.items) ? (msg.items as UsageItem[]) : [];
    for (const item of items) {
      this.usage.set(item.accountId, item);
      this.refreshingIds.delete(item.accountId);
    }
    if (this.root) this.paintBody();
  }

  private onOAuthDone(msg: Record<string, unknown>): void {
    this.oauthStarting = false;
    if (this.oauth && strOf(msg.loginId) !== this.oauth.loginId) return;
    this.oauth = null;
    this.oauthCountdown = null;
    this.oauthTargetLabel = undefined;
    if (msg.cancelled) {
      if (this.root) this.paintBody();
      return;
    }
    if (msg.ok) {
      const login = strOf(msg.login);
      this.showBanner(
        msg.replaced
          ? tr("已更新 {p1} 的授权凭据", { p1: login })
          : tr("已把 {p1} 加入账号池（尚未切换当前账号）", { p1: login }),
      );
      this.host.send({ type: "copilotAccounts.list" });
      this.refreshUsage(undefined, true);
    } else if (this.root) {
      this.showBanner(strOf(msg.error) || tr("登录未完成"), true);
    }
  }

  private onActionResult(msg: Record<string, unknown>): void {
    this.releaseBusy();
    if (!this.root) return;
    this.confirmDelete = null;
    this.showReauthToken = undefined;
    if (!msg.ok) {
      this.showBanner(strOf(msg.error) || tr("操作失败"), true);
      return;
    }
    this.handleActionSuccess(strOf(msg.action), strOf(msg.login), msg);
  }

  private handleActionSuccess(action: string, login: string, msg: Record<string, unknown>): void {
    this.host.send({ type: "copilotAccounts.list" });
    if (action === "switch") {
      this.host.send({ type: "auth.list" });
      this.onSwitchDone(login);
      return;
    }
    if (action === "syncCli") {
      const res = formatCliSyncBanner(msg.sync, false);
      this.showBanner(res.text, res.bad);
      this.refreshUsage(undefined, false);
      return;
    }
    this.showBanner(
      action === "remove"
        ? tr("已从账号池移除")
        : action === "importCurrent"
          ? tr("已导入当前 auth.json 凭据")
          : tr("已导入 token"),
    );
    this.showTokenForm = false;
    this.refreshUsage(undefined, false);
  }

  private oauthTargetLabel: string | undefined;

  private showBanner(text: string, bad = false): void {
    this.banner = text;
    this.bannerBad = bad;
    this.host.flash(text, bad);
    if (this.root) this.paintBody();
  }

  private onSwitchDone(login: string): void {
    const prov = this.host.currentProvider?.();
    if (!prov || prov === "github-copilot") {
      this.showBanner(tr("已切换为 {p1}，下一轮请求生效（对正在运行的官方 Copilot 会话也立即生效）", { p1: login }));
    } else {
      this.showBanner(
        tr("已把当前凭据切换为 {p1}。注意：当前会话用的模型不是官方 github-copilot（{p2}），不会走这份凭据。", {
          p1: login,
          p2: prov,
        }),
      );
    }
  }

  // ---------------------------------------------------------------- 统一守卫动作（防 busy 卡死）

  private clearBusyTimer(): void {
    if (this.busyTimer !== null) clearTimeout(this.busyTimer);
    this.busyTimer = null;
  }

  private releaseBusy(): void {
    this.clearBusyTimer();
    this.busy = false;
  }

  /**
   * 发一个需要 `act()` 包住的写操作：
   * - 15s 无回包兜底解锁；
   * - 若用户在公网口令框点了取消/按 Esc（`App.act` 把 pending 清空了），2 秒内弹窗消失且未收到回包时自动解锁。
   */
  private sendGuarded(build: () => Record<string, unknown>, timeoutMs = ACTION_TIMEOUT_MS): void {
    if (this.busy) return;
    this.busy = true;
    this.banner = "";
    let ran = false;
    this.host.act(() => {
      ran = true;
      this.host.send(build());
    });
    if (ran) {
      this.clearBusyTimer();
      this.busyTimer = setTimeout(() => {
        if (this.busy) {
          this.releaseBusy();
          if (this.root) this.showBanner(tr("操作超时或口令验证已取消，请重试"), true);
          else this.paintBody();
        }
      }, timeoutMs);
    } else {
      // 还在等公网口令框：口令框（.modal）一旦不在了就说明用户取消或已提交，给个短延时看回包有没有到
      const started = Date.now();
      const iv = setInterval(() => {
        if (!this.busy || Date.now() - started > timeoutMs) {
          clearInterval(iv);
          if (this.busy) {
            this.releaseBusy();
            if (this.root) this.paintBody();
          }
          return;
        }
        if (!document.querySelector(".modal")) {
          clearInterval(iv);
          setTimeout(() => {
            if (this.busy) {
              this.releaseBusy();
              if (this.root) this.paintBody();
            }
          }, 500);
        }
      }, 300);
    }
    this.paintBody();
  }

  private refreshUsage(accountIds?: string[], force = false): void {
    if (!this.root) return;
    const ids = accountIds ?? (this.accounts ?? []).map((a) => a.id);
    for (const id of ids) this.refreshingIds.add(id);
    this.host.send({ type: "copilotAccounts.usage", accountIds, refresh: force });
    this.paintBody();
  }

  private cancelOAuth(): void {
    this.oauthCancelled = true;
    this.oauthStarting = false;
    if (this.oauth) this.host.send({ type: "copilotAccounts.oauth.cancel", loginId: this.oauth.loginId });
    else this.host.send({ type: "copilotAccounts.oauth.cancelAll" });
    this.oauth = null;
    this.oauthCountdown = null;
    this.oauthTargetLabel = undefined;
    this.paintBody();
  }

  // ---------------------------------------------------------------- 渲染

  private paintBody(): void {
    const body = this.body;
    if (!body) return;
    body.replaceChildren();
    this.oauthCountdown = null;
    if (this.banner) body.append(this.renderBanner());
    body.append(this.renderAddPanel());
    if (this.hasUnmanaged) body.append(this.renderUnmanagedNote());
    body.append(this.renderListHead());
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

  private renderBanner(): HTMLElement {
    const bar = el("div", `caa-banner${this.bannerBad ? " bad" : ""}`);
    bar.append(el("span", "", this.banner));
    const close = mkBtn("caa-link-btn", tr("关闭"));
    close.onclick = () => {
      this.banner = "";
      this.paintBody();
    };
    bar.append(close);
    return bar;
  }

  private renderUnmanagedNote(): HTMLElement {
    const note = el("div", "caa-unmanaged");
    note.append(
      el(
        "div",
        "caa-unmanaged-text",
        tr("当前 auth.json 里已登录一个 Copilot 账号，但还没收进多账号池。导入后可在此快速切回。"),
      ),
    );
    const btn = mkBtn("btn", tr("导入当前凭据"));
    btn.disabled = this.busy;
    btn.onclick = () => this.sendGuarded(() => ({ type: "copilotAccounts.importCurrent" }));
    note.append(btn);
    return note;
  }

  private renderListHead(): HTMLElement {
    const listHead = el("div", "caa-list-head");
    const countText =
      this.accounts === null
        ? tr("读取中…")
        : tr("共 {p1} 个账号 · 当前生效：{p2}", {
            p1: String(this.accounts.length),
            p2: this.accounts.find((a) => a.isCurrent)?.login ?? tr("未匹配池内账号"),
          });
    listHead.append(el("span", "caa-list-title", countText));
    const anyRefreshing = (this.accounts ?? []).some((a) => this.refreshingIds.has(a.id));
    const allRefresh = mkBtn("btn", anyRefreshing ? tr("正在刷新…") : tr("全部刷新额度"));
    allRefresh.disabled = anyRefreshing || this.accounts === null || this.accounts.length === 0;
    allRefresh.onclick = () => this.refreshUsage(undefined, true);
    listHead.append(allRefresh);
    return listHead;
  }

  private renderAddPanel(): HTMLElement {
    const box = el("section", "caa-add");
    const row = el("div", "caa-add-row");
    const oauthBtn = mkBtn("btn primary", this.oauthStarting ? tr("正在获取设备码…") : tr("OAuth 登录新账号"));
    oauthBtn.disabled = this.oauthStarting || Boolean(this.oauth);
    oauthBtn.onclick = () => this.startOAuth(undefined, undefined);

    const tokenToggle = mkBtn("btn", this.showTokenForm ? tr("收起粘贴 token") : tr("粘贴 token"));
    tokenToggle.onclick = () => {
      this.showTokenForm = !this.showTokenForm;
      this.paintBody();
    };
    const cliSyncBtn = mkBtn("btn", tr("同步 Copilot CLI"));
    cliSyncBtn.disabled = this.busy;
    cliSyncBtn.title = tr("扫描本机 Copilot CLI 已登录账号并补充到账号池（不覆盖已有凭据）");
    cliSyncBtn.onclick = () => this.sendGuarded(() => ({ type: "copilotAccounts.syncCli" }), SYNC_TIMEOUT_MS);

    const domainBtn = mkBtn("caa-link-btn", this.showDomain ? tr("收起企业版域名") : tr("企业版域名（可选）"));
    domainBtn.onclick = () => {
      this.showDomain = !this.showDomain;
      this.paintBody();
    };
    row.append(oauthBtn, tokenToggle, cliSyncBtn, domainBtn);
    box.append(row);

    if (this.showDomain) box.append(this.renderDomainRow());
    if (this.showTokenForm) box.append(this.renderTokenRow());
    if (this.oauth) box.append(this.renderOAuthBox(this.oauth));
    return box;
  }

  private renderDomainRow(): HTMLElement {
    const domRow = el("div", "caa-inline-row");
    const input = document.createElement("input");
    input.className = "ns-input";
    input.placeholder = tr("GitHub Enterprise 域名，留空 = github.com（如 company.ghe.com）");
    input.value = this.domainDraft;
    input.oninput = () => {
      this.domainDraft = input.value;
    };
    domRow.append(el("span", "settings-hint", tr("下次 OAuth 登录生效")), input);
    return domRow;
  }

  private renderTokenRow(): HTMLElement {
    const tokRow = el("div", "caa-inline-row");
    const input = document.createElement("input");
    input.className = "ns-input mono";
    input.type = "password";
    input.autocomplete = "new-password";
    input.placeholder = "gho_… / github_pat_…";
    const submit = mkBtn("btn primary", tr("导入"));
    submit.disabled = this.busy;
    const doImport = () => {
      const val = input.value.trim();
      input.value = "";
      if (!val) return;
      this.sendGuarded(() => ({
        type: "copilotAccounts.importToken",
        token: val,
        domain: this.showDomain ? this.domainDraft.trim() : "",
      }));
    };
    const syncBtn = () => {
      submit.disabled = this.busy || input.value.trim().length < 8;
    };
    syncBtn();
    input.oninput = syncBtn;
    submit.onclick = doImport;
    input.onkeydown = (ev) => {
      if (ev.key === "Enter" && !ev.isComposing && !submit.disabled) doImport();
    };
    tokRow.append(input, submit);
    return tokRow;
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
    const link = el("a", "btn primary caa-oauth-link", tr("打开 GitHub 验证页"));
    const safeUrl = trustedGithubUrl(p.verificationUri);
    if (safeUrl) {
      link.href = safeUrl;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
    } else {
      link.setAttribute("aria-disabled", "true");
    }
    line1.append(copy, link);

    const line2 = el("div", "caa-oauth-sub");
    this.oauthCountdown = el(
      "span",
      "",
      tr("{p1} 秒后过期", { p1: String(Math.max(0, Math.floor((p.expiresAt - Date.now()) / 1000))) }),
    );
    line2.append(el("span", "", `${p.verificationUri} · `), this.oauthCountdown);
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
    appendAccountBadges(nameRow, acc);
    nameBox.append(nameRow);
    const plan = this.usage.get(acc.id)?.quota?.plan;
    const sub = plan
      ? tr("套餐：{p1}", { p1: plan })
      : acc.lastUsedAt
        ? tr("上次切换：{p1}", { p1: fmtTime(acc.lastUsedAt) })
        : tr("已加入账号池");
    nameBox.append(el("div", "caa-card-sub", sub));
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
      const sessionId = this.host.currentSessionId?.() ?? "";
      this.sendGuarded(() => ({ type: "copilotAccounts.switch", accountId: acc.id, sessionId }));
    };
    const relogin = mkBtn("btn", tr("重新授权"));
    relogin.disabled = this.oauthStarting || Boolean(this.oauth);
    relogin.title = tr("通过 OAuth 重新给这个账号授权（覆盖这张卡的凭据）");
    relogin.onclick = () => {
      this.oauthCancelled = false;
      this.oauthTargetLabel = acc.login;
      this.startOAuth(acc.enterpriseUrl ?? "", acc.id);
    };
    const tokenBtn = mkBtn("btn ghost", tr("换 token"));
    tokenBtn.title = tr("粘贴新 token 覆盖这张卡");
    tokenBtn.onclick = () => {
      this.showReauthToken = this.showReauthToken === acc.id ? undefined : acc.id;
      this.paintBody();
    };
    const del = mkBtn("btn ghost caa-danger-btn", tr("移除"));
    del.dataset.act = "remove";
    del.disabled = this.busy;
    del.onclick = () => {
      if (acc.isCurrent) this.confirmDelete = acc;
      else this.removeAccount(acc, false);
      this.paintBody();
    };
    acts.append(sw, relogin, tokenBtn, del);
    return acts;
  }

  private appendCardOverlays(card: HTMLElement, acc: PoolAccountView): void {
    if (this.showReauthToken === acc.id) card.append(this.renderCardTokenRow(acc));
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

  private renderCardTokenRow(acc: PoolAccountView): HTMLElement {
    const row = el("div", "caa-inline-row");
    const input = document.createElement("input");
    input.className = "ns-input mono";
    input.type = "password";
    input.autocomplete = "new-password";
    input.placeholder = tr("粘贴新的 GitHub token 覆盖此卡");
    const ok = mkBtn("btn primary", tr("确定"));
    ok.onclick = () => {
      const val = input.value.trim();
      input.value = "";
      if (!val) return;
      this.sendGuarded(() => ({
        type: "copilotAccounts.importToken",
        token: val,
        accountId: acc.id,
        domain: acc.enterpriseUrl ?? "",
      }));
    };
    input.onkeydown = (ev) => {
      if (ev.key === "Enter" && !ev.isComposing) ok.click();
    };
    row.append(input, ok);
    return row;
  }

  private removeAccount(acc: PoolAccountView, clearAuth: boolean): void {
    this.sendGuarded(() => ({ type: "copilotAccounts.remove", accountId: acc.id, clearAuth }));
  }

  private startOAuth(domain: string | undefined, accountId: string | undefined): void {
    this.oauthStarting = true;
    this.oauthCancelled = false;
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
    const busyHere = this.refreshingIds.has(acc.id);
    if (!item) {
      wrap.append(el("div", "caa-quota-placeholder", busyHere ? tr("正在查询额度…") : tr("尚未查询额度")));
      return wrap;
    }
    if (item.quota) {
      const q = item.quota;
      const line = el("div", "caa-quota-line");
      if (q.unlimited) {
        line.append(el("span", "caa-quota-num", tr("额度不限")));
      } else {
        const pct = q.percentRemaining !== null ? String(Math.round(q.percentRemaining * 10) / 10) : "—";
        line.append(
          el("span", "caa-quota-num", `${formatCredits(q.used)} / ${formatCredits(q.entitlement)}`),
          el("span", "caa-quota-pct", tr("剩余 {p1}%", { p1: pct })),
        );
      }
      wrap.append(line);
      const bar = el("div", "caa-bar");
      const fill = el("div", `caa-bar-fill${(q.percentRemaining ?? 100) < 10 ? " low" : ""}`);
      fill.style.width = `${q.unlimited ? 100 : Math.max(0, Math.min(100, q.percentRemaining ?? 0))}%`;
      bar.append(fill);
      wrap.append(bar);
      const overage = `${tr("超额已用 {p1}", { p1: formatCredits(item.overageCount ?? 0) })}${q.overagePermitted ? ` · ${tr("允许超额")}` : ""} · ${tr("重置 {p1}", { p1: fmtResetDate(q.resetUtc) })}`;
      wrap.append(el("div", "caa-quota-meta", overage));
    } else if (item.error) {
      wrap.append(el("div", `caa-quota-err${item.invalidAuth ? " bad" : ""}`, item.error));
    } else {
      wrap.append(el("div", "caa-quota-placeholder", tr("暂无额度信息")));
    }
    wrap.append(
      el(
        "div",
        "caa-quota-at",
        `${tr("更新于 {p1}", { p1: fmtTime(item.fetchedAt) })}${busyHere ? ` · ${tr("刷新中…")}` : ""}`,
      ),
    );
    return wrap;
  }
}
