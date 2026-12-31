import { createEl as el } from "./chat.ts";
import { tr } from "./i18n/index.ts";
import type { ModelInfo } from "./types.ts";
import type { ModelGroup } from "./modelgroups.ts";

export interface ProviderRefreshState {
  busy: boolean;
  kind: "idle" | "busy" | "ok" | "err";
  text: string;
}

export interface RefreshHost {
  send(msg: unknown): void;
  act(run: () => void): void;
  toast?(text: string, bad?: boolean): void;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function formatRefreshDelta(added: number, removed: number): string {
  if (added && removed) return tr("+{p1} / -{p2}", { p1: String(added), p2: String(removed) });
  if (added) return tr("+{p1}", { p1: String(added) });
  return tr("-{p1}", { p1: String(removed) });
}

function textOf(value: unknown, fallback = ""): string {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

function successState(msg: Record<string, unknown>): ProviderRefreshState {
  const added = Number(msg.added) || 0;
  const removed = Number(msg.removed) || 0;
  if (added || removed) return { busy: false, kind: "ok", text: formatRefreshDelta(added, removed) };
  return { busy: false, kind: "ok", text: tr("已是最新") };
}

function makeBtn(cls: string): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = cls;
  return b;
}

export function sameCatalog(a: readonly ModelInfo[], b: readonly ModelInfo[]): boolean {
  if (!a.length || a.length !== b.length) return false;
  return a.every((m, i) => {
    const p = b[i];
    return (
      m.id === p?.id &&
      m.provider === p?.provider &&
      m.name === p?.name &&
      m.contextWindow === p?.contextWindow &&
      m.supportsImages === p?.supportsImages &&
      (m.levels ?? []).join(",") === (p?.levels ?? []).join(",")
    );
  });
}

export class ProviderRefreshController {
  private readonly states = new Map<string, ProviderRefreshState>();
  private readonly pending = new Map<string, string>();
  private seq = 0;

  get(provider: string): ProviderRefreshState {
    return this.states.get(provider) ?? { busy: false, kind: "idle", text: "" };
  }

  request(provider: string, host: RefreshHost, onUpdate: () => void): void {
    const key = provider.trim();
    if (!key || this.get(key).busy) return;
    // 先过 step-up（公网隧道）：用户取消验证时不会卡在「刷新中」。
    host.act(() => {
      if (this.get(key).busy) return;
      const reqId = `mr-${++this.seq}`;
      this.pending.set(reqId, key);
      this.states.set(key, { busy: true, kind: "busy", text: tr("刷新中…") });
      onUpdate();
      host.send({ type: "models.refresh", provider: key, reqId });
    });
  }

  handleMsg(msg: unknown, host: Pick<RefreshHost, "toast">, onUpdate: () => void): boolean {
    if (!isRecord(msg) || msg.type !== "models.refresh.result") return false;
    const reqId = textOf(msg.reqId);
    const provider = textOf(msg.provider, reqId ? (this.pending.get(reqId) ?? "") : "");
    if (reqId) this.pending.delete(reqId);
    if (!provider) return true;
    if (msg.ok) {
      this.states.set(provider, successState(msg));
    } else {
      const err = textOf(msg.error, tr("刷新失败"));
      this.states.set(provider, { busy: false, kind: "err", text: err });
      host.toast?.(tr("{p1}：{p2}", { p1: provider, p2: err }), true);
    }
    onUpdate();
    return true;
  }
}

export function createRefreshIcon(spinning: boolean): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("class", spinning ? "pm-rf-ico pm-spin" : "pm-rf-ico");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.5");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const arc = document.createElementNS(ns, "path");
  arc.setAttribute("d", "M20 11a8 8 0 1 0 2.3 5.7");
  const head = document.createElementNS(ns, "path");
  head.setAttribute("d", "M20 5v6h-6");
  svg.append(arc, head);
  return svg;
}

