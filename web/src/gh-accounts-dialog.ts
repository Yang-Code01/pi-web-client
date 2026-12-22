/**
 * gh 身份按钮 + 居中工具 Dialog（评审面板与 GithubPanel 共用）。
 */
import { githubApi } from "./api.ts";
import { createEl as el } from "./chat.ts";
import { ghAccountsApi } from "./gh-accounts-api.ts";
import type { GhCardActions, GhCardData } from "./gh-setup.ts";
import { ghSourceLabel, type GhAccountDetail, type GithubStateView } from "./github-shared.ts";
import { errText, tr } from "./i18n/index.ts";
import { markSurface, mountOverlay, pushEscLayer, retireOverlay } from "./modal.ts";
import "./gh-accounts-dialog.css";

const DEVICE_URL = "https://github.com/login/device";
const ICO_REFRESH = "M21 12a9 9 0 1 1-2.6-6.4M21 4v5h-5";
const ICO_CLOSE = "M18 6 6 18M6 6l12 12";
const ICO_CHEV = "m6 9 6 6 6-6";
const ICO_MORE = "M5 12h.01M12 12h.01M19 12h.01";
const ICO_PLUS = "M12 5v14M5 12h14";
const ICO_KEY = "M21 2l-2 2m-7.6 7.6a5.5 5.5 0 1 1-7.8 7.8 5.5 5.5 0 0 1 7.8-7.8Zm0 0L15.5 7.5m0 0 3 3L22 7l-3-3";
const ICO_EXT = "M14 4h6v6M10 14 20 4M20 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h5";

function svgIcon(pathD: string): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.5");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  const p = document.createElementNS(ns, "path");
  p.setAttribute("d", pathD);
  svg.append(p);
  return svg;
}

function mkBtn(cls: string, text = ""): HTMLButtonElement {
  const b = document.createElement("button");
  if (cls) b.className = cls;
  b.type = "button";
  if (text) b.textContent = text;
  return b;
}

function normPath(p: string): string {
  return p.replace(/[\\/]+$/, "").toLowerCase();
}

function sameRoot(a: string, b: string): boolean {
  return Boolean(a && b && normPath(a) === normPath(b));
}

function sourceBadgeCls(source?: string): string {
  if (source === "session") return "accent";
  if (source === "workspace" || source === "project" || source === "active") return "ok";
  if (source === "pat-only") return "review";
  return "";
}

function fmtAge(ts: number): string {
  const sec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (sec < 30) return tr("刚刚");
  if (sec < 120) return tr("{p1} 秒前", { p1: sec });
  return tr("{p1} 分钟前", { p1: Math.round(sec / 60) });
}

function fmtReset(resetAt: number): string {
  const min = Math.max(1, Math.round((resetAt - Date.now()) / 60_000));
  return tr("{p1} 分钟后重置", { p1: min });
}

function renderAccountBadges(
  acc: { login: string; kind: "gh" | "pat"; active: boolean },
  st: GithubStateView,
  hasPat: boolean,
): HTMLElement {
  const badges = el("span", "ghd-acct-badges");
  badges.append(
    el("span", `ghd-badge ${acc.kind === "pat" ? "review" : ""}`.trim(), acc.kind === "pat" ? tr("PAT") : "gh"),
  );
  if (st.workspaceAccount === acc.login) badges.append(el("span", "ghd-badge ok", tr("工作区默认")));
  if (st.globalAccount === acc.login) badges.append(el("span", "ghd-badge accent", tr("全局默认")));
  if (acc.active && acc.kind === "gh") badges.append(el("span", "ghd-badge", tr("系统 active")));
  if (hasPat && acc.kind === "gh") badges.append(el("span", "ghd-badge review", tr("含 PAT")));
  return badges;
}

