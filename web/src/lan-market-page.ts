/**
 * 局域网市场这一页的装配（D566 / D568）：顶栏、三颗子页签、回归用例市场、我的用例库、发布表单。
 *
 * 从 `ext-manager.ts` 搬出来（D498 行数棘轮）：那边只留 `paintLanMarket()` 的一层转调，
 * 状态、请求、安装动作仍在 `ExtManager`；这里只决定「这一刻画哪一块」。
 */
import { createEl as el } from "./chat.ts";
import { tr } from "./i18n/index.ts";
import { lanE2eBody } from "./lan-market-e2e.ts";
import {
  applyLanFilter,
  lanMarketBody,
  lanMarketRow,
  lanMarketTopBar,
  lanSubtabs,
  type LanFilter,
  type LanRowActions,
  type LanSub,
} from "./lan-market-filter.ts";
import type { LanE2eFilter } from "./lan-market-query.ts";
import { lanPublishForm, type LanPublishState } from "./lan-publish-form.ts";
import type { LanMarketItem, LanMarketPeer, LanMarketSource } from "./ext-manager.ts";

export interface LanMarketPageCtx {
  busy: string | null;
  progress: string | null;
  state: {
    items: LanMarketItem[];
    peers: LanMarketPeer[];
    self: { nodeId: string; nickname: string; hostname: string } | null;
    truncated?: boolean;
    error?: string;
    loading?: boolean;
  };
  sources: {
    skills: LanMarketSource[];
    extensions: LanMarketSource[];
    mcp: LanMarketSource[];
    loaded?: boolean;
    inflight?: string | null;
  };
  sub: LanSub;
  onSub: (v: LanSub) => void;
  onRefresh: () => void;
  onSources: () => void;
  acts: LanRowActions;
  e2e: {
    filter: LanE2eFilter;
    visible: number;
    onChange: () => void;
    onVisible: (n: number) => void;
    onUpload: (items: LanMarketItem[]) => void;
  };
  plugin: {
    filter: LanFilter;
    visible: number;
    onChange: () => void;
    onVisible: (n: number) => void;
  };
  page: () => HTMLElement;
  publish: {
    state: LanPublishState | null;
    scope: "global" | "project";
    hasCwd: boolean;
    formRow: (label: string, input: HTMLElement) => HTMLElement;
    onState: (p: LanPublishState) => void;
    onScope: (v: "global" | "project") => void;
    repaint: () => void;
    submit: () => void;
  };
}

/**
 * 画这一页。`我的用例库` 是本地页面：不拉市场、不画市场顶栏，只把 `ctx.page()` 挂进去；
 * 另外两颗子页签才走市场顶栏 / 数据请求。
 */
export function paintLanMarketPage(host: HTMLElement, ctx: LanMarketPageCtx): void {
  if (ctx.sub !== "library") {
    if (!ctx.sources.loaded && !ctx.sources.inflight) ctx.onSources();
    host.append(
      lanMarketTopBar({
        self: ctx.state.self,
        peers: ctx.state.peers.filter((p) => !p.self),
        loading: Boolean(ctx.state.loading),
        busy: Boolean(ctx.busy),
        error: ctx.state.error,
        progress: ctx.progress ?? undefined,
        truncated: ctx.state.truncated,
        onRefresh: ctx.onRefresh,
      }),
    );
  }
  host.append(lanSubtabs(ctx.sub, ctx.onSub));
  if (ctx.sub === "library") {
    host.append(ctx.page());
    return;
  }

  const acts = ctx.acts;
  if (ctx.sub === "e2e") {
    const e2eItems = ctx.state.items.filter((it) => it.type === "e2e");
    host.append(
      lanE2eBody({
        items: e2eItems,
        filter: ctx.e2e.filter,
        visible: ctx.e2e.visible,
        ro: acts.ro,
        rowOf: (it) => lanMarketRow(it, acts),
        onChange: ctx.e2e.onChange,
        onVisible: ctx.e2e.onVisible,
        onUpload: () => ctx.e2e.onUpload(e2eItems),
      }),
    );
    return;
  }

  const pluginItems = ctx.state.items.filter((it) => it.type !== "e2e");
  if (!pluginItems.length) {
    host.append(el("div", "settings-hint", ctx.state.loading ? tr("查询中…") : tr("没有找到")));
  } else {
    host.append(
      lanMarketBody({
        items: pluginItems,
        filtered: applyLanFilter(pluginItems, ctx.plugin.filter),
        filter: ctx.plugin.filter,
        visible: ctx.plugin.visible,
        onChange: ctx.plugin.onChange,
        onVisible: ctx.plugin.onVisible,
        rowOf: (it) => lanMarketRow(it, acts),
      }),
    );
  }
  host.append(
    lanPublishForm({
      state: ctx.publish.state,
      sources: ctx.sources,
      scope: ctx.publish.scope,
      hasCwd: ctx.publish.hasCwd,
      ro: acts.ro,
      busy: Boolean(ctx.busy),
      row: ctx.publish.formRow,
      onState: ctx.publish.onState,
      onScope: ctx.publish.onScope,
      repaint: ctx.publish.repaint,
      submit: ctx.publish.submit,
    }),
  );
}
