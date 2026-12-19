/**
 * 局域网市场这一页的装配（D566 / D571 / Variant A 统一主从）：
 * 单行顶栏（分段子页签 + 在线节点气泡 + 刷新 + 按需发布/上传）+ 满高内容框。
 *
 * 从 `ext-manager.ts` 搬出来（D498 行数棘轮）：那边只留 `paintLanMarket()` 的一层转调，
 * 状态、请求、安装动作仍在 `ExtManager`；这里只决定「这一刻画哪一块」。
 */
import { createEl as el } from "./chat.ts";
import { tr } from "./i18n/index.ts";
import { icon } from "./icons.ts";
import { pushEscLayer } from "./modal.ts";
import { lanE2eBody, type LanE2eNotice, type LanE2eSelection } from "./lan-market-e2e.ts";
import { applyLanFilter, LAN_SUBTABS, type LanFilter, type LanRowActions, type LanSub } from "./lan-market-filter.ts";
import { closeLanFilterPopover, lanMarketMaster } from "./lan-market-master.ts";
import type { LanE2eFilter, LanMarketE2eGroup } from "./lan-market-query.ts";
import { openLanPublishModal, type LanPublishState } from "./lan-publish-form.ts";
import type { LanMarketItem, LanMarketPeer, LanMarketSource } from "./ext-manager.ts";
import type { LanGitConfigView } from "./market-git-settings.ts";

export interface LanPaneFilter<T> {
  filter: T;
  visible: number;
  onChange: () => void;
  onVisible: (n: number) => void;
}

export interface LanMarketPageCtx {
  busy: string | null;
  progress: string | null;
  state: {
    items: LanMarketItem[];
    peers: LanMarketPeer[];
    self: { nodeId: string; nickname: string; hostname: string } | null;
    truncated?: boolean;
    error?: string;
    gitErrors?: string[];
    loading?: boolean;
  };
  sources: {
    skills: LanMarketSource[];
    extensions: LanMarketSource[];
    mcp: LanMarketSource[];
    loaded?: boolean;
    inflight?: string | null;
  };
  gitConfig?: LanGitConfigView | null;
  sub: LanSub;
  onSub: (v: LanSub) => void;
  onRefresh: () => void;
  onSources: () => void;
  acts: LanRowActions;
  e2e: {
    filter: LanE2eFilter;
    sel: LanE2eSelection;
    notice: LanE2eNotice | null;
    onDismissNotice: () => void;
    onGoLibrary: (group?: string, name?: string) => void;
    onChange: () => void;
    onRepaint: () => void;
    onUpload: (items: LanMarketItem[]) => void;
    onInstallGroup: (group: LanMarketE2eGroup, items: LanMarketItem[]) => void;
    onDeleteGroup: (group: LanMarketE2eGroup, items: LanMarketItem[]) => void;
  };
  plugin: LanPaneFilter<LanFilter>;
  libraryPage: () => HTMLElement;
  publish: {
    state: LanPublishState | null;
    scope: "global" | "project";
    hasCwd: boolean;
    formRow: (label: string, input: HTMLElement) => HTMLElement;
    onState: (p: LanPublishState) => void;
    onScope: (v: "global" | "project") => void;
    overlay: (node: HTMLElement) => void;
    submit: () => boolean;
  };
}

let peersOpen = false;
let peersEscOff: (() => void) | null = null;
let outsideWired = false;

function closePeerPopover(): void {
  peersOpen = false;
  peersEscOff?.();
  peersEscOff = null;
  const open = document.querySelector<HTMLDetailsElement>(".lan-peer-pop[open]");
  if (open) open.open = false;
}

function closeAllPopovers(): void {
  closePeerPopover();
  closeLanFilterPopover();
}

function ensureOutsidePopoverClose(): void {
  if (outsideWired) return;
  outsideWired = true;
  document.addEventListener(
    "pointerdown",
    (ev) => {
      const target = ev.target;
      if (!(target instanceof Node)) return;
      const peerEl = document.querySelector<HTMLDetailsElement>(".lan-peer-pop[open]");
      if (peerEl && !peerEl.contains(target)) closePeerPopover();
      const filterEl = document.querySelector<HTMLDetailsElement>(".lan-filter-pop[open]");
      if (filterEl && !filterEl.contains(target)) closeLanFilterPopover();
    },
    true,
  );
}