export function providerSourceHint(provider: string): string {
  if (provider === "github-copilot") return tr("原生 OAuth · 强制穿透 5 分钟缓存");
  if (provider === "copilot") return tr("本地代理 · 同步写回 models.json");
  return tr("自定义从上游 /models 同步 · 其它重读配置");
}

function buildPill(rf: ProviderRefreshState): HTMLElement | null {
  if (rf.kind === "idle" || !rf.text) return null;
  const pill = el("span", `pm-rf-pill ${rf.kind}`, rf.text);
  pill.title = rf.text;
  return pill;
}

function buildRailItem(params: {
  group: ModelGroup;
  total: number;
  active: boolean;
  rf: ProviderRefreshState;
  onSelect: () => void;
  onRefresh: () => void;
}): HTMLElement {
  const { group, total, active, rf, onSelect, onRefresh } = params;
  const item = el("div", `pm-rail__item${active ? " on" : ""}`);
  item.dataset.provider = group.provider;

  const sel = makeBtn("pm-rail__sel");
  sel.setAttribute("aria-pressed", String(active));
  const dotCls = rf.kind === "idle" ? "" : ` ${rf.kind}`;
  sel.append(
    el("span", `pm-rail__dot${dotCls}`),
    el("span", "pm-rail__name", group.provider),
    el("span", "pm-rail__cnt", String(total)),
  );
  sel.onclick = onSelect;

  const rfBtn = makeBtn("pm-rail__rf");
  rfBtn.disabled = rf.busy;
  rfBtn.dataset.refresh = group.provider;
  rfBtn.title = tr("刷新 {p1}", { p1: group.provider });
  rfBtn.setAttribute("aria-label", tr("刷新 {p1}", { p1: group.provider }));
  rfBtn.append(createRefreshIcon(rf.busy));
  rfBtn.onclick = (ev) => {
    ev.stopPropagation();
    onRefresh();
  };

  item.append(sel, rfBtn);
  return item;
}

function buildDetailHead(params: {
  provider: string;
  countText: string;
  rf: ProviderRefreshState;
  onRefresh: () => void;
}): HTMLElement {
  const { provider, countText, rf, onRefresh } = params;
  const head = el("div", "pm-dhead");
  const main = el("div", "pm-dhead__main");
  const titleRow = el("div", "pm-dhead__title");
  titleRow.append(el("span", "pm-dhead__name", provider), el("span", "pm-dhead__count", countText));
  const pill = buildPill(rf);
  if (pill) titleRow.append(pill);
  main.append(titleRow, el("div", "pm-dhead__src", providerSourceHint(provider)));

  const btn = makeBtn("btn pm-dhead__rf");
  btn.disabled = rf.busy;
  btn.dataset.refresh = provider;
  btn.append(createRefreshIcon(rf.busy), el("span", "", rf.busy ? tr("刷新中…") : tr("刷新 {p1}", { p1: provider })));
  btn.onclick = onRefresh;

  head.append(main, btn);
  return head;
}

function buildRowsPanel(
  models: readonly ModelInfo[],
  modelRow: (m: ModelInfo, opts?: { provider?: boolean }) => HTMLElement,
  showProvider: boolean,
): HTMLElement {
  const panel = el("div", "settings-panel");
  if (models.length) panel.append(...models.map((m) => modelRow(m, showProvider ? { provider: true } : undefined)));
  else panel.append(el("div", "pm-empty", tr("没有匹配的模型")));
  return panel;
}