function renderCurrentAvatar(login: string, avatarUrl?: string): HTMLElement {
  const av = el("span", "ghid-avatar lg");
  if (avatarUrl) {
    const img = document.createElement("img");
    img.src = avatarUrl;
    img.alt = login;
    av.append(img);
  } else av.textContent = login[0].toUpperCase();
  return av;
}

function renderCurrentMeta(
  sess: { login: string; kind: "gh" | "pat"; source: string },
  d: GhAccountDetail | null,
  loading: boolean,
): HTMLElement {
  const info = el("div", "ghd-cur-info");
  const nameRow = el("div", "ghd-cur-name-row");
  const displayName = d?.name ?? sess.login;
  nameRow.append(
    el("span", "ghd-cur-name", displayName),
    el("span", `ghd-badge ${sourceBadgeCls(sess.source)}`.trim(), ghSourceLabel(sess.source)),
  );
  if (sess.kind === "pat") nameRow.append(el("span", "ghd-badge review", tr("PAT")));
  const metaParts = [`@${sess.login}`];
  if (loading) metaParts.push(tr("正在刷新详情…"));
  else if (d) metaParts.push(d.cached ? tr("缓存 · {p1}", { p1: fmtAge(d.fetchedAt) }) : fmtAge(d.fetchedAt));
  info.append(nameRow, el("div", "ghd-cur-meta", metaParts.join(" · ")));
  return info;
}

function renderDetailScopes(d: GhAccountDetail): HTMLElement | null {
  const scopes = el("div", "ghd-scopes");
  if (d.scopesKind === "classic" && d.scopes.length) {
    for (const s of d.scopes) scopes.append(el("span", "ghd-scope", s));
  } else if (d.scopesKind === "fine-grained") {
    scopes.append(el("span", "ghd-scope", tr("Fine-grained PAT（不返回经典 scopes）")));
  }
  return scopes.children.length ? scopes : null;
}

function renderDetailQuota(d: GhAccountDetail): HTMLElement | null {
  if (!d.rateLimit || d.rateLimit.limit <= 0) return null;
  const q = el("div", "ghd-quota");
  const row = el("div", "ghd-quota-row");
  row.append(
    el("span", "", tr("API 额度剩余")),
    el(
      "strong",
      "",
      tr("{p1} / {p2}（{p3}）", {
        p1: d.rateLimit.remaining.toLocaleString(),
        p2: d.rateLimit.limit.toLocaleString(),
        p3: fmtReset(d.rateLimit.resetAt),
      }),
    ),
  );
  const bar = el("div", "ghd-bar");
  const fill = el("div", `ghd-bar-fill${d.rateLimit.remaining / d.rateLimit.limit < 0.2 ? " low" : ""}`);
  fill.style.width = `${Math.max(2, Math.round((d.rateLimit.remaining / d.rateLimit.limit) * 100))}%`;
  bar.append(fill);
  q.append(row, bar);
  return q;
}

export interface GhIdentityButtonOpts {
  accountUsed: string;
  source?: string;
  accountCount: number;
  ghInstalled: boolean;
  ghVersion: string;
  externalRepo: boolean;
  onClick: () => void;
}

/** 评审面板唯一 gh 身份按钮：合并原状态条与账号下拉。 */
export function renderGhIdentityButton(opts: GhIdentityButtonOpts): HTMLButtonElement {
  const btn = mkBtn(`ghid-btn${!opts.ghInstalled ? " warn" : ""}`);
  btn.title = tr("打开 gh 多账号与工具面板");
  btn.onclick = () => opts.onClick();
  const av = el("span", "ghid-avatar", opts.accountUsed ? opts.accountUsed[0].toUpperCase() : "?");
  const main = el("span", "ghid-main");
  const top = el("span", "ghid-top");
  let dotCls = "";
  if (!opts.accountUsed) dotCls = "err";
  else if (!opts.ghInstalled) dotCls = "warn";
  top.append(el("span", `ghid-dot ${dotCls}`.trim()));
  top.append(el("span", "ghid-login", opts.accountUsed || tr("没有可用账号")));
  if (opts.accountUsed && opts.source) {
    top.append(el("span", `ghd-badge ${sourceBadgeCls(opts.source)}`.trim(), ghSourceLabel(opts.source)));
  }
  const ver = opts.ghInstalled ? `gh ${opts.ghVersion || "?"}` : tr("未装 gh · 内置 REST");
  const parts = [ver, tr("{p1} 个账号", { p1: opts.accountCount })];
  if (opts.externalRepo) parts.push(tr("评审仓 ≠ 会话目录"));
  main.append(top, el("span", "ghid-sub", parts.join(" · ")));
  const chev = svgIcon(ICO_CHEV);
  chev.classList.add("ghid-chev");
  btn.append(av, main, chev);
  return btn;
}

