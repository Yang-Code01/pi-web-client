/**
 * 局域网市场 · Git 管理工作台「载体与运维」页签渲染。
 */
import { createEl as el } from "./chat.ts";
import { tr } from "./i18n/index.ts";
import { icon } from "./icons.ts";
import {
  giteaWebUrl,
  makeBadge,
  type CarrierRepoStatus,
  type ProbeResult,
  type WorkbenchInspectData,
} from "./lan-git-wb-types.ts";

export interface CarriersTabCtx {
  data: WorkbenchInspectData;
  sourcePath: string;
  probes: Map<string, ProbeResult>;
  busy: boolean;
  ro: boolean;
  onProbe: () => void;
  onSyncAll: () => void;
  onSyncOne: (carrierId: string, createIfMissing: boolean) => void;
  onToggleArchive: (archived: boolean) => void;
  onResetBinding: () => void;
  onOpenSettings: () => void;
}

function kvRow(k: string, v: string): HTMLElement {
  const row = el("div", "gw-kv-row");
  row.append(el("span", "gw-kv-k", k), el("span", "gw-kv-v mono", v || "—"));
  return row;
}

function carrierDot(c: CarrierRepoStatus): string {
  if (c.status === "offline") return "danger";
  if (c.status === "lag") return "warn";
  if (c.status === "missing") return "lan-review";
  return "ok";
}

function buildMirrorMetaBadge(c: CarrierRepoStatus): HTMLElement {
  if (c.status === "missing") return makeBadge(tr("未建 Mirror"), "lan-review");
  if (c.status === "offline") return makeBadge(tr("离线"), "danger");
  if (c.lag > 0) return makeBadge(tr("滞后 {p1} commits", { p1: c.lag }), "warn");
  return makeBadge(tr("已一致"), "ok");
}

function buildPrimaryLink(ctx: CarriersTabCtx, c: CarrierRepoStatus): HTMLElement | null {
  const web = giteaWebUrl(ctx.data.htmlUrl ?? `${c.url}/${ctx.data.org ?? ""}/${ctx.data.id ?? ""}`);
  if (!web) return null;
  const a = el("a", "btn ghost gw-btn-sm");
  a.href = web;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.append(icon("link", { size: 14 }), el("span", "", tr("打开仓库")));
  return a;
}

function buildMirrorActionBtn(ctx: CarriersTabCtx, c: CarrierRepoStatus): HTMLButtonElement {
  const btn = el(
    "button",
    c.hasMirror ? "btn gw-btn-sm" : "btn primary gw-btn-sm",
    c.hasMirror ? tr("立即同步") : tr("补建 Mirror"),
  );
  btn.type = "button";
  btn.disabled = ctx.busy || ctx.ro || !c.hasToken;
  btn.onclick = () => ctx.onSyncOne(c.id, !c.hasMirror);
  return btn;
}

function buildCarrierRow(ctx: CarriersTabCtx, c: CarrierRepoStatus): HTMLElement {
  const card = el("div", `gw-carrier-card${c.role === "mirror" ? " is-mirror" : ""}`);
  const info = el("div", "gw-carrier-info");
  info.append(el("div", "gw-carrier-url mono", `${c.url}/${ctx.data.org ?? ""}/${ctx.data.id ?? ""}.git`));
  const meta = el("div", "gw-carrier-meta");
  const isPrimary = c.role === "primary";
  meta.append(makeBadge(isPrimary ? tr("主载体 Primary") : tr("pull-mirror 从载体"), isPrimary ? "accent" : ""));
  const probe = ctx.probes.get(c.id);
  if (probe) meta.append(el("span", "", probe.ok ? `${probe.latencyMs}ms` : (probe.error ?? tr("离线"))));
  if (!isPrimary) meta.append(buildMirrorMetaBadge(c));
  info.append(meta);
  card.append(el("span", `lan-dot ${carrierDot(c)}`), info);
  if (isPrimary) {
    const link = buildPrimaryLink(ctx, c);
    if (link) card.append(link);
    return card;
  }
  card.append(buildMirrorActionBtn(ctx, c));
  return card;
}

