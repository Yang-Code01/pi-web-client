/**
 * MCP 市场的右栏详情（从 mcpmarket.ts 拆出，为了 max-lines 800 线）。
 */
import { tr } from "./i18n/index.ts";
import { createEl as el } from "./chat.ts";
import { icon } from "./icons.ts";
import { markSurface } from "./modal.ts";
import {
  mdBadge,
  mdBtn,
  mdBusyControl,
  mdCode,
  mdDetailBody,
  mdDetailHead,
  mdField,
  mdKv,
  mdMenuAction,
  mdNote,
  mdSec,
  mdSeg,
  mdSetRow,
  mdStatusItem,
  mdSwitch,
  mdTabs,
  mdTags,
  mdInput,
} from "./ext-md.ts";
import {
  formatCount,
  kindLabel,
  installedByName,
  itemSub,
  linkNode,
  mcpKinds,
  opBusy,
  opBusyFor,
  scopeLabel,
  stateText,
  stateTone,
  type McpAdapterServer,
  type McpDetailTab,
  type McpInstalledServer,
  type McpMarketActions,
  type McpMarketItem,
  type McpMarketState,
} from "./mcpmarket-shared.ts";

// ------------------------------------------------------------------ detail: registry item

function registryBadges(
  item: McpMarketItem,
  server: McpInstalledServer | null,
  installed: boolean,
): (HTMLElement | null)[] {
  const badges: (HTMLElement | null)[] = mcpKinds(item).map((k) => mdBadge(kindLabel(k)));
  if (!installed) return badges;
  const upd = Boolean(server?.version.update);
  badges.push(
    mdBadge(upd ? tr("可更新到 {p1}", { p1: server!.version.latest ?? "?" }) : tr("✓ 已安装"), upd ? "accent" : "ok"),
  );
  return badges;
}

function registryInstallBtn(item: McpMarketItem, state: McpMarketState, actions: McpMarketActions): HTMLElement {
  const addKey = `mcpadd:${item.name}`;
  const busy = opBusy(state, addKey, tr("安装中…"));
  return mdBtn(busy ?? tr("安装"), {
    kind: "primary",
    busy: !!busy,
    disabled: state.readOnly || state.ops.some((o) => o.key === addKey),
    onclick: () => actions.onOpenInstall(item),
  });
}

function registryMoreBtn(
  item: McpMarketItem,
  server: McpInstalledServer | null,
  actions: McpMarketActions,
): HTMLElement {
  return menuButton((menu) => {
    if (item.repo)
      menu.append(menuActionWithIcon("link", tr("打开仓库"), () => window.open(item.repo!, "_blank", "noopener")));
    menu.append(
      mdMenuAction(tr("复制名称"), () => void navigator.clipboard?.writeText(item.name).catch(() => undefined)),
    );
    if (!server) return;
    menu.append(mdMenuAction(tr("重新读取已装清单"), () => actions.onRefreshInventory()));
    menu.append(mdMenuAction(tr("刷新目录"), () => actions.onRefresh()));
    menu.append(mdMenuAction(tr("导出日志"), () => actions.onExportLog()));
  }, tr("更多"));
}

function registryActs(
  item: McpMarketItem,
  server: McpInstalledServer | null,
  installed: boolean,
  state: McpMarketState,
  actions: McpMarketActions,
): (HTMLElement | null)[] {
  const acts: (HTMLElement | null)[] = [];
  const updater = server?.version.update ? server : null;
  if (updater) {
    const updKey = `mcp:${updater.source}:${updater.name}`;
    const busy = opBusyFor(state, updKey, "mcp.bump", tr("更新中…"));
    acts.push(
      mdBtn(busy ?? tr("更新到 {p1}", { p1: updater.version.latest ?? "?" }), {
        kind: "primary",
        busy: !!busy,
        disabled: state.readOnly || state.ops.some((o) => o.key === updKey),
        onclick: () => actions.onUpdate(updater),
      }),
    );
  } else if (!installed) acts.push(registryInstallBtn(item, state, actions));
  acts.push(registryMoreBtn(item, server, actions));
  return acts;
}

function mcpTab(id: string): McpDetailTab {
  if (id === "config") return "config";
  if (id === "tools") return "tools";
  return "overview";
}

function detailTabs(state: McpMarketState, toolsCount: number | undefined, actions: McpMarketActions): HTMLElement {
  return mdTabs(
    [
      { id: "overview", label: tr("概览"), active: state.detailTab === "overview" },
      { id: "config", label: tr("配置"), active: state.detailTab === "config" },
      { id: "tools", label: tr("工具"), count: toolsCount, active: state.detailTab === "tools" },
    ],
    (id) => actions.onDetailTab(mcpTab(id)),
  );
}