export interface GhAccountsDialogHost {
  sessionId: () => string;
  targetCwd: () => string;
  sessionCwd: () => string;
  ghCard: () => GhCardData | null;
  ghActions: () => GhCardActions;
  toast: (msg: string, err?: boolean) => void;
  onChanged: () => void;
  openGithubPanel?: () => void;
}

export class GhAccountsDialog {
  private host: GhAccountsDialogHost;
  private mask: HTMLElement | null = null;
  private body: HTMLElement | null = null;
  private subtitle: HTMLElement | null = null;
  private esc: (() => void) | null = null;
  private state: GithubStateView | null = null;
  private detail: GhAccountDetail | null = null;
  private detailError = "";
  private detailLoading = false;
  private error = "";
  private busy = false;
  private expanded = "";
  private confirm: { login: string; type: "logout" | "delpat" } | null = null;
  private patOpen = false;
  private patDraft = "";
  private diagOpen = false;
  private seq = 0;

  constructor(host: GhAccountsDialogHost) {
    this.host = host;
  }

  get isOpen(): boolean {
    return this.mask !== null;
  }

  open(): void {
    if (this.mask) {
      void this.refresh();
      return;
    }
    // dialog-geom: 账号管理居中模态窗（固定宽 560px，按需滚动，不需拖拽与记忆位置）
    const mask = markSurface(el("div", "ghd-mask"), "window", { dismiss: () => this.close() });
    const dlg = el("div", "ghd-dialog");
    dlg.setAttribute("role", "dialog");
    dlg.setAttribute("aria-modal", "true");
    dlg.setAttribute("aria-label", tr("gh 账号与工具"));

    const head = el("header", "ghd-head");
    const tw = el("div", "ghd-title-wrap");
    tw.append(el("div", "ghd-title", tr("gh 账号与工具")));
    const sub = el("div", "ghd-subtitle", this.host.targetCwd() || "");
    tw.append(sub);
    const acts = el("div", "ghd-head-acts");
    const refBtn = mkBtn("ghd-icon-btn");
    refBtn.title = tr("刷新账号状态与详情");
    refBtn.append(svgIcon(ICO_REFRESH));
    refBtn.onclick = () => void this.refresh(true);
    const clsBtn = mkBtn("ghd-icon-btn");
    clsBtn.title = tr("关闭");
    clsBtn.append(svgIcon(ICO_CLOSE));
    clsBtn.onclick = () => this.close();
    acts.append(refBtn, clsBtn);
    head.append(tw, acts);

    const body = el("div", "ghd-body");
    const foot = el("footer", "ghd-foot");
    foot.append(el("span", "", tr("切账号后 AI 下一轮自动感知；工作区默认存本机，不写仓库。")));
    dlg.append(head, body, foot);
    mask.append(dlg);
    mountOverlay(mask);

    this.mask = mask;
    this.body = body;
    this.subtitle = sub;
    this.esc = pushEscLayer({ el: mask, onEsc: () => this.close() });
    this.paint();
    void this.refresh(false);
  }