function buildTopoCard(ctx: CarriersTabCtx): HTMLElement {
  const card = el("div", "gw-card");
  const head = el("div", "gw-card-head");
  const probeBtn = el("button", "btn gw-btn-sm", tr("健康检查"));
  probeBtn.type = "button";
  probeBtn.disabled = ctx.busy;
  probeBtn.onclick = () => ctx.onProbe();
  const syncBtn = el("button", "btn primary gw-btn-sm", tr("全部同步"));
  syncBtn.type = "button";
  syncBtn.disabled = ctx.busy || ctx.ro;
  syncBtn.onclick = () => ctx.onSyncAll();
  const mngBtn = el("button", "btn ghost gw-btn-sm", tr("管理载体"));
  mngBtn.type = "button";
  mngBtn.onclick = () => ctx.onOpenSettings();
  head.append(
    icon("ssh", { size: 14 }),
    el("span", "gw-card-title", tr("载体拓扑与 Mirror 同步状态")),
    el("span", "spacer"),
    mngBtn,
    probeBtn,
    syncBtn,
  );
  const topo = el("div", "gw-topo");
  const carriers = ctx.data.carriers ?? [];
  const primary = carriers.find((c) => c.role === "primary");
  if (primary) topo.append(buildCarrierRow(ctx, primary));
  for (const m of carriers) if (m !== primary) topo.append(buildCarrierRow(ctx, m));
  if (!carriers.length) topo.append(el("div", "gw-empty", tr("还没有配置载体。")));
  card.append(head, topo);
  return card;
}

function buildOpsGrid(ctx: CarriersTabCtx): HTMLElement {
  const grid = el("div", "gw-ops-grid");
  const perm = el("div", "gw-card");
  const permHead = el("div", "gw-card-head");
  permHead.append(icon("shield", { size: 14 }), el("span", "gw-card-title", tr("权限与协作者")));
  perm.append(
    permHead,
    kvRow(
      tr("当前令牌用户"),
      ctx.data.currentUser ? `${ctx.data.currentUser.login} · ${ctx.data.currentUser.role}` : tr("未认证"),
    ),
    kvRow(tr("管理方式"), tr("单一真源：Gitea 协作者名单")),
  );
  const collab = giteaWebUrl(ctx.data.repoUrl ?? ctx.data.htmlUrl ?? "", "/settings/collaboration");
  if (collab) {
    const foot = el("div", "gw-card-foot");
    const a = el("a", "btn gw-btn-sm");
    a.href = collab;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.append(icon("link", { size: 14 }), el("span", "", tr("管理协作者")));
    foot.append(a);
    perm.append(foot);
  }

  const arch = el("div", "gw-card");
  const isArch = ctx.data.state === "archived";
  const archHead = el("div", "gw-card-head");
  archHead.append(
    icon(isArch ? "unarchive" : "archive", { size: 14 }),
    el("span", "gw-card-title", tr("上架治理（Archive）")),
  );
  arch.append(
    archHead,
    el(
      "div",
      "gw-card-sub",
      isArch
        ? tr("当前处于归档状态，市场不会展示此仓库。恢复上架后自动重新出现。")
        : tr("下架通过 Gitea archive 实现：可逆、保留完整历史、已安装同事不受影响。"),
    ),
  );
  const archFoot = el("div", "gw-card-foot");
  const archBtn = el("button", `btn gw-btn-sm${isArch ? "" : " danger"}`, isArch ? tr("恢复上架") : tr("下架仓库"));
  archBtn.type = "button";
  archBtn.disabled = ctx.busy || ctx.ro || ctx.data.state === "untracked";
  archBtn.onclick = () => ctx.onToggleArchive(!isArch);
  archFoot.append(archBtn);
  arch.append(archFoot);
  grid.append(perm, arch);
  return grid;
}

function buildBindingCard(ctx: CarriersTabCtx): HTMLElement {
  const card = el("div", "gw-card");
  const head = el("div", "gw-card-head");
  const reset = el("button", "btn ghost gw-btn-sm", tr("重置基线绑定"));
  reset.type = "button";
  reset.disabled = ctx.busy || ctx.ro || !ctx.data.binding;
  reset.onclick = () => ctx.onResetBinding();
  head.append(el("span", "gw-card-title", tr("本地基线与保护规则")), el("span", "spacer"), reset);
  card.append(
    head,
    kvRow(tr("账本文件"), "<state>/market-git/bindings.json"),
    kvRow(tr("本地源路径"), ctx.sourcePath),
    kvRow(
      tr("当前基线 / 分支"),
      `${ctx.data.baseCommit ? ctx.data.baseCommit.slice(0, 7) : "—"} @ ${ctx.data.branch ?? "main"}`,
    ),
    kvRow(tr("默认保护保留"), "README.md, LICENSE, .gitignore, .gitea/**, .github/**"),
    kvRow(tr("默认忽略剔除"), tr(".git, .market-meta.json, node_modules, 符号链接")),
  );
  return card;
}

/** 渲染「载体与运维」页签。 */
export function renderGitCarriersTab(ctx: CarriersTabCtx): HTMLElement {
  const scroll = el("div", "gw-tab-scroll");
  scroll.append(buildTopoCard(ctx), buildOpsGrid(ctx), buildBindingCard(ctx));
  return scroll;
}