function syncPeerEsc(det: HTMLDetailsElement): void {
  peersEscOff?.();
  peersEscOff = null;
  if (!det.open) return;
  peersEscOff = pushEscLayer({
    el: det,
    onEsc: () => closePeerPopover(),
  });
}

function buildSubtabs(cur: LanSub, counts: Record<LanSub, number | null>, onPick: (v: LanSub) => void): HTMLElement {
  const tabs = el("div", "lan-subtabs");
  for (const t of LAN_SUBTABS) {
    const b = el("button", `chip${cur === t.id ? " on" : ""}`);
    b.type = "button";
    b.append(el("span", "", tr(t.label)));
    const n = counts[t.id];
    if (n !== null && n > 0) b.append(el("span", "lan-tab-count", String(n)));
    b.onclick = () => {
      closeAllPopovers();
      onPick(t.id);
    };
    tabs.append(b);
  }
  return tabs;
}

function buildPeerRow(p: LanMarketPeer): HTMLElement {
  const row = el("div", "lan-peer-row");
  const name = p.nickname?.trim() ? p.nickname : p.hostname;
  let status = tr("离线");
  let tone = "";
  if (p.unsupported) {
    status = tr("旧节点");
    tone = " warn";
  } else if (p.ok) {
    status = tr("支持市场");
    tone = " ok";
  }
  row.append(
    el("span", `lan-dot${p.ok && !p.unsupported ? " ok" : ""}`),
    el("span", "lan-peer-name", name),
    el("span", "lan-peer-id mono", p.nodeId.slice(0, 8)),
    el("span", "spacer"),
    el("span", `lan-badge${tone}`, status),
  );
  return row;
}

function buildPeerPopover(ctx: LanMarketPageCtx): HTMLElement {
  const peers = ctx.state.peers.filter((p) => !p.self);
  const good = peers.filter((p) => p.ok && !p.unsupported).length;
  const det = document.createElement("details");
  det.className = "lan-peer-pop";
  det.open = peersOpen;
  det.onclick = (ev) => ev.stopPropagation();
  det.ontoggle = () => {
    peersOpen = det.open;
    if (det.open) closeLanFilterPopover();
    syncPeerEsc(det);
  };
  if (det.open) syncPeerEsc(det);
  const sum = el("summary", "lan-peer-btn");
  sum.append(
    el("span", `lan-dot${good > 0 || ctx.state.self ? " ok" : ""}`),
    el("span", "", ctx.state.self ? tr("{p1}/{p2} 节点在线", { p1: good, p2: peers.length }) : tr("正在连接局域网…")),
  );
  const menu = el("div", "lan-popover lan-peer-menu");
  if (ctx.state.self) {
    const who = ctx.state.self.nickname?.trim() ? ctx.state.self.nickname : ctx.state.self.hostname;
    menu.append(el("div", "lan-peer-self", tr("本机：{p1}", { p1: `${who} · ${ctx.state.self.nodeId.slice(0, 8)}` })));
  }
  if (!peers.length) menu.append(el("div", "lan-peer-empty", tr("当前没有其他在线节点")));
  else for (const p of peers) menu.append(buildPeerRow(p));
  det.append(sum, menu);
  return det;
}