  close(): void {
    if (!this.mask) return;
    const mask = this.mask;
    this.esc?.();
    this.esc = null;
    this.mask = null;
    this.body = null;
    this.subtitle = null;
    retireOverlay(mask);
  }

  syncSetup(): void {
    if (this.mask) this.paint();
  }

  async refresh(fresh = false): Promise<void> {
    const seq = ++this.seq;
    this.error = "";
    try {
      const state = await githubApi.state(this.host.sessionId(), this.host.targetCwd());
      if (seq !== this.seq) return;
      this.state = state;
      this.paint();
      if (state.session?.login) void this.loadDetail(fresh, seq);
      else {
        this.detail = null;
        this.detailError = "";
        this.paint();
      }
    } catch (err) {
      if (seq !== this.seq) return;
      this.error = errText(err);
      this.paint();
    }
  }

  private async loadDetail(fresh: boolean, seq: number): Promise<void> {
    this.detailLoading = true;
    this.detailError = "";
    this.paint();
    try {
      const res = await ghAccountsApi.detail(this.host.sessionId(), this.host.targetCwd(), fresh);
      if (seq === this.seq) this.detail = res.detail;
    } catch (err) {
      if (seq === this.seq) this.detailError = errText(err);
    } finally {
      if (seq === this.seq) {
        this.detailLoading = false;
        this.paint();
      }
    }
  }