export function registryDetail(
  item: McpMarketItem,
  server: McpInstalledServer | null,
  state: McpMarketState,
  actions: McpMarketActions,
): Node[] {
  const installed = Boolean(server) || installedByName(item, state, actions);
  const body =
    state.detailTab === "config"
      ? registryConfig(item, server, state, actions)
      : state.detailTab === "tools"
        ? toolsBody(server, item)
        : overviewBody(item, server);
  return [
    mdDetailHead({
      iconName: "tool",
      iconKind: "mcp",
      title: item.title || item.name,
      sub: itemSub(item),
      badges: registryBadges(item, server, installed),
      actions: registryActs(item, server, installed, state, actions),
    }),
    detailTabs(state, server?.tools.length, actions),
    body,
  ];
}

function overviewBody(item: McpMarketItem, server: McpInstalledServer | null): HTMLElement {
  const body = mdDetailBody();
  if (item.description) body.append(el("div", "md-desc", item.description));
  const kv: [string, string | Node][] = [
    [tr("名称"), mdCode(item.name)],
    [tr("版本"), item.version],
    [tr("Star 数"), `★ ${formatCount(item.stars)}`],
    [tr("安装方式"), mcpKinds(item).map(kindLabel).join(" / ")],
    [tr("来源"), tr("官方 MCP Registry")],
  ];
  if (item.repo) kv.splice(3, 0, [tr("仓库"), linkNode(item.repo, item.repo.replace(/^https?:\/\//, ""))]);
  if (server) {
    kv.push([tr("本机配置"), `${scopeLabel(server.scope)} · ${server.source}`]);
    if (server.transport) kv.push([tr("传输"), mdCode(server.transport)]);
  }
  body.append(mdKv(kv));
  return body;
}

function registryConfig(
  item: McpMarketItem,
  server: McpInstalledServer | null,
  state: McpMarketState,
  actions: McpMarketActions,
): HTMLElement {
  const body = mdDetailBody();
  if (state.readOnly) body.append(mdNote(tr("当前是只读模式，不能修改服务器配置。"), "muted"));
  if (server) {
    body.append(...serverSettings(server, state, actions));
    return body;
  }
  if (installedByName(item, state, actions)) {
    body.append(mdNote(tr("清单显示已经装过了，但没找到它的配置行。点列表底部的刷新已装清单重读一次。"), "warn"));
    return body;
  }
  if (state.formItem === item.name) {
    body.append(el("div", "md-form-title", tr("安装 {p1}", { p1: item.title || item.name })));
    const host = el("div", "md-form-host");
    actions.renderInstallForm(host, item);
    body.append(host);
    return body;
  }
  body.append(
    mdNote(tr("选一种运行方式、填好配置就能安装。"), "muted"),
    mdBtn(tr("填写安装配置"), {
      kind: "primary",
      disabled: state.readOnly,
      onclick: () => actions.onOpenInstall(item),
    }),
  );
  return body;
}

function toolsBody(server: McpInstalledServer | null, item: McpMarketItem): HTMLElement {
  const body = mdDetailBody();
  if (!server) {
    body.append(mdNote(tr("安装并连接后，这里会列出这个服务提供的工具：{p1}", { p1: item.name }), "muted"));
    return body;
  }
  body.append(...serverTools(server));
  return body;
}

function serverTools(server: McpInstalledServer): Node[] {
  const out: Node[] = [];
  if (server.tools.length) out.push(mdTags(server.tools));
  else if (!server.enabled) out.push(mdNote(tr("已停用，启用后才会连接。"), "muted"));
  else if (server.state === "connecting") out.push(mdNote(tr("连接中…连上后这里会列出它提供的工具。"), "muted"));
  else if (server.state === "needs-auth") out.push(mdNote(tr("需要先登录，登录后才会列出工具。"), "warn"));
  else if (server.state === "connected") out.push(mdNote(tr("这个服务没有声明工具。"), "muted"));
  else out.push(mdNote(tr("还没连上，连上后这里会列出它提供的工具。"), "muted"));
  return out;
}

// ------------------------------------------------------------------ detail: installed server

function serverBadges(server: McpInstalledServer): (HTMLElement | null)[] {
  const tone = stateTone(server.state);
  const badgeTone = tone === "ok" || tone === "warn" || tone === "danger" ? tone : undefined;
  return [
    mdBadge(stateText(server.state), badgeTone),
    server.enabled ? null : mdBadge(tr("已停用"), "warn"),
    server.version.update ? mdBadge(tr("可更新到 {p1}", { p1: server.version.latest ?? "?" }), "accent") : null,
  ];
}

function serverUpdateBtn(
  server: McpInstalledServer,
  state: McpMarketState,
  actions: McpMarketActions,
): HTMLElement | null {
  if (!server.version.update) return null;
  const key = `mcp:${server.source}:${server.name}`;
  const busy = opBusyFor(state, key, "mcp.bump", tr("更新中…"));
  return mdBtn(busy ?? tr("更新到 {p1}", { p1: server.version.latest ?? "?" }), {
    kind: "primary",
    busy: !!busy,
    disabled: state.readOnly || state.ops.some((o) => o.key === key),
    onclick: () => actions.onUpdate(server),
  });
}

function serverMoreBtn(actions: McpMarketActions): HTMLElement {
  return menuButton((menu) => {
    menu.append(mdMenuAction(tr("重新读取已装清单"), () => actions.onRefreshInventory()));
    menu.append(mdMenuAction(tr("刷新目录"), () => actions.onRefresh()));
    menu.append(mdMenuAction(tr("导出日志"), () => actions.onExportLog()));
  }, tr("更多"));
}

function serverOverviewKv(server: McpInstalledServer): [string, string | Node][] {
  return [
    [tr("传输"), mdCode(server.transport ?? "—")],
    [tr("位置"), scopeLabel(server.scope)],
    [tr("配置文件"), mdCode(server.source)],
    [tr("访问级别"), server.exposure ?? "—"],
    [tr("版本"), server.version.version ?? "—"],
  ];
}

function serverDetailBody(server: McpInstalledServer, state: McpMarketState, actions: McpMarketActions): HTMLElement {
  const body = mdDetailBody();
  if (state.detailTab === "overview") {
    body.append(mdKv(serverOverviewKv(server)));
    if (server.error) body.append(mdNote(server.error, "danger"));
  } else if (state.detailTab === "config") {
    if (state.readOnly) body.append(mdNote(tr("当前是只读模式，不能修改服务器配置。"), "muted"));
    body.append(...serverSettings(server, state, actions));
  } else {
    body.append(...serverTools(server));
  }
  return body;
}

export function serverDetail(server: McpInstalledServer, state: McpMarketState, actions: McpMarketActions): Node[] {
  const acts: (HTMLElement | null)[] = [serverUpdateBtn(server, state, actions), serverMoreBtn(actions)];
  return [
    mdDetailHead({
      iconName: "tool",
      iconKind: "mcp",
      title: server.name,
      sub: [server.transport ?? "—", scopeLabel(server.scope)].join(" · "),
      badges: serverBadges(server),
      actions: acts,
    }),
    detailTabs(state, server.tools.length, actions),
    serverDetailBody(server, state, actions),
  ];
}

function serverStatusCard(server: McpInstalledServer): HTMLElement {
  const status = el("div", "md-status-card");
  status.append(mdStatusItem(stateText(server.state), stateTone(server.state)));
  if (server.error) status.append(el("div", "md-status-sub", server.error));
  return status;
}

function serverSettingRows(
  server: McpInstalledServer,
  state: McpMarketState,
  actions: McpMarketActions,
): HTMLElement[] {
  const key = `mcp:${server.source}:${server.name}`;
  const toggleBusy = opBusyFor(state, key, "mcp.toggle", server.enabled ? tr("停用中…") : tr("开启中…"));
  const locked = state.readOnly || state.ops.some((o) => o.key === key);
  return [
    mdSetRow(
      tr("启用"),
      server.scope === "project" ? tr("只在当前项目生效") : null,
      mdBusyControl(
        mdSwitch(server.enabled, () => actions.onToggleServer(server), locked),
        toggleBusy,
      ),
    ),
    mdSetRow(
      tr("版本"),
      server.version.update ? tr("可更新到 {p1}", { p1: server.version.latest ?? "?" }) : null,
      el("span", "md-value", server.version.version ?? "—"),
    ),
    mdSetRow(tr("传输"), null, mdCode(server.transport ?? "—")),
    mdSetRow(tr("位置"), null, el("span", "md-value", scopeLabel(server.scope))),
    mdSetRow(tr("配置文件"), null, mdCode(server.source)),
    mdSetRow(tr("访问级别"), null, el("span", "md-value", server.exposure ?? "—")),
  ];
}

function serverDangerActs(server: McpInstalledServer, state: McpMarketState, actions: McpMarketActions): HTMLElement {
  const key = `mcp:${server.source}:${server.name}`;
  const ro = state.readOnly;
  const rowBusy = state.ops.some((o) => o.key === key);
  const loginBusy = opBusyFor(state, key, "mcp.login", tr("登录中…"));
  const removeBusy = opBusyFor(state, key, "mcp.remove", tr("删除中…"));
  const acts = el("div", "md-form-acts");
  if (/^https?:/i.test(server.transport ?? "")) {
    acts.append(
      mdBtn(loginBusy ?? tr("登录…"), {
        busy: !!loginBusy,
        disabled: ro || rowBusy,
        onclick: () => actions.onLogin(server),
      }),
    );
  }
  const armed = state.armedKey === key;
  acts.append(
    mdBtn(removeBusy ?? (armed ? tr("确认删除？") : tr("删除")), {
      kind: "danger",
      busy: !!removeBusy,
      disabled: ro || rowBusy,
      onclick: () => actions.onRemove(server),
    }),
  );
  return acts;
}

function serverSettings(server: McpInstalledServer, state: McpMarketState, actions: McpMarketActions): Node[] {
  const out: Node[] = [];
  if (state.detailTab !== "tools") out.push(serverStatusCard(server));
  out.push(mdSec(...serverSettingRows(server, state, actions)), serverDangerActs(server, state, actions));
  return out;
}

// ------------------------------------------------------------------ detail: adapter & manual

export function adapterDetail(a: McpAdapterServer): Node[] {
  return [
    mdDetailHead({
      iconName: "layers",
      iconKind: "adapter",
      title: a.name,
      sub: tr("由扩展管理"),
      badges: [mdBadge(a.enabled ? tr("已启用") : tr("已停用"), a.enabled ? "ok" : "warn")],
    }),
    mdDetailBody(
      mdNote(
        tr("写在 pi-mcp-adapter 自己的配置里，由那个扩展在会话里连接；pi mcp 管不到。用 /mcp-adapter 管理。"),
        "muted",
      ),
      mdKv([
        [tr("配置文件"), mdCode(a.file)],
        [tr("传输"), mdCode(a.transport ?? "—")],
      ]),
      mdNote(tr("工具列表由 pi-mcp-adapter 管理，pi 这边看不到。"), "muted"),
    ),
  ];
}

export function manualDetail(state: McpMarketState, actions: McpMarketActions): Node[] {
  const ro = state.readOnly;
  const body = mdDetailBody();
  if (state.canProject) body.append(mdSetRow(tr("添加到"), null, scopeSeg(state, actions)));
  body.append(
    mdField(
      tr("名称"),
      mdInput(state.manual.name, tr("字母、数字、「-」和「_」"), true, (v) => actions.onManualInput("name", v)),
      tr("在 pi 里用来指代这个服务器的名字。"),
    ),
    mdField(
      tr("HTTPS 地址（远程）"),
      mdInput(state.manual.url, "https://example.com/mcp", true, (v) => actions.onManualInput("url", v)),
      tr("填了地址就按远程 HTTP 服务器连接。"),
    ),
    mdField(
      tr("或本地命令"),
      mdInput(state.manual.cmd, "npx -y @modelcontextprotocol/server-filesystem", true, (v) =>
        actions.onManualInput("cmd", v),
      ),
      tr("用空格分开命令和参数。"),
    ),
  );
  const acts = el("div", "md-form-acts");
  const busy = opBusy(state, "mcpadd:manual", tr("添加中…"));
  acts.append(
    mdBtn(busy ?? tr("添加"), {
      kind: "primary",
      busy: !!busy,
      disabled:
        ro ||
        state.ops.some((o) => o.key === "mcpadd:manual") ||
        !state.manual.name.trim() ||
        (!state.manual.url.trim() && !state.manual.cmd.trim()),
      onclick: () => actions.onManualAdd(),
    }),
  );
  body.append(acts);
  return [
    mdDetailHead({
      iconName: "plus",
      iconKind: "manual",
      title: tr("手动添加 MCP 服务器"),
      sub: tr("不在 Registry 里的服务，自己填地址或命令。"),
    }),
    body,
  ];
}

function scopeSeg(state: McpMarketState, actions: McpMarketActions): HTMLElement {
  return mdSeg(
    [
      { label: tr("全局"), value: "global" },
      { label: tr("当前项目"), value: "project" },
    ],
    state.scope,
    (v) => actions.onScope(v as "global" | "project"),
  );
}

function menuButton(build: (menu: HTMLElement) => void, title: string): HTMLElement {
  const d = el("details", "md-more");
  d.onclick = (ev) => ev.stopPropagation();
  const s = el("summary");
  s.title = title;
  s.setAttribute("aria-label", title);
  s.append(icon("dots", { size: 16 }));
  d.append(s);
  const menu = el("div", "mk-menu md-menu");
  markSurface(menu, "menu");
  d.append(menu);
  d.ontoggle = () => {
    if (!d.open) return;
    menu.replaceChildren();
    build(menu);
  };
  return d;
}

function menuActionWithIcon(iconName: Parameters<typeof icon>[0], label: string, run: () => void): HTMLButtonElement {
  const b = mdMenuAction(label, run);
  b.prepend(icon(iconName, { size: 14 }));
  return b;
}