function buildTopBar(ctx: LanMarketPageCtx, pluginCount: number, e2eCount: number): HTMLElement {
  const bar = el("div", "lan-va-bar");
  bar.append(buildSubtabs(ctx.sub, { plugin: pluginCount, e2e: e2eCount, library: null }, ctx.onSub));
  bar.append(el("span", "spacer"));
  if (ctx.sub !== "library") {
    bar.append(buildPeerPopover(ctx));
    const refresh = el("button", "btn");
    refresh.type = "button";
    refresh.disabled = Boolean(ctx.state.loading) || Boolean(ctx.busy);
    refresh.append(icon("refresh", { size: 14 }), el("span", "", ctx.state.loading ? tr("查询中…") : tr("刷新")));
    refresh.onclick = () => ctx.onRefresh();
    bar.append(refresh);

    const action = el("button", "btn primary");
    action.type = "button";
    action.disabled = ctx.acts.ro || Boolean(ctx.busy);
    if (ctx.sub === "e2e") {
      const e2eItems = ctx.state.items.filter((it) => it.type === "e2e");
      action.title = ctx.acts.ro
        ? tr("通过公网访问时只能看")
        : tr("选 .zip 传到市场：包里放 CASE.md 与 case.json，可以平铺，也可以套一层目录");
      action.append(icon("arrowUp", { size: 14 }), el("span", "", tr("上传用例包…")));
      action.onclick = () => ctx.e2e.onUpload(e2eItems);
    } else {
      action.append(icon("arrowUp", { size: 14 }), el("span", "", tr("发布共享…")));
      action.onclick = () =>
        openLanPublishModal(
          {
            state: ctx.publish.state,
            sources: ctx.sources,
            gitConfig: ctx.gitConfig,
            scope: ctx.publish.scope,
            hasCwd: ctx.publish.hasCwd,
            ro: ctx.acts.ro,
            busy: Boolean(ctx.busy),
            row: ctx.publish.formRow,
            onState: ctx.publish.onState,
            onScope: ctx.publish.onScope,
            submit: ctx.publish.submit,
          },
          ctx.publish.overlay,
        );
    }
    bar.append(action);
  }
  return bar;
}

function appendBanners(host: HTMLElement, ctx: LanMarketPageCtx): void {
  if (ctx.sub === "library") return;
  if (ctx.state.error) host.append(el("div", "takeover warn", ctx.state.error));
  if (ctx.state.gitErrors?.length) {
    host.append(el("div", "takeover warn", tr("git 载体读取失败：{p1}", { p1: ctx.state.gitErrors.join("; ") })));
  }
  if (ctx.state.truncated) {
    host.append(el("div", "takeover warn", tr("有节点的清单太长被截断了，旧条目可能没显示。")));
  }
  if (ctx.progress) host.append(el("div", "lan-progress-hint", ctx.progress));
}

/**
 * 画这一页。`我的用例库` 是本地页面：不拉市场、不画市场节点气泡，只保留统一顶栏分段切换。
 * 技能与插件 / 回归用例 / 我的用例库三页均铺满弹窗高度，与插件市场 / MCP 市场一致。
 */
export function paintLanMarketPage(host: HTMLElement, ctx: LanMarketPageCtx): void {
  ensureOutsidePopoverClose();
  if (ctx.sub !== "library" && !ctx.sources.loaded && !ctx.sources.inflight) ctx.onSources();
  const pluginItems = ctx.state.items.filter((it) => it.type !== "e2e");
  const e2eItems = ctx.state.items.filter((it) => it.type === "e2e");

  const page = el("div", "lan-va-page");
  page.append(buildTopBar(ctx, pluginItems.length, e2eItems.length));
  appendBanners(page, ctx);

  if (ctx.sub === "library") {
    page.append(ctx.libraryPage());
    host.append(page);
    return;
  }

  const acts = ctx.acts;
  if (ctx.sub === "e2e") {
    page.append(
      lanE2eBody({
        items: e2eItems,
        filter: ctx.e2e.filter,
        sel: ctx.e2e.sel,
        acts,
        notice: ctx.e2e.notice,
        onDismissNotice: ctx.e2e.onDismissNotice,
        onGoLibrary: ctx.e2e.onGoLibrary,
        ro: acts.ro,
        onChange: ctx.e2e.onChange,
        onRepaint: ctx.e2e.onRepaint,
        onUpload: () => ctx.e2e.onUpload(e2eItems),
        onInstallGroup: ctx.e2e.onInstallGroup,
        onDeleteGroup: ctx.e2e.onDeleteGroup,
      }),
    );
    host.append(page);
    return;
  }

  if (!pluginItems.length) {
    page.append(el("div", "lan-md-empty is-box", ctx.state.loading ? tr("查询中…") : tr("没有找到")));
  } else {
    page.append(
      lanMarketMaster({
        items: pluginItems,
        filtered: applyLanFilter(pluginItems, ctx.plugin.filter),
        filter: ctx.plugin.filter,
        visible: ctx.plugin.visible,
        loading: Boolean(ctx.state.loading),
        acts,
        onChange: ctx.plugin.onChange,
        onRepaint: () => ctx.e2e.onRepaint(),
        onVisible: ctx.plugin.onVisible,
        onOpenPopover: () => closePeerPopover(),
      }),
    );
  }
  host.append(page);
}