  private async runMutate(fn: () => Promise<void>, okMsg: string): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.error = "";
    this.paint();
    try {
      await fn();
      this.host.toast(okMsg);
      this.host.onChanged();
      await this.refresh(false);
    } catch (err) {
      this.error = errText(err);
      this.host.toast(this.error, true);
    } finally {
      this.busy = false;
      this.paint();
    }
  }

  private renderBanners(): HTMLElement[] {
    const out: HTMLElement[] = [];
    if (this.error) out.push(el("div", "ghd-banner err", this.error));
    if (this.state?.readonly) {
      out.push(el("div", "ghd-banner info", tr("当前为公网隧道只读访客：切账号、登录、登出与 PAT 操作仅本机可用。")));
    }
    const sCwd = this.host.sessionCwd();
    const tCwd = this.state?.workspaceRoot ?? this.host.targetCwd();
    if (sCwd && tCwd && !sameRoot(sCwd, tCwd)) {
      out.push(
        el(
          "div",
          "ghd-banner warn",
          tr("当前评审仓与会话目录不同：「设工作区默认」绑定到评审仓库根，会话临时切换仅作用于本会话。"),
        ),
      );
    }
    return out;
  }

  private paint(): void {
    if (!this.body) return;
    if (this.subtitle) this.subtitle.textContent = this.state?.workspaceRoot ?? this.host.targetCwd();
    const nodes: HTMLElement[] = [...this.renderBanners()];
    const setupNode = this.renderSetupCard();
    if (setupNode) nodes.push(setupNode);
    const curNode = this.renderCurrentCard();
    if (curNode) nodes.push(curNode);
    nodes.push(...this.renderAccounts());
    if (this.patOpen) nodes.push(this.renderPatForm());
    nodes.push(this.renderActionRow(), this.renderDiag());
    this.body.replaceChildren(...nodes);
  }

  private renderSetupCard(): HTMLElement | null {
    const card = this.host.ghCard();
    if (!card || (card.installed && !card.op && !card.code && !card.error)) return null;
    const box = el("div", "ghd-op-box");
    const acts = this.host.ghActions();
    if (!card.installed) {
      box.append(
        el("div", "ghd-sec-title", tr("这台机器还没装 GitHub CLI（gh）")),
        el("div", "ghd-hint", tr("不装也能用 PAT 走内置 REST 评审；装上后支持多账号登录与全部 gh 命令。")),
      );
      if (card.plan.text) {
        const row = el("div", "ghd-op-row");
        const cp = mkBtn("ghd-btn", tr("复制"));
        cp.onclick = () => {
          void navigator.clipboard?.writeText(card.plan.text);
          this.host.toast(tr("已复制安装命令"));
        };
        row.append(el("code", "ghd-scope", card.plan.text), cp);
        box.append(row);
      }
      if (!card.op && card.plan.run) {
        const ins = mkBtn("ghd-btn main", tr("装 gh"));
        ins.disabled = Boolean(this.state?.readonly);
        ins.onclick = () => acts.install();
        const btnRow = el("div", "ghd-op-row");
        btnRow.append(ins);
        box.append(btnRow);
      }
    }
    if (card.code) {
      box.append(el("div", "ghd-sec-title", tr("浏览器设备码登录中")));
      const row = el("div", "ghd-op-row");
      const open = mkBtn("ghd-btn main", tr("打开授权页"));
      open.onclick = () => acts.openUrl(card.url || DEVICE_URL);
      row.append(el("span", "ghd-code", card.code), open);
      box.append(row);
    }
    if (card.log.length) box.append(el("pre", "ghd-log", card.log.slice(-8).join("\n")));
    if (card.error) box.append(el("div", "ghd-banner err", card.error));
    if (card.op) {
      const cancel = mkBtn("ghd-btn", tr("取消"));
      cancel.onclick = () => acts.cancel();
      box.append(cancel);
    }
    return box;
  }

  private renderCurrentCard(): HTMLElement | null {
    const sess = this.state?.session;
    if (!sess) return null;
    const d = this.detail?.login === sess.login ? this.detail : null;
    const card = el("div", "ghd-card");
    const top = el("div", "ghd-cur-top");
    top.append(renderCurrentAvatar(sess.login, d?.avatarUrl), renderCurrentMeta(sess, d, this.detailLoading));
    card.append(top);
    if (this.detailError) card.append(el("div", "ghd-hint", this.detailError));
    if (d) {
      const scopes = renderDetailScopes(d);
      const quota = renderDetailQuota(d);
      if (scopes) card.append(scopes);
      if (quota) card.append(quota);
    }
    return card;
  }

  private renderAccounts(): HTMLElement[] {
    const st = this.state;
    const head = el("div", "ghd-sec-head");
    head.append(el("span", "ghd-sec-title", tr("本机账号（点击切换当前会话）")));
    if (st?.session?.source === "session" && !st.readonly) {
      const reset = mkBtn("ghd-link", tr("回到跟随工作区"));
      reset.onclick = () =>
        void this.runMutate(
          () => githubApi.setAccount(this.host.sessionId(), "").then(() => undefined),
          tr("已回到跟随工作区"),
        );
      head.append(reset);
    } else head.append(el("span", "ghd-hint", tr("工作区默认按仓库根共享")));
    const list = el("div", "ghd-list");
    const accounts = st?.accounts ?? [];
    if (!accounts.length) {
      list.append(el("div", "ghd-hint", tr("还没有可用账号，点下方登录 gh 或添加 PAT。")));
      return [head, list];
    }
    for (const acc of accounts) list.append(this.renderAccountItem(acc));
    return [head, list];
  }

  private renderAccountItem(acc: { login: string; kind: "gh" | "pat"; active: boolean }): HTMLElement {
    const st = this.state;
    if (!st) return el("div");
    const isCur = st.session?.login === acc.login;
    const hasPat = st.pats.includes(acc.login);
    const dis = Boolean(st.readonly) || this.busy;
    const box = el("div", `ghd-acct${isCur ? " on" : ""}`);
    const row = el("div", "ghd-acct-row");
    const pick = mkBtn("ghd-acct-pick");
    pick.disabled = dis;
    pick.onclick = () =>
      void this.runMutate(
        () => githubApi.setAccount(this.host.sessionId(), acc.login).then(() => undefined),
        tr("当前会话已切换为 {p1}", { p1: acc.login }),
      );
    const meta = el("span", "ghd-acct-meta");
    meta.append(el("span", "ghd-acct-login", acc.login), renderAccountBadges(acc, st, hasPat));
    pick.append(el("span", "ghid-avatar", acc.login[0].toUpperCase()), meta);
    const more = mkBtn("ghd-icon-btn");
    more.title = tr("更多操作");
    more.append(svgIcon(ICO_MORE));
    more.onclick = () => {
      this.confirm = null;
      this.expanded = this.expanded === acc.login ? "" : acc.login;
      this.paint();
    };
    row.append(pick, more);
    box.append(row);
    if (this.confirm?.login === acc.login) box.append(this.renderConfirmBar(acc.login, this.confirm.type));
    else if (this.expanded === acc.login) box.append(this.renderAccountActs(acc, hasPat, dis));
    return box;
  }

  private renderAccountActs(
    acc: { login: string; kind: "gh" | "pat"; active: boolean },
    hasPat: boolean,
    dis: boolean,
  ): HTMLElement {
    const acts = el("div", "ghd-acct-acts");
    const addBtn = (label: string, cls: string, onClick: () => void, disabled = dis) => {
      const b = mkBtn(`ghd-btn ${cls}`.trim(), label);
      b.disabled = disabled;
      b.onclick = onClick;
      acts.append(b);
    };
    addBtn(tr("设工作区默认"), "main", () => {
      void this.runMutate(
        async () => {
          await ghAccountsApi.setWorkspaceAccount(this.host.targetCwd(), acc.login);
          this.expanded = "";
        },
        tr("已将 {p1} 设为工作区默认", { p1: acc.login }),
      );
    });
    addBtn(tr("设全局默认"), "", () => {
      void this.runMutate(
        async () => {
          await ghAccountsApi.setGlobalAccount(acc.login);
          this.expanded = "";
        },
        tr("已将 {p1} 设为全局默认", { p1: acc.login }),
      );
    });
    if (acc.kind === "gh" && this.state?.gh) {
      addBtn(
        tr("设为系统 gh active"),
        "",
        () => {
          void this.runMutate(
            async () => {
              await ghAccountsApi.switchGhActive(acc.login);
              this.expanded = "";
            },
            tr("已切换系统 gh active 为 {p1}", { p1: acc.login }),
          );
        },
        dis || acc.active,
      );
      addBtn(tr("退出登录"), "danger", () => {
        this.confirm = { login: acc.login, type: "logout" };
        this.paint();
      });
    }
    if (hasPat) {
      addBtn(tr("删除 PAT"), "danger", () => {
        this.confirm = { login: acc.login, type: "delpat" };
        this.paint();
      });
    }
    return acts;
  }

  private renderConfirmBar(login: string, type: "logout" | "delpat"): HTMLElement {
    const bar = el("div", "ghd-confirm");
    bar.append(
      el(
        "span",
        "",
        type === "logout"
          ? tr("确认登出 {p1}？这会移除本机 keyring 里的 gh 凭据。", { p1: login })
          : tr("确认删除本机保存的 {p1} PAT？", { p1: login }),
      ),
    );
    const btns = el("div", "ghd-confirm-btns");
    const cancel = mkBtn("ghd-btn", tr("取消"));
    cancel.onclick = () => {
      this.confirm = null;
      this.paint();
    };
    const ok = mkBtn("ghd-btn danger", type === "logout" ? tr("确认登出") : tr("确认删除"));
    ok.onclick = () => {
      this.confirm = null;
      this.expanded = "";
      const fn =
        type === "logout"
          ? () => ghAccountsApi.logoutGhAccount(login).then(() => undefined)
          : () => githubApi.deletePat(login).then(() => undefined);
      const msg = type === "logout" ? tr("已登出 {p1}", { p1: login }) : tr("已删除 {p1} 的 PAT", { p1: login });
      void this.runMutate(fn, msg);
    };
    btns.append(cancel, ok);
    bar.append(btns);
    return bar;
  }

  private renderPatForm(): HTMLElement {
    const box = el("div", "ghd-op-box");
    box.append(el("div", "ghd-sec-title", tr("添加 fine-grained PAT（本机加密存储）")));
    const row = el("div", "ghd-op-row");
    const input = document.createElement("input");
    input.className = "ghd-input";
    input.type = "password";
    input.value = this.patDraft;
    input.placeholder = "github_pat_… / ghp_…";
    input.autocomplete = "new-password";
    input.oninput = () => (this.patDraft = input.value);
    const save = mkBtn("ghd-btn main", tr("保存"));
    save.disabled = Boolean(this.state?.readonly) || this.busy;
    save.onclick = () => {
      const token = input.value.trim();
      if (!token) return;
      void this.runMutate(async () => {
        const res = await githubApi.putPat(token);
        await githubApi.setAccount(this.host.sessionId(), res.login);
        this.patOpen = false;
        this.patDraft = "";
      }, tr("PAT 已保存并切到当前会话"));
    };
    const cls = mkBtn("ghd-btn", tr("取消"));
    cls.onclick = () => {
      this.patOpen = false;
      this.patDraft = "";
      this.paint();
    };
    row.append(input, save, cls);
    box.append(row, el("div", "ghd-hint", tr("桥会先校验 /user 身份，令牌永不发回页面。")));
    return box;
  }

  private renderActionRow(): HTMLElement {
    const row = el("div", "ghd-actions");
    const ro = Boolean(this.state?.readonly);
    const login = mkBtn("ghd-btn");
    login.disabled = ro || !this.state?.gh;
    login.append(svgIcon(ICO_PLUS), el("span", "", tr("登录新账号")));
    login.onclick = () => this.host.ghActions().login();
    const pat = mkBtn("ghd-btn");
    pat.disabled = ro;
    pat.append(svgIcon(ICO_KEY), el("span", "", tr("存一枚 PAT")));
    pat.onclick = () => {
      this.patOpen = !this.patOpen;
      this.paint();
    };
    row.append(login, pat);
    if (this.host.openGithubPanel) {
      const pr = mkBtn("ghd-btn main wide");
      pr.append(svgIcon(ICO_EXT), el("span", "", tr("打开当前仓库 PR / Issue")));
      pr.onclick = () => {
        this.close();
        this.host.openGithubPanel?.();
      };
      row.append(pr);
    }
    return row;
  }

  private renderDiag(): HTMLElement {
    const st = this.state;
    const det = document.createElement("details");
    det.className = "ghd-diag";
    det.open = this.diagOpen;
    det.ontoggle = () => (this.diagOpen = det.open);
    const sum = el("summary");
    sum.append(
      el("span", "", tr("CLI 与凭证通道诊断")),
      el("span", "", st?.gh ? `gh ${st.ghVersion ?? "?"}` : tr("内置 REST")),
    );
    const body = el("div", "ghd-diag-body");
    const addRow = (k: string, v: string) => {
      const r = el("div", "ghd-diag-row");
      r.append(el("span", "", k), el("code", "", v));
      body.append(r);
    };
    addRow(tr("CLI 路径"), st?.ghPath ?? "—");
    addRow(tr("gh 壳代理"), tr("已启用（一次一取令牌）"));
    addRow(tr("git HTTPS 凭证"), st?.gitAlign ? tr("已通过临时 helper 对齐") : tr("沿用系统原有凭证"));
    addRow(tr("工作区根"), st?.workspaceRoot ?? (this.host.targetCwd() || "—"));
    const reBtn = mkBtn("ghd-btn", tr("重新检测"));
    reBtn.onclick = () => {
      this.host.ghActions().refresh();
      void this.refresh(true);
    };
    body.append(reBtn);
    det.append(sum, body);
    return det;
  }
}