function buildRail(params: {
  allGroups: ModelGroup[];
  filteredGroups: ModelGroup[];
  hasQuery: boolean;
  activeProvider: string;
  refreshCtrl: ProviderRefreshController;
  onSelectProvider: (provider: string) => void;
  onRefresh: (provider: string) => void;
}): HTMLElement {
  const { allGroups, filteredGroups, hasQuery, activeProvider, refreshCtrl, onSelectProvider, onRefresh } = params;
  const rail = el("aside", "pm-rail");
  rail.setAttribute("aria-label", tr("供应商列表"));
  rail.append(el("div", "pm-rail__title", tr("供应商 · {p1}", { p1: String(allGroups.length) })));
  for (const g of allGroups) {
    const hit = filteredGroups.find((x) => x.provider === g.provider);
    rail.append(
      buildRailItem({
        group: g,
        total: hasQuery ? (hit?.models.length ?? 0) : g.models.length,
        active: g.provider === activeProvider,
        rf: refreshCtrl.get(g.provider),
        onSelect: () => onSelectProvider(g.provider),
        onRefresh: () => onRefresh(g.provider),
      }),
    );
  }
  return rail;
}

export interface AllPaneRenderParams {
  allGroups: ModelGroup[];
  filteredGroups: ModelGroup[];
  query: string;
  activeProvider: string;
  refreshCtrl: ProviderRefreshController;
  onSelectProvider: (provider: string) => void;
  onRefresh: (provider: string) => void;
  modelRow: (m: ModelInfo, opts?: { provider?: boolean }) => HTMLElement;
  notice?: HTMLElement | null;
  recentBlock?: HTMLElement[] | null;
}

function buildDetailSection(params: {
  activeGroup: ModelGroup | undefined;
  activeProvider: string;
  filteredGroups: ModelGroup[];
  hasQuery: boolean;
  single: boolean;
  refreshCtrl: ProviderRefreshController;
  onRefresh: (provider: string) => void;
  modelRow: (m: ModelInfo, opts?: { provider?: boolean }) => HTMLElement;
  notice?: HTMLElement | null;
  recentBlock?: HTMLElement[] | null;
}): HTMLElement {
  const { activeGroup, activeProvider, filteredGroups, hasQuery, single, refreshCtrl, onRefresh, modelRow } = params;
  const detail = el("section", "pm-detail");
  if (activeGroup) {
    const hitCount = hasQuery ? filteredGroups.reduce((sum, g) => sum + g.models.length, 0) : activeGroup.models.length;
    detail.append(
      buildDetailHead({
        provider: activeProvider,
        countText: hasQuery ? tr("匹配 {p1} 个", { p1: String(hitCount) }) : tr("{p1} 个", { p1: String(hitCount) }),
        rf: refreshCtrl.get(activeProvider),
        onRefresh: () => onRefresh(activeProvider),
      }),
    );
  }
  const body = el("div", "pm-dbody");
  if (params.notice) body.append(params.notice);
  if (params.recentBlock?.length) body.append(...params.recentBlock);
  const shown = hasQuery ? filteredGroups.flatMap((g) => g.models) : (activeGroup?.models ?? []);
  if (hasQuery || activeGroup) body.append(buildRowsPanel(shown, modelRow, hasQuery && !single));
  detail.append(body);
  return detail;
}

export function renderAllModelsSplit(params: AllPaneRenderParams): { node: HTMLElement; activeProvider: string } {
  const { allGroups, filteredGroups, query, refreshCtrl, onSelectProvider, onRefresh, modelRow, notice, recentBlock } =
    params;
  const hasQuery = Boolean(query.trim());
  const single = allGroups.length <= 1;
  const activeGroup = allGroups.find((g) => g.provider === params.activeProvider) ?? allGroups[0];
  const activeProvider = activeGroup?.provider ?? "";

  const split = el("div", `pm-split${single ? " single" : ""}`);
  if (!single && activeGroup) {
    split.append(
      buildRail({ allGroups, filteredGroups, hasQuery, activeProvider, refreshCtrl, onSelectProvider, onRefresh }),
    );
  }
  split.append(
    buildDetailSection({
      activeGroup,
      activeProvider,
      filteredGroups,
      hasQuery,
      single,
      refreshCtrl,
      onRefresh,
      modelRow,
      notice,
      recentBlock,
    }),
  );
  return { node: split, activeProvider };
}
